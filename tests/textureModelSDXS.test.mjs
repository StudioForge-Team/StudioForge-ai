import assert from "node:assert/strict";
import test from "node:test";
import { backViewLooksUsable, backViewPrompt, sdxsAvailable, textureViewNegativePrompt, textureViewPrompt } from "../dist-electron/textureModelSDXS.js";

test("the local SDXS model is not advertised on macOS or Linux", () => {
  assert.equal(sdxsAvailable("win32"), sdxsAvailable());
  assert.equal(sdxsAvailable("darwin"), false);
  assert.equal(sdxsAvailable("linux"), false);
});

test("the local back-view prompt names the unseen side and blocks a repeated face", () => {
  const prompt = backViewPrompt(
    { subject: "plush pig", look: ["red plush", "matte fabric"], style: "soft studio", category: "Creature", quadruped: true },
    "a pig",
  );
  assert.match(prompt, /^rear view of plush pig, viewed from behind/);
  assert.match(prompt, /\btail\b/);
  assert.match(prompt, /no face/);
  assert.match(prompt, /plain white background/);
  assert.doesNotMatch(prompt, /red plush/);
});

test("rejects the rainbow noise a CPU back-view run produces", () => {
  const size = 64;
  const noise = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const at = (y * size + x) * 4;
      const value = (x + y) % 2 ? 250 : 15;
      noise[at] = value;
      noise[at + 1] = (x * 37 + y * 11) % 255;
      noise[at + 2] = (x * 7 + y * 53) % 255;
      noise[at + 3] = 255;
    }
  }
  assert.equal(backViewLooksUsable({ width: size, height: size, data: noise }, 20), false);
});

test("accepts a smooth generated rear view", () => {
  const size = 64;
  const smooth = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const at = (y * size + x) * 4;
      smooth[at] = 180 + Math.round((x / size) * 20);
      smooth[at + 1] = 45;
      smooth[at + 2] = 35;
      smooth[at + 3] = 255;
    }
  }
  assert.equal(backViewLooksUsable({ width: size, height: size, data: smooth }), true);
});

test("a prop gets a rear surface prompt without an animal tail", () => {
  const prompt = backViewPrompt({ subject: "brass lantern", category: "Prop" }, "a lantern");
  assert.match(prompt, /rear view of brass lantern/);
  assert.doesNotMatch(prompt, /\btail\b/);
  assert.match(prompt, /rear surface/);
  assert.match(prompt, /viewed from behind/);
});

test("side prompts ask for a profile facing the screen direction the atlas expects", () => {
  for (const view of ["left", "right"]) {
    const prompt = textureViewPrompt({ subject: "plush pig", category: "Creature", quadruped: true }, "a pig", view);
    const facing = view === "right" ? "left" : "right";
    assert.match(prompt, new RegExp(`^${view} side view of plush pig`));
    assert.match(prompt, new RegExp(`camera at the ${view} side`));
    assert.match(prompt, /strict side profile/);
    assert.match(prompt, /flat orthographic 90-degree elevation/);
    assert.match(prompt, /one visible eye/);
    assert.match(prompt, /no three-quarter view/);
    assert.match(prompt, new RegExp(`head facing ${facing}`));
    assert.match(prompt, /no front-facing face/);
    assert.doesNotMatch(prompt, /rear view/);
  }
});

test("side negatives allow a profile instead of erasing the eye and snout", () => {
  for (const view of ["left", "right"]) {
    const negative = textureViewNegativePrompt(view);
    assert.match(negative, /both eyes/);
    assert.match(negative, /frontal/);
    assert.match(negative, /three-quarter view/);
    assert.doesNotMatch(negative, /face, eyes, snout, nose/);
  }
  const rear = textureViewNegativePrompt("back");
  assert.match(rear, /\bface\b/);
  assert.match(rear, /\bsnout\b/);
});
