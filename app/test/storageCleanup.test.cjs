const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { cleanupStorage } = require("../dist-electron/storageCleanup");

const OLD_COPY_MS = 60 * 60_000;
const DEAD_PID = 999999;

function withTempRoot(run) {
  const root = path.join(os.tmpdir(), `sf-storage-cleanup-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  const previous = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = root;
  const folder = path.join(root, "StudioForge");
  try {
    return run(folder);
  } finally {
    if (previous === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = previous;
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function setAge(file, ageMs) {
  const time = new Date(Date.now() - ageMs);
  fs.utimesSync(file, time, time);
}

function writeMarker(folder, value) {
  const contribute = path.join(folder, "contribute");
  fs.mkdirSync(contribute, { recursive: true });
  fs.writeFileSync(
    path.join(contribute, "background-pass.json"),
    typeof value === "string" ? value : JSON.stringify(value),
  );
}

function makeRecovery(folder, options = {}) {
  const trainer = path.join(folder, "trainer");
  const recovery = path.join(trainer, "recovery");
  fs.mkdirSync(recovery, { recursive: true });
  const live = path.join(trainer, "own-unet.pt");
  const copy = path.join(recovery, "own-unet-2026-12-17T15-22-49-317Z.pt");
  const bytes = Buffer.from("identical checkpoint bytes");
  if (options.live !== false) fs.writeFileSync(live, options.liveBytes ?? bytes);
  fs.writeFileSync(copy, options.copyBytes ?? bytes);
  if (options.copyAgeMs !== 0) setAge(copy, options.copyAgeMs ?? OLD_COPY_MS);
  return { trainer, recovery, live, copy, bytes };
}

test("cleanup removes an old recovery copy identical to the live checkpoint", () => {
  withTempRoot((folder) => {
    const { live, copy, bytes } = makeRecovery(folder);

    const freed = cleanupStorage();

    assert.equal(freed, bytes.length);
    assert.equal(fs.existsSync(live), true, "the live checkpoint stays");
    assert.equal(fs.existsSync(copy), false, "the old duplicate recovery copy is removed");
  });
});

test("cleanup keeps a fresh identical recovery copy in case its pass has no marker yet", () => {
  withTempRoot((folder) => {
    const { live, copy } = makeRecovery(folder, { copyAgeMs: 0 });

    const freed = cleanupStorage();

    assert.equal(freed, 0);
    assert.equal(fs.existsSync(live), true);
    assert.equal(fs.existsSync(copy), true, "a fresh snapshot is given time to write its marker");
  });
});

test("cleanup keeps the recovery copy while a training pass is active", () => {
  withTempRoot((folder) => {
    const { copy } = makeRecovery(folder);
    writeMarker(folder, { pid: process.pid, started: Date.now() / 1_000 });

    const freed = cleanupStorage();

    assert.equal(freed, 0);
    assert.equal(fs.existsSync(copy), true, "the active pass keeps its rollback copy");
  });
});

test("cleanup treats a malformed pass marker as active", () => {
  withTempRoot((folder) => {
    const { copy } = makeRecovery(folder);
    writeMarker(folder, "not json");

    cleanupStorage();

    assert.equal(fs.existsSync(copy), true, "an unreadable marker never deletes a recovery copy");
  });
});

test("cleanup ignores an expired pass marker", () => {
  withTempRoot((folder) => {
    const { copy } = makeRecovery(folder);
    writeMarker(folder, { pid: process.pid, started: Date.now() / 1_000 - 3_000 });

    const freed = cleanupStorage();

    assert.ok(freed > 0);
    assert.equal(fs.existsSync(copy), false);
  });
});

test("cleanup ignores a marker for a dead training process", () => {
  withTempRoot((folder) => {
    const { copy } = makeRecovery(folder);
    writeMarker(folder, { pid: DEAD_PID, started: Date.now() / 1_000 });

    const freed = cleanupStorage();

    assert.ok(freed > 0);
    assert.equal(fs.existsSync(copy), false);
  });
});

test("cleanup keeps the recovery copy when the live checkpoint is missing", () => {
  withTempRoot((folder) => {
    const { copy } = makeRecovery(folder, { live: false });

    cleanupStorage();

    assert.equal(fs.existsSync(copy), true);
  });
});

test("cleanup keeps one differing recovery copy and leaves unrelated files alone", () => {
  withTempRoot((folder) => {
    const trainer = path.join(folder, "trainer");
    const recovery = path.join(trainer, "recovery");
    fs.mkdirSync(recovery, { recursive: true });
    const live = path.join(trainer, "own-unet.pt");
    const older = path.join(recovery, "own-unet-old.pt");
    const newer = path.join(recovery, "own-unet-new.pt");
    const notes = path.join(recovery, "notes.txt");
    fs.writeFileSync(live, "live");
    fs.writeFileSync(older, "older rollback");
    fs.writeFileSync(newer, "newer rollback");
    fs.writeFileSync(notes, "keep me");
    setAge(older, 2 * OLD_COPY_MS);
    setAge(newer, OLD_COPY_MS);

    cleanupStorage();

    assert.equal(fs.existsSync(older), false, "the older differing copy is pruned");
    assert.equal(fs.existsSync(newer), true, "the newest differing copy stays");
    assert.equal(fs.readFileSync(newer, "utf8"), "newer rollback");
    assert.equal(fs.existsSync(notes), true, "unrelated files are never removed");
  });
});
