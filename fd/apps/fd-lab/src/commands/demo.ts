import { readFileSync } from "node:fs";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { Evidence, FD_BASE_PATH, FdTransport, HttpRegistry, request } from "@ondc-fd/fd-transport";
import type { Exchange, Identity, JsonObject } from "@ondc-fd/fd-transport";
import { ErrorCodes, loadErrorCatalogue } from "@ondc-fd/fd-errors";
import { FdValidator, loadSchemaBundle } from "@ondc-fd/fd-schemas";
import { Simulator } from "@ondc-fd/fd-issuer-model";
import { loadTemplates } from "@ondc-fd/fd-templates";
import { termsDigest } from "@ondc-fd/fd-calculations";
import { authorizationHeader, generateKeyPair, istTimestamp, verifyBytes } from "@ondc-fd/fd-signing";
import type { Workbench } from "@ondc-fd/workbench";

export interface CheckResult {
  name: string;
  ok: boolean;
  detail: string;
}

const isObj = (v: unknown): v is JsonObject => v !== null && typeof v === "object" && !Array.isArray(v);
const errorsIn = (e: Exchange) => e.findings.filter((f) => f.severity === "error");
const nackCode = (text: string): string | undefined => {
  try {
    const b = JSON.parse(text) as JsonObject;
    return isObj(b["error"]) ? String((b["error"] as JsonObject)["code"]) : undefined;
  } catch {
    return undefined;
  }
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * A demo participant — an investor app and an issuer behind one HTTPS origin, with their own
 * keys, registered with the workbench — and the checks it runs against the workbench over
 * real sockets. It is built from the same packages as the workbench, so it demonstrates the
 * workbench; it is not the independent harness, which a later phase brings.
 */
export async function runDemo(pg: Workbench, stateDir: string): Promise<CheckResult[]> {
  const specSha = pg.routes.spec.sha256;
  const validator = new FdValidator(loadSchemaBundle(undefined, specSha));
  const codes = new ErrorCodes(loadErrorCatalogue(undefined, specSha));
  const templates = loadTemplates(undefined, specSha);
  const sim = new Simulator({ templates, routes: pg.routes, callbackDelayMs: 100 });
  const evidence = new Evidence();
  const tls = { key: readFileSync(join(stateDir, "tls", "key.pem"), "utf8"), cert: readFileSync(join(stateDir, "tls", "cert.pem"), "utf8") };

  let edge: FdTransport | undefined;
  const server = createServer(tls, (req, res) => {
    const path = new URL(req.url ?? "/", "https://localhost").pathname;
    if (!path.startsWith(`${FD_BASE_PATH}/`)) {
      res.writeHead(404).end();
      return;
    }
    void edge!.handle(req, res, path.slice(FD_BASE_PATH.length), `https://localhost${req.url ?? ""}`);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const origin = `https://localhost:${(server.address() as AddressInfo).port}`;

  const investorKeys = generateKeyPair();
  const issuerKeys = generateKeyPair();
  const investor: Identity = { role: "INVESTOR_APP", subscriberId: "demo-investor-app.example.in", uniqueKeyId: "demo-1", ...investorKeys, uri: `${origin}${FD_BASE_PATH}/investor-app` };
  const issuer: Identity = { role: "DEPOSIT_ISSUER", subscriberId: "demo-issuer.example.in", uniqueKeyId: "demo-1", ...issuerKeys, uri: `${origin}${FD_BASE_PATH}/issuer` };
  edge = new FdTransport({
    routes: pg.routes,
    validator,
    codes,
    registry: new HttpRegistry(`${pg.origin}/registry/v2.0/lookup`, { insecureTls: true }),
    identities: { INVESTOR_APP: investor, DEPOSIT_ISSUER: issuer },
    handler: sim,
    evidence,
    insecureOutboundTls: true,
  });
  pg.register({ subscriber_id: investor.subscriberId, ukId: investor.uniqueKeyId, signing_public_key: investor.publicKey, subscriber_url: investor.uri, role: "INVESTOR_APP", type: "BAP", domain: "ONDC:FIS14:FD", status: "SUBSCRIBED" });
  pg.register({ subscriber_id: issuer.subscriberId, ukId: issuer.uniqueKeyId, signing_public_key: issuer.publicKey, subscriber_url: issuer.uri, role: "DEPOSIT_ISSUER", type: "BPP", domain: "ONDC:FIS14:FD", status: "SUBSCRIBED" });

  const wbIssuer = pg.identities.DEPOSIT_ISSUER;
  const wbIndex = pg.identities.INDEX;
  const results: CheckResult[] = [];
  const check = async (name: string, fn: () => Promise<string>) => {
    try {
      results.push({ name, ok: true, detail: await fn() });
    } catch (e) {
      results.push({ name, ok: false, detail: (e as Error).message });
    }
  };
  const expect = (cond: boolean, msg: string) => {
    if (!cond) throw new Error(msg);
  };
  const clean = (e: Exchange, status: number) => {
    expect(e.status === status, `HTTP ${e.status}, expected ${status}${e.responseBody ? `: ${e.responseBody.slice(0, 200)}` : ""}`);
    expect(errorsIn(e).length === 0, `findings: ${errorsIn(e).map((f) => `${f.code} ${f.message}`).join("; ")}`);
  };
  /** POSTs `body` exactly as given, signed by `id` (or by a key the Registry does not know). */
  const raw = async (url: string, body: string, signer: { subscriberId: string; uniqueKeyId: string; privateKey: string }, header?: string) =>
    request({ method: "POST", url, body, insecureTls: true, headers: { "content-type": "application/json", authorization: header ?? authorizationHeader({ body, ...signer }) } });
  const awaitCallback = async (action: string, inReplyTo: string, timeoutMs = 5000) => {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      const hits = evidence.since(0).filter((e) => e.direction === "in" && e.action === action && e.requestBody.includes(inReplyTo));
      if (hits.length > 0) return hits;
      await sleep(50);
    }
    return [];
  };

  let quote: Exchange | undefined;
  let quoted: JsonObject | undefined; // the Quote the workbench issuer returned
  let applicationId = "";
  let version = 0;

  const toIssuer = (action: string, body: JsonObject, extra: { params?: Record<string, string>; query?: Record<string, string> } = {}) =>
    edge!.send("INVESTOR_APP", { action, toUri: wbIssuer.uri, toSubscriberId: wbIssuer.subscriberId, body, ...extra });
  const messageOf = (text: string) => (JSON.parse(text) as JsonObject)["message"] as JsonObject;
  /** A fresh computed quote for the template's terms (₹5,00,000, 1 year, cumulative, senior citizen). */
  const requestQuote = async () => {
    const e = await toIssuer("quote_request", sim.compose("quote_request"));
    clean(e, 200);
    return { exchange: e, quote: messageOf(e.responseBody)["quote"] as JsonObject };
  };
  /** Sends a version-guarded request and returns its one callback's message. */
  const guarded = async (action: string, body: JsonObject) => {
    const e = await toIssuer(action, body, { params: { applicationId } });
    clean(e, 202);
    const cb = await awaitCallback(`on_${action}`, e.messageId!);
    expect(cb.length === 1, `expected one on_${action} callback, got ${cb.length}`);
    clean(cb[0]!, 200);
    return messageOf(cb[0]!.requestBody);
  };
  const errorCodeOf = (m: JsonObject) => (isObj(m["error"]) ? String((m["error"] as JsonObject)["code"]) : undefined);
  /** The application as the issuer holds it now. */
  const readApplication = async () => {
    const e = await toIssuer("application_read", {}, { params: { applicationId } });
    clean(e, 200);
    return messageOf(e.responseBody)["application"] as JsonObject;
  };
  /** A body for `action` on the demo application, decided against `v` (default: the current version). */
  const onApplication = (action: string, v = version) => {
    const body = sim.compose(action, { applicationId, quoteId: String(quoted!["quoteId"]) }, v);
    // Some templates carry a placeholder quoteId the substitution cannot recognise.
    const message = body["message"] as JsonObject;
    if ("quoteId" in message) message["quoteId"] = String(quoted!["quoteId"]);
    return body;
  };
  const amount = (m: unknown) => String((m as JsonObject)["amount"]);

  await check("discovery_schemes_query → workbench index: SYNC answer, schema-valid", async () => {
    const e = await edge!.send("INVESTOR_APP", { action: "discovery_schemes_query", toUri: wbIndex.uri, toSubscriberId: wbIndex.subscriberId, body: sim.compose("discovery_schemes_query") });
    clean(e, 200);
    return `${e.durationMs} ms`;
  });

  await check("quote_request → a computed quote whose termsDigest recomputes and whose signature verifies", async () => {
    const r = await requestQuote();
    quote = r.exchange;
    quoted = r.quote;
    const digest = quoted["termsDigest"] as JsonObject;
    expect(termsDigest(quoted).value === digest["value"], "termsDigest does not recompute from the quote's members");
    expect(verifyBytes(Buffer.from(String(digest["value"]), "base64"), String(quoted["signature"]), wbIssuer.publicKey), "the signature does not verify with the issuer's key");
    return `${String(quoted["quoteId"])} at ${String((quoted["interestRate"] as JsonObject)["value"])}%, matures ${String(quoted["projectedMaturityDate"])} at ${amount(quoted["projectedMaturityAmount"])}`;
  });

  await check("application_create with that quote → 202 ACK, then on_application_create: QUOTED, version 1", async () => {
    expect(!!quoted, "needs the quote");
    applicationId = `APP-DEMO-${Date.now()}`;
    const body = sim.compose("application_create", { applicationId, quoteId: String(quoted!["quoteId"]) });
    const e = await toIssuer("application_create", body);
    clean(e, 202);
    const cb = await awaitCallback("on_application_create", e.messageId!);
    expect(cb.length === 1, `expected one callback, got ${cb.length}`);
    clean(cb[0]!, 200);
    const cbBody = JSON.parse(cb[0]!.requestBody) as JsonObject;
    const m = cbBody["message"] as JsonObject;
    const app = m["application"] as JsonObject;
    expect(errorCodeOf(m) === undefined, `rejected: ${JSON.stringify(m["error"])}`);
    expect(app["applicationId"] === applicationId, `callback is for ${String(app["applicationId"])}, not ${applicationId}`);
    expect(((cbBody["fdEnvelope"] as JsonObject)["inReplyTo"]) === e.messageId, "inReplyTo does not name the request");
    expect(app["state"] === "QUOTED" && app["version"] === 1, `${String(app["state"])} v${String(app["version"])}, expected QUOTED v1`);
    version = 1;
    return `${applicationId}, QUOTED v1`;
  });

  await check("application_read (GET, no body) → the application by its path id", async () => {
    const e = await edge!.send("INVESTOR_APP", { action: "application_read", toUri: wbIssuer.uri, toSubscriberId: wbIssuer.subscriberId, body: {}, params: { applicationId } });
    clean(e, 200);
    const app = ((JSON.parse(e.responseBody) as JsonObject)["message"] as JsonObject)["application"] as JsonObject;
    expect(app["applicationId"] === applicationId, `answered ${String(app["applicationId"])}`);
    return applicationId;
  });

  await check("a repeated message_id with the same body gets the original response", async () => {
    expect(!!quote, "needs the quote exchange");
    const res = await raw(quote!.url, quote!.requestBody, investor, quote!.authorization);
    expect(res.body === quote!.responseBody, "the replayed response differs from the original");
    const replay = pg.evidence.since(0).filter((x) => x.replayOf !== undefined && x.messageId === quote!.messageId);
    expect(replay.length >= 1, "the workbench did not record a replay");
    return `replay of exchange #${replay[0]!.replayOf}`;
  });

  const quoteBody = () => JSON.parse(quote!.requestBody) as JsonObject;
  const nackWith = async (code: string, url: string, body: string, signer = investor, header?: string) => {
    const res = await raw(url, body, signer, header);
    expect(res.status === 200, `HTTP ${res.status}, a NACK is HTTP 200`);
    expect(nackCode(res.body) === code, `expected NACK ${code}, got ${nackCode(res.body) ?? res.body.slice(0, 200)}`);
    expect(validator.validateAt("/$defs/Ack", JSON.parse(res.body)).valid, "the NACK breaks the Ack schema");
    return code;
  };

  await check("a body changed after signing → NACK FD-PROTOCOL-9103 SIGNATURE_INVALID", async () =>
    nackWith("FD-PROTOCOL-9103", quote!.url, quote!.requestBody.replace("500000.00", "500001.00"), investor, quote!.authorization),
  );

  await check("the same message_id with a different body → NACK FD-PROTOCOL-9109 MESSAGE_ID_REUSED", async () => {
    const b = quoteBody();
    ((b["message"] as JsonObject)["depositTerms"] as JsonObject)["tenure"] = { duration: 2, unit: "YEAR" };
    (b["context"] as JsonObject)["timestamp"] = istTimestamp();
    return nackWith("FD-PROTOCOL-9109", quote!.url, JSON.stringify(b));
  });

  await check("context.action not the path's action → NACK FD-PROTOCOL-9104 ACTION_PATH_MISMATCH", async () => {
    const b = quoteBody();
    Object.assign(b["context"] as JsonObject, { action: "quote_read", message_id: crypto.randomUUID(), timestamp: istTimestamp() });
    return nackWith("FD-PROTOCOL-9104", quote!.url, JSON.stringify(b));
  });

  await check("a message past timestamp + ttl → NACK FD-PROTOCOL-9105 MESSAGE_EXPIRED", async () => {
    const b = quoteBody();
    Object.assign(b["context"] as JsonObject, { message_id: crypto.randomUUID(), timestamp: istTimestamp(new Date(Date.now() - 3600_000)), ttl: "PT30S" });
    return nackWith("FD-PROTOCOL-9105", quote!.url, JSON.stringify(b));
  });

  await check("a schema violation → NACK FD-PROTOCOL-9102 SCHEMA_VIOLATION with fieldPath", async () => {
    const b = quoteBody();
    (b["context"] as JsonObject)["message_id"] = crypto.randomUUID();
    ((b["message"] as JsonObject)["depositTerms"] as JsonObject)["principal"] = 500000;
    const res = await raw(quote!.url, JSON.stringify(b), investor);
    const err = (JSON.parse(res.body) as JsonObject)["error"] as JsonObject;
    expect(err["code"] === "FD-PROTOCOL-9102", `got ${String(err["code"])}`);
    expect(String(err["fieldPath"]).startsWith("/message/depositTerms/principal"), `fieldPath ${String(err["fieldPath"])}`);
    return String(err["fieldPath"]);
  });

  await check("a signer the Registry does not know → NACK FD-PARTICIPANT-9101", async () => {
    const stranger = { subscriberId: investor.subscriberId, uniqueKeyId: "no-such-key", privateKey: generateKeyPair().privateKey };
    const b = quoteBody();
    (b["context"] as JsonObject)["message_id"] = crypto.randomUUID();
    return nackWith("FD-PARTICIPANT-9101", quote!.url, JSON.stringify(b), investor, authorizationHeader({ body: JSON.stringify(b), ...stranger }));
  });

  await check("application_confirm decided against a stale version → FD-PROTOCOL-0011, version unchanged", async () => {
    const m = await guarded("application_confirm", { ...onApplication("application_confirm", version + 1) });
    expect(errorCodeOf(m) === "FD-PROTOCOL-0011", `expected FD-PROTOCOL-0011, got ${errorCodeOf(m) ?? "no error"}`);
    const app = await readApplication();
    expect(app["version"] === version && app["state"] === "QUOTED", `now ${String(app["state"])} v${String(app["version"])}`);
    return `still QUOTED v${version}`;
  });

  await check("application_confirm with a quoteDigest that is not the quote's → FD-PRODUCT-0011, version unchanged", async () => {
    const body = onApplication("application_confirm");
    (body["message"] as JsonObject)["quoteDigest"] = { algorithm: "BLAKE2B-512-JCS", value: Buffer.alloc(64, 7).toString("base64") };
    const m = await guarded("application_confirm", body);
    expect(errorCodeOf(m) === "FD-PRODUCT-0011", `expected FD-PRODUCT-0011, got ${errorCodeOf(m) ?? "no error"}`);
    const app = await readApplication();
    expect(app["version"] === version, `version moved to ${String(app["version"])}`);
    return `still v${version}`;
  });

  await check("application_confirm with the quote's digest → FUNDING_PENDING, version 2", async () => {
    const body = onApplication("application_confirm");
    (body["message"] as JsonObject)["quoteDigest"] = structuredClone(quoted!["termsDigest"] as JsonObject);
    const m = await guarded("application_confirm", body);
    expect(errorCodeOf(m) === undefined, `rejected: ${JSON.stringify(m["error"])}`);
    const app = m["application"] as JsonObject;
    expect(app["state"] === "FUNDING_PENDING" && app["version"] === 2, `${String(app["state"])} v${String(app["version"])}, expected FUNDING_PENDING v2`);
    version = 2;
    return "FUNDING_PENDING v2";
  });

  await check("party_submit, then again with a different PAN → FD-PROTOCOL-0012 with fieldPath, version unchanged", async () => {
    const first = await guarded("party_submit", onApplication("party_submit"));
    expect(errorCodeOf(first) === undefined, `the first submission was rejected: ${JSON.stringify(first["error"])}`);
    version = (first["application"] as JsonObject)["version"] as number;
    const body = onApplication("party_submit");
    const party = ((body["message"] as JsonObject)["parties"] as JsonObject[])[0]!;
    (party["identifiers"] as JsonObject[])[0]!["value"] = "ZZZPZ9999Z";
    const second = await guarded("party_submit", body);
    expect(errorCodeOf(second) === "FD-PROTOCOL-0012", `expected FD-PROTOCOL-0012, got ${errorCodeOf(second) ?? "no error"}`);
    const fieldPath = String((second["error"] as JsonObject)["fieldPath"]);
    expect(fieldPath === "/message/parties/0/identifiers/0/value", `fieldPath ${fieldPath}`);
    const app = await readApplication();
    expect(app["version"] === version, `version moved from ${version} to ${String(app["version"])}`);
    return `${fieldPath}, still v${version}`;
  });

  await check("payment_instruct → on_payment_instruct, on_payment_status REALISED, on_deposit_booked at the quoted maturity amount", async () => {
    const body = onApplication("payment_instruct");
    const message = body["message"] as JsonObject;
    message["quoteDigest"] = structuredClone(quoted!["termsDigest"] as JsonObject);
    (message["paymentInstruction"] as JsonObject)["applicationId"] = applicationId;
    const m = await guarded("payment_instruct", body);
    expect(errorCodeOf(m) === undefined, `rejected: ${JSON.stringify(m["error"])}`);
    const webhook = async (action: string) => {
      const until = Date.now() + 5000;
      while (Date.now() < until) {
        const hit = evidence.since(0).find((x) => x.direction === "in" && x.action === action && x.requestBody.includes(applicationId));
        if (hit) {
          clean(hit, 200);
          return messageOf(hit.requestBody);
        }
        await sleep(50);
      }
      throw new Error(`no ${action} webhook for ${applicationId}`);
    };
    const status = await webhook("on_payment_status");
    expect((status["paymentInstruction"] as JsonObject)["state"] === "REALISED", `payment ${String((status["paymentInstruction"] as JsonObject)["state"])}`);
    const booked = await webhook("on_deposit_booked");
    const deposit = booked["deposit"] as JsonObject;
    expect(amount(deposit["maturityAmount"]) === amount(quoted!["projectedMaturityAmount"]), `booked at ${amount(deposit["maturityAmount"])}, quoted ${amount(quoted!["projectedMaturityAmount"])}`);
    expect((booked["application"] as JsonObject)["state"] === "BOOKED", `application ${String((booked["application"] as JsonObject)["state"])}`);
    return `${String(deposit["depositId"])} matures at ${amount(deposit["maturityAmount"])}, as quoted`;
  });

  // The worked journey's deposit, pre-loaded in the issuer: the spec's examples must come back.
  const workedDeposit = "FD-EXBANK-0000912233";
  const preview = (message: JsonObject) => {
    const body = sim.compose("servicing_request_preview", { depositId: workedDeposit });
    body["message"] = message;
    return toIssuer("servicing_request_preview", body, { params: { depositId: workedDeposit } });
  };

  await check("deposit_accrual_read on the worked deposit as of 2026-12-18 → 9972.60 (the spec's figure)", async () => {
    const e = await toIssuer("deposit_accrual_read", {}, { params: { depositId: workedDeposit }, query: { asOf: "2026-12-18" } });
    clean(e, 200);
    const gross = amount(messageOf(e.responseBody)["accruedGross"]);
    expect(gross === "9972.60", `accruedGross ${gross}`);
    return gross;
  });

  await check("full-withdrawal preview at 2027-02-15 → net 513441.30, penalty 1041.00 (the spec's figures)", async () => {
    const e = await preview({ requestType: "PREMATURE_FULL_WITHDRAWAL", requestedEffectiveDate: "2027-02-15" });
    clean(e, 200);
    const p = messageOf(e.responseBody)["closurePreview"] as JsonObject;
    const got = `net ${amount(p["netPayable"])}, penalty ${amount(p["penaltyApplied"])}`;
    expect(got === "net 513441.30, penalty 1041.00", got);
    return got;
  });

  await check("partial-withdrawal preview of 100000 at 2027-04-06 → net 103458.83, remainder matures at 432972.84", async () => {
    const e = await preview({ requestType: "PARTIAL_WITHDRAWAL", requestedEffectiveDate: "2027-04-06", amount: { amount: "100000.00", currency: "INR", minorUnits: 2 } });
    clean(e, 200);
    const p = messageOf(e.responseBody)["closurePreview"] as JsonObject;
    const got = `net ${amount(p["netPayable"])}, remainder ${amount((p["remainder"] as JsonObject)["maturityAmount"])}`;
    expect(got === "net 103458.83, remainder 432972.84", got);
    return got;
  });

  await check("partial-withdrawal preview of 5000 → NACK FD-SERVICING-0007 with fieldPath /message/amount", async () => {
    const e = await preview({ requestType: "PARTIAL_WITHDRAWAL", requestedEffectiveDate: "2027-04-06", amount: { amount: "5000.00", currency: "INR", minorUnits: 2 } });
    expect(e.status === 200, `HTTP ${e.status}, a NACK is HTTP 200`);
    const err = (JSON.parse(e.responseBody) as JsonObject)["error"] as JsonObject | undefined;
    expect(err?.["code"] === "FD-SERVICING-0007", `expected NACK FD-SERVICING-0007, got ${e.responseBody.slice(0, 200)}`);
    expect(err!["fieldPath"] === "/message/amount", `fieldPath ${String(err!["fieldPath"])}`);
    return "FD-SERVICING-0007 at /message/amount";
  });

  await check("five concurrent copies of one application_create → one effect: identical answers, one callback", async () => {
    const fresh = await requestQuote();
    const body = sim.compose("application_create", { applicationId: `APP-DEMO-DUP-${Date.now()}`, quoteId: String(fresh.quote["quoteId"]) });
    const first = await edge!.send("INVESTOR_APP", { action: "application_create", toUri: wbIssuer.uri, toSubscriberId: wbIssuer.subscriberId, body });
    // Re-send the identical signed bytes four more times, all at once.
    const copies = await Promise.all([1, 2, 3, 4].map(() => raw(first.url, first.requestBody, investor, first.authorization)));
    expect(copies.every((c) => c.status === first.status && c.body === first.responseBody), "the copies were not answered identically");
    await sleep(600);
    const cbs = await awaitCallback("on_application_create", first.messageId!);
    expect(cbs.length === 1, `expected exactly one callback, got ${cbs.length}`);
    const m = messageOf(cbs[0]!.requestBody);
    expect(errorCodeOf(m) === undefined && (m["application"] as JsonObject)["state"] === "QUOTED", `the application was not accepted: ${JSON.stringify(m["error"] ?? (m["application"] as JsonObject)["state"])}`);
    return "1 callback for 5 deliveries";
  });

  await check("workbench as investor app → your issuer: quote_request answered by the issuer", async () => {
    const e = await pg.edge.send("INVESTOR_APP", { action: "quote_request", toUri: issuer.uri, toSubscriberId: issuer.subscriberId, body: pg.simulator.compose("quote_request") });
    clean(e, 200);
    return `${e.durationMs} ms`;
  });

  await check("workbench as issuer → your investor app: on_deposit_booked webhook receipted", async () => {
    const e = await pg.edge.send("DEPOSIT_ISSUER", { action: "on_deposit_booked", toUri: investor.uri, toSubscriberId: investor.subscriberId, body: pg.simulator.compose("on_deposit_booked") });
    clean(e, 200);
    return `${e.durationMs} ms`;
  });

  edge.close();
  await new Promise<void>((r) => {
    server.closeAllConnections?.();
    server.close(() => r());
  });
  return results;
}
