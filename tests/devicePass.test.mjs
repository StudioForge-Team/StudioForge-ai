import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CORE_DEVICES,
  DEVICE_AUDIT_LUAU,
  DEVICE_DISCOVERY_LUAU,
  DEVICE_MATRIX,
  DEVICE_RESET_LUAU,
  DEVICE_PASS_TRIGGERS,
  deviceApplyLuau,
  deviceResetLuau,
  devicePassBlock,
  devicePassRequest,
  findDevice,
  wantsDevicePass,
} from "../dist-electron/devicePass.js";
import { TRAINING_PACKS, autoTrainingBlock, trainingIndexLines } from "../dist-electron/training.js";
import { modelAcceptsImages, mapModels } from "../dist-electron/modelList.js";

/** Luau has no parser here, so at least the delimiters and string literals must balance. */
function balanced(code, label) {
  const pairs = [
    ["(", ")"],
    ["{", "}"],
    ["[", "]"],
  ];
  for (const [open, close] of pairs) {
    const opens = code.split(open).length - 1;
    const closes = code.split(close).length - 1;
    assert.equal(opens, closes, `${label}: ${open}${close} are unbalanced`);
  }
  const quotes = code.split("\"").length - 1;
  assert.equal(quotes % 2, 0, `${label}: an unterminated string literal`);
  return true;
}

test("the matrix covers every form factor at real sizes", () => {
  const ids = DEVICE_MATRIX.map((d) => d.id);
  assert.equal(new Set(ids).size, ids.length, "device ids must be unique");
  for (const device of DEVICE_MATRIX) {
    assert.ok(device.width > 0 && device.height > 0, `${device.id} needs a real size`);
    assert.ok(device.density > 0, `${device.id} needs a pixel density`);
    assert.ok(device.why.length > 20, `${device.id} must say what it catches`);
    assert.match(device.width + "x" + device.height, /^[0-9]+x[0-9]+$/);
  }
  const forms = new Set(DEVICE_MATRIX.map((d) => d.form));
  for (const form of ["Phone", "Tablet", "Desktop", "Console"]) assert.ok(forms.has(form), `${form} missing`);
  assert.ok(DEVICE_MATRIX.some((d) => d.orientation === "portrait"));
  assert.ok(DEVICE_MATRIX.some((d) => d.orientation === "landscape"));
  // A pass has to be believable: enough profiles that a per-device report is real work.
  assert.ok(CORE_DEVICES.length >= 6, "at least six core profiles");
  assert.ok(CORE_DEVICES.length < DEVICE_MATRIX.length, "the optional profiles stay optional");
  assert.equal(findDevice("phone-tall").form, "Phone");
  assert.equal(findDevice("PHONE-TALL").id, "phone-tall", "ids are case-insensitive");
  assert.equal(findDevice("nope"), undefined);
});

test("the simulator snippets are runnable Luau that can also fail honestly", () => {
  balanced(DEVICE_DISCOVERY_LUAU, "discovery");
  balanced(DEVICE_RESET_LUAU, "reset");
  balanced(DEVICE_AUDIT_LUAU, "audit");
  for (const [code, label] of [
    [DEVICE_DISCOVERY_LUAU, "discovery"],
    [DEVICE_RESET_LUAU, "reset"],
  ]) {
    assert.match(code, /StudioDeviceSimulatorService/, `${label} drives the simulator`);
    assert.match(code, /pcall/, `${label} must not throw at the caller`);
  }
  assert.match(DEVICE_DISCOVERY_LUAU, /GetDeviceListAsync/);
  assert.match(DEVICE_DISCOVERY_LUAU, /JSONEncode/);
  assert.match(DEVICE_RESET_LUAU, /StopSimulationAsync/);
  // "No device is active" is a normal state: both snippets must read without throwing.
  assert.match(DEVICE_DISCOVERY_LUAU, /local function read\(fn\)/);
  assert.match(DEVICE_DISCOVERY_LUAU, /state.active/);
  assert.match(DEVICE_RESET_LUAU, /local function read\(fn\)/);

  // A size Studio does not ship is created for the pass, then set active.
  const small = deviceApplyLuau(findDevice("phone-small"));
  balanced(small, "apply small phone");
  assert.match(small, /CreateDeviceAsync/);
  assert.match(small, /Width = 360/);
  assert.match(small, /Height = 640/);
  assert.match(small, /PixelDensity = 320/);
  assert.match(small, /DeviceForm = Enum\.DeviceForm\.Phone/);
  assert.match(small, /ScreenOrientation\.Portrait/);
  assert.match(small, /orientation left as it was/, "a refused rotation is reported, not hidden");

  // A size Studio ships reuses its own preset, so the emulator list and the pass agree.
  const preset = deviceApplyLuau(findDevice("phone-tall"));
  balanced(preset, "apply preset phone");
  assert.match(preset, /SetDeviceAsync\("iphone_14"\)/);
  assert.ok(!preset.includes("CreateDeviceAsync"), "a preset is not re-created");

  const landscape = deviceApplyLuau(findDevice("tablet-landscape"));
  assert.match(landscape, /SetDeviceAsync\("ipad_9th_generation"\)/);
  assert.match(landscape, /ScreenOrientation\.LandscapeLeft/);

  // Restoring removes only the devices the pass made, then puts the old device back.
  const restore = deviceResetLuau({ device: "hd_1080", orientation: "Enum.ScreenOrientation.LandscapeRight" });
  balanced(restore, "restore");
  assert.match(restore, /SF pass/);
  assert.match(restore, /SetDeviceAsync\(previous\)/);
  assert.match(restore, /"hd_1080"/);
  assert.match(restore, /"LandscapeRight"/);
  assert.match(DEVICE_RESET_LUAU, /StopSimulationAsync/, "no recorded device means stop emulating");
});

test("the audit measures the defects a device pass is supposed to catch", () => {
  for (const kind of [
    "offscreen",
    "past-edge",
    "clipped",
    "small-target",
    "unscrollable",
    "text-clipped",
    "text-truncated",
    "tiny-text",
    "unsafe-top",
    "fixed-size",
    "overlap",
  ]) {
    assert.ok(DEVICE_AUDIT_LUAU.includes(`"${kind}"`), `audit must report ${kind}`);
  }
  assert.match(DEVICE_AUDIT_LUAU, /MIN_TOUCH = 44/);
  assert.match(DEVICE_AUDIT_LUAU, /FindFirstChildOfClass\("PlayerGui"\)/);
  assert.match(DEVICE_AUDIT_LUAU, /ViewportSize/);
  assert.match(DEVICE_AUDIT_LUAU, /GetGuiInset/);
  assert.match(DEVICE_AUDIT_LUAU, /Run this in the Client datamodel/);
  assert.match(DEVICE_AUDIT_LUAU, /JSONEncode/);
  // Roblox's own mobile controls are not the project's UI, so they are skipped, not "fixed".
  assert.match(DEVICE_AUDIT_LUAU, /BUILT_IN/);
  assert.match(DEVICE_AUDIT_LUAU, /TouchGui/);
  assert.match(DEVICE_AUDIT_LUAU, /skipped/);
});

test("the pass block carries the matrix, the order of work and the reporting rule", () => {
  const block = devicePassBlock();
  for (const device of CORE_DEVICES) assert.ok(block.includes(device.label), `${device.label} missing from the block`);
  assert.ok(block.includes(DEVICE_AUDIT_LUAU), "the audit is part of the instructions");
  assert.match(block, /Device emulator/, "the manual fallback is spelled out");
  assert.match(block, /Never report a size as checked otherwise/);
  assert.match(block, /A size is verified only when the audit ran/);
  assert.match(block, /user_mouse_input/);
  assert.match(block, /screen_capture/);
  assert.match(block, /start_stop_play/);
  assert.match(block, /Stop the playtest, then reset the simulator/);
  assert.match(block, /capture_id/);
  assert.match(block, /not available while Studio is in Play mode/);
  assert.match(block, /reports the viewport it actually measured/);
  assert.match(block, /per profile|one row per profile/i);
  assert.equal(matrix_rows_once(block), true);
});

function matrix_rows_once(block) {
  // The matrix lists every profile exactly once, so a copy/paste edit that loses or repeats a row
  // is caught. The profile used as the worked example may also appear in the snippet below it.
  const matrix = block.split("Driving Studio's device simulator")[0];
  for (const device of DEVICE_MATRIX) {
    const hits = matrix.split(device.label).length - 1;
    assert.equal(hits, 1, `${device.label} appears ${hits} times in the matrix`);
  }
  const sample = deviceApplyLuau(findDevice("phone-tall"));
  assert.ok(block.includes(sample), "the worked example is the snippet the model is meant to run");
  return true;
}

test("the pack only costs context when the request is about devices", () => {
  const pack = TRAINING_PACKS.find((p) => p.name === "sf-device-pass");
  assert.ok(pack, "the pack must be registered");
  assert.match(pack.summary, /device/i);
  assert.equal(pack.body, devicePassBlock());
  assert.ok(trainingIndexLines().includes("sf-device-pass"));

  assert.match("test it on all devices", pack.triggers);
  assert.match("make the ui work on mobile", pack.triggers);
  assert.match("it breaks on my ipad in portrait", pack.triggers);
  assert.doesNotMatch("fix this DataStore bug", pack.triggers);

  const attached = autoTrainingBlock("run a device pass on the shop screen", []);
  assert.match(attached, /device pass/);
  assert.match(attached, /360×640/);
  // Switched off stays off: no listing, no auto-attach.
  assert.equal(autoTrainingBlock("run a device pass", ["sf-device-pass"]), "");
  assert.doesNotMatch(trainingIndexLines(["sf-device-pass"]), /sf-device-pass/);
});

test("device words and short continuations are recognised, chit-chat is not", () => {
  assert.equal(wantsDevicePass("check it on phones and tablets"), true);
  assert.equal(wantsDevicePass("it looks wrong on my console"), true);
  assert.equal(wantsDevicePass("fix the leaderboard"), false);
  // "do a pass on it" only means a device pass right after a device request.
  assert.equal(wantsDevicePass("do a pass on it", ["how does it look on a phone?"]), true);
  assert.equal(wantsDevicePass("do a pass on it", ["add a shop"]), false);
  assert.equal(wantsDevicePass(null), false);
  assert.equal(wantsDevicePass("   "), false);
  assert.equal(DEVICE_PASS_TRIGGERS.test("make it responsive"), true);
});

test("the prepared request names the profiles and the evidence rules", () => {
  const prompt = devicePassRequest("");
  for (const device of CORE_DEVICES) assert.ok(prompt.includes(device.label), `${device.label} missing`);
  assert.match(prompt, /re-audit that size/);
  assert.match(prompt, /capture/);
  assert.match(prompt, /still unverified/);
  assert.match(devicePassRequest("the shop screen"), /^Run a full device pass on the shop screen\./);
});

test("images are sent only to models that can take them", () => {
  assert.equal(modelAcceptsImages("claude-3-5-sonnet", true), true);
  assert.equal(modelAcceptsImages("claude-3-5-sonnet", false), false, "the provider's answer wins");
  assert.equal(modelAcceptsImages("accounts/fireworks/models/llama-v3-8b", false), false);
  assert.equal(modelAcceptsImages("gpt-4o-mini", undefined), true);
  assert.equal(modelAcceptsImages("meta/llama-3.1-70b-instruct", undefined), false);
  assert.equal(modelAcceptsImages("qwen/qwen2.5-vl-72b-instruct", undefined), true);

  const [openrouter] = mapModels([
    {
      id: "some/vision-model:free",
      pricing: { prompt: "0", completion: "0" },
      architecture: { input_modalities: ["text", "image"] },
    },
  ]);
  assert.equal(openrouter.vision, true);
  const [textOnly] = mapModels([{ id: "text/model", architecture: { input_modalities: ["text"] } }]);
  assert.equal(textOnly.vision, false);
  const [unknown] = mapModels([{ id: "mystery/model" }]);
  assert.equal(unknown.vision, undefined, "a provider that says nothing is not guessed at");
});
