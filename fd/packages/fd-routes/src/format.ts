import { createHash } from "node:crypto";

/**
 * The FD route table, format `fd-route-table/1`. See FORMAT.md for the normative description.
 * Every field is derived from the pinned spec by tools/generate; none is written by hand.
 */
export const ROUTE_TABLE_FORMAT = "fd-route-table/1";

export type Role = "INVESTOR_APP" | "DEPOSIT_ISSUER" | "INDEX";
export type Mode = "SYNC" | "ASYNC_ACK_CALLBACK" | "WEBHOOK";
export type Kind = "operation" | "callback" | "webhook";

export interface Route {
  /** `x-fd-action`. Unique in the table; equals `context.action` on the wire. */
  action: string;
  kind: Kind;
  method: "GET" | "POST";
  /**
   * Path appended to the receiver's base URI. An operation's is its spec path template; a
   * callback's is `/<action>` (its declared callback path); a webhook's is `/<action>`.
   */
  path: string;
  /**
   * Where `path` comes from: the operation's spec path; the spec's callback declaration
   * (`{$request.body#/context/bap_uri}/<action>`); or, for a webhook, which the YAML gives no
   * path, the protocol's changelog (CHANGELOG-v0.1.4 E-5: callbacks and webhooks are
   * addressed `{bap_uri}/on_<action>`; the docs' Action Index sends `sla_escalation` to the
   * issuer's `subscriber_url`).
   */
  pathSource: "spec" | "callback" | "changelog";
  /** The `{name}` parameters of `path`, in order. */
  pathParams: string[];
  sender: Role;
  receiver: Role;
  /** The context URI the path is appended to: `bpp_uri` for anything the investor app sends, `bap_uri` otherwise. */
  base: "bpp_uri" | "bap_uri";
  mode: Mode;
  /** `x-fd-action-group`; a callback takes its operation's. */
  actionGroup: string;
  /** `x-fd-phase`; a callback takes its operation's. */
  phase: string;
  /** `x-fd-version-guard: application`. */
  versionGuard: boolean;
  /** On an ASYNC operation: the action of its callback. */
  callback: string | null;
  /** On a callback: the action of the operation it answers. */
  answers: string | null;
  /** JSON Pointer into the schema bundle for the request body; null for a GET. */
  requestSchema: string | null;
  /** JSON Pointer into the schema bundle for a SYNC 200 business answer; null otherwise. */
  responseSchema: string | null;
  requirements: string[];
  useCases: string[];
  /** `x-fd-sla`, verbatim, or null. */
  sla: string | null;
  /** `x-fd-obliged-party`, verbatim, or null. */
  obligedParty: string | null;
  /** `x-fd-precondition`, verbatim, or null. */
  precondition: string | null;
}

export interface RouteTable {
  format: typeof ROUTE_TABLE_FORMAT;
  spec: { version: string; sha256: string };
  /** sha256 hex of `canonicalJson(routes)`. */
  tableHash: string;
  routes: Route[];
}

/**
 * Canonical JSON: object keys sorted by UTF-16 code unit order at every level, arrays in their
 * order, no whitespace, `JSON.stringify` scalars. Only JSON values (no undefined) are allowed.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error(`canonicalJson: non-finite number ${value}`);
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>);
    for (const [k, v] of entries) if (v === undefined) throw new Error(`canonicalJson: undefined at key ${k}`);
    entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  throw new Error(`canonicalJson: unsupported value of type ${typeof value}`);
}

export function computeTableHash(routes: Route[]): string {
  return createHash("sha256").update(canonicalJson(routes)).digest("hex");
}

/** Pretty, key-sorted JSON with a trailing newline: the bytes written to `generated/`. */
export function stableStringify(value: unknown): string {
  return JSON.stringify(JSON.parse(canonicalJson(value)), null, 2) + "\n";
}
