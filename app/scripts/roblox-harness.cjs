#!/usr/bin/env node
/**
 * End-to-end proof for the weak-model Roblox path.
 *
 * It drives the same pieces the chat loop uses:
 *   parseToolArguments -> prepareStudioRequest -> RobloxBridge -> fake Studio over SF_MCP_COMMAND
 * and checks that repaired Luau reaches Studio while known-broken writes are refused before the
 * bridge. The fake Studio records every call and rejects any write that still contains a known
 * bad pattern. Run with: npm run harness:roblox
 */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { RobloxBridge, studioLaunchFromEnv } = require("../dist-electron/roblox.js");
const { extractTextToolCalls, parseToolArguments } = require("../dist-electron/toolCallText.js");
const { prepareStudioRequest } = require("../dist-electron/studioRequest.js");
const { STUDIO_TOOLSET } = require("../dist-electron/studioTools.js");
const { preflightLuau, studioWriteContext } = require("../dist-electron/luauPreflight.js");
const { ROBLOX_RECIPES, robloxTurnGuidance, selectRobloxRecipes } = require("../dist-electron/robloxRecipes.js");
const { buildGuidance } = require("../dist-electron/chatMode.js");
const { repairToolName, textToolAliases } = require("../dist-electron/toolCallRepair.js");

const model = require("./fake-weak-model.cjs");
const fakeStudio = path.join(__dirname, "fake-studio-mcp.cjs");
const logPath = path.join(os.tmpdir(), `sf-roblox-harness-${process.pid}.jsonl`);
fs.writeFileSync(logPath, "");
process.env.SF_MCP_COMMAND = process.execPath;
// The log path travels as an argument: the MCP SDK does not pass custom env vars to the child.
process.env.SF_MCP_ARGS = `${fakeStudio} ${logPath}`;
process.env.FAKE_STUDIO_LOG = logPath;

const offered = new Set([
  ...STUDIO_TOOLSET,
  "load_skill",
  "ask_user",
  "build_ui",
  "rig_3d_model",
  "insert_3d_model",
  "generate_image",
  "generate_sound",
  "generate_3d_model",
]);

function studioCalls() {
  if (!fs.existsSync(logPath)) return [];
  return fs.readFileSync(logPath, "utf8")
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .filter((entry) => entry.kind === "call");
}

function recipeScriptCode(id, index = 0) {
  const recipe = ROBLOX_RECIPES.find((entry) => entry.id === id);
  assert(recipe, `missing recipe ${id}`);
  const part = recipe.scripts[index];
  assert(part, `missing script ${index} in ${id}`);
  return part.code;
}

function fillRecipe(value) {
  if (typeof value === "string") {
    return value
      .replace("__DATASTORE_RECIPE__", recipeScriptCode("datastore-currency"))
      .replace("__SERVER_RECIPE__", recipeScriptCode("server-authority"))
      .replace("__GUI_CLIENT__", recipeScriptCode("gui-button", 0))
      .replace("__GUI_SERVER__", recipeScriptCode("gui-button", 1))
      .replace("__MOTION_RECIPE__", recipeScriptCode("part-motion", 0))
      .replace("__COMBAT_SERVER__", recipeScriptCode("combat-hit", 0))
      .replace("__COMBAT_CLIENT__", recipeScriptCode("combat-hit", 1));
  }
  if (Array.isArray(value)) return value.map(fillRecipe);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, fillRecipe(entry)]));
  }
  return value;
}

function checkLuau(code, context, fullScript, label) {
  const check = preflightLuau(code, context);
  assert.equal(check.fixes.length, 0, `${label}: repaired code still needs repairs: ${check.fixes.join("; ")}`);
  if (fullScript) assert.equal(check.errors.length, 0, `${label}: ${check.errors[0]}`);
  assert(!/(^|[^\w.:])wait\s*\(/.test(code), `${label}: bare wait( reached Studio`);
  assert(!/game\.Workspace/.test(code), `${label}: game.Workspace reached Studio`);
  assert(!/:\s*connect\s*\(/.test(code), `${label}: :connect( reached Studio`);
  assert(!/```/.test(code), `${label}: a markdown fence reached Studio`);
}

function checkCall(call, prepared, label) {
  assert.equal(call.accepted, true, `${label}: the fake Studio rejected the call: ${call.reason}`);
  assert.equal(call.tool, prepared.name, `${label}: wrong tool reached Studio`);
  assert.equal(call.args.studio_id, "fake-studio", `${label}: the bridge did not target the fake Studio`);

  if (prepared.name === "execute_luau") {
    assert.equal(call.args.datamodel_type, prepared.args.datamodel_type, `${label}: datamodel_type changed`);
    checkLuau(call.args.code, call.args.datamodel_type, true, label);
    return;
  }

  assert.equal(prepared.name, "multi_edit", `${label}: expected a script edit`);
  assert.equal(call.args.datamodel_type, "Edit", `${label}: multi_edit reached Studio without Edit`);
  assert(typeof call.args.file_path === "string" && call.args.file_path.length > 0, `${label}: no file_path`);
  assert(Array.isArray(call.args.edits) && call.args.edits.length > 0, `${label}: no edits`);
  const fullScript = call.args.edits.length === 1 && call.args.edits[0].old_string === "";
  const context = studioWriteContext("multi_edit", call.args);
  for (const edit of call.args.edits) {
    checkLuau(edit.new_string, context, fullScript, label);
  }
}

async function main() {
  const bridge = new RobloxBridge(studioLaunchFromEnv());
  const paired = await bridge.connect();
  assert.equal(paired.status, "connected", `the fake Studio did not pair: ${JSON.stringify(paired)}`);
  console.log(`fake Studio paired through SF_MCP_COMMAND (${path.basename(fakeStudio)})`);

  let accepted = 0;
  let refused = 0;
  let repaired = 0;

  for (const scenario of model.scenarios) {
    const parsed = parseToolArguments(scenario.rawArguments, false);
    assert(parsed.ok, `${scenario.label}: the fake model sent arguments the app cannot parse`);
    const args = fillRecipe(parsed.args);
    const before = studioCalls().length;
    const prepared = prepareStudioRequest(scenario.rawName, args, offered);
    const expectedName = scenario.rawName === "run_luau" ? "execute_luau"
      : scenario.rawName === "edit_script" ? "multi_edit"
        : scenario.rawName;
    assert.equal(prepared.name, expectedName, `${scenario.label}: nickname was not repaired`);

    if (scenario.expect === "refused") {
      assert(prepared.errors.length > 0, `${scenario.label}: a known-broken write was not refused`);
      const after = studioCalls().length;
      assert.equal(after, before, `${scenario.label}: a refused write still reached Studio`);
      refused += 1;
      console.log(`REFUSED  ${scenario.label}\n         ${prepared.errors[0]}`);
      continue;
    }

    assert.equal(prepared.errors.length, 0, `${scenario.label}: ${prepared.errors[0]}`);
    if (prepared.preflightFixes.length > 0 || prepared.argNotes.length > 0) repaired += 1;
    if (prepared.preflightFixes.length > 0) {
      assert(prepared.modelNote.includes("[StudioForge preflight]"), `${scenario.label}: the repair note is missing`);
    }

    const rich = await bridge.callStudioToolRich(prepared.name, prepared.args);
    assert(rich.text.length > 0, `${scenario.label}: Studio returned no result text`);
    const after = studioCalls();
    assert.equal(after.length, before + 1, `${scenario.label}: the call did not reach Studio exactly once`);
    const call = after[after.length - 1];
    checkCall(call, prepared, scenario.label);

    if (scenario.label.startsWith("CFrame assigned")) {
      assert(call.args.code.includes(").Position -- move it"), "the trailing comment was corrupted by the Position repair");
    }
    if (scenario.label.startsWith("wrong tool name")) {
      assert(call.args.code.includes("task.wait(0.5)"), "wait() did not become task.wait()");
      assert(call.args.code.includes("workspace.Coin"), "game.Workspace did not become workspace");
      assert(call.args.code.includes(":Connect("), ":connect() did not become :Connect()");
    }
    if (scenario.recipe) {
      assert.equal(call.args.edits[0].new_string, recipeScriptCode(scenario.recipe, scenario.recipeIndex ?? 0), `${scenario.label}: the recipe changed on the way to Studio`);
      assert.equal(prepared.preflightFixes.length, 0, `${scenario.label}: a correct recipe needed repairs`);
    }
    accepted += 1;
    console.log(`ACCEPTED ${scenario.label} -> ${prepared.name} (${prepared.preflightFixes.length} Luau repairs, ${prepared.argNotes.length} argument repairs)`);
  }

  // A tool call printed as text is a common weak-model failure. The same repair path must recover it.
  const printed = 'I will run run_luau{"luau":"print(1)","mode":"Edit"} now.';
  const textNames = new Set([...offered, ...textToolAliases(offered)]);
  const recovered = extractTextToolCalls(printed, textNames);
  assert.equal(recovered.calls.length, 1, "a printed tool call was not recovered");
  const recoveredArgs = JSON.parse(recovered.calls[0].arguments);
  const recoveredName = repairToolName(recovered.calls[0].name, offered);
  assert.equal(recoveredName, "execute_luau", "a printed nickname was not mapped");
  const textPrepared = prepareStudioRequest(recoveredName, recoveredArgs, offered);
  assert.equal(textPrepared.errors.length, 0, "a printed valid call was refused");
  const beforeText = studioCalls().length;
  const textResult = await bridge.callStudioToolRich(textPrepared.name, textPrepared.args);
  assert(textResult.text.length > 0, "a recovered text call returned no result text");
  assert.equal(studioCalls().length, beforeText + 1, "a recovered text call did not reach Studio");
  accepted += 1;
  console.log("ACCEPTED printed run_luau{...} -> execute_luau");

  // Prompt assembly: the fixed request must receive the copyable recipes and the Build contract
  // must point at them. main.ts must interpolate the same function, not a lookalike.
  const guidance = robloxTurnGuidance(model.request);
  assert(guidance.includes("Copyable Roblox recipes"), "the recipe block header is missing");
  assert(guidance.includes("Saved currency"), "the DataStore recipe is missing from the fixed request");
  assert(guidance.includes("part that moves"), "the motion recipe is missing from the fixed request");
  assert(guidance.includes("```lua"), "the recipe code fence is missing");
  assert(guidance.includes(recipeScriptCode("datastore-currency")), "the DataStore recipe body is not copyable in the prompt");
  assert(guidance.includes(recipeScriptCode("touch-currency")), "the touch-currency recipe body is not copyable in the prompt");
  assert(guidance.includes(recipeScriptCode("part-motion", 0)), "the loop recipe body is not copyable in the prompt");
  assert(guidance.includes(recipeScriptCode("part-motion", 1)), "the touch recipe body is not copyable in the prompt");
  const guiGuidance = robloxTurnGuidance("Add a GUI button that claims a reward");
  assert(guiGuidance.includes(recipeScriptCode("gui-button", 0)), "the GUI request does not receive the GUI LocalScript");
  assert(guiGuidance.includes(recipeScriptCode("gui-button", 1)), "the GUI request does not receive the GUI server Script");
  assert(robloxTurnGuidance("Make a secure shop purchase with a remote").includes(recipeScriptCode("server-authority")), "the server-authority request does not receive its recipe");
  assert.deepEqual(selectRobloxRecipes(model.request).map((recipe) => recipe.id), ["datastore-currency", "touch-currency", "part-motion"]);
  assert(/copyable Roblox recipe/i.test(buildGuidance("Build")), "the Build contract does not reference the recipes");

  const mainSource = fs.readFileSync(path.join(__dirname, "..", "electron", "main.ts"), "utf8");
  assert(mainSource.includes("robloxTurnGuidanceForMode(requestedMode, recentUser"), "main.ts does not build the recipe guidance from the request");
  assert(mainSource.includes("${robloxGuidance ?"), "main.ts does not put the recipe guidance into the system prompt");
  console.log("PROMPT   fixed request receives the DataStore, touch-currency and motion recipes; the Build contract points at them");

  await bridge.disconnect();
  fs.rmSync(logPath, { force: true });
  console.log(`\n${accepted} valid calls reached Studio, ${refused} broken writes refused, ${repaired} calls carried visible repairs.`);
  console.log("HARNESS PASS");
}

main().catch(async (error) => {
  console.error(`HARNESS FAIL: ${error instanceof Error ? error.message : String(error)}`);
  if (fs.existsSync(logPath)) {
    console.error("Studio log:");
    console.error(fs.readFileSync(logPath, "utf8").trim() || "(empty)");
    fs.rmSync(logPath, { force: true });
  }
  process.exit(1);
});
