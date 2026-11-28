import { readFileSync } from "node:fs";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { Evidence, FD_BASE_PATH, FdEdge, HttpRegistry, request } from "@ondc-fd/fd-edge";
import type { Exchange, Identity, JsonObject } from "@ondc-fd/fd-edge";
import { ErrorCodes, loadErrorCatalogue } from "@ondc-fd/fd-errors";
import { FdValidator, loadSchemaBundle } from "@ondc-fd/fd-schemas";
import { Simulator } from "@ondc-fd/fd-simulator";
import { loadTemplates } from "@ondc-fd/fd-templates";
import { authorizationHeader, generateKeyPair, istTimestamp } from "@ondc-fd/fd-wire";
import type { Playground } from "./playground.ts";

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
 * keys, registered with the playground — and the checks it runs against the workbench over
 * real sockets. It is built from the same packages as the workbench, so it demonstrates the
 * playground; it is not the independent harness, which a later phase brings.
 */
export async function runDemo(pg: Playground, stateDir: string): Promise<CheckResult[]> {
  const specSha = pg.routes.spec.sha256;
  const validator = new FdValidator(loadSchemaBundle(undefined, specSha));
  const codes = new ErrorCodes(loadErrorCatalogue(undefined, specSha));
  const templates = loadTemplates(undefined, specSha);
  const sim = new Simulator({ templates, routes: pg.routes, callbackDelayMs: 100 });
  const evidence = new Evidence();
  const tls = { key: readFileSync(join(stateDir, "tls", "key.pem"), "utf8"), cert: readFileSync(join(stateDir, "tls", "cert.pem"), "utf8") };

  let edge: FdEdge | undefined;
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
  edge = new FdEdge({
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
  let applicationId = "";

  await check("discovery_schemes_query → workbench index: SYNC answer, schema-valid", async () => {
    const e = await edge!.send("INVESTOR_APP", { action: "discovery_schemes_query", toUri: wbIndex.uri, toSubscriberId: wbIndex.subscriberId, body: sim.compose("discovery_schemes_query") });
    clean(e, 200);
    return `${e.durationMs} ms`;
  });

  await check("quote_request → workbench issuer: SYNC answer echoing message_id", async () => {
    quote = await edge!.send("INVESTOR_APP", { action: "quote_request", toUri: wbIssuer.uri, toSubscriberId: wbIssuer.subscriberId, body: sim.compose("quote_request") });
    clean(quote, 200);
    return `quote ${String(((JSON.parse(quote.responseBody) as JsonObject)["message"] as JsonObject)["quote"] ? "received" : "missing")}`;
  });

  await check("application_create → 202 ACK, then a signed on_application_create callback that replies to it", async () => {
    const body = sim.compose("application_create", { applicationId: `APP-DEMO-${Date.now()}` });
    applicationId = String(((body["message"] as JsonObject)["application"] as JsonObject)["applicationId"]);
    const e = await edge!.send("INVESTOR_APP", { action: "application_create", toUri: wbIssuer.uri, toSubscriberId: wbIssuer.subscriberId, body });
    clean(e, 202);
    const cb = await awaitCallback("on_application_create", e.messageId!);
    expect(cb.length === 1, `expected one callback, got ${cb.length}`);
    clean(cb[0]!, 200);
    const cbBody = JSON.parse(cb[0]!.requestBody) as JsonObject;
    const app = (cbBody["message"] as JsonObject)["application"] as JsonObject;
    expect(app["applicationId"] === applicationId, `callback is for ${String(app["applicationId"])}, not ${applicationId}`);
    expect(((cbBody["fdEnvelope"] as JsonObject)["inReplyTo"]) === e.messageId, "inReplyTo does not name the request");
    return `${applicationId}, version ${String(app["version"])}`;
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

  await check("five concurrent copies of one application_create → one effect: identical answers, one callback", async () => {
    const body = sim.compose("application_create", { applicationId: `APP-DEMO-DUP-${Date.now()}` });
    const first = await edge!.send("INVESTOR_APP", { action: "application_create", toUri: wbIssuer.uri, toSubscriberId: wbIssuer.subscriberId, body });
    // Re-send the identical signed bytes four more times, all at once.
    const copies = await Promise.all([1, 2, 3, 4].map(() => raw(first.url, first.requestBody, investor, first.authorization)));
    expect(copies.every((c) => c.status === first.status && c.body === first.responseBody), "the copies were not answered identically");
    await sleep(600);
    const cbs = await awaitCallback("on_application_create", first.messageId!);
    expect(cbs.length === 1, `expected exactly one callback, got ${cbs.length}`);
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
