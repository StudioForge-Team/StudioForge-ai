import { test } from "node:test";
import assert from "node:assert/strict";
import {
  designSound,
  inferSoundKind,
  normalizeSoundDuration,
  soundKindLabel,
} from "../dist-electron/soundDesign.js";

function pcmStats(wav) {
  let min = 32767;
  let max = -32768;
  for (let offset = 44; offset + 1 < wav.length; offset += 2) {
    const sample = wav.readInt16LE(offset);
    min = Math.min(min, sample);
    max = Math.max(max, sample);
  }
  return { min, max };
}

test("renders a real 48 kHz 16-bit stereo WAV with a valid RIFF header", () => {
  const design = designSound({ prompt: "soft glass UI confirm, bright and short", kind: "ui-confirm", seed: 7 });
  assert.equal(design.sampleRate, 48_000);
  assert.equal(design.channels, 2);
  assert.equal(design.kind, "ui-confirm");
  assert.ok(design.wav.length > 44);
  assert.equal(design.wav.toString("ascii", 0, 4), "RIFF");
  assert.equal(design.wav.toString("ascii", 8, 12), "WAVE");
  assert.equal(design.wav.toString("ascii", 12, 16), "fmt ");
  assert.equal(design.wav.readUInt32LE(24), 48_000);
  assert.equal(design.wav.readUInt16LE(22), 2);
  assert.equal(design.wav.readUInt16LE(34), 16);
  assert.equal(design.wav.readUInt32LE(40), design.wav.length - 44);
  assert.equal(design.wav.readUInt32LE(40) % 4, 0);
  assert.equal((design.wav.length - 44) / 4 / 48_000, design.duration);
  assert.equal(design.wav.readUInt32LE(4), design.wav.length - 8);
});

test("the output is audible, normalized, and deterministic for the same seed", () => {
  const a = designSound({ prompt: "heavy stone golem footstep on gravel, deep and dry", kind: "footstep", seed: 1234 });
  const b = designSound({ prompt: "heavy stone golem footstep on gravel, deep and dry", kind: "footstep", seed: 1234 });
  assert.deepEqual(a.wav, b.wav);
  const stats = pcmStats(a.wav);
  assert.ok(stats.max > 4_000, "the generated WAV must contain real signal");
  assert.ok(stats.min < -4_000, "the generated WAV must contain both polarities");
  assert.ok(a.peakDb <= -0.8 && a.peakDb >= -1.1, `peak should be near -1 dBFS, got ${a.peakDb}`);
  assert.ok(Number.isFinite(a.rmsDb) && a.rmsDb < 0);
  assert.ok(a.layers.length >= 2);
});

test("different prompts and seeds do not collapse to the same sound", () => {
  const a = designSound({ prompt: "small wooden UI click", kind: "ui-click", seed: 1 });
  const b = designSound({ prompt: "large metal gate impact", kind: "impact", seed: 2 });
  assert.notDeepEqual(a.wav, b.wav);
  assert.notEqual(a.kind, b.kind);
});

test("duration is clamped to the safe band for the sound kind", () => {
  assert.equal(normalizeSoundDuration("ui-click", 50), 1.5);
  assert.equal(normalizeSoundDuration("ui-click", 0.001), 0.08);
  assert.equal(normalizeSoundDuration("explosion", 99), 3.5);
  assert.equal(normalizeSoundDuration("wind", 1), 2);
  assert.equal(normalizeSoundDuration("music-loop", 99), 12);
  const short = designSound({ prompt: "tiny UI tap", kind: "ui-click", duration: 99, seed: 3 });
  assert.equal(short.duration, 1.5);
});

test("prompt inference picks real recipes instead of a generic beep", () => {
  assert.equal(inferSoundKind("stone golem footstep on gravel"), "footstep");
  assert.equal(inferSoundKind("huge dragon roar"), "roar");
  assert.equal(inferSoundKind("bright reward unlock chime"), "ui-reward");
  assert.equal(inferSoundKind("rain on a tin roof ambience"), "rain");
  assert.equal(inferSoundKind("sci-fi laser blast"), "laser");
  assert.equal(soundKindLabel("ui-reward"), "reward chime");
});

test("reward and confirmation sounds are distinct layered recipes", () => {
  const reward = designSound({ prompt: "victory reward", kind: "ui-reward", seed: 8 });
  const confirm = designSound({ prompt: "confirm", kind: "ui-confirm", seed: 8 });
  assert.notDeepEqual(reward.wav, confirm.wav);
  assert.match(reward.layers.join(" "), /reward|sparkle/);
});

test("speech and singing are refused honestly rather than rendered as gibberish", () => {
  assert.throws(
    () => designSound({ prompt: "a voice line saying hello" }),
    /cannot synthesize speech or singing/i,
  );
  assert.throws(
    () => designSound({ prompt: "a singer holding a long note" }),
    /cannot synthesize speech or singing/i,
  );
});
