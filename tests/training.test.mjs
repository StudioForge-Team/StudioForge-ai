import { test } from "node:test";
import assert from "node:assert/strict";
import {
  TRAINING_PACKS,
  autoTrainingBlock,
  enabledTrainingPacks,
  findTrainingPack,
  trainingIndexLines,
} from "../dist-electron/training.js";
import { uiForTurn, uiPromptBlock } from "../dist-electron/uiPlaybook.js";

/**
 * A subject pack is reference prose and stays small. A procedure pack is a scripted pass whose
 * Luau harness has to travel with it, so it is allowed more room — still bounded.
 */
const PROCEDURE_PACKS = new Set(["sf-device-pass"]);
const bodyLimit = (name) => (PROCEDURE_PACKS.has(name) ? 20000 : 4000);

test("every pack has a unique reserved name, a short summary and real instructions", () => {
  const names = new Set();
  for (const pack of TRAINING_PACKS) {
    assert.match(pack.name, /^sf-[a-z-]+$/, pack.name);
    assert.equal(names.has(pack.name), false, `duplicate ${pack.name}`);
    names.add(pack.name);
    assert.ok(pack.summary.length > 15 && pack.summary.length <= 100, pack.name);
    assert.ok(pack.body.length > 800, `${pack.name} body is too thin`);
    assert.ok(pack.body.length <= bodyLimit(pack.name), `${pack.name} is too large: ${pack.body.length}`);
  }
  assert.ok(TRAINING_PACKS.length >= 6, `${TRAINING_PACKS.length} packs`);
  const procedure = TRAINING_PACKS.find((p) => p.name === "sf-device-pass");
  assert.ok(procedure.body.length > 4000, "the device pass carries its harness, so it is a procedure pack");
});

test("every subject pack keeps the teaching structure that makes it useful", () => {
  for (const pack of TRAINING_PACKS) {
    if (PROCEDURE_PACKS.has(pack.name)) continue;
    const start = pack.body.indexOf("Start here:");
    const failures = pack.body.indexOf("Common failures");
    const ship = pack.body.indexOf("Ship check");
    assert.ok(start >= 0, `${pack.name} needs a Start here decision`);
    assert.ok(failures > start, `${pack.name} needs Common failures after Start here`);
    assert.ok(ship > failures, `${pack.name} needs a Ship check after Common failures`);
    assert.ok(pack.body.length <= bodyLimit(pack.name), `${pack.name} is over its budget`);
  }
});

test("the index names every pack once, in one compact line", () => {
  const line = trainingIndexLines();
  assert.equal(line.split("\n").length, 1);
  for (const pack of TRAINING_PACKS) assert.equal(line.split(pack.name).length - 1, 1, pack.name);
  // Short tags give the model enough routing context without sending every full summary.
  assert.ok(line.includes("DataStore, locks"));
  assert.ok(line.includes("bones, Motor6D"));
  // The index is paid on every request, so it must stay far below the full summaries.
  const summaries = TRAINING_PACKS.reduce((n, p) => n + p.summary.length, 0);
  assert.ok(line.length < summaries * 0.65, `${line.length} vs ${summaries}`);
  assert.ok(line.length < 1000, `${line.length} characters`);
});

test("a subject match attaches depth and an unrelated request attaches nothing", () => {
  assert.match(autoTrainingBlock("my DataStore keeps failing when a player rejoins"), /session lock/i);
  assert.match(autoTrainingBlock("the remote event lets exploiters give themselves coins"), /RemoteEvent/);
  assert.match(autoTrainingBlock("the game lags when 20 players join"), /MicroProfiler/);
  assert.match(autoTrainingBlock("add a modal with tabs and a toast"), /Component patterns/);
  assert.match(autoTrainingBlock("make the panel fade in smoothly"), /Motion that reads/);
  assert.match(autoTrainingBlock("the shop is tiny on phones"), /Reflow, do not shrink/);
  assert.match(autoTrainingBlock("make the sword deal 20 damage"), /server decides every hit/i);
  assert.match(autoTrainingBlock("my NPC cannot pathfind around a wall"), /PathfindingService/);
  assert.match(autoTrainingBlock("add a game pass that gives double coins"), /ProcessReceipt/);
  assert.match(autoTrainingBlock("the music is too loud"), /SoundGroups/);
  assert.match(autoTrainingBlock("make a walk cycle animation"), /Animator/);
  assert.match(autoTrainingBlock("rig my knight and add bones"), /Motor6D constraints/);
  assert.match(autoTrainingBlock("rig and animate a walk cycle"), /Rigging a Roblox model[\s\S]*Animation that replicates/);
  assert.match(autoTrainingBlock("stop speed hackers from teleporting"), /Rate limit|Movement checks/i);
  assert.match(autoTrainingBlock("write a test plan for this feature"), /acceptance criteria/i);
  assert.match(autoTrainingBlock("balance the coin economy"), /source of currency/i);
  assert.match(autoTrainingBlock("my car flips over when I turn"), /centre of mass/i);
  assert.equal(autoTrainingBlock("what is the weather today"), "");
  assert.equal(autoTrainingBlock(""), "");
});

test("turning a pack off removes it from the index, the auto-attach match and the list", () => {
  const off = ["sf-data"];
  assert.equal(enabledTrainingPacks(off).some((p) => p.name === "sf-data"), false);
  assert.equal(enabledTrainingPacks(undefined).length, TRAINING_PACKS.length);
  assert.equal(trainingIndexLines(off).includes("sf-data"), false);
  assert.ok(trainingIndexLines(off).includes("sf-networking"));
  assert.equal(autoTrainingBlock("my DataStore keeps failing on join", off), "");
  // Another pack is unaffected by the first being off.
  assert.match(autoTrainingBlock("the remote event is exploitable", off), /Client\/server work/);
});

test("packs can be found by name and are not confused with Studio skills", () => {
  assert.ok(findTrainingPack("sf-ui-components"));
  assert.equal(findTrainingPack("rbx-debug"), undefined);
  assert.equal(findTrainingPack("nope"), undefined);
});

test("a rigging pack is small enough to attach every time it is relevant", () => {
  const rigging = findTrainingPack("sf-rigging");
  assert.ok(rigging);
  assert.ok(rigging.body.length < 4000);
  assert.match(rigging.body, /segmented rigging, not smooth skinning/i);
});

test("a UI turn with a component subject still fits a sane budget", () => {
  const combined = uiPromptBlock(uiForTurn(["add a modal with tabs"])) + autoTrainingBlock("add a modal with tabs");
  assert.ok(combined.includes("Roblox UI playbook"));
  assert.ok(combined.includes("Component patterns"));
  assert.ok(combined.length < 12000, `${combined.length} characters`);
});
