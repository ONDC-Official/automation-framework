import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Role } from "@ondc-fd/fd-routes";
import type { RegistryRecord } from "@ondc-fd/fd-edge";
import type { Declaration } from "@ondc-fd/fd-certification";
import { generateKeyPair } from "@ondc-fd/fd-wire";
import type { KeyPair } from "@ondc-fd/fd-wire";

/** The playground's local state directory (gitignored): keys, TLS, registered participants, evidence. */
export interface StateDir {
  dir: string;
}

export function ensureDir(dir: string): StateDir {
  mkdirSync(dir, { recursive: true });
  return { dir };
}

/** The workbench's signing keys, one pair per role, created on first run and kept. */
export function loadKeys(state: StateDir): Record<Role, KeyPair> {
  const file = join(state.dir, "keys.json");
  if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8")) as Record<Role, KeyPair>;
  const keys = { DEPOSIT_ISSUER: generateKeyPair(), INDEX: generateKeyPair(), INVESTOR_APP: generateKeyPair() };
  writeFileSync(file, JSON.stringify(keys, null, 2) + "\n", { mode: 0o600 });
  return keys;
}

/**
 * The control API's bearer token, created once (0600) and kept, so a restart does not change it.
 * A deployment gives it as FD_CONTROL_TOKEN instead (a secret shared with the website's backend);
 * it must then be at least 32 characters, and no file is written.
 */
export function loadControlToken(state: StateDir): string {
  const given = process.env["FD_CONTROL_TOKEN"];
  if (given !== undefined) {
    if (given.length < 32) throw new Error("FD_CONTROL_TOKEN must be at least 32 characters");
    return given;
  }
  const file = join(state.dir, "control-token");
  if (existsSync(file)) return readFileSync(file, "utf8").trim();
  const token = randomBytes(32).toString("hex");
  writeFileSync(file, token + "\n", { mode: 0o600 });
  return token;
}

export interface Participant extends RegistryRecord {
  /** The role the participant plays against the workbench. */
  role: "INVESTOR_APP" | "DEPOSIT_ISSUER";
  /** The action groups it declares (x-fd-action-groups). The judge requires only these; absent means all. */
  actionGroups?: string[];
  /** Its capability declaration (the spec's Participant object): what certification plans from. */
  declaration?: Declaration;
}

export function loadParticipants(state: StateDir): Participant[] {
  const file = join(state.dir, "participants.json");
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Participant[]) : [];
}

export function saveParticipants(state: StateDir, list: Participant[]): void {
  writeFileSync(join(state.dir, "participants.json"), JSON.stringify(list, null, 2) + "\n");
}

/**
 * A self-signed certificate for `localhost` and 127.0.0.1, made once with openssl. The spec
 * requires `https://` for every `bap_uri` and `bpp_uri`, so the playground serves HTTPS.
 */
export function ensureTls(state: StateDir, hostnames: string[] = ["localhost"]): { key: string; cert: string; certPath: string } {
  const tls = join(state.dir, "tls");
  mkdirSync(tls, { recursive: true });
  const keyPath = join(tls, "key.pem");
  const certPath = join(tls, "cert.pem");
  if (!existsSync(keyPath) || !existsSync(certPath)) {
    const san = [...hostnames.map((h) => `DNS:${h}`), "IP:127.0.0.1"].join(",");
    const config = join(tls, "openssl.cnf");
    writeFileSync(
      config,
      [
        "[req]",
        "distinguished_name = dn",
        "x509_extensions = v3",
        "prompt = no",
        "[dn]",
        "CN = FD workbench playground (local)",
        "[v3]",
        `subjectAltName = ${san}`,
        "basicConstraints = critical, CA:FALSE",
        "keyUsage = critical, digitalSignature, keyEncipherment",
        "extendedKeyUsage = serverAuth",
        "",
      ].join("\n"),
    );
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", keyPath, "-out", certPath, "-days", "825", "-config", config], { stdio: "ignore" });
  }
  chmodSync(keyPath, 0o600); // openssl leaves the key at the default mode; it is a private key
  return { key: readFileSync(keyPath, "utf8"), cert: readFileSync(certPath, "utf8"), certPath };
}
