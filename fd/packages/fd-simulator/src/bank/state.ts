/** What the bank holds (applications, quotes, deposits, consents, servicing, grievances, known PANs), its seeding, snapshot and restore, and the small helpers every module shares. */
import type { InboundMessage, InboundOutcome, JsonObject } from "@ondc-fd/fd-edge";
import type { CivilDate } from "@ondc-fd/fd-engine";
import { parseDate } from "@ondc-fd/fd-engine";
import { istTimestamp } from "@ondc-fd/fd-wire";
import { personalize } from "../personalize.ts";
import { clone, loadRateCard, workedJourneyPan } from "./support.ts";
import type { AppRecord, DepositRecord, Err, IssuerOptions, Script } from "./support.ts";

export class BankState {
  readonly opts: IssuerOptions;

  readonly scheme: JsonObject;

  readonly rateCard: JsonObject;

  readonly quotes = new Map<string, { quote: JsonObject; valueDate: CivilDate; holder: string }>();

  readonly consents = new Map<string, { consent: JsonObject; holder: string }>();

  readonly servicing = new Map<string, { request: JsonObject; holder?: string; depositId: string }>();

  readonly grievances = new Map<string, { grievance: JsonObject; holder: string }>();

  /** The worked journey holder's PAN (QuoteRequest/ReadDepositResponse journey): known to this issuer (P-10). */
  readonly knownPans = new Set<string>();

  /** The worked journey holder's PAN, which this issuer holds a relationship for (P-10). */
  readonly workedPan: string | undefined;

  readonly apps = new Map<string, AppRecord>();

  readonly deposits = new Map<string, DepositRecord>();

  readonly previews = new Map<string, JsonObject>();

  /** transaction_id → its script (P-14). */
  readonly scripts = new Map<string, Script>();

  constructor(opts: IssuerOptions) {
    this.opts = opts;
    const t = opts.templates.templates;
    // The spec's ReadSchemeResponse scheme, offered by this issuer.
    this.scheme = clone<JsonObject>(((t["discovery_scheme_read"]!.response!.body as JsonObject)["message"] as JsonObject)["scheme"]);
    this.scheme["issuerSubscriberId"] = opts.identity.subscriberId;
    this.rateCard = loadRateCard();
    this.rateCard["issuerSubscriberId"] = opts.identity.subscriberId;
    // The worked journey's deposit, as the spec's ReadDepositResponse holds it.
    const seeded = clone<JsonObject>(((t["deposit_read"]!.response!.body as JsonObject)["message"] as JsonObject)["deposit"] as JsonObject);
    const seededDocs = (((t["document_list"]?.response?.body as JsonObject | undefined)?.["message"] as JsonObject | undefined)?.["documents"] as JsonObject[] | undefined) ?? [];
    const seededEvents = (((t["deposit_events_read"]?.response?.body as JsonObject | undefined)?.["message"] as JsonObject | undefined)?.["events"] as JsonObject[] | undefined) ?? [];
    // The spec's document_read and on_lifecycle_event examples are this deposit's interest certificate and
    // an accrual event; it holds them too (shown only once the business clock reaches them, P-6).
    const depositId = String(seeded["depositId"]);
    const exampleDoc = ((t["document_read"]?.response?.body as JsonObject | undefined)?.["message"] as JsonObject | undefined)?.["document"] as JsonObject | undefined;
    if (exampleDoc && `${String(exampleDoc["name"])} ${String(exampleDoc["url"])}`.includes(depositId.replace(/^FD-EXBANK-0+/, "")) && !seededDocs.some((d) => d["documentId"] === exampleDoc["documentId"])) seededDocs.push(exampleDoc);
    const exampleEvent = ((t["on_lifecycle_event"]?.request?.body as JsonObject | undefined)?.["message"] as JsonObject | undefined)?.["event"] as JsonObject | undefined;
    if (exampleEvent && exampleEvent["depositId"] === depositId && !seededEvents.some((e) => e["eventId"] === exampleEvent["eventId"])) seededEvents.push(exampleEvent);
    const workedPan = workedJourneyPan(t);
    if (workedPan) this.knownPans.add(workedPan);
    this.workedPan = workedPan;
    this.deposits.set(String(seeded["depositId"]), { deposit: seeded, category: "SENIOR_CITIZEN", partialWithdrawals: 0, pans: workedPan ? [workedPan] : [], documents: clone(seededDocs), events: clone(seededEvents) });
  }

  now(): Date {
    return this.opts.now ? this.opts.now() : new Date();
  }

  /**
   * Everything the issuer holds, as plain JSON (format 1): written to the workbench's store after a
   * change and read back at start, so a flow, or a deposit read weeks after booking, survives a
   * restart. The worked deposit seeded at construction is part of it.
   */
  snapshot(): JsonObject {
    const entries = <V>(m: Map<string, V>, f: (v: V) => unknown = (v) => v) => [...m].map(([k, v]) => [k, f(v)]);
    return clone({
      format: 1,
      quotes: entries(this.quotes),
      consents: entries(this.consents),
      servicing: entries(this.servicing),
      grievances: entries(this.grievances),
      knownPans: [...this.knownPans],
      apps: entries(this.apps, (r) => ({ ...r, parties: [...r.parties] })),
      deposits: entries(this.deposits),
      previews: entries(this.previews),
      scripts: entries(this.scripts),
    });
  }

  /** Restores what `snapshot()` wrote (replacing what is held). Refuses a format it does not know. */
  restore(snapshot: JsonObject): void {
    if (snapshot["format"] !== 1) throw new Error(`issuer state format ${String(snapshot["format"])} is not one this workbench reads`);
    const fill = <V>(m: Map<string, V>, list: unknown, f: (v: any) => V = (v) => v as V) => {
      m.clear();
      for (const [k, v] of (list as [string, unknown][] | undefined) ?? []) m.set(k, f(clone(v)));
    };
    fill(this.quotes, snapshot["quotes"]);
    fill(this.consents, snapshot["consents"]);
    fill(this.servicing, snapshot["servicing"]);
    fill(this.grievances, snapshot["grievances"]);
    this.knownPans.clear();
    for (const p of (snapshot["knownPans"] as string[] | undefined) ?? []) this.knownPans.add(p);
    fill(this.apps, snapshot["apps"], (r) => ({ ...r, parties: new Map(r.parties as [string, JsonObject][]) }) as AppRecord);
    fill(this.deposits, snapshot["deposits"]);
    fill(this.previews, snapshot["previews"]);
    fill(this.scripts, snapshot["scripts"]);
  }

  /** Today in IST, as a calendar date. */
  today(): CivilDate {
    return parseDate(istTimestamp(this.now()).slice(0, 10));
  }

  error(e: Err): JsonObject {
    const c = this.opts.codes.get(e.code);
    if (!c) throw new Error(`uncatalogued code ${e.code}`);
    return {
      code: c.code,
      class: c.class,
      ...(c.reason ? { reason: c.reason } : {}),
      message: e.message,
      obligedParty: "N-01 INVESTOR_APP",
      retryable: c.retryable,
      ...(c.retryable ? { retryAfter: "PT30S" } : {}),
      ...(e.reference ? { reference: e.reference } : {}),
      ...(e.fieldPath ? { fieldPath: e.fieldPath } : {}),
    };
  }

  /** P-8: refuses a caller that does not hold the object the path names. */
  notHolder(msg: InboundMessage, holder: string | undefined, what: string): InboundOutcome | undefined {
    if (holder === undefined || msg.signer.subscriberId === holder) return undefined;
    return { kind: "nack", code: "FD-PARTICIPANT-9102", message: `${what} is not held through ${msg.signer.subscriberId}` };
  }

  /** FD-PROTOCOL-9111: the issuer does not hold the object named. */
  unknown(what: string, id: string, fieldPath?: string): InboundOutcome {
    return { kind: "nack", code: "FD-PROTOCOL-9111", message: `this issuer holds no ${what} ${id || "(none named)"}`, ...(fieldPath ? { fieldPath } : {}) };
  }

  /** A SYNC answer from the action's template, with `message` replaced. */
  answer(action: string, message: JsonObject, correlation: JsonObject): InboundOutcome {
    const body = personalize(this.opts.templates.templates[action]!.response!.body, { ids: {}, advanceVersion: false });
    body["message"] = message;
    (body["fdEnvelope"] as JsonObject)["correlation"] = correlation;
    return { kind: "sync", body };
  }

  /** The callback answering `msg`, from its template, with `message` replaced. */
  reply(msg: InboundMessage, message: JsonObject, correlation: JsonObject): InboundOutcome {
    const ctx = msg.body!["context"] as JsonObject;
    const cbAction = msg.route.callback!;
    const body = personalize(this.opts.templates.templates[cbAction]!.request!.body, { ids: {}, advanceVersion: false });
    body["message"] = message;
    (body["fdEnvelope"] as JsonObject)["correlation"] = correlation;
    return {
      kind: "async",
      followUps: [
        {
          action: cbAction,
          toUri: String(ctx["bap_uri"]),
          toSubscriberId: String(ctx["bap_id"]),
          body,
          inReplyTo: { messageId: String(ctx["message_id"]), transactionId: String(ctx["transaction_id"]), context: ctx },
          delayMs: this.opts.callbackDelayMs ?? 300,
        },
      ],
    };
  }

  /**
   * The spec's consent gate (x-fd-precondition): a GRANTED consent naming this issuer, of one of
   * `purposes`, within its validity, registered by the caller. Undefined when it holds.
   */
  consentRefusal(msg: InboundMessage, consentId: string, purposes: string[]): Err | undefined {
    const rec = this.consents.get(consentId);
    const fail = (why: string): Err => ({ code: "FD-CONSENT-9001", message: `consent ${consentId || "(none)"} ${why}`, fieldPath: "/message/consentId" });
    if (!rec) return fail("is not registered with this issuer");
    if (rec.holder !== msg.signer.subscriberId) return fail(`was not registered by ${msg.signer.subscriberId}`);
    const c = rec.consent;
    if (c["state"] !== "GRANTED") return fail(`is ${String(c["state"])}`);
    if (!purposes.includes(String(c["purpose"]))) return fail(`is for ${String(c["purpose"])}; this needs ${purposes.join(" or ")}`);
    const now = this.now().getTime();
    if (now < Date.parse(String(c["validFrom"])) || now > Date.parse(String(c["validUntil"]))) return fail(`is outside its validity (${String(c["validFrom"])} – ${String(c["validUntil"])})`);
    return undefined;
  }
}
