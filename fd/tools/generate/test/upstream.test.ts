/**
 * Cross-checks the generated contract against the FD protocol repository's own corpus
 * (fd/upstream, exported by tools/upstream-import). That corpus was produced by tools the
 * workbench shares no code with, so agreement here is independent evidence.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { getAt, loadSpec } from "@ondc-fd/fd-spec";
import { loadRouteTable } from "@ondc-fd/fd-routes";
import { FdValidator, loadSchemaBundle } from "@ondc-fd/fd-schemas";
import type { ErrorObject } from "@ondc-fd/fd-schemas";

const root = (rel: string) => fileURLToPath(new URL(`../../../${rel}`, import.meta.url));
const json = <T>(rel: string): T => JSON.parse(readFileSync(root(rel), "utf8")) as T;

const spec = loadSpec(root("spec/ondc-fd-protocol.yaml"), root("spec/ondc-fd-protocol.yaml.sha256"));
const table = loadRouteTable(undefined, spec.sha256);
const validator = new FdValidator(loadSchemaBundle(undefined, spec.sha256));
const provenance = json<{ appliesToSpecSha256: string; counts: Record<string, number> }>("upstream/PROVENANCE.json");

describe("the upstream corpus", () => {
  it("was exported for the pinned spec", () => assert.equal(provenance.appliesToSpecSha256, spec.sha256));
});

/** Minimal RFC 4180 reader: quoted fields, doubled quotes, commas and newlines inside quotes. */
function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  const [header, ...body] = rows.filter((r) => r.length > 1 || r[0] !== "");
  return body.map((r) => Object.fromEntries(header!.map((h, i) => [h, r[i] ?? ""])));
}

describe("route table ≡ the protocol repository's action inventory", () => {
  const rows = parseCsv(readFileSync(root("upstream/inventory.csv"), "utf8"));
  const routes = new Map(table.routes.map((r) => [r.action, r]));
  const party: Record<string, string> = { "N-01 INVESTOR_APP": "INVESTOR_APP", "N-02 DEPOSIT_ISSUER": "DEPOSIT_ISSUER", INDEX: "INDEX" };
  const kind: Record<string, string> = { REQUEST: "operation", CALLBACK: "callback", WEBHOOK: "webhook" };
  const words = (s: string) => (s.trim() === "" ? [] : s.trim().split(/\s+/));

  it("lists the same 60 actions", () => {
    assert.equal(rows.length, 60);
    assert.deepEqual(rows.map((r) => r["action"]).sort(), [...routes.keys()].sort());
  });

  for (const row of rows) {
    it(`agrees on ${row["action"]}`, () => {
      const r = routes.get(row["action"]!)!;
      assert.equal(r.kind, kind[row["kind"]!]);
      assert.equal(r.method, row["method"]);
      if (r.kind === "operation") assert.equal(r.path, row["path"]);
      else if (r.kind === "callback") assert.equal(row["path"], `{$request.body#/context/bap_uri}${r.path}`);
      else assert.equal(row["path"], r.action);
      assert.equal(r.sender, party[row["caller"]!]);
      assert.equal(r.receiver, party[row["callee"]!]);
      assert.equal(r.mode, row["mode"]);
      assert.equal(r.actionGroup, row["actionGroup"]);
      // The inventory leaves a callback's phase blank; the route table gives it its operation's.
      if (row["phase"] !== "") assert.equal(r.phase, row["phase"]);
      assert.deepEqual(r.useCases, words(row["useCases"]!));
      assert.deepEqual(r.requirements, words(row["requirements"]!));
      assert.equal(r.sla ?? "", row["sla"]);
      assert.equal(r.obligedParty ?? "", row["obligedParty"]);
    });
  }
});

interface Negative {
  name: string;
  target: [string, string, string?];
  schemaPointer: string;
  valid: unknown;
  invalid: unknown;
  expect: { keyword: string; pathSuffix: string; messageFragment: string | null };
}

const bundlePointer = (t: Negative["target"]) =>
  t[0] === "request" ? `/actions/${t[1]}/request` : t[0] === "response" ? `/actions/${t[1]}/response` : `/$defs/${t[1]}`;

/** jsonschema and Ajv name keywords alike; `const` may surface as `enum` in the paired 3.0.3 variant. */
const KEYWORD_EQUIVALENTS: Record<string, string[]> = { const: ["const", "enum"] };

function rejectedFor(errors: ErrorObject[], expect: Negative["expect"]): boolean {
  const keywords = KEYWORD_EQUIVALENTS[expect.keyword] ?? [expect.keyword];
  return errors.some((e) => keywords.includes(e.keyword) && e.instancePath.replace(/^\//, "").endsWith(expect.pathSuffix));
}

describe("the protocol repository's must-fail payloads", () => {
  const negatives = json<Negative[]>("upstream/negatives.json");
  it(`are all present (${provenance.counts["negatives"]})`, () => assert.equal(negatives.length, 69));
  for (const n of negatives) {
    it(`rejects: ${n.name}`, () => {
      const ptr = bundlePointer(n.target);
      const base = validator.validateAt(ptr, n.valid);
      assert.ok(base.valid, `the unmodified base must be valid: ${JSON.stringify(base.errors.slice(0, 2))}`);
      const bad = validator.validateAt(ptr, n.invalid);
      assert.equal(bad.valid, false, "the defective payload must be rejected");
      assert.ok(
        rejectedFor(bad.errors, n.expect),
        `rejected, but not for ${n.expect.keyword} at …${n.expect.pathSuffix}: ${bad.errors.map((e) => `${e.keyword}@${e.instancePath}`).slice(0, 8).join(", ")}`,
      );
    });
  }
});

describe("the worked payloads", () => {
  it("all validate against the schema bundle — 70 payloads, as the protocol repository counts them", () => {
    const seen = new Set<string>();
    let validated = 0;
    const examplesOf = (media: unknown): unknown[] => {
      const m = media as { examples?: Record<string, { $ref?: string; value?: unknown }> } | undefined;
      return Object.values(m?.examples ?? {}).map((ex) => {
        const key = ex.$ref ?? JSON.stringify(ex.value).slice(0, 200);
        const value = ex.$ref ? (getAt(spec.doc, ex.$ref.slice(1) + "/value") as unknown) : ex.value;
        seen.add(key);
        return value;
      });
    };
    // Request bodies and SYNC answers, by action.
    for (const r of table.routes) {
      const entry = findEntry(r.action);
      const rb = entry.requestBody as { $ref?: string } | undefined;
      const rbNode = rb?.$ref ? getAt(spec.doc, rb.$ref.slice(1)) : rb;
      for (const v of examplesOf(getAt((rbNode ?? {}) as never, "/content/application~1json"))) {
        const res = validator.request(r.action, v);
        assert.ok(res.valid, `${r.action} request example: ${JSON.stringify(res.errors.slice(0, 2))}`);
        validated++;
      }
      if (r.responseSchema) {
        for (const v of examplesOf(getAt(entry as never, "/responses/200/content/application~1json"))) {
          const res = validator.response(r.action, v);
          assert.ok(res.valid, `${r.action} response example: ${JSON.stringify(res.errors.slice(0, 2))}`);
          validated++;
        }
      }
    }
    // The shared acknowledgement and gateway responses.
    for (const name of ["Ack202", "Nack", "AckOnly"]) {
      for (const v of examplesOf(getAt(spec.doc, `/components/responses/${name}/content/application~1json`))) {
        assert.ok(validator.def("Ack", v).valid, name);
        validated++;
      }
    }
    for (const v of examplesOf(getAt(spec.doc, "/components/responses/GatewayNack/content/application~1json"))) {
      assert.ok(validator.validateAt("/gatewayNack", v).valid, "GatewayNack");
      validated++;
    }
    assert.equal(seen.size, 70, "distinct worked payloads");
    assert.ok(validated >= 70);
  });
});

function findEntry(action: string): Record<string, unknown> {
  const found: Record<string, unknown>[] = [];
  const visit = (node: unknown) => {
    if (node === null || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach(visit);
    const o = node as Record<string, unknown>;
    if (o["x-fd-action"] === action) found.push(o);
    Object.values(o).forEach(visit);
  };
  visit(spec.doc["paths"]);
  visit(spec.doc["webhooks"]);
  assert.equal(found.length, 1, `exactly one operation for ${action}`);
  return found[0]!;
}

describe("the reference computation's money figures", () => {
  const figures = json<{ example: string; pointer: string; value: string; note: string }[]>("upstream/figures.json");
  it(`are all present (${provenance.counts["figures"]})`, () => assert.equal(figures.length, 134));
  it("each equal the figure in the pinned spec's worked example", () => {
    for (const f of figures) {
      const found = getAt(spec.doc, `/components/examples/${f.example}/value${f.pointer}`);
      assert.equal(String(found), f.value, `${f.example}${f.pointer} (${f.note})`);
    }
  });
});

describe("the must-fail check itself", () => {
  it("does not pass a payload rejected for some other reason", () => {
    const n = json<Negative[]>("upstream/negatives.json")[0]!;
    const bad = validator.validateAt(bundlePointer(n.target), n.invalid);
    assert.equal(rejectedFor(bad.errors, { ...n.expect, keyword: "multipleOf" }), false);
    assert.equal(rejectedFor(bad.errors, { ...n.expect, pathSuffix: "no/such/field" }), false);
  });
});
