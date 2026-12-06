#!/usr/bin/env node
/**
 * Copy the redistributable local assets into build/bundle before electron-builder runs.
 *
 * SDXS and u2netp are installed read-only in resources. The trainer cache and checkpoint are
 * copied into resources as a first-run seed. The source files are the verified local copies; this
 * script refuses a release build rather than silently shipping a partial model.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

if (process.platform !== "win32") {
  console.error("stage-bundled-assets: the SDXS/trainer payload is staged for the Windows package only. The macOS package has its own electron-builder config.");
  process.exit(1);
}

const root = path.resolve(import.meta.dirname, "..");
const bundle = path.join(root, "build", "bundle");
const appData = process.env.APPDATA ?? "";
const localAppData = process.env.LOCALAPPDATA ?? "";
// The 0.9 GB SDXS reference model is opt-in: the app downloads it from settings on
// first use. Set SF_BUNDLE_SDXS=1 for a fully offline installer.
const bundleSdxs = process.env.SF_BUNDLE_SDXS === "1";

const sdxsSource = path.join(appData, "StudioForge AI", "addons", "local-3d", "models", "sdxs-texture");
const matteSource = path.join(appData, "StudioForge AI", "addons", "local-3d", "models", "u2netp.onnx");
const trainerSource = path.join(localAppData, "StudioForge", "trainer");
// The previous unpacked build is a verified copy of the same assets. Falling back to it
// lets packaging reuse the app already on disk instead of keeping a second 955 MB staging
// bundle in build/bundle between builds.
const unpackedResources = path.join(root, "release", "win-unpacked", "resources");
const sdxsFallback = path.join(unpackedResources, "addons", "local-3d", "models", "sdxs-texture");
const matteFallback = path.join(unpackedResources, "addons", "local-3d", "models", "u2netp.onnx");
const trainerFallback = path.join(unpackedResources, "trainer");

const SDXS_FILES = [
  ["text_encoder/model.fp16.onnx", 246_280_550],
  ["unet/model.fp16.onnx", 689_988_794],
  ["vae_decoder/model.fp16.onnx", 2_468_157],
  ["tokenizer/vocab.json", 1_059_962],
  ["tokenizer/merges.txt", 524_619],
  ["tokenizer/tokenizer_config.json", 737],
  ["tokenizer/special_tokens_map.json", 472],
];

// The SQLite mirror is rebuilt from the npz on first training, and the old JSON export is
// not read by the app. Shipping either duplicated the corpus or added an unused model.
const CORPUS_FILES = [
  ["scenes_cache.npz", 1],
  ["own-unet.pt", 1],
];

function bytes(file) {
  try {
    return fs.statSync(file).size;
  } catch {
    return 0;
  }
}

function fail(message) {
  console.error(`stage-bundled-assets: ${message}`);
  process.exit(1);
}

function sameFiles(source, destination, files) {
  return files.every(([relative, expected]) => {
    const actual = bytes(path.join(destination, relative));
    return expected > 0 ? actual === expected : actual > 0;
  });
}

function copyDir(source, destination, files) {
  if (sameFiles(source, destination, files)) {
    console.log(`  reusing ${path.relative(root, destination)}`);
    return;
  }
  fs.rmSync(destination, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.cpSync(source, destination, { recursive: true });
}

function copyFile(source, destination) {
  const expected = bytes(source);
  if (expected <= 0) fail(`missing ${source}`);
  if (bytes(destination) === expected) return;
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.copyFileSync(source, destination);
}

function sha256(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

const addonsDest = path.join(bundle, "addons", "local-3d", "models");
const sdxsDest = path.join(addonsDest, "sdxs-texture");
if (bundleSdxs) {
  const sdxsSourceReady = SDXS_FILES.every(([relative, expected]) => bytes(path.join(sdxsSource, relative)) === expected);
  const sdxsFallbackReady = SDXS_FILES.every(([relative, expected]) => bytes(path.join(sdxsFallback, relative)) === expected);
  if (sdxsSourceReady) {
    copyDir(sdxsSource, sdxsDest, SDXS_FILES);
  } else if (sameFiles(sdxsSource, sdxsDest, SDXS_FILES)) {
    console.log("  reusing verified SDXS copy in build/bundle");
  } else if (sdxsFallbackReady) {
    console.log(`  staging SDXS from ${path.relative(root, sdxsFallback)}`);
    copyDir(sdxsFallback, sdxsDest, SDXS_FILES);
  } else {
    fail(`SDXS source missing at ${sdxsSource}, and no verified copy in build/bundle or release/win-unpacked`);
  }
} else {
  // Remove a copy left by an earlier release build so it cannot leak into this installer.
  fs.rmSync(sdxsDest, { recursive: true, force: true });
  console.log("  skipping the 0.9 GB SDXS model (downloaded from Settings when needed)");
}

const matteDest = path.join(addonsDest, "u2netp.onnx");
if (bytes(matteDest) > 1_000_000) {
  console.log("  reusing verified u2netp copy in build/bundle");
} else if (bytes(matteSource) > 1_000_000) {
  copyFile(matteSource, matteDest);
} else if (bytes(matteFallback) > 1_000_000) {
  console.log(`  staging u2netp from ${path.relative(root, matteFallback)}`);
  copyFile(matteFallback, matteDest);
} else {
  fail(`u2netp source missing at ${matteSource}, and no copy exists in build/bundle or release/win-unpacked`);
}

const trainerDest = path.join(bundle, "trainer");
for (const [name] of CORPUS_FILES) {
  const destination = path.join(trainerDest, name);
  if (bytes(destination) > 0) {
    console.log(`  reusing ${name} in build/bundle`);
  } else if (bytes(path.join(trainerSource, name)) > 0) {
    copyFile(path.join(trainerSource, name), destination);
  } else if (bytes(path.join(trainerFallback, name)) > 0) {
    console.log(`  staging ${name} from ${path.relative(root, path.join(trainerFallback, name))}`);
    copyFile(path.join(trainerFallback, name), destination);
  } else {
    fail(`training asset missing: ${path.join(trainerSource, name)} and no copy exists in release/win-unpacked`);
  }
}
for (const stale of ["scenes_cache.sqlite", "own-model.json"]) {
  fs.rmSync(path.join(trainerDest, stale), { force: true });
}

const manifest = { generatedAt: new Date().toISOString(), assets: [] };
if (bundleSdxs) for (const [relative] of SDXS_FILES) {
  const file = path.join(sdxsDest, relative);
  manifest.assets.push({ path: `addons/local-3d/models/sdxs-texture/${relative}`, bytes: bytes(file), sha256: sha256(file) });
}
{
  const file = path.join(addonsDest, "u2netp.onnx");
  manifest.assets.push({ path: "addons/local-3d/models/u2netp.onnx", bytes: bytes(file), sha256: sha256(file) });
}
for (const [name] of CORPUS_FILES) {
  const file = path.join(trainerDest, name);
  manifest.assets.push({ path: `trainer/${name}`, bytes: bytes(file), sha256: sha256(file) });
}
fs.writeFileSync(path.join(bundle, "manifest.json"), JSON.stringify(manifest, null, 2));

const licenses = path.join(bundle, "licenses");
fs.mkdirSync(licenses, { recursive: true });
fs.writeFileSync(
  path.join(licenses, "THIRD_PARTY_NOTICES.md"),
  `# Third-party assets in StudioForge AI

## SDXS-512-DreamShaper (ONNX export)
Source: https://huggingface.co/blinkfy/CVClass-SDXS-ONNX
License: CreativeML Open RAIL++-M. The license text is included in LICENSE-SDXS.txt.
The model is used locally for back-view and texture generation. ${bundleSdxs
  ? "It is redistributed with this installer under the terms of that license; use-based restrictions still apply."
  : "It is downloaded on demand from Hugging Face and is not redistributed with this installer; use-based restrictions still apply."}

## U²-Net-p
Source: https://huggingface.co/edgetools/u2netp
License: Apache License 2.0. The license text is included in LICENSE-APACHE-2.0.txt.

## Training corpus cache
The bundled scenes cache is derived from Cap3D (licensed under the Open Data Commons
Attribution License 1.0), Objaverse, and Amazon Berkeley Objects (CC BY 4.0). Attribution and
license links:
- Cap3D: https://github.com/crockwell/Cap3D
- Objaverse: https://objaverse.allenai.org/
- Amazon Berkeley Objects: https://amazon-berkeley-objects.s3.amazonaws.com/index.html
The cache is provided for local training only. Individual source objects keep their own licenses.

## Models included
The installer contains only StudioForge's own trained model and its redistributable 2D texture
and matte support files.
`,
);

async function fetchLicense(name, url) {
  const target = path.join(licenses, name);
  if (bytes(target) > 1000) return;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(20_000), redirect: "follow" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body = await response.text();
    if (body.trim().length < 200) throw new Error("empty license text");
    fs.writeFileSync(target, body);
  } catch (error) {
    fs.writeFileSync(
      target,
      `The full license text could not be fetched during this build: ${url}\nReason: ${String(error)}\n`,
    );
  }
}

await fetchLicense(
  "LICENSE-SDXS.txt",
  "https://huggingface.co/spaces/CompVis/stable-diffusion-license/resolve/main/license.txt",
);
await fetchLicense("LICENSE-APACHE-2.0.txt", "https://www.apache.org/licenses/LICENSE-2.0.txt");
await fetchLicense("LICENSE-CC-BY-4.0.txt", "https://creativecommons.org/licenses/by/4.0/legalcode.txt");
fs.writeFileSync(
  path.join(licenses, "LICENSE-ODC-BY-1.0.txt"),
  `Open Data Commons Attribution License (ODC-By) v1.0\nhttps://opendatacommons.org/licenses/by/1-0/\n\nCap3D is made available under ODC-By 1.0. See the project page for the authoritative text.\n`,
);

const total = manifest.assets.reduce((sum, asset) => sum + asset.bytes, 0);
console.log(`bundled ${manifest.assets.length} assets: ${(total / 1024 ** 2).toFixed(1)} MiB`);
console.log(`  ${path.relative(root, path.join(bundle, "manifest.json"))}`);
