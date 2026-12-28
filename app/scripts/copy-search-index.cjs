// Copy the bundled StudioForge Search index into dist-electron so the packaged asar includes it.
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const source = path.join(root, "resources", "forge-search-index.json");
const target = path.join(root, "dist-electron", "forge-search-index.json");
if (!fs.existsSync(source)) {
  console.log("[search-index] resources/forge-search-index.json is missing; copying skipped.");
  process.exit(0);
}
fs.mkdirSync(path.dirname(target), { recursive: true });
fs.copyFileSync(source, target);
console.log(`[search-index] copied ${(fs.statSync(target).size / 1024).toFixed(0)} KB index`);
