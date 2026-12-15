// Removes dist/ before a build, so a deleted source file never survives as a stale output.
import { rmSync } from "node:fs";

rmSync(new URL("../dist", import.meta.url), { recursive: true, force: true });
