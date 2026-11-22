import assert from "node:assert/strict";
import test from "node:test";
import { imagePrompt, isTransientConnectionError, normalizeGeneratedGlb, paintReferenceUrl, produceReferenceImage } from "../dist-electron/meshGeneratorImage.js";
import { buildGeneratedMeshGlb } from "../dist-electron/meshGeneratorLocal.js";
import { buildMeshBrief } from "../dist-electron/meshUnderstanding.js";

test("imagePrompt names the researched subject when the prompt does not", () => {
  const prompt = imagePrompt("a creeper", {
    title: "Creeper (Minecraft)",
    extract: "A green four-legged Minecraft mob.",
    source: "Wikipedia",
  });
  assert.match(prompt, /Creeper \(Minecraft\)/);
  assert.match(prompt, /three-quarter view/);
});

test("imagePrompt does not repeat a title already in the prompt", () => {
  const prompt = imagePrompt("an axolotl", {
    title: "Axolotl",
    extract: "A salamander.",
    source: "Wikipedia",
  });
  assert.equal(prompt.match(/Axolotl/gi)?.length, 1);
});

test("a quadruped brief asks the painter to separate all four legs", () => {
  const brief = buildMeshBrief("pig");
  const prompt = imagePrompt("pig", null, brief);
  assert.match(prompt, /all four legs clearly separated/i);
  assert.match(prompt, /standing square/i);
  assert.match(prompt, /direct side profile/i);
  assert.ok(prompt.length < 700, `the painter ignores a wall of instructions, got ${prompt.length} characters`);
});

test("a bird is framed as an animal, not a person in shoes", () => {
  const brief = buildMeshBrief("a bird");
  assert.equal(brief.category, "Creature");
  const prompt = imagePrompt("a bird", null, brief);
  assert.match(prompt, /full body animal reference, head to tail/i);
  assert.doesNotMatch(prompt, /head to shoes/i);
});

test("an ordinary prop gets a short, single-view reference prompt", () => {
  const brief = buildMeshBrief("a golden sword");
  const prompt = imagePrompt("a golden sword", null, brief);
  assert.match(prompt, /single complete golden sword/i);
  assert.match(prompt, /clean side view/i);
  assert.doesNotMatch(prompt, /Design brief:/);
  assert.ok(prompt.length < 600, `the prop prompt should stay concise, got ${prompt.length} characters`);
});

test("each build can ask the painter for a new image instead of the cached one", () => {
  const text = imagePrompt("a horse", null);
  assert.equal(paintReferenceUrl(text).includes("seed="), false, "an unseeded call keeps the old cached URL");
  const first = paintReferenceUrl(text, 101);
  const second = paintReferenceUrl(text, 202);
  assert.match(first, /[?&]seed=101\b/);
  assert.match(first, /[?&]model=flux\b/, "the reference uses the stronger keyless painter");
  assert.notEqual(first, second, "a new build must not reuse the same painted reference");
  assert.equal(paintReferenceUrl(text, 101), first, "the same seed stays reproducible");
  assert.match(paintReferenceUrl(text, 101, true), /width=1024&height=768/, "quadrupeds use a landscape canvas");
  assert.match(paintReferenceUrl(text, 101), /height=1024/);
});

test("recognizes a dropped response body as a retryable connection failure", () => {
  const terminated = new TypeError("terminated");
  terminated.cause = Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" });
  assert.equal(isTransientConnectionError(terminated), true);
  assert.equal(isTransientConnectionError(new TypeError("fetch failed")), true);
  assert.equal(isTransientConnectionError(new Error("The image service returned HTTP 400.")), false);
});

test("a busy free painter fails once so the build does not wait out its cooldown", async () => {
  let calls = 0;
  const progress = [];
  const started = Date.now();
  await assert.rejects(
    produceReferenceImage(
      { prompt: "a golden sword", compare: true },
      {
        fetchImpl: async () => {
          calls += 1;
          return new Response("busy", { status: 429, headers: { "retry-after": "25" } });
        },
        onProgress: (next) => progress.push(next),
      },
    ),
    /HTTP 429/,
  );
  const elapsed = Date.now() - started;
  assert.equal(calls, 1, "the cooldown must not be retried");
  assert.ok(elapsed < 1_500, `the optional reference stalled for ${elapsed}ms`);
  assert.doesNotMatch(progress.map((next) => next.message).join(" "), /cooling|retrying in/i);
});

test("normalizeGeneratedGlb centres and scales a small GLB to Roblox studs", () => {
  const built = buildGeneratedMeshGlb(
    { parts: [{ n: "body", s: "box", d: [1, 1, 1], p: [4, 0.5, -2], c: [1, 0, 0] }] },
    "Balanced",
  );
  const normalized = normalizeGeneratedGlb(built.glb, 8.5);
  assert.equal(normalized.glb.subarray(0, 4).toString("ascii"), "glTF");
  assert.equal(normalized.size.x, 8.5);
  assert.equal(normalized.size.y, 8.5);
  assert.equal(normalized.size.z, 8.5);

  const jsonLength = normalized.glb.readUInt32LE(12);
  const json = JSON.parse(normalized.glb.toString("utf8", 20, 20 + jsonLength));
  for (const accessor of json.accessors) {
    if (!accessor.min || accessor.type !== "VEC3") continue;
    assert.ok(accessor.min[1] >= 0, "the model sits on the ground");
  }
});
