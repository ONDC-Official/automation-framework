/**
 * The Network Admin signing key. It lives only here, in its own file (0600), never in the
 * workbench's participant keys: the workbench's roles sign messages, the Network Admin signs
 * certificates.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { generateKeyPair } from "@ondc-fd/fd-signing";

export interface NetworkAdminKey {
  /** `na-` and the first 16 hex of the public key's SHA-256: changes whenever the key does. */
  keyId: string;
  publicKey: string;
  privateKey: string;
}

export function keyIdOf(publicKey: string): string {
  return `na-${createHash("sha256").update(Buffer.from(publicKey, "base64")).digest("hex").slice(0, 16)}`;
}

/** The key in `dir`, made on first use and kept. */
export function loadNetworkAdminKey(dir: string): NetworkAdminKey {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, "network-admin-key.json");
  if (existsSync(file)) {
    const k = JSON.parse(readFileSync(file, "utf8")) as { publicKey: string; privateKey: string };
    return { keyId: keyIdOf(k.publicKey), ...k };
  }
  const kp = generateKeyPair();
  writeFileSync(file, JSON.stringify({ publicKey: kp.publicKey, privateKey: kp.privateKey }, null, 2) + "\n", { mode: 0o600 });
  return { keyId: keyIdOf(kp.publicKey), publicKey: kp.publicKey, privateKey: kp.privateKey };
}
