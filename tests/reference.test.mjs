import assert from "node:assert/strict";
import { test } from "node:test";
import { subjectQuery } from "../dist-electron/reference.js";

test("subjectQuery strips styling words and prompt dressing", () => {
  assert.equal(subjectQuery("a stylized red fox"), "red fox");
  assert.equal(subjectQuery("make a low-poly shrine with lanterns"), "shrine");
});

test("subjectQuery keeps a specific named character", () => {
  assert.equal(subjectQuery("jhon pork"), "jhon pork");
});

test("subjectQuery researches the subject, not its accessories", () => {
  assert.equal(subjectQuery("a quokka wearing a tiny hat"), "quokka");
  assert.equal(subjectQuery("a red fox with a scarf"), "red fox");
  assert.equal(subjectQuery("a man in a black suit"), "man");
});
