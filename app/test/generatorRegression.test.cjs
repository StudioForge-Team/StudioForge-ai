const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { generateMaterial, materialForSurface } = require("../dist-electron/generatedMaterial");

function source(name) {
  return fs.readFileSync(path.join(__dirname, "..", "src", name), "utf8");
}

test("the preview labels its build state, not a guessed category", () => {
  const preview = source("MeshPreview.tsx");
  assert.doesNotMatch(preview, /mesh-chip quiet/, "the family/category chip came back");
  assert.doesNotMatch(preview, /\bfamily\b/, "the preview still exposes a model category");
  assert.match(preview, /phase === "ready" \? "Preview"/, "the ready preview needs a neutral state label");
  assert.doesNotMatch(preview, /Live preview/, "the viewport is not a live render of an edited prompt");
});

test("the generator does not render category labels beside a result or brief", () => {
  assert.doesNotMatch(source("MeshBriefCard.tsx"), /mesh-brief-category/, "the reasoned-read category badge came back");
  assert.doesNotMatch(source("App.tsx"), /meshResult\.category/, "the build result category label came back");
});

test("a stale build is hidden when settings change", () => {
  const app = source("App.tsx");
  assert.match(app, /\{meshPreview && !meshIsStale \? \(/, "the old preview can still be shown after a settings change");
  const hiddenAt = app.indexOf("Preview hidden");
  assert.ok(hiddenAt >= 0, "a stale preview needs an explicit hidden state");
  const hiddenState = app.slice(Math.max(0, hiddenAt - 500), hiddenAt + 700);
  assert.match(hiddenState, /The settings changed since this build\. Rebuild the mesh to preview it\./, "the hidden state must explain how to refresh it");
  const resultNoteAt = app.indexOf('meshIsStale && <div className="generator-result-note"');
  assert.ok(resultNoteAt >= 0, "the stale-result note moved");
  assert.match(app.slice(resultNoteAt, resultNoteAt + 300), /The prompt, detail or engine changed since this preview\. Rebuild the mesh before using it\./, "the result note must match the hidden-state refresh hint");
});

test("editing or choosing a prompt clears the previous preview and result", () => {
  const app = source("App.tsx");
  const input = app.indexOf('className="textarea generator-input"');
  assert.ok(input >= 0, "the prompt textarea moved");
  const handler = app.slice(input, input + 1400);
  assert.match(handler, /setMeshPreview\(null\)/, "the old model can still sit under a new prompt");
  assert.match(handler, /setMeshResult\(null\)/, "the old result can still be saved or inserted under a new prompt");

  const example = app.indexOf('className="generator-example"');
  assert.ok(example >= 0, "the prompt examples moved");
  const exampleHandler = app.slice(example, example + 900);
  assert.match(exampleHandler, /setMeshPreview\(null\)/, "an example prompt can still show the previous model");
  assert.match(exampleHandler, /setMeshResult\(null\)/, "an example prompt can still keep the previous result");
});

test("wood stays grain-led instead of returning to a blotchy cloud", () => {
  const base = generateMaterial("a wooden chair", 20260101);
  const wood = materialForSurface(base, 1, "wood");
  assert.ok(wood.flow > wood.cloud * 3, `wood grain must lead its cloud: flow ${wood.flow.toFixed(3)}, cloud ${wood.cloud.toFixed(3)}`);
  assert.ok(wood.contrast < 0.95, `wood contrast is too harsh: ${wood.contrast.toFixed(3)}`);
  assert.ok(wood.normalScale < 0.95, `wood relief is too noisy: ${wood.normalScale.toFixed(3)}`);
  assert.ok((wood.toneDepth ?? 1) <= 0.7, `wood tone depth is too strong: ${wood.toneDepth}`);
});
