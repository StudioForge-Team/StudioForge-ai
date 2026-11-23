import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ASK_USER_TOOL_DEF,
  BLOCKED_ROBLOX_AI_TOOLS,
  SEQUENTIAL_TOOLS,
  STUDIO_SYSTEM_PROMPT,
  STUDIO_TOOLSET,
  TOOL_LABELS,
  WRITE_TOOLS,
  changesPlace,
  MAX_TOOL_CHARS,
  clampToolOutput,
  describeToolOutcome,
  isCacheableRead,
  normalizeQuestionOptions,
  normalizeStudioArgs,
  requiresApproval,
  studioToolDefs,
  writeTarget,
  summarizeTool,
} from "../dist-electron/studioTools.js";

const raw = [
  // A supported tool with a studio_id the app injects, so the model must not see it.
  {
    name: "script_read",
    description: "Read a script",
    inputSchema: {
      type: "object",
      properties: {
        studio_id: { type: "string" },
        target_file: { type: "string" },
      },
      required: ["studio_id", "target_file"],
    },
  },
  // A device pass needs pixels and input simulation, so those are advertised too.
  {
    name: "screen_capture",
    description: "Screenshot",
    inputSchema: { type: "object", properties: { studio_id: { type: "string" }, target: { type: "string" } }, required: ["studio_id", "target"] },
  },
  // Roblox's AI mesh tool is present in Studio but must never be offered by this app.
  { name: "generate_mesh", description: "Generate a textured mesh", inputSchema: { type: "object", properties: { studio_id: { type: "string" }, textPrompt: { type: "string" }, segmentation: { type: "string" }, maxTriangles: { type: "number" } }, required: ["studio_id", "textPrompt"] } },
  { name: "get_studio_state", description: "Read the state", inputSchema: { type: "object", properties: { studio_id: { type: "string" } }, required: ["studio_id"] } },
];

test("only the curated Studio tools are offered to the model", () => {
  const defs = studioToolDefs(raw);
  assert.deepEqual(
    defs.map((d) => d.function.name),
    ["script_read", "screen_capture", "get_studio_state"],
  );
  assert.ok(defs.every((d) => STUDIO_TOOLSET.includes(d.function.name)));
  assert.equal(defs.some((d) => d.function.name === "generate_mesh"), false);
  const read = defs.find((d) => d.function.name === "script_read");
  assert.ok(read);
  assert.deepEqual(read.function.parameters.required, ["target_file"]);
  assert.equal("studio_id" in read.function.parameters.properties, false);
  assert.equal(BLOCKED_ROBLOX_AI_TOOLS.has("generate_mesh"), true);
  assert.equal(BLOCKED_ROBLOX_AI_TOOLS.has("generate_image"), true, "Studio's AI image tool must not shadow the app's own image tool");
});

test("a device pass can capture the screen and drive input, one call at a time", () => {
  for (const name of ["screen_capture", "user_mouse_input", "user_keyboard_input"]) {
    assert.ok(STUDIO_TOOLSET.includes(name), `${name} must be offered`);
    assert.equal(SEQUENTIAL_TOOLS.has(name), true, `${name} must not be batched with other reads`);
    assert.ok(TOOL_LABELS[name], `${name} needs a label for the step log`);
  }
  // A capture is read-only: it never needs approval, and it is not a write.
  assert.equal(WRITE_TOOLS.has("screen_capture"), false);
  assert.equal(requiresApproval("screen_capture", true), false);
  // Input simulation changes the running game, not the place, so it is not gated either.
  assert.equal(WRITE_TOOLS.has("user_mouse_input"), false);
  const capture = studioToolDefs(raw).find((d) => d.function.name === "screen_capture");
  assert.deepEqual(capture.function.parameters.required, ["target"], "the capture id stays a Studio argument");
  assert.match(summarizeTool("screen_capture", { capture_id: "ScreenCapture_2" }), /ScreenCapture_2/);
  assert.equal(STUDIO_TOOLSET.includes("subagent"), false, "Studio's secondary AI is not offered");
});

test("a screen capture never sends a half-specified camera", () => {
  const both = normalizeStudioArgs("screen_capture", {
    capture_id: "ScreenCapture_3",
    camera_position: [1, 2, 3],
    look_at_position: [0, 0, 0],
  });
  assert.deepEqual(both.camera_position, [1, 2, 3]);
  assert.deepEqual(both.look_at_position, [0, 0, 0]);

  for (const args of [
    { capture_id: "ScreenCapture_4", camera_position: [1, 2, 3] },
    { capture_id: "ScreenCapture_5", look_at_position: [0, 0, 0] },
    { capture_id: "ScreenCapture_6", camera_position: [1, 2], look_at_position: [0, 0, 0] },
    { capture_id: "ScreenCapture_7", camera_position: null, look_at_position: [0, 0, 0] },
  ]) {
    const normalized = normalizeStudioArgs("screen_capture", args);
    assert.equal("camera_position" in normalized, false);
    assert.equal("look_at_position" in normalized, false);
  }

  const missingId = normalizeStudioArgs("screen_capture", {});
  assert.equal(missingId.capture_id, "ScreenCapture_1");
});

test("only stable project reads are cached; runtime state and interaction stay live", () => {
  for (const name of ["script_read", "search_game_tree", "inspect_instance", "script_grep"]) assert.equal(isCacheableRead(name), true);
  for (const name of ["get_studio_state", "get_console_output", "start_stop_play", "screen_capture", "user_mouse_input", "multi_edit", "execute_luau", "generate_image"]) assert.equal(isCacheableRead(name), false);
  for (const name of ["get_studio_state", "get_console_output", "start_stop_play"]) assert.equal(SEQUENTIAL_TOOLS.has(name), true);
});

test("studio_id is injected by the app, not requested from the model", () => {
  const read = studioToolDefs(raw).find((d) => d.function.name === "script_read");
  assert.ok(read);
  assert.equal("studio_id" in read.function.parameters.properties, false);
  assert.deepEqual(read.function.parameters.required, ["target_file"]);
});

test("writes and code execution require approval", () => {
  for (const name of ["multi_edit", "execute_luau", "insert_asset"]) {
    assert.ok(WRITE_TOOLS.has(name), `${name} must be gated`);
  }
  for (const name of ["script_read", "search_game_tree", "get_console_output"]) {
    assert.equal(WRITE_TOOLS.has(name), false, `${name} is read-only`);
  }
});

test("only Edit-mode Luau is a saved-place write", () => {
  assert.equal(changesPlace("execute_luau", { datamodel_type: "Edit" }), true);
  assert.equal(changesPlace("execute_luau", {}), true);
  assert.equal(changesPlace("execute_luau", { datamodel_type: "Client" }), false);
  assert.equal(changesPlace("execute_luau", { datamodel_type: "server" }), false);
  assert.equal(changesPlace("multi_edit", {}), true);
  assert.equal(changesPlace("script_read", {}), false);
  assert.equal(requiresApproval("execute_luau", true), true, "runtime Luau still needs approval");
});

test("Studio argument normalization repairs the cases that used to look like uncertain writes", () => {
  assert.deepEqual(
    normalizeStudioArgs("execute_luau", { code: "return 1" }),
    { code: "return 1", datamodel_type: "Edit" },
  );
  assert.equal(normalizeStudioArgs("execute_luau", { code: "return 1", datamodel_type: "client" }).datamodel_type, "Client");
  assert.equal(normalizeStudioArgs("execute_luau", { code: "return 1", datamodel_type: "server" }).datamodel_type, "Server");
  assert.deepEqual(
    normalizeStudioArgs("search_game_tree", { path: "game.Workspace" }),
    { path: "Workspace", datamodel_type: "Edit" },
  );
  assert.equal(normalizeStudioArgs("search_game_tree", { path: "game.Workspace", datamodel_type: "edit" }).datamodel_type, "Edit");
  assert.equal(normalizeStudioArgs("search_game_tree", { path: "game.Workspace" }).path, "Workspace");
  assert.deepEqual(normalizeStudioArgs("multi_edit", { file_path: "game.ServerScriptService.Shop" }), { file_path: "game.ServerScriptService.Shop" });
});

test("sound and interface generation are labeled, and a UI insert is a gated Studio write", () => {
  assert.match(TOOL_LABELS.generate_sound, /sound/i);
  assert.match(TOOL_LABELS.generate_image, /image/i);
  assert.match(TOOL_LABELS.build_ui, /interface/i);
  assert.match(TOOL_LABELS.rig_3d_model, /rig/i);
  assert.equal(WRITE_TOOLS.has("generate_sound"), false, "rendering a local WAV does not change the place");
  assert.equal(WRITE_TOOLS.has("generate_image"), false, "rendering a local PNG does not change the place");
  assert.equal(WRITE_TOOLS.has("build_ui"), true, "inserting a ScreenGui changes the place");
  assert.equal(WRITE_TOOLS.has("rig_3d_model"), true, "inserting a rig changes the place");
  assert.equal(requiresApproval("rig_3d_model", true), true);
  assert.match(summarizeTool("rig_3d_model", { kind: "quadruped", prompt: "a red dragon" }), /quadruped: a red dragon/);
  assert.match(writeTarget("rig_3d_model", { kind: "quadruped", prompt: "a red dragon" }), /^rig:quadruped:a red dragon$/);
  assert.equal(requiresApproval("build_ui", true), true);
  assert.equal(requiresApproval("build_ui", false), false);
  assert.match(summarizeTool("generate_sound", { prompt: "heavy stone footstep" }), /heavy stone footstep/);
  assert.match(summarizeTool("generate_image", { prompt: "a cracked neon rune" }), /cracked neon rune/);
  assert.match(summarizeTool("build_ui", { kind: "shop", title: "Void Market" }), /shop interface: Void Market/);
  assert.equal(writeTarget("build_ui", { kind: "shop", title: "Void Market" }), "ui:shop:Void Market");
});

test("summaries describe the actual request", () => {
  assert.equal(summarizeTool("script_read", { target_file: "game.ServerScriptService.Main" }), "game.ServerScriptService.Main");
  assert.match(summarizeTool("multi_edit", { file_path: "game.Workspace.Script", edits: [{}, {}] }), /2 edits to game\.Workspace\.Script/);
  assert.match(summarizeTool("start_stop_play", { is_start: true }), /Start a playtest/);
});

test("completed and failed actions retain their targets in the activity record", () => {
  const edit = summarizeTool("multi_edit", { file_path: "game.ServerScriptService.Shop", edits: [{}] });
  assert.equal(describeToolOutcome(edit, "98 characters returned"), "1 edit to game.ServerScriptService.Shop — 98 characters returned");
  assert.equal(describeToolOutcome(edit, "Edit failed"), "1 edit to game.ServerScriptService.Shop — Edit failed");
  const read = summarizeTool("script_read", { target_file: "game.ServerScriptService.Shop" });
  assert.match(describeToolOutcome(read, "reused the result from earlier in this turn"), /game\.ServerScriptService\.Shop/);
  assert.equal(describeToolOutcome("", "result"), "result");
});

test("edits run directly unless the user turns the approval guard on", () => {
  for (const name of ["multi_edit", "execute_luau", "insert_asset"]) {
    assert.equal(requiresApproval(name, false), false, `${name} should not ask by default`);
    assert.equal(requiresApproval(name, undefined), false, `${name} should not ask on older settings`);
    assert.equal(requiresApproval(name, true), true, `${name} must ask when the guard is on`);
  }
  assert.equal(requiresApproval("script_read", true), false);
});

test("a refused edit is identified by the script it would change", () => {
  assert.equal(writeTarget("multi_edit", { file_path: "game.Workspace.Door" }), "script:game.Workspace.Door");
  assert.notEqual(writeTarget("multi_edit", { file_path: "game.Workspace.Door" }), writeTarget("multi_edit", { file_path: "game.Workspace.Window" }));
  assert.equal(writeTarget("execute_luau", {}), "execute_luau");
  assert.equal(writeTarget("insert_asset", { assetId: 123 }), "asset:123");
});

test("ask_user asks one question and allows a short optional choice list", () => {
  assert.equal(ASK_USER_TOOL_DEF.function.name, "ask_user");
  assert.deepEqual(ASK_USER_TOOL_DEF.function.parameters.required, ["question"]);
});

test("question options are trimmed, deduplicated and capped", () => {
  assert.deepEqual(normalizeQuestionOptions(["  Blue ", "Green", "Blue", "", 4, "Red", "Gold", "Pink"]), [
    "Blue",
    "Green",
    "Red",
    "Gold",
  ]);
  assert.deepEqual(normalizeQuestionOptions("not an array"), []);
  assert.equal(normalizeQuestionOptions(["x".repeat(200)])[0].length, 80);
});

test("large tool output passes through whole, and only a runaway one is trimmed", () => {
  // A real script or tree is far smaller than this and must not be shortened.
  const normal = "HEAD" + "x".repeat(90_000) + "TAIL";
  assert.equal(clampToolOutput(normal), normal);

  const runaway = "HEAD" + "x".repeat(1_200_000) + "TAIL";
  const out = clampToolOutput(runaway);
  assert.ok(out.length < 1_050_000, "runaway output must stay bounded");
  assert.ok(out.startsWith("HEAD"));
  assert.ok(out.endsWith("TAIL"));
  assert.match(out, /characters omitted/);
  // The omission notice can make a barely oversized result longer than the original.
  const boundary = "x".repeat(MAX_TOOL_CHARS + 1);
  assert.ok(clampToolOutput(boundary).length > boundary.length);
  assert.match(clampToolOutput(boundary), /characters omitted/);
});

test("the Studio prompt offers primitives and generated meshes as valid routes", () => {
  // A simple prop is allowed to be either: live Part shapes or a generated mesh. The model just
  // has to know both exist, and to say which one it used.
  assert.match(STUDIO_SYSTEM_PROMPT, /live primitives/);
  assert.match(STUDIO_SYSTEM_PROMPT, /WedgePart/);
  assert.match(STUDIO_SYSTEM_PROMPT, /generate_3d_model/);
  assert.match(STUDIO_SYSTEM_PROMPT, /Either route is valid/);
});
