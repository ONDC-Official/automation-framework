/**
 * The independent harness: its own computations against the spec's own truths, the rule that
 * it shares no code with the workbench, and its journey against a fresh workbench, started as
 * a separate process and reached only over HTTPS.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { workbenchTarget } from "../src/cli.ts";
import { canonical, day, dayFraction, digestMembers, effectiveYield, interest, iso, maturity, paiseOf, plusMonths, rateOf, rupees, termsDigestOf, toPaise } from "../src/figures.ts";
import { runJourney } from "../src/journey.ts";
import { Schemas } from "../src/schema.ts";
import { authorization, newKeys, signingString, verifyAuthorization } from "../src/sign.ts";
import { Spec } from "../src/spec.ts";
import type { Obj } from "../src/spec.ts";

const spec = new Spec();
const HERE = new URL("..", import.meta.url);

describe("the harness shares no code with the workbench", () => {
  const files = (dir: string): string[] => readdirSync(new URL(dir, HERE), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(`${dir}/${e.name}`) : e.name.endsWith(".ts") ? [`${dir}/${e.name}`] : []));
  const allowed = /^(node:[a-z_/]+|ajv\/dist\/2020\.js|ajv-formats|yaml|\.\.?\/[\w./-]+\.ts)$/;

  for (const f of [...files("src"), ...files("test")]) {
    it(`${f} imports only Node, ajv, yaml and the harness itself`, () => {
      const text = readFileSync(new URL(f, HERE), "utf8");
      const imports = [...text.matchAll(/(?:^|\n)\s*import\s[^;]*?from\s+"([^"]+)"|import\(\s*"([^"]+)"\s*\)/g)].map((m) => m[1] ?? m[2]!);
      const bad = imports.filter((i) => !allowed.test(i) || (i.startsWith(".") && /\/(packages|tools|fd-workbench|fd-test-participant)\//.test(i)));
      assert.deepEqual(bad, []);
      assert.doesNotMatch(text, /generated\//, "reads a workbench-generated file");
    });
  }

  it("declares no workbench package as a dependency", () => {
    const pkg = JSON.parse(readFileSync(new URL("package.json", HERE), "utf8")) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
    assert.deepEqual(deps.filter((d) => d.startsWith("@ondc-fd/")), []);
  });
});

describe("the harness reads the pinned spec itself", () => {
  it("refuses a spec that does not match its pin", () => {
    const dir = mkdtempSync(join(tmpdir(), "fd-harness-pin-"));
    try {
      const copy = join(dir, "spec.yaml");
      const pin = join(dir, "spec.yaml.sha256");
      writeFileSync(copy, readFileSync(new URL("../../../spec/ondc-fd-protocol.yaml", import.meta.url), "utf8") + "\n# changed\n");
      writeFileSync(pin, `${spec.sha256}  spec.yaml\n`);
      assert.throws(() => new Spec(copy, pin), /does not match its pin/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("finds all 60 actions, each ASYNC operation with its callback", () => {
    assert.equal(spec.actions.size, 60);
    for (const a of spec.actions.values()) if (a.kind === "operation" && a.mode === "ASYNC_ACK_CALLBACK") assert.ok(a.callback, `${a.action} has no callback`);
    assert.equal(spec.action("application_create").callback, "on_application_create");
    assert.equal(spec.action("application_confirm").path, "/applications/{applicationId}/confirm");
  });

  it("validates the spec's worked examples against the spec's schemas", () => {
    const schemas = new Schemas(spec);
    assert.deepEqual(schemas.request("quote_request", spec.example("quote_request", "request", "oneYearCumulative")), []);
    assert.deepEqual(schemas.request("payment_instruct", spec.example("payment_instruct", "request", "upiFunding")), []);
    for (const name of ["prematureFullWithdrawal", "partialWithdrawal", "rejectedWithdrawalBelowMinimum"]) {
      assert.deepEqual(schemas.response("servicing_request_preview", "200", spec.example("servicing_request_preview", { status: "200" }, name)), [], name);
    }
    const broken = spec.example("quote_request", "request", "oneYearCumulative");
    (((broken["message"] as Obj)["depositTerms"] as Obj)["principal"] as Obj)["amount"] = 500000;
    assert.notDeepEqual(schemas.request("quote_request", broken), []);
  });
});

describe("the harness's own computations", () => {
  it("reproduces the Compounding worked example: 9972.60, 10059.73, 10486.13, 10697.58 → 541216.04, 8.24 %", () => {
    const t = { principal: paiseOf("500000.00"), rate: rateOf("8.00"), valueDate: day("2026-09-18"), frequency: "QUARTERLY", dayCount: "ACT_365", rounding: "HALF_UP_TO_PAISA" as const, payout: "CUMULATIVE" };
    const end = maturity(t.valueDate, { duration: 1, unit: "YEAR" });
    const r = interest(t, end);
    assert.equal(iso(end), "2027-09-18");
    assert.deepEqual(r.periods.map((p) => [p.end - p.start, rupees(p.interest)]), [[91, "9972.60"], [90, "10059.73"], [92, "10486.13"], [92, "10697.58"]]);
    assert.equal(rupees(r.balance), "541216.04");
    assert.equal(effectiveYield(t.rate, "QUARTERLY", "CUMULATIVE"), "8.24");
  });

  it("rolls month ends back, counted from the value date (31 January, 30 April, 31 July)", () => {
    assert.equal(iso(plusMonths(day("2027-01-31"), 1)), "2027-02-28");
    assert.equal(iso(plusMonths(day("2027-01-31"), 3)), "2027-04-30");
    assert.equal(iso(plusMonths(day("2027-01-31"), 6)), "2027-07-31");
    assert.equal(iso(plusMonths(day("2027-11-29"), -12)), "2026-11-29");
  });

  it("counts days by each convention", () => {
    // Compared as values: the harness keeps fractions reduced.
    const equal = (got: { n: bigint; d: bigint }, n: bigint, d: bigint) => assert.equal(got.n * d, n * got.d, `${got.n}/${got.d} ≠ ${n}/${d}`);
    const f = (a: string, b: string, c: string) => dayFraction(day(a), day(b), c);
    equal(f("2027-12-01", "2028-01-31", "ACT_ACT"), 31n * 366n + 30n * 365n, 365n * 366n);
    equal(f("2027-01-31", "2027-03-31", "THIRTY_360"), 60n, 360n);
    equal(f("2027-01-30", "2027-01-31", "THIRTY_360"), 0n, 1n);
  });

  it("rounds a fraction of paise by each rule", () => {
    assert.equal(toPaise({ n: 5n, d: 2n }, "HALF_UP_TO_PAISA"), 3n);
    assert.equal(toPaise({ n: 5n, d: 2n }, "HALF_EVEN_TO_PAISA"), 2n);
    assert.equal(toPaise({ n: 7n, d: 2n }, "HALF_EVEN_TO_PAISA"), 4n);
    assert.equal(toPaise({ n: -5n, d: 2n }, "HALF_UP_TO_PAISA"), -3n);
    assert.equal(toPaise({ n: 29n, d: 10n }, "TRUNCATE_TO_PAISA"), 2n);
  });

  it("reads the 20 digest members from TermsDigest's text and reproduces the spec's example quote digest", () => {
    const members = digestMembers(spec);
    assert.equal(members.length, 20);
    assert.ok(members.includes("partialWithdrawalTerms") && members.includes("previousQuoteId"));
    const answers = (spec.at(`${spec.resolvePointer(`${spec.action("quote_request").pointer}/responses/200`)}/content/application~1json`) as Obj)["examples"] as Obj;
    const quote = ((spec.example("quote_request", { status: "200" }, Object.keys(answers)[0]!)["message"] as Obj)["quote"]) as Obj;
    assert.equal(termsDigestOf(quote, members), (quote["termsDigest"] as Obj)["value"]);
  });

  it("canonicalises JSON by RFC 8785", () => {
    assert.equal(canonical({ b: [3, 1], a: { d: null, c: "x" } }), '{"a":{"c":"x","d":null},"b":[3,1]}');
    assert.equal(canonical({ "דּ": 1, "😀": 2 }), '{"😀":2,"דּ":1}');
  });

  it("signs byte for byte as ONDC's official SDK does", () => {
    const parsed = JSON.parse(readFileSync(new URL("../../../packages/fd-signing/test/vectors/ondc-sdk-2.1.1.json", import.meta.url), "utf8")) as { vectors: Record<string, string>[] };
    // The file stores no private key; libsodium's secret key is the seed followed by the public key.
    const vectors: Record<string, string>[] = parsed.vectors.map((v) => ({ ...v, privateKey: Buffer.concat([Buffer.from(v["seedHex"]!, "hex"), Buffer.from(v["publicKey"]!, "base64")]).toString("base64") }));
    assert.ok(vectors.length > 0);
    for (const v of vectors) {
      assert.equal(signingString(v["created"]!, v["expires"]!, v["body"]!), v["signingString"]);
      assert.equal(authorization({ body: v["body"]!, subscriberId: v["subscriberId"]!, uniqueKeyId: v["uniqueKeyId"]!, privateKey: v["privateKey"]!, created: Number(v["created"]), ttlSeconds: Number(v["expires"]) - Number(v["created"]) }), v["authorization"]);
      assert.ok(verifyAuthorization(v["authorization"]!, v["body"]!, v["publicKey"]!, Number(v["created"])));
    }
  });

  it("rejects a changed body, a wrong key and an expired signature", () => {
    const k = newKeys();
    const h = authorization({ body: "{}", subscriberId: "s", uniqueKeyId: "k", privateKey: k.privateKey, created: 1_000, ttlSeconds: 60 });
    assert.ok(verifyAuthorization(h, "{}", k.publicKey, 1_010));
    assert.ok(!verifyAuthorization(h, "{ }", k.publicKey, 1_010));
    assert.ok(!verifyAuthorization(h, "{}", newKeys().publicKey, 1_010));
    assert.ok(!verifyAuthorization(h, "{}", k.publicKey, 2_000));
  });
});

describe("the harness against a fresh workbench, over HTTPS only", () => {
  let child: ChildProcess;
  let origin = "";
  const state = mkdtempSync(join(tmpdir(), "fd-harness-pg-"));

  before(async () => {
    child = spawn(process.execPath, [new URL("../../fd-workbench/src/cli.ts", import.meta.url).pathname, "start", "--port", "0", "--state", state], { stdio: ["ignore", "pipe", "pipe"] });
    origin = await new Promise<string>((resolve, reject) => {
      let out = "";
      const timer = setTimeout(() => reject(new Error(`the workbench did not start: ${out}`)), 30_000);
      child.stdout!.on("data", (c: Buffer) => {
        out += c.toString();
        const m = /origin\s+(https:\/\/localhost:\d+)\//.exec(out);
        if (m) {
          clearTimeout(timer);
          resolve(m[1]!);
        }
      });
      child.on("exit", (code) => reject(new Error(`the workbench exited (${code}): ${out}`)));
    });
  });
  after(() => {
    child?.kill();
    rmSync(state, { recursive: true, force: true });
  });

  it("passes every check of the investor-app journey", async () => {
    // The test made the workbench's state directory, so it may read the token the workbench wrote there.
    const token = readFileSync(join(state, "control-token"), "utf8").trim();
    const results = await runJourney(await workbenchTarget(origin, true, token), spec);
    const failed = results.filter((r) => !r.ok);
    assert.deepEqual(failed, [], failed.map((f) => `${f.name}: ${f.detail}`).join("\n"));
    assert.equal(results.length, 14);
  });
});
