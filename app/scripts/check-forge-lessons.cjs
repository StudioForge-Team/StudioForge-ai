#!/usr/bin/env node
/**
 * Reproducible check for the bundled Forge V1.0 lesson memory:
 * every Roblox code lesson marked reviewOk:true must pass the app's own Luau
 * preflight (dist-electron/forgeChatReply.js). Run after build:electron.
 */
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const lessons = JSON.parse(fs.readFileSync(path.join(root, "resources", "forge-lessons.json"), "utf8")).lessons;
const { reviewForgeChatReply, forgeChatWantsCode } = require(path.join(root, "dist-electron", "forgeChatReply.js"));

let checked = 0;
let expectedFlagged = 0;
const failures = [];
for (const lesson of lessons) {
  if (!/roblox|full-game/i.test(lesson.stage) || !String(lesson.answer || "").includes("```")) continue;
  checked += 1;
  const review = reviewForgeChatReply(lesson.answer, {
    request: lesson.user,
    codeExpected: true,
  });
  if (lesson.reviewOk === false) {
    expectedFlagged += 1;
    continue;
  }
  if (review.errors.length) {
    failures.push(`${lesson.user.slice(0, 80)}: ${review.errors.join(" | ")}`);
  }
}
if (failures.length) {
  console.error("check-forge-lessons: reviewOk lessons failed preflight:\n" + failures.join("\n"));
  process.exit(1);
}
console.log(JSON.stringify({
  ok: true,
  lessons: lessons.length,
  checkedRobloxCodeLessons: checked,
  expectedFlagged,
  reviewOkClean: checked - expectedFlagged,
  forgeChatWantsCodeKindGuard: typeof forgeChatWantsCode === "function",
}));
