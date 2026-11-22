import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseRunStatus, scanRunFiles } from "../dist-electron/runStatus.js";

const status = (overrides = {}) => JSON.stringify({
  kind: "studioforge-run",
  label: "shared-pc",
  provider: "local",
  gpu: "CPU",
  gpus: 1,
  steps: 12000,
  smooth: 0.912,
  block: 1.3,
  scenes: 7953,
  rate: 41.5,
  updated: "2026-11-15T12:00:00Z",
  started: "2026-11-15T11:40:00Z",
  modelPath: "C:/StudioForge/own-model.json",
  ...overrides,
});

test("a status file is parsed with its GPU and losses", () => {
  const run = parseRunStatus(status());
  assert.equal(run.provider, "local");
  assert.equal(run.gpus, 1);
  assert.equal(run.steps, 12000);
  assert.equal(run.smooth, 0.912);
});

test("a public display name is opt-in and normalized", () => {
  assert.equal(parseRunStatus(status()).displayName, "");
  assert.equal(parseRunStatus(status({ displayName: "  Ada\nLovelace  " })).displayName, "Ada Lovelace");
});

test("unrelated or malformed JSON is ignored", () => {
  assert.equal(parseRunStatus("not json"), null);
  assert.equal(parseRunStatus(JSON.stringify({ kind: "something-else", steps: 5 })), null);
  assert.equal(parseRunStatus(JSON.stringify({ kind: "studioforge-run" })), null);
});

test("scan finds status files in nested folders and skips junk", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sf-runs-"));
  fs.mkdirSync(path.join(root, "shared-run"));
  fs.writeFileSync(path.join(root, "shared-run", "run-status.json"), status({ label: "shared-pc", steps: 40000 }));
  fs.writeFileSync(path.join(root, "notes.json"), JSON.stringify({ hello: "world" }));
  fs.writeFileSync(path.join(root, "run-status-old.json"), status({ steps: 900, modelPath: "" }));
  const runs = scanRunFiles(root);
  assert.equal(runs.length, 2);
  assert.equal(runs[0].steps, 40000);
  // A status file without a model path assumes the model sits beside it.
  assert.equal(runs[1].modelPath, path.join(root, "own-model.json"));
  fs.rmSync(root, { recursive: true, force: true });
});
