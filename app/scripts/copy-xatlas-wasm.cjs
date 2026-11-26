/*
 * xatlas-wasm loads its WebAssembly from a URL beside the package entry. The Electron main
 * process is CommonJS and runs from dist-electron, so the binary has to live next to the
 * compiled meshAtlas.js where wasmPath() looks for it. Keep this copy step in build:electron
 * and in the packaging pipeline; without it an installed build silently loses UV unwrapping.
 */
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const source = path.join(root, "node_modules", "xatlas-wasm", "dist", "xatlas.wasm");
const targetDir = path.join(root, "dist-electron");
const target = path.join(targetDir, "xatlas.wasm");

if (!fs.existsSync(source)) {
  console.warn("[xatlas] node_modules/xatlas-wasm/lib/xatlas.wasm is missing; UV unwrap will report a runtime error.");
  process.exit(0);
}
fs.mkdirSync(targetDir, { recursive: true });
fs.copyFileSync(source, target);
console.log(`[xatlas] copied ${path.relative(root, target)}`);
