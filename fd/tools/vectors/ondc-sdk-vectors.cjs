// Produces signing vectors with ONDC's official SDK, for the workbench's own implementation to match.
const sdk = require("ondc-crypto-sdk-nodejs");
const util = require("ondc-crypto-sdk-nodejs/lib/utility");
const sodium = require("libsodium-wrappers");
(async () => {
  await sodium.ready;
  const vectors = [];
  const cases = [
    { seedHex: "11".repeat(32), body: '{"context":{"action":"quote_request"},"message":{}}', created: "1758084510", expires: "1758088110" },
    { seedHex: "a7".repeat(16) + "3c".repeat(16), body: "", created: "1758084600", expires: "1758084630" },
    { seedHex: "00".repeat(31) + "01", body: '{"text":"₹5,00,000 — नमस्ते"}', created: "1700000000", expires: "1700003600" },
  ];
  for (const c of cases) {
    const kp = sodium.crypto_sign_seed_keypair(sodium.from_hex(c.seedHex));
    const privateKey = sodium.to_base64(kp.privateKey, sodium.base64_variants.ORIGINAL);
    const publicKey = sodium.to_base64(kp.publicKey, sodium.base64_variants.ORIGINAL);
    const { signingString } = await util.createSigningString({ message: c.body, created: c.created, expires: c.expires });
    const header = await sdk.createAuthorizationHeader({ body: c.body, privateKey, subscriberId: "fd.example.in", subscriberUniqueKeyId: "k1", created: c.created, expires: c.expires });
    const valid = await sdk.isHeaderValid({ header, body: c.body, publicKey });
    if (!valid) throw new Error("SDK does not verify its own header");
    // The private key is not written out: it is seedHex || publicKey, which the tests derive.
    vectors.push({ ...c, publicKey, subscriberId: "fd.example.in", uniqueKeyId: "k1", signingString, authorization: header });
  }
  const note = "Private keys are not stored: each is the libsodium secret key seedHex || publicKey, derived by the tests. The seeds are public test values.";
  process.stdout.write(JSON.stringify({ generator: "ondc-crypto-sdk-nodejs@2.1.1 + libsodium-wrappers@0.7.15", note, vectors }, null, 2) + "\n");
})();
