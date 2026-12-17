// Run every test file in app/test so new tests cannot be left out of npm test or CI.
import { readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const testDir = path.join(root, "test");
const files = readdirSync(testDir)
  .filter((name) => /\.test\.(cjs|mjs|js)$/.test(name))
  .sort()
  .map((name) => path.join("test", name));

if (files.length === 0) {
  console.error("No test files found in app/test.");
  process.exit(1);
}

const result = spawnSync(process.execPath, ["--test", ...files], { cwd: root, stdio: "inherit" });
if (result.error) {
  console.error(result.error);
  process.exit(1);
}
process.exit(result.status ?? 1);
