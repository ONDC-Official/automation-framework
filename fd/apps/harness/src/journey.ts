/**
 * The harness as an investor app, against an FD issuer and index. Every expectation comes from
 * the spec: schemas, figures recomputed by the normative rules, error codes looked up by
 * reason in the spec's catalogue, and the worked examples' own figures. The harness signs
 * what it sends, and verifies the signature of every callback and webhook it receives through
 * the Registry.
 */
import { randomUUID } from "node:crypto";
import { day, digestMembers, effectiveYield, interest, iso, maturity, paiseOf, plusMonths, rateOf, rupees, termsDigestOf } from "./figures.ts";
import type { Terms } from "./figures.ts";
import { lookupKey, receiver, send } from "./net.ts";
import type { Inbound, Reply } from "./net.ts";
import { Schemas } from "./schema.ts";
import { authorization, newKeys, parseAuthorization, verifyAuthorization, verifyRaw } from "./sign.ts";
import { Spec } from "./spec.ts";
import type { Json, Obj } from "./spec.ts";

export interface Check {
  name: string;
  ok: boolean;
  detail: string;
}

/** Where the counterparty is: its Registry, and the issuer and index it plays. */
export interface Target {
  registry: string;
  issuer: { subscriberId: string; uri: string };
  index: { subscriberId: string; uri: string };
  /** Registers the harness's investor app with the target's Registry. */
  register: (me: { subscriberId: string; ukId: string; publicKey: string; uri: string }) => Promise<void>;
  insecure: boolean;
}

const isObj = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);
const obj = (v: Json | undefined): Obj => (isObj(v) ? v : {});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ist = (t = Date.now()) => new Date(t + 330 * 60_000).toISOString().replace("Z", "+05:30");

export async function runJourney(target: Target, spec = new Spec()): Promise<Check[]> {
  const schemas = new Schemas(spec);
  const members = digestMembers(spec);
  const release = spec.version.replace(/-.*$/, ""); // Context.version: info.version without the pre-release label
  const catalogue = obj((spec.at("/components/schemas/Error") as Obj)["x-fd-error-codes"]);
  /**
   * The code the spec's catalogue gives `reason`. One reason can carry several codes told apart
   * by class (DATA_MISMATCH_WITHIN_APPLICATION is FD-PROTOCOL-0012 within the application and
   * FD-IDENTITY-0011 against the issuer's records), so an ambiguous lookup must name the class.
   */
  const codeFor = (reason: string, cls?: string) => {
    const hits = Object.entries(catalogue).filter(([, v]) => obj(v)["reason"] === reason && (cls === undefined || obj(v)["class"] === cls));
    if (hits.length !== 1) throw new Error(`the spec catalogues ${hits.length} codes for ${reason}${cls ? ` in ${cls}` : ""}: ${hits.map(([k]) => k).join(", ")}`);
    return hits[0]![0];
  };
  const keys = newKeys();
  const ukId = "harness-1";
  const subscriberId = `harness-${randomUUID().slice(0, 8)}.fd.local`;
  const ack = (m: Inbound): Reply => {
    let context: Json = {};
    try {
      context = obj((JSON.parse(m.body) as Obj)["context"]);
    } catch {
      /* answered anyway; the check records the bad body */
    }
    return { status: 200, body: JSON.stringify({ context, message: { ack: { status: "ACK" } } }) };
  };
  const inbox = await receiver(ack);
  const myUri = `${inbox.origin}/fd/v0.1/investor-app`;
  await target.register({ subscriberId, ukId, publicKey: keys.publicKey, uri: myUri });

  const results: Check[] = [];
  const check = async (name: string, fn: () => Promise<string>) => {
    try {
      results.push({ name, ok: true, detail: await fn() });
    } catch (e) {
      results.push({ name, ok: false, detail: (e as Error).message });
    }
  };
  const expect = (cond: unknown, msg: string) => {
    if (!cond) throw new Error(msg);
  };
  const noIssues = (issues: { path: string; message: string }[], what: string) => expect(issues.length === 0, `${what} breaks the spec's schema: ${issues.slice(0, 3).map((i) => `${i.path} ${i.message}`).join("; ")}`);

  // ── sending ──────────────────────────────────────────────────────────────────────────────

  const quoteExample = spec.example("quote_request", "request", "oneYearCumulative");
  const baseEnvelope = obj(quoteExample["fdEnvelope"]);
  const location = obj(quoteExample["context"])["location"]!;

  function envelope(action: string, correlation: Obj = {}): Obj {
    return { envelopeVersion: baseEnvelope["envelopeVersion"]!, payloadVersion: baseEnvelope["payloadVersion"]!, mode: spec.action(action).mode, originatorRole: "INVESTOR_APP", correlation };
  }
  function context(action: string, to: { subscriberId: string; uri: string }, transactionId: string): Obj {
    return { domain: "ONDC:FIS14:FD", location, version: release, action, bap_id: subscriberId, bap_uri: myUri, bpp_id: to.subscriberId, bpp_uri: to.uri, transaction_id: transactionId, message_id: randomUUID(), timestamp: ist(), ttl: "PT30S" };
  }
  const urlOf = (action: string, to: { uri: string }, params: Record<string, string> = {}, query: Record<string, string> = {}) => {
    const path = spec.action(action).path.replace(/\{(\w+)\}/g, (_, k: string) => {
      if (params[k] === undefined) throw new Error(`${action} needs {${k}}`);
      return encodeURIComponent(params[k]!);
    });
    const qs = new URLSearchParams(query).toString();
    return `${to.uri.replace(/\/+$/, "")}${path}${qs ? `?${qs}` : ""}`;
  };

  interface Sent {
    status: number;
    body: Obj;
    raw: string;
    messageId: string;
    request: Obj;
  }
  /** POSTs a signed body (checked against the spec's request schema first) and parses the reply. */
  async function post(action: string, to: { subscriberId: string; uri: string }, message: Obj, opts: { correlation?: Obj; params?: Record<string, string>; transactionId?: string; tamper?: (raw: string) => string } = {}): Promise<Sent> {
    const request: Obj = { context: context(action, to, opts.transactionId ?? randomUUID()), fdEnvelope: envelope(action, opts.correlation), message };
    noIssues(schemas.request(action, request), `the harness's own ${action}`);
    const raw = JSON.stringify(request);
    const header = authorization({ body: raw, subscriberId, uniqueKeyId: ukId, privateKey: keys.privateKey });
    const sentBody = opts.tamper ? opts.tamper(raw) : raw;
    const r = await send({ method: "POST", url: urlOf(action, to, opts.params), body: sentBody, headers: { "content-type": "application/json", authorization: header }, insecure: target.insecure });
    let body: Obj = {};
    try {
      body = JSON.parse(r.body) as Obj;
    } catch {
      throw new Error(`${action}: HTTP ${r.status}, not JSON: ${r.body.slice(0, 200)}`);
    }
    return { status: r.status, body, raw: r.body, messageId: String(obj(request["context"])["message_id"]), request };
  }
  /** A signed GET (the digest is over the empty body). */
  async function get(action: string, to: { subscriberId: string; uri: string }, params: Record<string, string>, query: Record<string, string> = {}): Promise<Obj> {
    const header = authorization({ body: "", subscriberId, uniqueKeyId: ukId, privateKey: keys.privateKey });
    const r = await send({ method: "GET", url: urlOf(action, to, params, query), headers: { authorization: header }, insecure: target.insecure });
    expect(r.status === 200, `${action}: HTTP ${r.status}: ${r.body.slice(0, 200)}`);
    const body = JSON.parse(r.body) as Obj;
    noIssues(schemas.response(action, "200", body), `${action}'s answer`);
    return body;
  }

  // ── receiving ────────────────────────────────────────────────────────────────────────────

  const keyCache = new Map<string, string | undefined>();
  /** Verifies an inbound callback or webhook: signed by the issuer (via the Registry), schema-valid, the right action. */
  async function verifyInbound(m: Inbound, action: string): Promise<Obj> {
    const header = typeof m.headers["authorization"] === "string" ? m.headers["authorization"] : "";
    expect(header, `${action} arrived unsigned`);
    const who = parseAuthorization(header);
    expect(who.subscriberId === target.issuer.subscriberId, `${action} is signed by ${who.subscriberId}, not the issuer`);
    const id = `${who.subscriberId}|${who.uniqueKeyId}`;
    if (!keyCache.has(id)) keyCache.set(id, await lookupKey(target.registry, who.subscriberId, who.uniqueKeyId, target.insecure));
    const key = keyCache.get(id);
    expect(key, `the Registry does not know ${id}`);
    expect(verifyAuthorization(header, m.body, key!), `${action}'s signature does not verify`);
    const body = JSON.parse(m.body) as Obj;
    expect(obj(body["context"])["action"] === action, `context.action is ${String(obj(body["context"])["action"])}`);
    noIssues(schemas.request(action, body), action);
    return body;
  }
  /** Waits for the one inbound `action` matching `pick`, and verifies it. */
  async function awaitInbound(action: string, pick: (body: Obj) => boolean, timeoutMs = 8000): Promise<Obj> {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      const hits = inbox.received.filter((m) => {
        if (!m.path.endsWith(`/${action}`)) return false;
        try {
          return pick(JSON.parse(m.body) as Obj);
        } catch {
          return false;
        }
      });
      if (hits.length > 1) throw new Error(`${hits.length} ${action} for one request`);
      if (hits.length === 1) return verifyInbound(hits[0]!, action);
      await sleep(50);
    }
    throw new Error(`no ${action} within ${timeoutMs} ms`);
  }
  const replyTo = (messageId: string) => (b: Obj) => obj(b["fdEnvelope"])["inReplyTo"] === messageId;
  const errorCode = (m: Obj) => (isObj(m["error"]) ? String(m["error"]["code"]) : undefined);

  /** An ASYNC request: 202 ACK (schema-valid), then its callback. Returns the callback's message. */
  async function asyncCall(action: string, message: Obj, opts: Parameters<typeof post>[3] = {}): Promise<Obj> {
    const r = await post(action, target.issuer, message, opts);
    expect(r.status === 202, `${action}: HTTP ${r.status}, expected 202: ${r.raw.slice(0, 200)}`);
    noIssues(schemas.response(action, "202", r.body), `${action}'s ACK`);
    const cb = await awaitInbound(spec.action(action).callback!, replyTo(r.messageId));
    return obj(cb["message"]);
  }

  // ── the journey ──────────────────────────────────────────────────────────────────────────

  let scheme: Obj = {};
  let quote: Obj = {};
  let quoteTerms: Obj = {};
  let applicationId = "";
  let version = 0;
  let depositId = "";
  const transactionId = randomUUID();

  const termsOf = (src: { principal: Json; rate: Json; valueDate: string; payout: Json }, compounding: Obj): Terms => ({
    principal: paiseOf(String(obj(src.principal)["amount"])),
    rate: rateOf(String(obj(src.rate)["value"])),
    valueDate: day(src.valueDate),
    frequency: String(compounding["frequency"]),
    dayCount: String(compounding["dayCountConvention"]),
    rounding: String(compounding["roundingRule"]) as Terms["rounding"],
    payout: String(src.payout),
  });

  await check("discovery_scheme_read → the scheme, schema-valid, with its compounding basis", async () => {
    const schemeId = String(quoteExample["message"] && obj(quoteExample["message"])["schemeId"]);
    const body = await get("discovery_scheme_read", target.index, { schemeId });
    scheme = obj(obj(body["message"])["scheme"]);
    const c = obj(scheme["compounding"]);
    expect(c["frequency"] && c["dayCountConvention"] && c["roundingRule"], "the scheme states no compounding basis");
    return `${schemeId}: ${String(c["frequency"])}, ${String(c["dayCountConvention"])}, ${String(c["roundingRule"])}`;
  });

  await check("quote_request → a quote whose digest, signature, maturity amount and effective yield all recompute", async () => {
    const message = obj(structuredClone(quoteExample["message"]!));
    quoteTerms = obj(message["depositTerms"]);
    const r = await post("quote_request", target.issuer, message, { transactionId });
    expect(r.status === 200, `HTTP ${r.status}: ${r.raw.slice(0, 200)}`);
    noIssues(schemas.response("quote_request", "200", r.body), "the quote");
    expect(obj(r.body["fdEnvelope"])["inReplyTo"] === r.messageId, "fdEnvelope.inReplyTo does not name the request");
    quote = obj(obj(r.body["message"])["quote"]);
    const digest = obj(quote["termsDigest"]);
    expect(termsDigestOf(quote, members) === digest["value"], "termsDigest does not recompute (TermsDigest steps 1–4)");
    const [signer, keyId] = String(quote["signatureKeyId"]).split("|");
    const key = await lookupKey(target.registry, signer!, keyId!, target.insecure);
    expect(key, `the Registry does not know the quote's signer ${String(quote["signatureKeyId"])}`);
    expect(verifyRaw(Buffer.from(String(digest["value"]), "base64"), String(quote["signature"]), key!), "the quote's signature does not verify over the digest bytes");
    // The quote states the maturity date and tenure, not the value date: recover it and check it is consistent.
    const tenure = obj(quote["tenure"]);
    const end = day(String(quote["projectedMaturityDate"]));
    const valueDate = tenure["unit"] === "DAY" ? end - Number(tenure["duration"]) : plusMonths(end, -(tenure["unit"] === "YEAR" ? 12 : 1) * Number(tenure["duration"]));
    expect(maturity(valueDate, { duration: Number(tenure["duration"]), unit: String(tenure["unit"]) }) === end, "no value date gives this maturity date");
    const t = termsOf({ principal: quote["requestedAmount"]!, rate: quote["interestRate"]!, valueDate: iso(valueDate), payout: quote["payoutFrequency"]! }, obj(scheme["compounding"]));
    const projected = interest(t, end);
    const quotedAmount = String(obj(quote["projectedMaturityAmount"])["amount"]);
    const expectedAmount = rupees(t.payout === "CUMULATIVE" ? projected.balance : t.principal);
    expect(quotedAmount === expectedAmount, `projectedMaturityAmount ${quotedAmount}; the normative computation gives ${expectedAmount}`);
    const y = effectiveYield(t.rate, t.frequency, t.payout);
    expect(obj(quote["effectiveYield"])["value"] === y, `effectiveYield ${String(obj(quote["effectiveYield"])["value"])}; step 4 gives ${y}`);
    return `${String(quote["quoteId"])}: ${String(obj(quote["interestRate"])["value"])}% from ${iso(valueDate)}, ${expectedAmount} on ${iso(end)}, yield ${y}%`;
  });

  const correlation = (v = version): Obj => ({ applicationId, quoteId: String(quote["quoteId"]), applicationVersion: v });
  const readApp = async () => obj(obj((await get("application_read", target.issuer, { applicationId }))["message"])["application"]);

  await check("application_create on that quote → on_application_create, signed and schema-valid: QUOTED, version 1", async () => {
    expect(quote["quoteId"], "needs the quote");
    applicationId = `APP-HARNESS-${Date.now()}`;
    const message = spec.example("application_create", "request", "residentIndividual")["message"] as Obj;
    const app = obj(message["application"]);
    Object.assign(app, { applicationId, quoteId: quote["quoteId"]!, issuerSubscriberId: target.issuer.subscriberId, investorAppSubscriberId: subscriberId, depositTerms: structuredClone(quoteTerms), createdAt: ist(), expiresAt: quote["validTill"]! });
    const cb = await asyncCall("application_create", message, { correlation: { applicationId, quoteId: quote["quoteId"]! }, transactionId });
    const got = obj(cb["application"]);
    expect(errorCode(cb) === undefined, `rejected: ${JSON.stringify(cb["error"])}`);
    expect(got["state"] === "QUOTED" && got["version"] === 1, `${String(got["state"])} v${String(got["version"])}`);
    version = 1;
    return `${applicationId}: QUOTED v1`;
  });

  const confirmMessage = (digest: Json): Obj => ({ quoteId: quote["quoteId"]!, quoteDigest: digest, depositTerms: structuredClone(quoteTerms), confirmedAt: ist() });

  await check(`application_confirm against a stale version → ${codeFor("STALE_APPLICATION_STATE")}, and nothing changes`, async () => {
    const before = await readApp();
    const cb = await asyncCall("application_confirm", confirmMessage(quote["termsDigest"]!), { correlation: correlation(version + 1), params: { applicationId }, transactionId });
    expect(errorCode(cb) === codeFor("STALE_APPLICATION_STATE"), `got ${errorCode(cb) ?? "no error"}`);
    const after = await readApp();
    expect(JSON.stringify(after) === JSON.stringify(before), "the application changed");
    return `still ${String(after["state"])} v${String(after["version"])}`;
  });

  await check(`application_confirm with a digest that is not the quote's → ${codeFor("QUOTE_DIGEST_MISMATCH")}, and nothing changes`, async () => {
    const before = await readApp();
    const wrong = { algorithm: "BLAKE2B-512-JCS", value: Buffer.alloc(64, 1).toString("base64") };
    const cb = await asyncCall("application_confirm", confirmMessage(wrong), { correlation: correlation(), params: { applicationId }, transactionId });
    expect(errorCode(cb) === codeFor("QUOTE_DIGEST_MISMATCH"), `got ${errorCode(cb) ?? "no error"}`);
    expect(JSON.stringify(await readApp()) === JSON.stringify(before), "the application changed");
    return "unchanged";
  });

  await check("application_confirm with the quote's digest → FUNDING_PENDING, the version moves on by one", async () => {
    const cb = await asyncCall("application_confirm", confirmMessage(quote["termsDigest"]!), { correlation: correlation(), params: { applicationId }, transactionId });
    const got = obj(cb["application"]);
    expect(errorCode(cb) === undefined, `rejected: ${JSON.stringify(cb["error"])}`);
    expect(got["state"] === "FUNDING_PENDING" && got["version"] === version + 1, `${String(got["state"])} v${String(got["version"])}`);
    version += 1;
    return `FUNDING_PENDING v${version}`;
  });

  await check(`party_submit, then a different PAN for the same party → ${codeFor("DATA_MISMATCH_WITHIN_APPLICATION", "PROTOCOL")} naming the field`, async () => {
    const message = spec.example("party_submit", "request", "soleHolderSeniorCitizen")["message"] as Obj;
    const first = await asyncCall("party_submit", message, { correlation: correlation(), params: { applicationId }, transactionId });
    expect(errorCode(first) === undefined, `the first submission was rejected: ${JSON.stringify(first["error"])}`);
    version = Number(obj(first["application"])["version"]);
    const changed = structuredClone(message);
    const ids = (obj((changed["parties"] as Json[])[0])["identifiers"] as Obj[]);
    const pan = ids.findIndex((x) => x["type"] === "PAN");
    expect(pan >= 0, "the spec's example party has no PAN");
    ids[pan]!["value"] = "ZZZPZ9999Z";
    const second = await asyncCall("party_submit", changed, { correlation: correlation(), params: { applicationId }, transactionId });
    expect(errorCode(second) === codeFor("DATA_MISMATCH_WITHIN_APPLICATION", "PROTOCOL"), `got ${errorCode(second) ?? "no error"}`);
    const fieldPath = String(obj(second["error"])["fieldPath"] ?? "");
    expect(fieldPath === `/message/parties/0/identifiers/${pan}/value`, `fieldPath ${fieldPath || "(none)"}`);
    expect(Number((await readApp())["version"]) === version, "the version moved");
    return `${fieldPath}, still v${version}`;
  });

  await check("payment_instruct → payment REALISED, then on_deposit_booked: the deposit matures at the quoted amount, and recomputes", async () => {
    const message = spec.example("payment_instruct", "request", "upiFunding")["message"] as Obj;
    Object.assign(obj(message["paymentInstruction"]), { applicationId, amount: structuredClone(quote["requestedAmount"]!), initiatedAt: ist(), paymentInstructionId: `PAY-HARNESS-${Date.now()}` });
    message["quoteDigest"] = structuredClone(quote["termsDigest"]!);
    const cb = await asyncCall("payment_instruct", message, { correlation: correlation(), params: { applicationId }, transactionId });
    expect(errorCode(cb) === undefined, `rejected: ${JSON.stringify(cb["error"])}`);
    const forMe = (b: Obj) => obj(obj(b["fdEnvelope"])["correlation"])["applicationId"] === applicationId;
    const status = obj((await awaitInbound("on_payment_status", forMe))["message"]);
    expect(obj(status["paymentInstruction"])["state"] === "REALISED", `payment ${String(obj(status["paymentInstruction"])["state"])}`);
    const booked = obj((await awaitInbound("on_deposit_booked", forMe))["message"]);
    const deposit = obj(booked["deposit"]);
    depositId = String(deposit["depositId"]);
    const amount = String(obj(deposit["maturityAmount"])["amount"]);
    expect(amount === String(obj(quote["projectedMaturityAmount"])["amount"]), `booked at ${amount}, quoted ${String(obj(quote["projectedMaturityAmount"])["amount"])}`);
    const t = termsOf({ principal: deposit["principal"]!, rate: deposit["rate"]!, valueDate: String(deposit["valueDate"]), payout: deposit["payoutFrequency"]! }, obj(deposit["compounding"]));
    const recomputed = interest(t, day(String(deposit["maturityDate"])));
    expect(rupees(t.payout === "CUMULATIVE" ? recomputed.balance : t.principal) === amount, `the deposit's own terms give ${rupees(recomputed.balance)}`);
    expect(obj(booked["application"])["state"] === "BOOKED", `application ${String(obj(booked["application"])["state"])}`);
    return `${depositId}: ${amount} on ${String(deposit["maturityDate"])}`;
  });

  await check("deposit_accrual_read on the booked deposit → the accrued interest recomputes", async () => {
    expect(depositId, "needs the booked deposit");
    const d = obj(obj((await get("deposit_read", target.issuer, { depositId }))["message"])["deposit"]);
    const t = termsOf({ principal: d["principal"]!, rate: d["rate"]!, valueDate: String(d["valueDate"]), payout: d["payoutFrequency"]! }, obj(d["compounding"]));
    const asOf = iso(plusMonths(t.valueDate, 4)); // past the first period end, inside the second
    const m = obj((await get("deposit_accrual_read", target.issuer, { depositId }, { asOf }))["message"]);
    const expected = rupees(interest(t, day(asOf)).total);
    expect(obj(m["accruedGross"])["amount"] === expected, `accruedGross ${String(obj(m["accruedGross"])["amount"])}; the normative computation gives ${expected}`);
    return `${expected} as of ${asOf}`;
  });

  // The worked journey's deposit: its previews must come back as the spec's own examples state them.
  const previewExamples = (name: string) => spec.example("servicing_request_preview", { status: "200" }, name);
  const preview = async (exampleName: string, message?: Obj) => {
    const req = spec.example("servicing_request_preview", "request", exampleName);
    const worked = String(obj(obj(req["fdEnvelope"])["correlation"])["depositId"]);
    const r = await post("servicing_request_preview", target.issuer, message ?? obj(req["message"]), { correlation: { depositId: worked }, params: { depositId: worked } });
    expect(r.status === 200, `HTTP ${r.status}: ${r.raw.slice(0, 200)}`);
    noIssues(schemas.response("servicing_request_preview", "200", r.body), "the preview");
    return { worked, body: r.body };
  };
  const figuresOf = (p: Obj) => ["principal", "interestPayable", "excessInterestRecovered", "penaltyApplied", "charges", "tdsDeducted", "netPayable"].map((k) => `${k} ${String(obj(p[k])["amount"])}`).join(", ") + (isObj(p["remainder"]) ? `, remainder ${String(obj(p["remainder"]["maturityAmount"])["amount"])}` : "");
  /** ClosurePreview: netPayable = principal + interestPayable − excessInterestRecovered − penalty (FLAT_FEE) − charges − tdsDeducted. */
  const netAddsUp = (p: Obj) => {
    const a = (k: string) => paiseOf(String(obj(p[k])["amount"]));
    const net = a("principal") + a("interestPayable") - a("excessInterestRecovered") - (p["penaltyBasis"] === "FLAT_FEE" ? a("penaltyApplied") : 0n) - a("charges") - a("tdsDeducted");
    expect(net === a("netPayable"), `netPayable ${rupees(a("netPayable"))} is not the sum of its parts (${rupees(net)})`);
  };

  for (const [exampleName, answerName] of [
    ["prematureFullWithdrawal", "prematureFullWithdrawal"],
    ["partialWithdrawal", "partialWithdrawal"],
  ] as const) {
    await check(`servicing_request_preview "${exampleName}" → the spec's example figures, which add up`, async () => {
      const { worked, body } = await preview(exampleName);
      const got = obj(obj(body["message"])["closurePreview"]);
      const want = obj(obj(previewExamples(answerName)["message"])["closurePreview"]);
      netAddsUp(got);
      expect(figuresOf(got) === figuresOf(want), `got ${figuresOf(got)}; the spec's example has ${figuresOf(want)}`);
      return `${worked} on ${String(got["asOfDate"])}: net ${String(obj(got["netPayable"])["amount"])}`;
    });
  }

  await check(`a partial withdrawal below the minimum → NACK ${codeFor("WITHDRAWAL_BELOW_MINIMUM")} naming the amount`, async () => {
    const req = spec.example("servicing_request_preview", "request", "partialWithdrawal");
    const message = obj(structuredClone(req["message"]!));
    message["amount"] = { amount: "1.00", currency: "INR", minorUnits: 2 };
    const worked = String(obj(obj(req["fdEnvelope"])["correlation"])["depositId"]);
    const r = await post("servicing_request_preview", target.issuer, message, { correlation: { depositId: worked }, params: { depositId: worked } });
    expect(r.status === 200, `HTTP ${r.status}; a NACK is HTTP 200`);
    noIssues(schemas.check("/components/schemas/Ack", r.body), "the NACK");
    const err = obj(r.body["error"]);
    expect(err["code"] === codeFor("WITHDRAWAL_BELOW_MINIMUM"), `got ${String(err["code"] ?? JSON.stringify(r.body).slice(0, 200))}`);
    expect(err["fieldPath"] === "/message/amount", `fieldPath ${String(err["fieldPath"])}`);
    return `${String(err["code"])} at ${String(err["fieldPath"])}`;
  });

  await check("a body changed after signing → NACK, schema-valid, and no effect", async () => {
    const message = obj(structuredClone(quoteExample["message"]!));
    const r = await post("quote_request", target.issuer, message, { tamper: (raw) => raw.replace(`"500000.00"`, `"500001.00"`) });
    expect(r.status === 200 || r.status === 401, `HTTP ${r.status}`);
    noIssues(schemas.check("/components/schemas/Ack", r.body), "the NACK");
    expect(obj(obj(r.body["message"])["ack"])["status"] === "NACK" && isObj(r.body["error"]), "not a NACK with an error");
    return `NACK ${String(obj(r.body["error"])["code"])}`;
  });

  await check("every callback and webhook the harness received was signed by the issuer and schema-valid", async () => {
    const all = inbox.received;
    expect(all.length > 0, "nothing was received");
    for (const m of all) await verifyInbound(m, m.path.slice(m.path.lastIndexOf("/") + 1));
    return `${all.length} verified`;
  });

  await inbox.close();
  return results;
}
