const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { after, test } = require("node:test");

const root = path.join(__dirname, "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sf-mesh-test-"));
const downloads = path.join(tmp, "Downloads");
const userData = path.join(tmp, "userData");
const stub = (name, exports) => {
  const id = require.resolve(path.join(root, "dist-electron", `${name}.js`));
  require.cache[id] = { id, filename: id, loaded: true, exports };
};

const electronId = require.resolve("electron");
require.cache[electronId] = {
  id: electronId,
  filename: electronId,
  loaded: true,
  exports: {
    app: {
      getPath: (name) => (name === "downloads" ? downloads : userData),
    },
  },
};
stub("meshOutput", {
  writeMeshOutput: () => ({ glbPath: path.join(downloads, "StudioForge AI", "coin.glb") }),
});
stub("meshUnderstanding", { cleanMeshPrompt: (text) => String(text ?? "").trim() });
stub("meshBuild", { MESH_DETAILS: ["Game-ready", "Balanced", "Detailed"] });
stub("meshRevision", { scoreMeshShape: () => ({ score: 80 }) });
stub("subjectStudy", {
  studySubject: async () => null,
  recordOutcome: () => null,
});
stub("ownVoxelModel", {
  getActiveModel: () => ({ image: { size: 32 }, texture: null }),
});
stub("meshCpuClient", {
  generateMeshShapeInWorker: async () => ({
    glb: Buffer.from("glb"),
    notes: [],
    parts: 2,
    triangles: 120,
    vertices: 60,
    subject: "coin",
    resolution: 32,
  }),
  generateMeshSurfaceInWorker: async () => ({ glb: Buffer.from("surface") }),
});
stub("meshConditioning", {
  conditioningFromUpload: async () => ({
    image: { width: 2, height: 2 },
    silhouette: [1, 1, 1],
    tint: [1, 1, 1, 1],
  }),
  depthReliefForMask: () => null,
  silhouetteFromImage: () => null,
  visualHullFromViews: () => null,
});
stub("monocularDepth", {
  estimateDepth: async () => null,
  monocularDepthAvailable: () => false,
});

const { AI_MESH_TOOL_DEF, runAiMeshTool } = require("../dist-electron/meshTool.js");

after(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("the 3D model tool schema forbids invented paths and web links", () => {
  const properties = AI_MESH_TOOL_DEF.function.parameters.properties;
  assert.match(properties.referenceImage.description, /Never invent a path/);
  assert.match(properties.referenceImage.description, /web link/);
  assert.match(properties.referenceViews.description, /never web links/);
  assert.match(properties.referenceViews.items.properties.path.description, /Never a web link/);
});

test("a web-link reference with a prompt builds from the prompt and says so", async () => {
  const result = await runAiMeshTool({
    prompt: "A gold coin with a raised rim and a star in the centre",
    referenceImage: "https://example.com/coin_front.png",
    texture: false,
  });
  assert.equal(result.reference, false);
  assert.match(result.notes[0], /Reference image was not used/);
  assert.match(result.notes[0], /web link, not a local image/);
  assert.match(result.notes[0], /built from the prompt instead/);
});

test("web-link reference views with a prompt build from the prompt instead of failing", async () => {
  const result = await runAiMeshTool({
    prompt: "A gold coin with a raised rim and a star in the centre",
    referenceViews: [
      { path: "https://example.com/coin_front.png", view: "front" },
      { path: "https://example.com/coin_back.png", view: "back" },
    ],
    texture: false,
  });
  assert.equal(result.reference, false);
  assert.match(result.notes[0], /Reference image was not used/);
  assert.match(result.notes[0], /built from the prompt instead/);
});

test("a web link with no prompt gives a clear error instead of a path error", async () => {
  await assert.rejects(
    runAiMeshTool({ referenceImage: "https://example.com/coin_front.png" }),
    /web link, not a local image/,
  );
});

test("a valid local reference is kept when another reference view is a web link", async () => {
  const chatImages = path.join(userData, "chat-images");
  fs.mkdirSync(chatImages, { recursive: true });
  const image = path.join(chatImages, "coin.png");
  fs.writeFileSync(image, Buffer.alloc(128, 1));
  const result = await runAiMeshTool({
    prompt: "A gold coin with a raised rim and a star in the centre",
    referenceImage: image,
    referenceViews: [{ path: "https://example.com/coin_back.png", view: "back" }],
    texture: false,
  });
  assert.equal(result.reference, true);
  assert.match(result.notes[0], /Some reference views were skipped/);
  assert.match(result.notes[0], /used the valid reference image/);
  assert.doesNotMatch(result.notes[0], /was not used/);
});
