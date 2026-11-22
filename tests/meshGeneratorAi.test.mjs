import assert from "node:assert/strict";
import test from "node:test";
import { designMeshScene, normalizeScene, parseScene } from "../dist-electron/meshGeneratorAi.js";

const part = (overrides = {}) => ({
  n: "body",
  s: "sphere",
  d: [1, 1, 1],
  p: [0, 0.5, 0],
  c: [1, 0, 0],
  ...overrides,
});

test("a scene cut off by the model's output limit keeps its complete parts", () => {
  const cutOff = `{"parts":[${JSON.stringify(part())},{"n":"head","s":"sphere","d":[1,1,1],"p":[0,1,0],"c":[0.5`;
  const scene = parseScene(cutOff);
  assert.equal(scene.parts.length, 1);
  assert.equal(scene.parts[0].n, "body");
});

test("normalization accepts compact and 0-255 colour aliases, then brings a tiny model up to Roblox scale", () => {
  const scene = normalizeScene({
    parts: [
      part({ c: [255, 128, 0, 1] }),
      part({ n: "head", s: "sphere", d: [1, 1, 1], p: [0, 1.5, 0] }),
    ],
  });
  assert.deepEqual(scene.parts[0].c, [1, 128 / 255, 0]);
  const built = normalizeScene({ parts: [part()] });
  assert.equal(built.parts.length, 1);
  assert.ok(built.parts[0].d[0] > 8, "a one-stud model is scaled up to Roblox size");
});

test("an extrusion without an outline gets a usable fin instead of being discarded", () => {
  const scene = normalizeScene({ parts: [part({ n: "gill", s: "extrusion", outline: undefined })] });
  const outline = scene.parts[0].outline;
  assert.ok(Array.isArray(outline));
  assert.ok(outline.length >= 3);
});

test("designMeshScene uses the keyless JSON-mode model and returns a built GLB", async () => {
  let request = null;
  const content = JSON.stringify({
    parts: [part(), part({ n: "head", s: "sphere", p: [0, 1.5, 0], c: [0.5, 0.5, 0.5] })],
  });
  const fetchImpl = async (url, init) => {
    request = { url, body: JSON.parse(init.body) };
    return new Response(JSON.stringify({ model: "gpt-oss-20b", choices: [{ message: { content } }] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const design = await designMeshScene(
    { prompt: "a test creature", detail: "Balanced" },
    { fetchImpl, timeoutMs: 2_000 },
  );
  assert.equal(request.body.model, "openai-fast");
  assert.deepEqual(request.body.response_format, { type: "json_object" });
  assert.equal(request.body.reasoning_effort, "low");
  assert.equal(design.attempts, 1);
  assert.ok(design.built.glb.length > 100);
  assert.ok(design.built.parts >= 1);
});

test("a free-tier rate limit is reported as a wait, not a raw HTTP error", async () => {
  const fetchImpl = async () => new Response(
    JSON.stringify({ success: false, error: { message: "Free limit reached. Retry after 5s." } }),
    { status: 429, headers: { "content-type": "application/json" } },
  );
  await assert.rejects(
    () => designMeshScene({ prompt: "a test creature", detail: "Balanced" }, { fetchImpl, timeoutMs: 2_000 }),
    /Wait 5 seconds/,
  );
});
