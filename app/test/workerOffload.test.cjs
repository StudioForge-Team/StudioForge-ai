const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

function electron(name) {
  return fs.readFileSync(path.join(__dirname, "..", "electron", name), "utf8");
}

test("texture map generation and texture QA run in the mesh worker", () => {
  const ipc = electron("meshIpc.ts");
  assert.equal(
    (ipc.match(/await generateMeshTextureModelInWorker\(/g) ?? []).length,
    2,
    "both retexture and texture preview must await the worker",
  );
  assert.equal(
    (ipc.match(/await verifyMeshTextureInWorker\(/g) ?? []).length,
    2,
    "both QA passes must await the worker",
  );
  assert.doesNotMatch(ipc, /from "\.\/meshTextureQa"/, "QA must not run in the main process");
  assert.doesNotMatch(ipc, /\bgenerateTextureModel\(/, "texture generation must not run in the main process");
});

test("the xatlas unwrap runs in the mesh worker", () => {
  const ipc = electron("meshIpc.ts");
  const client = electron("meshCpuClient.ts");
  const worker = electron("meshCpuWorker.ts");
  assert.equal(
    (ipc.match(/await unwrapMeshAtlasInWorker\(/g) ?? []).length,
    3,
    "shape, texture retry and humanoid unwraps must all await the worker",
  );
  assert.doesNotMatch(ipc, /from "\.\/meshAtlas"/, "xatlas must not be loaded by the main process");
  assert.doesNotMatch(ipc, /\bunwrapGlbAtlas\(/, "xatlas must not generate charts on the main thread");
  assert.match(client, /type: "atlas"/, "the main process needs an atlas job kind");
  assert.match(worker, /job\.type === "atlas"/, "the worker must handle atlas jobs");
});

test("the local reference painter runs in its own utility process", () => {
  const ipc = electron("meshIpc.ts");
  const client = electron("sdxsClient.ts");
  const worker = electron("sdxsWorker.ts");
  assert.match(ipc, /await generateReferenceInWorker\(/, "the build must use the painter process");
  assert.doesNotMatch(ipc, /generatePromptReference/, "ONNX inference must not run in the main process");
  assert.match(client, /utilityProcess\.fork\(path\.join\(__dirname, "sdxsWorker\.js"\)/);
  assert.match(client, /REQUEST_TIMEOUT_MS = 15 \* 60_000/);
  assert.match(worker, /provider: "cpu"/, "a GPU failure must retry on the CPU");
  assert.match(worker, /CONTENT_FAILURE/, "content errors must not repeat on the CPU");
});

test("Studio process checks never block the main process", () => {
  const roblox = electron("roblox.ts");
  assert.doesNotMatch(roblox, /execFileSync/, "tasklist/pgrep must not run synchronously");
  assert.match(roblox, /export async function studioRunning\(\): Promise<boolean>/);
  assert.match(roblox, /await studioRunning\(\)/);
});

test("model installs read large checkpoints asynchronously", () => {
  const ipc = electron("meshIpc.ts");
  const store = electron("modelStore.ts");
  assert.match(store, /export async function importModelFileAsync\(/);
  assert.match(store, /await fs\.promises\.readFile\(file, "utf8"\)/);
  assert.equal(
    (ipc.match(/await importModelFileAsync\(/g) ?? []).length,
    2,
    "both install entry points must await the async import",
  );
});

test("build previews do not read large GLBs synchronously", () => {
  const ipc = electron("meshIpc.ts");
  assert.match(ipc, /async function previewPayload\(file: string\): Promise<string \| undefined>/);
  assert.match(ipc, /await fs\.promises\.readFile\(file\)/);
  assert.match(ipc, /extra\.preview \?\? await previewPayload\(/);
});
