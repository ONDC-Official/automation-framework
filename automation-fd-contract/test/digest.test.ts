import { createHash, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  bindingFields,
  blake2b512,
  canonicalTerms,
  computeTermsDigest,
  DigestError,
  isRecord,
  jcs,
  parseSignatureKeyId,
  signTermsDigest,
  sodiumReady,
  TERMS_DIGEST_BINDING_FIELDS,
  verifyQuoteSignature,
  verifyTermsDigest,
  walkJson,
} from "../src/index.js";
import { example, SPEC } from "./helpers.js";

const schemas = (SPEC.components as Record<string, Record<string, Record<string, unknown>>>).schemas!;

/** Every quote in the worked examples that states a termsDigest. */
function workedQuotes(): [string, Record<string, unknown>][] {
  const out: [string, Record<string, unknown>][] = [];
  for (const [ptr, node] of walkJson(SPEC.components)) {
    if (isRecord(node) && typeof node.quoteId === "string" && isRecord(node.termsDigest)) out.push([ptr, node]);
  }
  return out;
}

describe("binding fields", () => {
  it("are exactly the members TermsDigest.description lists, in its order", () => {
    const text = String(schemas.TermsDigest!.description);
    const step1 = text.slice(text.indexOf("keep exactly these members"), text.indexOf("Arrays keep"));
    const listed = [...step1.matchAll(/`([A-Za-z]+)`/g)].map((m) => m[1]);
    expect(listed).toEqual([...TERMS_DIGEST_BINDING_FIELDS]);
  });

  it("are all members of Quote, and leave out the digest, the signature and its key id", () => {
    const quoteProps = Object.keys(schemas.Quote!.properties as object);
    for (const field of TERMS_DIGEST_BINDING_FIELDS) expect(quoteProps).toContain(field);
    expect(quoteProps.filter((p) => !(TERMS_DIGEST_BINDING_FIELDS as readonly string[]).includes(p)).sort()).toEqual(["signature", "signatureKeyId", "termsDigest"]);
  });

  it("keep present members only", () => {
    expect(bindingFields({ quoteId: "Q", signature: "s", previousQuoteId: undefined })).toEqual({ quoteId: "Q" });
  });
});

describe("computeTermsDigest — against the worked examples", () => {
  const quotes = workedQuotes();

  it("finds the worked quotes that carry a digest", () => {
    expect(quotes.map(([ptr]) => ptr)).toEqual(["/examples/QuoteResponse/value/message/quote"]);
  });

  it.each(quotes)("reproduces the termsDigest of %s", async (_, quote) => {
    const digest = await computeTermsDigest(quote);
    expect(digest).toEqual(quote.termsDigest);
    expect(await verifyTermsDigest(quote)).toBe(true);
  });

  it("matches the quoteDigest echoed on payment_instruct (InstructPaymentRequest)", async () => {
    const quote = (example("QuoteResponse").message as { quote: Record<string, unknown> }).quote;
    const instruct = example("InstructPaymentRequest");
    expect(instruct.fdEnvelope.correlation.quoteId).toBe(quote.quoteId);
    expect(instruct.message.quoteDigest).toEqual(await computeTermsDigest(quote));
  });

  it("changes with any binding member, and not with the signature or the digest itself", async () => {
    const quote = (example("QuoteResponse").message as { quote: Record<string, any> }).quote;
    const original = (await computeTermsDigest(quote)).value;
    const unbound = { ...quote, signature: "other", signatureKeyId: "x|y|ed25519", termsDigest: { algorithm: "BLAKE2B-512-JCS", value: "AAAA" } };
    expect((await computeTermsDigest(unbound)).value).toBe(original);
    const reordered = Object.fromEntries(Object.entries(quote).reverse());
    expect((await computeTermsDigest(reordered)).value).toBe(original);
    for (const change of [
      { validTill: "2026-09-17T11:03:31.181+05:30" },
      { validTill: "2026-09-17T05:33:31.180Z" }, // the same instant, re-serialised: a different value
      { interestRate: { value: "8.0", basis: "PER_ANNUM" } },
      { bindingConditions: [...quote.bindingConditions].reverse() }, // arrays keep their order
      { previousQuoteId: "QT-EXBANK-77110000" },
    ]) {
      expect((await computeTermsDigest({ ...quote, ...change })).value, JSON.stringify(change)).not.toBe(original);
    }
    expect(await verifyTermsDigest({ ...quote, validTill: "2026-09-17T11:33:31.180+05:30" })).toBe(false);
  });
});

describe("primitives", () => {
  it("BLAKE2b-512 from libsodium equals OpenSSL's blake2b512", async () => {
    for (const input of ["", "abc", canonicalTerms({ quoteId: "Q-₹" }), randomBytes(1000).toString("latin1")]) {
      const ours = Buffer.from(await blake2b512(input)).toString("hex");
      expect(ours).toBe(createHash("blake2b512").update(input, "utf8").digest("hex"));
    }
  });

  it("canonicalises by RFC 8785: sorted keys, ES number form, UTF-8 left as-is", () => {
    expect(jcs({ b: 1, a: [1.0, 1e21, 0.000001, -0], c: "₹ é", "€": true, "é": 2 })).toBe('{"a":[1,1e+21,0.000001,0],"b":1,"c":"₹ é","é":2,"€":true}');
    expect(() => jcs(undefined)).toThrow(DigestError);
  });
});

describe("the quote signature (Ed25519)", () => {
  const quote = (example("QuoteResponse").message as { quote: Record<string, unknown> }).quote;

  async function keypair() {
    const s = await sodiumReady();
    const seed = randomBytes(32);
    const { publicKey } = s.crypto_sign_seed_keypair(new Uint8Array(seed));
    return { seed: new Uint8Array(seed), publicKey };
  }

  it("verifies a signature made over the digest, and nothing else", async () => {
    const { seed, publicKey } = await keypair();
    const digest = await computeTermsDigest(quote);
    const signed = { ...quote, termsDigest: digest, signature: await signTermsDigest(digest.value, seed) };
    expect(await verifyQuoteSignature(signed, publicKey)).toBe(true);
    expect(await verifyQuoteSignature(signed, Buffer.from(publicKey).toString("base64"))).toBe(true);

    const other = await keypair();
    expect(await verifyQuoteSignature(signed, other.publicKey)).toBe(false);
    const tampered = { ...signed, termsDigest: { ...digest, value: (await computeTermsDigest({ ...quote, validTill: "x" })).value } };
    expect(await verifyQuoteSignature(tampered, publicKey)).toBe(false);
  });

  it("supports either reading of 'the raw bytes of termsDigest.value', never both at once", async () => {
    const { seed, publicKey } = await keypair();
    const digest = await computeTermsDigest(quote);
    const overText = { ...quote, signature: await signTermsDigest(digest.value, seed, { signedBytes: "base64-text" }) };
    expect(await verifyQuoteSignature(overText, publicKey, { signedBytes: "base64-text" })).toBe(true);
    expect(await verifyQuoteSignature(overText, publicKey)).toBe(false);
  });

  it("cannot verify the worked example's signature: it is a placeholder", async () => {
    expect(quote.signature).toBe("MEQCIG…");
    const { publicKey } = await keypair();
    expect(await verifyQuoteSignature(quote, publicKey)).toBe(false);
    expect(await verifyQuoteSignature(quote, publicKey, { signedBytes: "base64-text" })).toBe(false);
  });

  it("rejects malformed keys", async () => {
    await expect(verifyQuoteSignature(quote, new Uint8Array(31))).rejects.toThrow(/32/);
    await expect(signTermsDigest("AAAA", "not base64!")).rejects.toThrow(DigestError);
  });

  it("parses the ONDC keyId", () => {
    expect(parseSignatureKeyId(quote.signatureKeyId as string)).toEqual({ subscriberId: "fd.examplebank.in", uniqueKeyId: "k-2026-09", algorithm: "ed25519" });
    expect(() => parseSignatureKeyId("fd.examplebank.in|k1|rsa")).toThrow(DigestError);
  });
});
