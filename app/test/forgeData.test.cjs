const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { createDom, types } = require("rbx-dom");
const { collectRbxFiles, parseRbxFile } = require("../dist-electron/forgeParse.js");
const { forgeLifecycle } = require("../dist-electron/forgeTypes.js");
const {
  normalizeTrainingTargets,
  trainingTargetArg,
  trainingTargetLabel,
} = require("../dist-electron/trainingTargets.js");

function tagged(type, value) {
  return types.taggedVariant(type, value);
}

function part(name, position, size, color) {
  return {
    className: "Part",
    name,
    properties: {
      Size: tagged("Vector3", types.vector3(...size)),
      CFrame: tagged("CFrame", types.cframeFromPosition(types.vector3(...position))),
      Color: tagged("Color3", types.color3(...color)),
    },
  };
}

test("a toolbox model becomes one Forge assembly with real colours", () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-forge-test-"));
  const file = path.join(folder, "oak.rbxm");
  try {
    const dom = createDom({
      className: "DataModel",
      children: [{
        className: "Workspace",
        children: [{
          className: "Model",
          name: "Oak Tree",
          children: [
            part("Trunk", [0, 4, 0], [2, 8, 2], [0.35, 0.22, 0.12]),
            part("Crown", [0, 10, 0], [8, 5, 8], [0.25, 0.62, 0.28]),
            part("Rock", [3, 1, 0], [3, 2, 3], [0.55, 0.55, 0.57]),
            { className: "Script", name: "Grow", properties: { Source: "print('grow')" } },
          ],
        }],
      }],
    });
    fs.writeFileSync(file, dom.toBinary({ compression: "none" }));
    const extract = parseRbxFile(file);
    assert.equal(extract.source, "oak.rbxm");
    assert.match(extract.sourceId, /^[a-f0-9]{16}$/);
    assert.equal(extract.truncatedScenes, 0);
    assert.equal(extract.scripts, 1);
    assert.equal(extract.scenes.length, 1);
    assert.equal(extract.scenes[0].name, "Oak Tree");
    assert.equal(extract.scenes[0].parts.length, 3);
    assert.deepEqual(extract.scenes[0].parts[0].position, [0, 4, 0]);
    assert.deepEqual(extract.scenes[0].parts[0].size, [2, 8, 2]);
    assert.ok(Math.abs(extract.scenes[0].parts[0].color[0] - 0.35) < 0.01);
    assert.deepEqual(collectRbxFiles([folder]), [file]);
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

test("nested models in one folder stay separate scenes", () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-forge-test-"));
  const file = path.join(folder, "props.rbxm");
  try {
    const scene = (name, x) => ({
      className: "Model",
      name,
      children: [
        part("Base", [x, 1, 0], [3, 1, 3], [0.4, 0.3, 0.2]),
        part("Top", [x, 3, 0], [2, 3, 2], [0.5, 0.4, 0.3]),
        part("Side", [x + 2, 2, 0], [1, 2, 1], [0.3, 0.5, 0.4]),
      ],
    });
    const dom = createDom({
      className: "DataModel",
      children: [{
        className: "Workspace",
        children: [{
          className: "Folder",
          name: "Props",
          children: [scene("Chair", 0), scene("Table", 6)],
        }],
      }],
    });
    fs.writeFileSync(file, dom.toBinary({ compression: "none" }));
    const extract = parseRbxFile(file);
    assert.equal(extract.scenes.length, 2);
    assert.deepEqual(extract.scenes.map((item) => item.name).sort(), ["Chair", "Table"]);
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

test("Forge installed, enabled and active state has one source", () => {
  const installed = { installed: true, enabled: true };
  const model = { hasInstalledCopy: true };
  assert.deepEqual(forgeLifecycle(installed, model, "installed"), {
    installed: true,
    enabled: true,
    active: true,
  });
  assert.deepEqual(forgeLifecycle(installed, model, "bundled"), {
    installed: true,
    enabled: true,
    active: false,
  });
  assert.deepEqual(forgeLifecycle({ installed: false, enabled: false }, model, "installed"), {
    installed: false,
    enabled: false,
    active: false,
  });
  assert.deepEqual(forgeLifecycle({ installed: true, enabled: false }, model, "installed"), {
    installed: true,
    enabled: false,
    active: true,
  });
  assert.deepEqual(forgeLifecycle(installed, { hasInstalledCopy: false }, "bundled"), {
    installed: false,
    enabled: false,
    active: false,
  });
});

test("Trainer has Forge 3D and Forge chat targets with no library modeler target", () => {
  const both = normalizeTrainingTargets(undefined);
  assert.deepEqual(both, { forge: true, chat: true });
  assert.equal(trainingTargetArg(both), "forge");
  assert.equal(trainingTargetLabel(both), "Forge 3D + Forge chat");
  assert.equal("modeler" in both, false);

  const forge = normalizeTrainingTargets({ forge: true, chat: false });
  assert.equal(trainingTargetArg(forge), "forge");
  assert.equal(trainingTargetLabel(forge), "Forge 3D only");

  const chat = normalizeTrainingTargets({ forge: false, chat: true });
  assert.equal(trainingTargetArg(chat), "");
  assert.equal(trainingTargetLabel(chat), "Forge chat only");

  // Old { modeler, forge } settings migrate to the single Forge 3D target and start chat on.
  assert.deepEqual(normalizeTrainingTargets({ modeler: true, forge: false }), {
    forge: true,
    chat: true,
  });
  assert.deepEqual(normalizeTrainingTargets({ modeler: false, forge: true }), {
    forge: true,
    chat: true,
  });

  // The master switch is the off button. Saving both targets off restores a usable default
  // instead of making the enabled trainer do nothing.
  assert.deepEqual(normalizeTrainingTargets({ forge: false, chat: false }), {
    forge: true,
    chat: true,
  });
  assert.deepEqual(normalizeTrainingTargets({ modeler: false, forge: false }), {
    forge: true,
    chat: true,
  });
});

test("the image helper does not install a second chat model", () => {
  const local = fs.readFileSync(path.join(__dirname, "..", "electron", "localAI.ts"), "utf8");
  assert.doesNotMatch(local, /Qwen|qwen|LOCAL_MODELS|llama-server/i);
  const providers = fs.readFileSync(path.join(__dirname, "..", "src", "providers.ts"), "utf8");
  assert.doesNotMatch(providers, /localai/i);
});

test("Forge ignores XML extensions only when the file is really XML", () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-forge-test-"));
  const binary = path.join(folder, "binary-as-xml.rbxmx");
  try {
    const dom = createDom({
      className: "DataModel",
      children: [{
        className: "Workspace",
        children: [part("A", [0, 1, 0], [1, 1, 1], [1, 0, 0]),
          part("B", [1, 1, 0], [1, 1, 1], [0, 1, 0]),
          part("C", [2, 1, 0], [1, 1, 1], [0, 0, 1])],
      }],
    });
    fs.writeFileSync(binary, dom.toBinary({ compression: "none" }));
    assert.throws(() => parseRbxFile(binary), /XML|xml|Unexpected/i);
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
});
