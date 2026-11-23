import { test } from "node:test";
import assert from "node:assert/strict";
import { buildModelGenerationCode, buildModelPreview } from "../dist-electron/modelGenerator.js";
import { buildGeneratedMeshGlb } from "../dist-electron/meshGeneratorLocal.js";

const HOUSE = "A wooden cottage with a red roof and a chimney";

test("a prompt chooses a supported model type and produces editable part specs", () => {
  const preview = buildModelPreview({ prompt: HOUSE, category: "Auto", detail: "Balanced", variations: 1 });
  assert.equal(preview.category, "House");
  assert.ok(preview.partCount >= 6);
  assert.equal(preview.parts.length, preview.partCount);
  for (const part of preview.parts) {
    assert.ok(["box", "sphere", "cylinder", "wedge"].includes(part.shape));
    assert.equal(part.size.length, 3);
    assert.ok(part.size.every((value) => value > 0));
    assert.equal(part.color.length, 3);
    assert.ok(part.color.every((value) => value >= 0 && value <= 1));
  }
});

test("the preview is a real GLB built from the same parts the builder creates", () => {
  const preview = buildModelPreview({ prompt: HOUSE, category: "Auto", detail: "Balanced", variations: 1 });
  const built = buildGeneratedMeshGlb(
    { parts: preview.parts.map((part) => ({ name: part.name, shape: part.shape, size: part.size, pos: part.position, color: part.color, mat: part.material })) },
    "Balanced",
  );
  assert.ok(built.glb.length > 1000);
  assert.equal(built.parts, preview.parts.length);
  assert.ok(built.triangles > 0);
});

test("the Studio script creates an anchored Part for every previewed piece", () => {
  const options = { prompt: HOUSE, category: "Auto", detail: "Balanced", variations: 1 };
  const preview = buildModelPreview(options);
  const built = buildModelGenerationCode(options);
  assert.equal(built.category, preview.category);
  assert.equal(built.partCount, preview.partCount);
  assert.match(built.code, /Instance\.new\("Folder"\)/);
  assert.match(built.code, /folder\.Name = "GeneratedModels"/);
  assert.match(built.code, /part\.Anchored = true/);
  assert.match(built.code, /part\.Parent = model/);
  assert.match(built.code, /model\.Parent = folder/);
  assert.match(built.code, /Workspace/);
  assert.match(built.code, /return "Created "/);
});

test("detail changes the part count and copies multiply it without changing the preview", () => {
  const base = { prompt: HOUSE, category: "Auto", variations: 1 };
  const balanced = buildModelPreview({ ...base, detail: "Balanced" });
  const gameReady = buildModelPreview({ ...base, detail: "Game-ready" });
  const detailed = buildModelPreview({ ...base, detail: "Detailed" });
  assert.ok(gameReady.partCount < balanced.partCount, "Game-ready drops decorative trim");
  assert.ok(detailed.partCount > balanced.partCount, "Detailed adds detail parts");
  const three = buildModelGenerationCode({ ...base, detail: "Balanced", variations: 3 });
  assert.equal(three.partCount, balanced.partCount * 3);
  assert.match(three.code, /local variations = 3/);
});

test("invalid prompts and options are rejected instead of creating an empty model", () => {
  assert.throws(() => buildModelPreview({ prompt: "   ", category: "Auto", detail: "Balanced", variations: 1 }), /describe/i);
  assert.throws(() => buildModelGenerationCode({ prompt: HOUSE, category: "Spaceship", detail: "Balanced", variations: 1 }), /supported model category/i);
  assert.throws(() => buildModelGenerationCode({ prompt: HOUSE, category: "Auto", detail: "Ultra", variations: 1 }), /detail/i);
  assert.throws(() => buildModelGenerationCode({ prompt: "x".repeat(801), category: "Auto", detail: "Balanced", variations: 1 }), /800/);
});
