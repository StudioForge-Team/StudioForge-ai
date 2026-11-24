#!/usr/bin/env node
// Copies the one bundled model payload into dist-electron. The runtime loader reads that binary
// directly; shipping a base64 copy as compiled JavaScript duplicated the same weights and added
// 33% to the packaged size.
import { copyFileSync, existsSync, rmSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(root, "electron", "ownVoxelWeights.bin");
const out = join(root, "dist-electron", "ownVoxelWeights.bin");

if (!existsSync(src)) {
  rmSync(out, { force: true });
  console.log("own weights: no bundled binary (placeholder model)");
  process.exit(0);
}

const bytes = statSync(src).size;
if (bytes < 1024) throw new Error("weight payload looks empty: " + bytes + " bytes");
copyFileSync(src, out);
console.log("own weights: " + (bytes / 1048576).toFixed(1) + " MB binary");

// The profile-photo safety classifier and its MIT licence travel in dist-electron because they
// are runtime assets, not compiled TypeScript. A missing model must fail the build rather than
// silently disabling photo moderation in the shipped app.
for (const name of ["image-safety-classifier-xs.onnx", "image-safety-classifier-xs.LICENSE"]) {
  const source = join(root, "electron", name);
  if (!existsSync(source)) throw new Error("missing bundled moderation asset: " + name);
  copyFileSync(source, join(root, "dist-electron", name));
}
console.log("image safety: model + licence copied");
