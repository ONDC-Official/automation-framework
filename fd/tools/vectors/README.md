# Signing vectors

`packages/fd-signing/test/vectors/ondc-sdk-2.1.1.json` was produced by `ondc-sdk-vectors.cjs`
with ONDC's official SDK, `ondc-crypto-sdk-nodejs@2.1.1` (and `libsodium-wrappers@0.7.15`),
the library the workbench frontend's auth-header tool uses. Ed25519 is deterministic, so the
vectors are reproducible; `fd-signing` must produce the same signing string, the same signature
and the same `Authorization` header byte for byte.

To regenerate (outside the workspace; nothing here depends on the SDK):

```bash
mkdir /tmp/sdkvec && cd /tmp/sdkvec && npm init -y
npm install --save-exact ondc-crypto-sdk-nodejs@2.1.1 libsodium-wrappers@0.7.15
node <path>/fd/tools/vectors/ondc-sdk-vectors.cjs > ondc-sdk-2.1.1.json
```
