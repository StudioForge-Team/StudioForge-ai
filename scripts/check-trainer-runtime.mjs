/** Packaging must not silently produce an installer that needs Python on the user's PC. */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

if (process.platform !== "win32") {
  console.error("check-trainer-runtime: the bundled trainer runtime is Windows-only. Run this before a Windows package.");
  process.exit(1);
}

const root = path.resolve(import.meta.dirname, "..");
const python = path.join(root, "trainer", "runtime", "python.exe");
if (!fs.existsSync(python)) {
  console.error(
    "trainer runtime missing: run `npm run prepare:trainer` on a Windows PC with Python + PyTorch CPU before packaging.",
  );
  process.exit(1);
}
try {
  execFileSync(python, ["-c", "import numpy, torch; assert torch.__version__"], {
    cwd: path.dirname(python),
    stdio: "inherit",
    env: { ...process.env, PYTHONNOUSERSITE: "1", PYTHONUTF8: "1" },
  });
} catch (error) {
  console.error("trainer runtime cannot import numpy/torch:", error.message);
  process.exit(1);
}
console.log("trainer runtime: portable Python + PyTorch present");
