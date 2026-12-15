// Marks each build's module format. The package is `"type": "module"`, so dist/cjs needs its
// own package.json saying `commonjs`, or Node would read its `.js` files as ES modules.
import { writeFileSync } from "node:fs";

writeFileSync(new URL("../dist/cjs/package.json", import.meta.url), `${JSON.stringify({ type: "commonjs" }, null, 2)}\n`);
writeFileSync(new URL("../dist/esm/package.json", import.meta.url), `${JSON.stringify({ type: "module" }, null, 2)}\n`);
