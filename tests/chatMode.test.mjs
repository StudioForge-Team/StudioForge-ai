import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeChatMode, planModeGuidance, toolAllowedInMode } from "../dist-electron/chatMode.js";

test("Plan mode keeps reads and questions, but blocks every place-changing or generated side effect", () => {
  for (const name of ["get_studio_state", "search_game_tree", "inspect_instance", "script_read", "screen_capture", "http_get", "ask_user", "load_skill"]) {
    assert.equal(toolAllowedInMode(name, "Plan"), true, `${name} should be allowed in Plan`);
  }
  for (const name of ["multi_edit", "execute_luau", "insert_asset", "build_ui", "rig_3d_model", "start_stop_play", "user_mouse_input", "user_keyboard_input", "generate_3d_model", "generate_image", "generate_sound"]) {
    assert.equal(toolAllowedInMode(name, "Plan"), false, `${name} should be blocked in Plan`);
  }
  assert.equal(toolAllowedInMode("execute_luau", "Build"), true);
});

test("an unknown or missing mode falls back to Build", () => {
  assert.equal(normalizeChatMode(undefined), "Build");
  assert.equal(normalizeChatMode("plan"), "Build");
  assert.equal(normalizeChatMode("Plan"), "Plan");
});

test("Plan guidance tells the model not to claim changes were made", () => {
  assert.match(planModeGuidance("Plan"), /read-only tools/);
  assert.match(planModeGuidance("Plan"), /Do not modify Studio/);
  assert.equal(planModeGuidance("Build"), "");
});
