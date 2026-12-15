/**
 * The mock playground is CommonJS (its tests run under ts-jest), so the package must load with
 * `require()`. This builds dist/ when it is missing or older than src/, then loads the CommonJS
 * entry in a fresh Node process, by package name (`exports` → `require`) and by path.
 *
 * Node ≥ 20.19 can `require()` an ES module, which would hide an ESM-only dependency that Jest's
 * own module loader cannot load. The child therefore runs with `--no-experimental-require-module`,
 * so any ES module on the require path fails here.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import * as esm from "../src/index.js";
import { SPEC_PATH } from "./helpers.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const cjsEntry = join(root, "dist/cjs/index.js");

function newestMtime(dir: string): number {
  let newest = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    newest = Math.max(newest, entry.isDirectory() ? newestMtime(path) : statSync(path).mtimeMs);
  }
  return newest;
}

function runCjs(script: string): string {
  return execFileSync(process.execPath, ["--no-experimental-require-module", "-e", script], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, FD_SPEC_PATH: SPEC_PATH },
  });
}

beforeAll(() => {
  const stale = !existsSync(cjsEntry) || statSync(cjsEntry).mtimeMs < newestMtime(join(root, "src"));
  if (stale) execFileSync("npm", ["run", "build"], { cwd: root, stdio: "pipe" });
}, 120_000);

describe("the CommonJS build", () => {
  it("is marked commonjs and is what `require` resolves to", () => {
    const out = runCjs(`
      const pkg = require("@ondc/fd-contract/package.json");
      console.log(JSON.stringify({
        resolved: require.resolve("@ondc/fd-contract"),
        type: require("./dist/cjs/package.json").type,
        main: pkg.main,
        requireEntry: pkg.exports["."].require.default,
      }));
    `);
    const facts = JSON.parse(out) as Record<string, string>;
    expect(facts.resolved).toBe(cjsEntry);
    expect(facts.type).toBe("commonjs");
    expect(facts.main).toBe("./dist/cjs/index.js");
    expect(facts.requireEntry).toBe("./dist/cjs/index.js");
  });

  it("exports exactly what the ES module build exports", () => {
    const out = runCjs(`console.log(JSON.stringify(Object.keys(require("@ondc/fd-contract")).sort()));`);
    expect(JSON.parse(out)).toEqual(Object.keys(esm).sort());
  });

  it("runs libsodium and the vendored RFC 8785 under require(): the worked quote's digest", () => {
    const out = runCjs(`
      const fs = require("node:fs");
      const fd = require(${JSON.stringify(cjsEntry)});
      const spec = fd.parseSpec(fs.readFileSync(process.env.FD_SPEC_PATH, "utf8"));
      const quote = spec.components.examples.QuoteResponse.value.message.quote;
      fd.computeTermsDigest(quote).then((d) => console.log(JSON.stringify({ computed: d, stated: quote.termsDigest })));
    `);
    const { computed, stated } = JSON.parse(out) as { computed: unknown; stated: unknown };
    expect(computed).toEqual(stated);
  });

  it("runs the engine under require(): a signed quote drafted by one side and verified by the other, then a callback", () => {
    const out = runCjs(`
      const fs = require("node:fs");
      const fd = require("@ondc/fd-contract");
      (async () => {
        const sodium = await fd.sodiumReady();
        const pair = sodium.crypto_sign_keypair();
        const seed = Buffer.from(pair.privateKey.slice(0, 32)).toString("base64");
        const publicKey = Buffer.from(pair.publicKey).toString("base64");
        const spec = fs.readFileSync(process.env.FD_SPEC_PATH, "utf8");
        const bank = { subscriberId: "fd.examplebank.in", subscriberUri: "https://fd.examplebank.in/fd/v0.1" };
        const issuer = fd.createEngine({ spec, identity: { ...bank, signingPrivateKey: seed, uniqueKeyId: "k1" }, role: "DEPOSIT_ISSUER" });
        const app = fd.createEngine({ spec, identity: { subscriberId: "fd.exampledistributor.in", subscriberUri: "https://fd.exampledistributor.in/cb" }, role: "INVESTOR_APP", counterparty: bank, keyLookup: async () => publicKey });
        let a = app.initialState(null), i = issuer.initialState(null);
        const findings = [];
        const exchange = async (action, answerAction) => {
          const d = await app.draft(a, { action });
          a = app.sent(d.state, { action, body: d.body, pathParams: d.pathParams });
          const inbound = { body: d.body, action, pathParams: d.pathParams };
          const o = await issuer.observe(i, inbound);
          findings.push(...o.findings);
          const r = await issuer.draft(o.state, { action: answerAction, answering: inbound });
          i = issuer.sent(r.state, { action: answerAction, body: r.body, answering: d.messageId });
          const j = await app.observe(a, { body: r.body, action: answerAction, httpStatus: r.httpStatus });
          findings.push(...j.findings);
          a = fd.deserialiseFdState(fd.serialiseFdState(j.state));
          return r.body;
        };
        const quote = await exchange("quote_request", "quote_request");
        await exchange("consent_grant", "consent_grant");
        const created = await exchange("application_create", "on_application_create");
        console.log(JSON.stringify({ findings, signatureKeyId: quote.message.quote.signatureKeyId, version: created.message.application.version }));
      })().catch((e) => { console.error(e); process.exit(1); });
    `);
    expect(JSON.parse(out)).toEqual({ findings: [], signatureKeyId: "fd.examplebank.in|k1|ed25519", version: 1 });
  });
});
