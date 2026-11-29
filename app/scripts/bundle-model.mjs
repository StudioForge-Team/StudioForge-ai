/**
 * Bakes the newest trained model into electron/ownVoxelWeights.ts, so anyone installing the app
 * from the setup gets the current model on first launch instead of the block-library fallback.
 *
 * Runs automatically before packaging (`npm run package`). Usage:
 *   node scripts/bundle-model.mjs           # bundle the newest available model
 *   node scripts/bundle-model.mjs --restore # put the placeholder back
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const target = path.join(root, "electron", "ownVoxelWeights.ts");
const binary = path.join(root, "electron", "ownVoxelWeights.bin");
const home = os.homedir();
const localAppData = process.env.LOCALAPPDATA
  || (process.platform === "darwin" ? path.join(home, "Library", "Application Support") : path.join(home, "AppData", "Local"));
const roamingAppData = process.env.APPDATA
  || (process.platform === "darwin" ? path.join(home, "Library", "Application Support") : path.join(home, "AppData", "Roaming"));
const candidates = [
  path.join(localAppData, "StudioForge", "trainer", "own-model.json"),
  path.join(localAppData, "StudioForge", "imports", "own-model.json"),
  path.join(localAppData, "StudioForge", "contribute", "own-model.json"),
  path.join(roamingAppData, "StudioForge AI", "own-model", "model.json"),
  path.join(home, "Downloads", "own-model.json"),
  path.join(home, "Downloads", "StudioForge Imports", "own-model.json"),
];

const PLACEHOLDER = `/**
 * Weights for StudioForge's own text-to-3D model.
 *
 * Placeholder: the app falls back to the built-in block library until a trained file is installed.
 * \`node scripts/bundle-model.mjs\` bakes the newest trained model in here at packaging time.
 */
import fs from "node:fs";
import path from "node:path";

let cachedWeights: string | null = null;
function bundledWeights(): string {
  if (cachedWeights !== null) return cachedWeights;
  try {
    cachedWeights = fs.readFileSync(path.join(__dirname, "ownVoxelWeights.bin")).toString("base64");
  } catch {
    cachedWeights = "";
  }
  return cachedWeights;
}

export const OWN_VOXEL_MODEL = {
  trained: false,
  version: 1,
  grid: 32,
  colourGrid: 16,
  hidden: 256,
  embed: 64,
  vocab: [] as string[],
  get weights(): string {
    return "";
  },
};
`;

if (process.argv.includes("--restore")) {
  fs.writeFileSync(target, PLACEHOLDER);
  fs.rmSync(binary, { force: true });
  console.log("restored the placeholder weights");
  process.exit(0);
}

function saneWeights(weights) {
  try {
    const base64 = String(weights).replace(/=+$/, "");
    if (base64.length % 4 === 1) return false;
    const bytes = Buffer.from(base64, "base64");
    const aligned = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength - (bytes.byteLength % 4));
    const values = new Float32Array(aligned);
    for (const value of values) {
      if (!Number.isFinite(value) || Math.abs(value) > 1e6) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function stepsOf(file) {
  try {
    const model = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!model || !model.weights || !Array.isArray(model.vocab) || model.vocab.length < 2) return null;
    // This slot is the old text/MLP ensemble member, not the spatial U-Net. Never let a 64³
    // spatial export land here: it is decoded with the MLP layout and would corrupt the blend.
    if (model.arch === "spatial-unet") return null;
    // Never bake a shifted or otherwise damaged export into the installer.
    if (!saneWeights(model.weights)) {
      console.warn(`skipping damaged model at ${file}`);
      return null;
    }
    return { file, steps: Number(model.meta?.steps ?? 0), model };
  } catch {
    return null;
  }
}

const found = candidates.map(stepsOf).filter(Boolean).sort((a, b) => b.steps - a.steps);
if (!found.length) {
  console.log("no trained model found; keeping the current bundled weights");
  process.exit(0);
}

const best = found[0];
// Keep the weights once, as raw bytes beside the module. The old build put a base64 copy in
// the generated TypeScript and a second copy in a binary that nothing read. Base64 costs 33%
// more bytes and must be parsed as a JavaScript string at startup.
const { weights, ...metadata } = best.model;
const encoded = Buffer.from(String(weights), "base64");
fs.writeFileSync(binary, encoded);
const object = JSON.stringify(metadata);
const withWeightsGetter = `${object.slice(0, -1)},\n  get weights(): string {\n    return bundledWeights();\n  },\n};`;
fs.writeFileSync(
  target,
  `/**
 * Trained model baked in at packaging time (step ${best.steps.toLocaleString()}).
 * Source: ${best.file}
 * Layout: embeddings, W1, b1, then each head's W2 and b2.
 * The float payload is ownVoxelWeights.bin; this module only holds the metadata.
 */
import fs from "node:fs";
import path from "node:path";

let cachedWeights: string | null = null;
function bundledWeights(): string {
  if (cachedWeights !== null) return cachedWeights;
  try {
    cachedWeights = fs.readFileSync(path.join(__dirname, "ownVoxelWeights.bin")).toString("base64");
  } catch {
    cachedWeights = "";
  }
  return cachedWeights;
}

export const OWN_VOXEL_MODEL = ${withWeightsGetter}
`,
);
const mb = (encoded.length / 1_048_576).toFixed(1);
console.log(`bundled ${best.steps.toLocaleString()}-step model into electron/ownVoxelWeights.bin (${mb} MB)`);
