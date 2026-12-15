/**
 * The workbench as the **catalog index** (role NETWORK_ADMIN; the investor app is under test):
 * the four discovery reads, answered from the fixture schemes, rate cards, capability profiles
 * and indexed results. Every rate is indicative.
 */
import { isRecord } from "../json.js";
import type { FdRoute } from "../routes.js";
import type { Finding } from "../state.js";
import { forcedRefusal } from "./issuer.js";
import { contextOf, correlationOf, echoContext, EngineError, fdError, findMessage, makeFinding, messageOf, nackBody, newEnvelope, WORKBENCH_CODES, type Kit } from "./kit.js";
import { toPaise } from "./money.js";
import { tenureDays } from "./pricing.js";
import type { FdState, Verdict } from "./state.js";
import type { DraftRequest, Inbound, Json } from "./types.js";

export function indexObserveRequest(kit: Kit, state: FdState, route: FdRoute, inbound: Inbound): { findings: Finding[]; verdict: Verdict } {
  const findings: Finding[] = [];
  const ctx = contextOf(inbound.body);
  const params = inbound.pathParams ?? messageOf(inbound.body).pathParams ?? {};
  const unknown = (what: string, id: unknown, param: string): { findings: Finding[]; verdict: Verdict } => {
    const message = `${what} ${String(id)} is not in the index`;
    findings.push(makeFinding(kit, "journey.object-unknown", route, message, { messageId: ctx.message_id, errorCode: WORKBENCH_CODES.OBJECT_UNKNOWN }));
    return { findings, verdict: { accepted: false, error: { code: WORKBENCH_CODES.OBJECT_UNKNOWN, message, fieldPath: `/fdEnvelope/correlation/${param}` } } };
  };
  switch (route.action) {
    case "discovery_scheme_read":
      if (!kit.fixtures.schemes.some((s) => s.schemeId === params.schemeId)) return unknown("scheme", params.schemeId, "schemeId");
      break;
    case "discovery_ratecard_read":
      if (!kit.fixtures.rateCards.some((r) => r.rateCardId === params.rateCardId)) return unknown("rate card", params.rateCardId, "rateCardId");
      break;
    case "discovery_capability_read":
      if (!kit.fixtures.issuers.some((i) => i.subscriberId === params.subscriberId)) return unknown("participant", params.subscriberId, "subscriberId");
      break;
    default:
      break;
  }
  void state;
  return { findings, verdict: { accepted: true } };
}

const num = (rate: Json) => Number(isRecord(rate) ? rate.value : Number.NaN);

/** The indexed results a query selects, ranked and paged (`queryDiscovery`). */
export function selectResults(kit: Kit, query: Json): { results: Json[]; totalCount: number } {
  const filters: Json = isRecord(query.filters) ? query.filters : {};
  const callableOnly = filters.callableOnly ?? true;
  const partialAllowed = (r: Json): boolean => {
    if (typeof r.partialWithdrawalAllowed === "boolean") return r.partialWithdrawalAllowed;
    const scheme = kit.fixtures.schemes.find((s) => s.schemeId === r.schemeId) as Json;
    return scheme?.partialWithdrawal?.allowed === true;
  };
  let results = kit.fixtures.discoveryResults.filter((r: Json) => {
    const b = r.bucket ?? {};
    if (filters.tenureFrom && tenureDays(b.tenureTo) < tenureDays(filters.tenureFrom)) return false;
    if (filters.tenureTo && tenureDays(b.tenureFrom) > tenureDays(filters.tenureTo)) return false;
    if (filters.customerCategory && b.customerCategory !== filters.customerCategory) return false;
    if (filters.payoutFrequency && b.payoutFrequency !== filters.payoutFrequency) return false;
    if (filters.minimumInterestRate && num(b.interestRate) < num(filters.minimumInterestRate)) return false;
    if (Array.isArray(filters.issuerSubscriberIds) && !filters.issuerSubscriberIds.includes(r.issuerSubscriberId)) return false;
    if (Array.isArray(filters.issuerLicenceTypes) && !filters.issuerLicenceTypes.includes(r.issuerLicenceType)) return false;
    if (filters.insuredOnly === true && r.depositInsurance?.covered !== true) return false;
    if (callableOnly && b.callable === false) return false;
    if (typeof filters.partialWithdrawalAllowed === "boolean" && partialAllowed(r) !== filters.partialWithdrawalAllowed) return false;
    if (isRecord(filters.amount)) {
      try {
        const amount = toPaise(String(filters.amount.amount));
        if (b.amountSlabFrom && amount < toPaise(b.amountSlabFrom.amount)) return false;
        if (b.amountSlabTo && amount > toPaise(b.amountSlabTo.amount)) return false;
      } catch {
        return false;
      }
    }
    return true;
  });
  const sort = query.sort ?? "EFFECTIVE_YIELD_DESC";
  const by: Record<string, (a: Json, b: Json) => number> = {
    EFFECTIVE_YIELD_DESC: (a, b) => num(b.bucket.effectiveYield) - num(a.bucket.effectiveYield),
    INTEREST_RATE_DESC: (a, b) => num(b.bucket.interestRate) - num(a.bucket.interestRate),
    TENURE_ASC: (a, b) => tenureDays(a.bucket.tenureFrom) - tenureDays(b.bucket.tenureFrom),
    ISSUER_NAME_ASC: (a, b) => String(a.issuerName).localeCompare(String(b.issuerName), "en"),
  };
  results = [...results].sort(by[sort] ?? by.EFFECTIVE_YIELD_DESC);
  const page = isRecord(query.page) ? query.page : {};
  const size = Number.isInteger(page.pageSize) ? page.pageSize : 25;
  const number = Number.isInteger(page.pageNumber) ? page.pageNumber : 1;
  return { results: structuredClone(results.slice((number - 1) * size, number * size)), totalCount: results.length };
}

export function indexDraft(kit: Kit, state: FdState, route: FdRoute, req: DraftRequest): { state: FdState; body: Json; pathParams: Record<string, string>; httpStatus: number } {
  if (route.callee !== "INDEX") throw new EngineError(`as NETWORK_ADMIN the workbench answers only the discovery reads, not ${route.action}`);
  if (!req.answering) throw new EngineError(`drafting the answer to ${route.action} needs the request it answers (answering)`);
  const id = contextOf(req.answering.body).message_id;
  const record = findMessage(state, (m) => m.direction === "in" && m.leg === "request" && m.action === route.action && m.messageId === id);
  if (!record) throw new EngineError(`${route.action} ${String(id)} has not been observed in this state; observe it before drafting the answer`);
  const reqBody = record.body as Json;
  const reqCtx = contextOf(reqBody);
  const isGet = route.method === "GET";
  let refusal = record.verdict?.accepted === false ? record.verdict.error : undefined;
  if (req.scenario?.expectError) refusal = forcedRefusal(kit, req.scenario, undefined);
  const pathParams = record.pathParams ?? {};
  if (refusal) return { state, body: nackBody(isGet ? echoContext(kit, reqCtx, true) : reqCtx, fdError(kit, refusal, "N-01 INVESTOR_APP")), pathParams, httpStatus: 200 };

  let message: Json;
  switch (route.action) {
    case "discovery_schemes_query":
      message = { ...selectResults(kit, messageOf(reqBody)), indexAsOf: kit.fixtures.indexAsOf };
      break;
    case "discovery_scheme_read":
      message = { scheme: structuredClone(kit.fixtures.schemes.find((s) => s.schemeId === pathParams.schemeId)) };
      break;
    case "discovery_ratecard_read":
      message = { rateCard: structuredClone(kit.fixtures.rateCards.find((r) => r.rateCardId === pathParams.rateCardId)) };
      break;
    case "discovery_capability_read":
      message = { participant: structuredClone(kit.fixtures.issuers.find((i) => i.subscriberId === pathParams.subscriberId)?.participant) };
      break;
    default:
      throw new EngineError(`${route.action} is not answered by the index`);
  }
  const body: Json = {
    context: echoContext(kit, reqCtx, isGet),
    fdEnvelope: newEnvelope(kit, route, "response", isGet ? {} : structuredClone(correlationOf(reqBody)), isGet ? undefined : reqCtx.message_id),
    message,
  };
  return { state, body, pathParams, httpStatus: 200 };
}
