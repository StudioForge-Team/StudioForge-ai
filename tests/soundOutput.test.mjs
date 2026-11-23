import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { soundSlug, writeSoundOutput } from "../dist-electron/soundOutput.js";

test("sound filenames stay safe, readable and bounded", () => {
  const slug = soundSlug("Heavy stone golem footstep! On gravel?", "footstep");
  assert.match(slug, /^footstep-heavy-stone-golem-footstep-on-gravel/);
  assert.match(slug, /^[a-z0-9-]+$/);
  assert.ok(slug.length <= 52);
  assert.equal(soundSlug("", "impact"), "impact");
});

test("writes a complete WAV without overwriting an earlier render", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-sound-"));
  try {
    const wav = Buffer.alloc(44 + 480, 7);
    const first = writeSoundOutput({
      wav,
      prompt: "small UI tap",
      kind: "ui-click",
      directory,
      now: new Date("2026-01-02T03:04:05.006Z"),
    });
    const second = writeSoundOutput({
      wav,
      prompt: "small UI tap",
      kind: "ui-click",
      directory,
      now: new Date("2026-01-02T03:04:05.006Z"),
    });
    assert.notEqual(first.wavPath, second.wavPath);
    assert.equal(fs.readFileSync(first.wavPath).length, wav.length);
    assert.equal(fs.readFileSync(second.wavPath).length, wav.length);
    assert.deepEqual(fs.readdirSync(directory).sort(), [path.basename(first.wavPath), path.basename(second.wavPath)].sort());
    assert.ok(fs.readdirSync(directory).every((name) => name.endsWith(".wav")));
    assert.equal(first.bytes, wav.length);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
