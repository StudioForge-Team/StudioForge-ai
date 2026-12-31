const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const Module = require("node:module");

const ROOT = path.join(__dirname, "..");

// The compiled trainer module reads Electron at load time; a small mock is enough for the
// history helpers, which only touch the filesystem.
function loadTrainer() {
  const originalLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === "electron") {
      return {
        app: { getPath: () => os.tmpdir(), getAppPath: () => ROOT },
        BrowserWindow: { getAllWindows: () => [] },
        ipcMain: { handle: () => undefined },
      };
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    return require("../dist-electron/forgeStudentTrainer.js");
  } finally {
    Module._load = originalLoad;
  }
}

const trainer = loadTrainer();

function tempFolder() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "sf-trainer-card-"));
}

function saveState(folder, state) {
  fs.writeFileSync(path.join(folder, "training-state.json"), JSON.stringify(state), "utf8");
}

const PASS = { at: 1_798_721_460_000, steps: 60, lessons: 984, chatLessons: 12, chatSpeech: 21, chatPlans: 60, loss: 0.0526, passed: true };

test("the pass history survives a restart and turns an old state file into one saved pass", () => {
  const folder = tempFolder();
  try {
    assert.deepEqual(trainer.readForgeOwnModelHistory(folder), [], "no state file means no saved passes");

    saveState(folder, { hash: "abc", at: PASS.at, lessons: 984, chatLessons: 12, steps: 60, passed: true, loss: 0.0526, message: "passed its check" });
    assert.deepEqual(trainer.readForgeOwnModelHistory(folder), [{ ...PASS, chatSpeech: 0, chatPlans: 0 }], "a state file from before pass history shows its last pass");

    saveState(folder, { hash: "abc", at: PASS.at, lessons: 20, chatLessons: 0, chatSpeech: 3, chatPlans: 7, steps: 60, passed: false, loss: 0.4, message: "did not pass" });
    assert.deepEqual(trainer.readForgeOwnModelHistory(folder), [{ ...PASS, lessons: 20, chatLessons: 0, chatSpeech: 3, chatPlans: 7, loss: 0.4, passed: false }]);
    assert.deepEqual(trainer.readForgeOwnModelHistory(folder)[0].chatSpeech, 3, "a saved pass keeps its speech and thinking-plan counts");

    saveState(folder, { hash: "abc", message: "broken", at: "soon" });
    assert.deepEqual(trainer.readForgeOwnModelHistory(folder), [], "a damaged state file is ignored");
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

test("saved pass history is sorted newest first and drops damaged rows", () => {
  const folder = tempFolder();
  try {
    saveState(folder, {
      hash: "abc",
      at: 3,
      message: "ok",
      history: [
        { ...PASS, at: 1000 },
        null,
        { ...PASS, at: "nope" },
        { ...PASS, at: true },
        { ...PASS, at: 3000, passed: false, loss: null, steps: "60" },
        { ...PASS, at: 2000, chatLessons: -5, chatSpeech: "x", chatPlans: -1, lessons: "x", passed: false },
        { ...PASS, at: 2000, passed: true, lessons: 7 },
      ],
    });
    const history = trainer.readForgeOwnModelHistory(folder);
    assert.deepEqual(history.map((item) => item.at), [3000, 2000, 1000], "one entry per finish time, newest first");
    assert.equal(history[0].loss, null);
    assert.equal(history[0].steps, 60);
    assert.equal(history[0].passed, false);
    assert.equal(history[1].passed, false, "the first saved row for a time wins");
    assert.equal(history[1].chatLessons, 0);
    assert.equal(history[1].chatSpeech, 0);
    assert.equal(history[1].chatPlans, 0);
    assert.equal(history[1].lessons, 0);
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

test("adding a pass puts it first, replaces a pass with the same time and keeps the newest twelve", () => {
  const older = Array.from({ length: 14 }, (_, index) => ({ ...PASS, at: 1000 + index }));
  const next = trainer.appendForgeOwnModelPass(older, { ...PASS, at: 5000, passed: false });
  assert.equal(next.length, 12);
  assert.equal(next[0].at, 5000);
  assert.equal(next[0].passed, false);
  assert.deepEqual(next.slice(1).map((item) => item.at), [1013, 1012, 1011, 1010, 1009, 1008, 1007, 1006, 1005, 1004, 1003]);

  const replaced = trainer.appendForgeOwnModelPass(next, { ...PASS, at: 5000, lessons: 1001 });
  assert.equal(replaced.length, 12);
  assert.equal(replaced[0].lessons, 1001);
  assert.equal(replaced.filter((item) => item.at === 5000).length, 1);

  assert.deepEqual(trainer.appendForgeOwnModelPass([{ ...PASS }], { ...PASS, at: 0 }), [{ ...PASS }], "a damaged pass is not added");
  assert.equal(trainer.appendForgeOwnModelPass([{ ...PASS, at: 1000, passed: true }, { ...PASS, at: 1000, passed: false }], null).length, 1, "duplicate saved rows collapse to one");
  assert.equal(trainer.appendForgeOwnModelPass(older, next[0], 3).length, 3, "the cap can be set");
});

test("the Trainer saves pass history and shows it on the Forge V1.0 card", () => {
  const types = fs.readFileSync(path.join(ROOT, "electron", "forgeTypes.ts"), "utf8");
  const trainerSource = fs.readFileSync(path.join(ROOT, "electron", "forgeStudentTrainer.ts"), "utf8");
  const training = fs.readFileSync(path.join(ROOT, "electron", "forgeChatTraining.ts"), "utf8");
  const monitor = fs.readFileSync(path.join(ROOT, "src", "TrainingMonitor.tsx"), "utf8");
  const css = fs.readFileSync(path.join(ROOT, "src", "redesign.css"), "utf8");
  const harness = fs.readFileSync(path.join(ROOT, "src", "harness.tsx"), "utf8");

  assert.match(types, /export type ForgeOwnModelPass = \{/);
  assert.match(types, /history\?: ForgeOwnModelPass\[\];/);
  assert.match(trainerSource, /export function appendForgeOwnModelPass\(/);
  assert.match(trainerSource, /export function readForgeOwnModelHistory\(/);
  assert.match(trainerSource, /const HISTORY_MAX = 12;/);
  assert.match(trainerSource, /let history = cleanHistory\(parsed\.history\);/);
  assert.match(trainerSource, /function cleanHistory\(rows: unknown, max = HISTORY_MAX\)/);
  assert.match(trainerSource, /chatSpeech: lessons\.chatSpeech,\n\s+chatPlans: lessons\.chatPlans,/);
  assert.match(trainerSource, /const history = appendForgeOwnModelPass\(previous\?\.history \?\? \[\], \{/);
  assert.doesNotMatch(types, /promoted: boolean;/);
  assert.doesNotMatch(trainerSource, /promoted: (state\.promoted|state\.passed|raw\.promoted)/);
  assert.match(trainerSource, /JSON\.stringify\(\{ \.\.\.state, history \}/);
  assert.match(training, /history: readForgeOwnModelHistory\(folder\)/);

  assert.match(monitor, /Recent passes/);
  assert.match(monitor, /How training works/);
  assert.match(monitor, /built-in \+ /);
  assert.match(monitor, /model\?\.history \?\? \[\]/);
  assert.match(monitor, /autoTrainOn/);
  assert.match(monitor, /Last training pass passed/);
  assert.match(monitor, /lastSaved\?\.chatSpeech/);
  assert.match(monitor, /lastSaved\?\.chatPlans/);
  assert.doesNotMatch(monitor, /history\.slice\(0, 5\)/, "every saved pass is reachable in the list");
  assert.match(monitor, /<details className="tm-pass-history">/);
  const card = monitor.slice(monitor.indexOf("function OwnModelCard"), monitor.indexOf("export function TrainingMonitor"));
  assert.match(card, /tm-pass-history/);
  assert.match(card, /tm-model-steps/);
  assert.match(card, /tm-model-next/);
  assert.match(card, /tm-model-mix/);

  const main = monitor.slice(monitor.indexOf("export function TrainingMonitor"));
  const cardAt = main.indexOf("<OwnModelCard");
  const liveAt = main.indexOf('aria-labelledby="training-live-title"');
  assert.ok(cardAt >= 0 && liveAt > cardAt, "the Forge V1.0 card sits above the Automatic training card");

  for (const cls of [".tm-model-mix", ".tm-model-next", ".tm-pass-history", ".tm-pass-chip", ".tm-model-steps"]) {
    assert.ok(css.includes(cls), `the Trainer styles include ${cls}`);
  }
  assert.match(harness, /ownModelStatus: async \(\) => \(\{[\s\S]*?history: \[/);
});
