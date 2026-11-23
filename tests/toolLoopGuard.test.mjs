import { test } from "node:test";
import assert from "node:assert/strict";
import { advanceRound, continuationPrompt, emptyLoopState, exhaustedMessage, LOOP_LIMITS, looksLikeStudioBuildRequest, missingWorkPrompt, WriteRecoveryGuard, WriteRecoveryRegistry } from "../dist-electron/toolLoopGuard.js";

test("a build request that ends without a write is pushed to do the work", () => {
  assert.equal(looksLikeStudioBuildRequest("make a bloody ragdoll physics game, use all of the granted tools if needed"), true);
  assert.equal(looksLikeStudioBuildRequest("fix the studioforge ai not this bro"), true);
  assert.equal(looksLikeStudioBuildRequest("add a health bar to the HUD"), true);
  assert.equal(looksLikeStudioBuildRequest("what does this script do?"), false);
  assert.equal(looksLikeStudioBuildRequest("why is the door script erroring?"), false);
  assert.equal(looksLikeStudioBuildRequest(""), false);
  assert.match(missingWorkPrompt(), /actually did it/);
});

test("a cut-off reply mid-build is told to keep calling tools, not to finish prose", () => {
  const building = continuationPrompt(true);
  assert.match(building, /call the next Studio tool now/);
  assert.match(building, /worker|work|mid-build/i);
  assert.doesNotMatch(building, /finish the answer/);
  const answering = continuationPrompt(false);
  assert.match(answering, /finish the answer/);
});

test("uncertain writes survive new turns in the same Studio window only", () => {
  const registry = new WriteRecoveryRegistry();
  const firstTurn = registry.forStudio("studio-a");
  firstTurn.recordFailure("multi_edit", "edit Shop", { file_path: "game.ServerScriptService.Shop" });
  const nextTurn = registry.forStudio("studio-a");
  assert.equal(nextTurn, firstTurn);
  assert.equal(nextTurn.needsFreshInspection(), true);
  assert.match(nextTurn.messageFor("execute_luau", true), /Shop/);
  assert.equal(registry.forStudio("studio-b").messageFor("execute_luau", true), null);
  nextTurn.recordInspection("script_read", { target_file: "game.ServerScriptService.Shop" });
  assert.equal(firstTurn.needsFreshInspection(), false);
});

test("reads become stale when another turn starts a write or changes play state", () => {
  const registry = new WriteRecoveryRegistry();
  const first = registry.forStudio("studio-a");
  const second = registry.forStudio("studio-a");
  const before = first.readStamp();
  assert.equal(first.isReadCurrent(before), true);
  assert.equal(second.beginWrite(), true);
  assert.equal(first.readStamp(), null);
  assert.equal(first.isReadCurrent(before), false);
  second.endWrite();
  assert.equal(first.isReadCurrent(before), false);
  const after = first.readStamp();
  assert.equal(first.isReadCurrent(after), true);
  second.invalidateReads();
  assert.equal(first.isReadCurrent(after), false);
  assert.equal(registry.forStudio("studio-b").isReadCurrent(before), true);
});

test("a read begun during or before an uncertain write cannot clear recovery", () => {
  const guard = new WriteRecoveryGuard();
  const before = guard.readStamp();
  assert.equal(guard.beginWrite(), true);
  const during = guard.readStamp();
  guard.recordFailure("multi_edit", "edit Shop", { file_path: "game.ServerScriptService.Shop" });
  guard.endWrite();
  assert.equal(guard.isReadCurrent(before), false);
  assert.equal(guard.isReadCurrent(during), false);
  const fresh = guard.readStamp();
  assert.equal(guard.isReadCurrent(fresh), true);
  guard.recordInspection("script_read", { target_file: "game.ServerScriptService.Shop" });
  assert.equal(guard.needsFreshInspection(), false);
});

test("an in-flight write cannot be replaced or cleared by an early inspection", () => {
  const guard = new WriteRecoveryGuard();
  assert.equal(guard.beginWrite(), true);
  assert.equal(guard.beginWrite(), false);
  guard.recordFailure("multi_edit", "edit Shop", { file_path: "game.ServerScriptService.Shop" });
  guard.recordInspection("script_read", { target_file: "game.ServerScriptService.Shop" });
  assert.match(guard.messageFor("multi_edit", true), /still in progress/);
  guard.endWrite();
  assert.match(guard.messageFor("multi_edit", true), /partially applied/);
  guard.recordInspection("script_read", { target_file: "game.ServerScriptService.Shop" });
  assert.equal(guard.messageFor("multi_edit", true), null);
});

test("a successful write remains pending until the matching script is read back", () => {
  const guard = new WriteRecoveryGuard();
  guard.recordSuccess("multi_edit", "1 edit to game.ServerScriptService.Shop", { file_path: "game.ServerScriptService.Shop" });
  assert.equal(guard.needsFreshInspection(), true);
  assert.match(guard.messageFor("multi_edit", true), /not verified yet/);
  guard.recordInspection("script_read", { target_file: "game.ServerScriptService.Other" });
  assert.equal(guard.needsFreshInspection(), true);
  guard.recordInspection("script_read", { target_file: "game.ServerScriptService.Shop", start_line_one_indexed: 1 });
  assert.equal(guard.needsFreshInspection(), true);
  guard.recordInspection("script_read", { target_file: "game.ServerScriptService.Shop" }, false);
  assert.equal(guard.needsFreshInspection(), true);
  guard.recordInspection("script_read", { target_file: "ServerScriptService.Shop" });
  assert.equal(guard.needsFreshInspection(), false);
});

test("a recovery warning comes with a safe automatic inspection plan", () => {
  const edit = new WriteRecoveryGuard();
  edit.recordSuccess("multi_edit", "1 edit to game.ServerScriptService.Shop", { file_path: "game.ServerScriptService.Shop" });
  const scriptPlan = edit.recoveryInspection();
  assert.equal(scriptPlan.name, "script_read");
  assert.deepEqual(scriptPlan.args, { target_file: "game.ServerScriptService.Shop", should_read_entire_file: true });
  edit.recordInspection(scriptPlan.name, scriptPlan.args);
  assert.equal(edit.needsFreshInspection(), false);
  assert.equal(edit.recoveryInspection(), null);

  const ui = new WriteRecoveryGuard();
  ui.recordSuccess("build_ui", "ui:shop:Void", { kind: "shop", title: "Void" });
  assert.deepEqual(ui.recoveryInspection().args, { datamodel_type: "Edit", path: "StarterGui", max_depth: 2, head_limit: 100 });

  const world = new WriteRecoveryGuard();
  world.recordFailure("execute_luau", "Run Luau in Edit mode", {});
  const worldPlan = world.recoveryInspection();
  assert.deepEqual(worldPlan.args, { datamodel_type: "Edit", path: "Workspace", max_depth: 2, head_limit: 100 });
  world.recordInspection(worldPlan.name, worldPlan.args);
  assert.equal(world.needsFreshInspection(), false);

  const busy = new WriteRecoveryGuard();
  busy.beginWrite();
  assert.equal(busy.recoveryInspection(), null);
});

test("an insert_asset recovery inspection targets its real parent, not the whole game", () => {
  const guard = new WriteRecoveryGuard();
  guard.recordSuccess("insert_asset", "Insert asset 123 into game.Workspace.Props", { assetId: 123, parentPath: "game.Workspace.Props" });
  const plan = guard.recoveryInspection();
  assert.equal(plan.name, "search_game_tree");
  assert.equal(plan.args.datamodel_type, "Edit");
  assert.equal(plan.args.path, "Workspace.Props");
  assert.equal(plan.args.max_depth, 2);
  assert.equal(plan.args.head_limit, 100);
  guard.recordInspection(plan.name, plan.args);
  assert.equal(guard.needsFreshInspection(), false);
});

test("a successful world write requires a scene inspection", () => {
  const guard = new WriteRecoveryGuard();
  guard.recordSuccess("execute_luau", "Run Luau in Edit mode", {});
  guard.recordInspection("get_studio_state", {});
  assert.equal(guard.needsFreshInspection(), true);
  guard.recordInspection("search_game_tree", { path: "ReplicatedStorage" });
  assert.equal(guard.needsFreshInspection(), false);
});

test("a failed script write blocks writes until the affected script is read", () => {
  const guard = new WriteRecoveryGuard();
  assert.equal(guard.messageFor("multi_edit", true), null);
  guard.recordFailure("multi_edit", "1 edit to game.ServerScriptService.Shop", { file_path: "game.ServerScriptService.Shop" });
  assert.match(guard.messageFor("multi_edit", true), /may have partially applied/);
  assert.equal(guard.messageFor("script_read", false), null);
  guard.recordInspection("get_console_output", {});
  guard.recordInspection("script_read", { target_file: "game.ServerScriptService.Other" });
  assert.match(guard.messageFor("execute_luau", true), /script_read/);
  guard.recordInspection("script_read", { target_file: "ServerScriptService.Shop" });
  assert.equal(guard.messageFor("multi_edit", true), null);
});

test("partial or truncated script reads cannot clear an uncertain edit", () => {
  const guard = new WriteRecoveryGuard();
  const target_file = "game.ServerScriptService.Shop";
  guard.recordFailure("multi_edit", "edit Shop", { file_path: target_file });
  guard.recordInspection("script_read", { target_file, should_read_entire_file: false, start_line_one_indexed: 1, end_line_one_indexed_inclusive: 20 });
  assert.match(guard.messageFor("multi_edit", true), /entire affected script/);
  guard.recordInspection("script_read", { target_file, start_line_one_indexed: 1 });
  assert.ok(guard.needsFreshInspection());
  guard.recordInspection("script_read", { target_file, should_read_entire_file: true }, false);
  assert.ok(guard.needsFreshInspection());
  guard.recordInspection("script_read", { target_file, should_read_entire_file: true }, true);
  assert.equal(guard.messageFor("multi_edit", true), null);
});

test("a failed world command requires a real inspection before further writes", () => {
  const guard = new WriteRecoveryGuard();
  guard.recordFailure("execute_luau", "Run Luau in Edit mode", {});
  guard.recordInspection("get_studio_state", {});
  assert.match(guard.messageFor("insert_asset", true), /was not run/);
  guard.recordInspection("inspect_instance", { path: "Workspace" });
  assert.equal(guard.messageFor("insert_asset", true), null);
});

/** One round that learned something new, the normal case. */
function productive(s) {
  const before = s.progress;
  s.progress++;
  return advanceRound(s, before);
}

test("a long productive turn is never cut short", () => {
  const s = emptyLoopState();
  for (let round = 0; round < LOOP_LIMITS.rounds; round++) assert.equal(productive(s), null);
  assert.equal(s.stalled, 0);
  assert.equal(s.progress, LOOP_LIMITS.rounds);
  // The ceiling is far beyond any real turn.
  assert.ok(LOOP_LIMITS.rounds >= 1000);
});

test("a stall is corrected, not fatal, and the turn keeps going", () => {
  const s = emptyLoopState();
  let outcome = null;
  for (let round = 0; round < LOOP_LIMITS.stalled; round++) {
    outcome = advanceRound(s, s.progress);
    if (round < LOOP_LIMITS.stalled - 1) assert.equal(outcome, null);
  }
  assert.equal(outcome.action, "nudge");
  assert.equal(outcome.reason, "stalled");
  assert.match(outcome.message, /different route/);
  assert.equal(s.stalled, 0, "the counter resets so the next rounds get a fair chance");
  assert.equal(s.corrections, 1);
});

test("repeated dead ends stop only after several corrections", () => {
  const s = emptyLoopState();
  let outcome = null;
  let nudges = 0;
  for (let cycle = 0; cycle < LOOP_LIMITS.corrections; cycle++) {
    for (let round = 0; round < LOOP_LIMITS.stalled; round++) outcome = advanceRound(s, s.progress);
    assert.equal(outcome.action, "nudge");
    nudges++;
  }
  assert.equal(nudges, LOOP_LIMITS.corrections);
  for (let round = 0; round < LOOP_LIMITS.stalled; round++) outcome = advanceRound(s, s.progress);
  assert.equal(outcome.action, "stop");
  assert.match(outcome.message, /only repeated information/);
});

test("real progress ends the dead end and clears the corrections", () => {
  const s = emptyLoopState();
  for (let i = 0; i < LOOP_LIMITS.stalled; i++) advanceRound(s, s.progress);
  assert.equal(s.corrections, 1);
  assert.equal(productive(s), null);
  assert.equal(s.corrections, 0);
  assert.equal(s.stalled, 0);
});

test("failed calls are corrected before they stop the turn", () => {
  const s = emptyLoopState();
  s.failedCalls = LOOP_LIMITS.failedCalls;
  s.lastFailure = "Studio is not connected";
  const first = advanceRound(s, s.progress);
  assert.equal(first.action, "nudge");
  assert.equal(first.reason, "failed");
  assert.match(first.message, /Studio is not connected/);
  assert.equal(s.failedCalls, 0, "the streak resets so the next attempt is allowed");

  let outcome = first;
  for (let i = 0; i < LOOP_LIMITS.corrections; i++) {
    s.failedCalls = LOOP_LIMITS.failedCalls;
    outcome = advanceRound(s, s.progress);
  }
  assert.equal(outcome.action, "stop");
  assert.match(outcome.message, /no progress/);
});

test("one success between failures prevents the failure stop", () => {
  const s = emptyLoopState();
  s.failedCalls = LOOP_LIMITS.failedCalls - 1;
  // A successful call resets the streak the same way the loop does.
  s.progress++;
  s.failedCalls = 0;
  assert.equal(productive(s), null);
  assert.equal(s.failedCalls, 0);
});

test("the budget message reports the real ceiling, which is effectively infinite", () => {
  assert.match(exhaustedMessage(), new RegExp(LOOP_LIMITS.rounds.toLocaleString()));
  assert.ok(LOOP_LIMITS.rounds >= 1000, "a normal turn must never reach the ceiling");
});
