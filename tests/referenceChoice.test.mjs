import assert from "node:assert/strict";
import test from "node:test";
import { chooseReference, legRuns, referenceFitsBrief, scoreReference, subjectAspect } from "../dist-electron/referenceChoice.js";

function imageWithSubject(clean = true) {
  const size = 64;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const at = (y * size + x) * 4;
      const inside = x >= 18 && x <= 45 && y >= 10 && y <= 53;
      if (inside) {
        data[at] = 225;
        data[at + 1] = 90;
        data[at + 2] = 40;
        data[at + 3] = 255;
      } else if (!clean) {
        data[at] = (x * 37 + y * 19) % 255;
        data[at + 1] = (x * 11 + y * 53) % 255;
        data[at + 2] = (x * 71 + y * 7) % 255;
        data[at + 3] = 255;
      }
    }
  }
  return { width: size, height: size, data };
}

test("rejects a busy full-frame image in favour of a clean centred subject", () => {
  const clean = scoreReference(imageWithSubject(true));
  const busy = scoreReference(imageWithSubject(false));
  assert.ok(clean.score > busy.score, `clean ${clean.score} should beat busy ${busy.score}`);
  assert.ok(clean.borderOpacity < busy.borderOpacity);
});

test("rejects a head-only reference for a quadruped", () => {
  const make = (fullBody) => {
    const width = 40;
    const height = 40;
    const data = new Uint8Array(width * height * 4);
    const paint = (x0, y0, x1, y1) => {
      for (let y = y0; y <= y1; y += 1) for (let x = x0; x <= x1; x += 1) data[(y * width + x) * 4 + 3] = 255;
    };
    if (fullBody) {
      paint(4, 10, 36, 28);
      paint(8, 28, 12, 37);
      paint(27, 28, 31, 37);
    } else {
      paint(14, 2, 26, 37);
    }
    return { width, height, data };
  };
  const horse = make(true);
  const bust = make(false);
  assert.ok(subjectAspect(horse) > 1, `a side-on horse should be wide, got ${subjectAspect(horse)}`);
  assert.ok(legRuns(horse) >= 2, `expected separated legs, got ${legRuns(horse)}`);
  assert.equal(legRuns(bust), 1);
  assert.equal(referenceFitsBrief(horse, { quadruped: true, prompt: "horse" }), true);
  assert.equal(referenceFitsBrief(bust, { quadruped: true, prompt: "horse" }), false);
  assert.equal(referenceFitsBrief(bust, { quadruped: true, prompt: "a horse head sculpture" }), true);
  assert.equal(referenceFitsBrief(bust, { quadruped: false, prompt: "horse" }), true);
});

test("keeps the painted reference unless another candidate is clearly better", () => {
  const painted = { painted: true, score: 0.7 };
  const slightlyBetterPhoto = { painted: false, score: 0.75 };
  const clearlyBetterPhoto = { painted: false, score: 0.9 };
  assert.equal(chooseReference([painted, slightlyBetterPhoto]), painted);
  assert.equal(chooseReference([painted, clearlyBetterPhoto]), clearlyBetterPhoto);
});
