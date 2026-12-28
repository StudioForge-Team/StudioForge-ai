const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const {
  looksLikeStudioBuildRequest,
  looksLikeGameRequest,
  looksLikeStepsReply,
  optsOutOfStudioBuild,
  missingWorkPrompt,
} = require("../dist-electron/toolLoopGuard.js");
const { buildGuidance } = require("../dist-electron/chatMode.js");
const { STUDIO_SYSTEM_PROMPT } = require("../dist-electron/studioTools.js");
const { CODING_VOICE, FORGE_CHAT_VOICE } = require("../dist-electron/forgeChat.js");

test("a game ask is a Studio build request, even when it is phrased as a question", () => {
  for (const ask of [
    "make a game",
    "make a game?",
    "make a tycoon game??",
    "please make a game?",
    "Make me a complete obby",
    "Can you make a tycoon game?",
    "Could you build a simulator for me?",
    "Would you create a round arena game?",
    "Can u make a game where you collect coins?",
    "can u pls make a game?",
    "could u plz build an obby?",
    "could you possibly make a tycoon game?",
    "can we make a game?",
    "wanna make a game?",
    "yo can you make a game?",
    "bro can you make a game?",
    "hey could you build a tycoon game?",
    "hey, could you make a tycoon game?",
    "ok can you make a game?",
    "so can you build a tycoon game?",
    "i want a tycoon game",
    "i'd like a round arena game",
    "i need a game with a shop and saving",
    "a checkpoint obby please",
    "game where you fight zombies",
    "obby",
    "build a game",
    "go ahead and build it",
    "do it",
    "finish the game",
    "don't stop until the game works",
    "remove the leaderboard",
    "fix the saving",
    "add a HUD",
    "make a game, but don't use AI",
    "don't explain, just make the game",
    "don't give me a plan, build it",
    "just build the game, no steps",
    "never stop building the game",
  ]) {
    assert.equal(looksLikeStudioBuildRequest(ask), true, `should be a build request: ${ask}`);
  }
});

test("a question, a no-build order and a steps request are not Studio build orders", () => {
  for (const ask of [
    "how do I make a game?",
    "How to make a tycoon game",
    "what is a tycoon game?",
    "why is my game not saving?",
    "what should I do to make my game save?",
    "explain how to make an obby",
    "show me how to make a leaderboard",
    "tell me how to build a shop",
    "could you tell me how DataStore works?",
    "can you show me how to make a game?",
    "just tell me what to do",
    "help me understand how to make a tycoon",
    "i want to learn how to make a game",
    "don't build it, just give me steps",
    "do not change anything",
    "don't use studio, just tell me",
    "no studio, just steps",
    "without studio please",
    "just steps please",
    "give me steps to make a tycoon",
    "plan only",
    "step-by-step guide to make a tycoon",
    "my game is broken",
    "the game keeps crashing",
    "i need help with my game",
    "",
  ]) {
    assert.equal(looksLikeStudioBuildRequest(ask), false, `should not be a build request: ${ask}`);
  }
});

test("an answer in the middle of a turn can opt out of the build push", () => {
  for (const answer of ["no", "not now", "just give me steps", "plan only", "don't build, just tell me how", "skip it"]) {
    assert.equal(optsOutOfStudioBuild(answer), true, `should opt out: ${answer}`);
  }
  for (const answer of ["tycoon", "Red team", "build it", "a round arena game", "purple and gold", ""]) {
    assert.equal(optsOutOfStudioBuild(answer), false, `should not opt out: ${answer}`);
  }
});

test("game requests get the game push, other build asks get the normal push", () => {
  for (const ask of ["make a game", "Can you make a tycoon game?", "build a complete obby"]) {
    assert.equal(looksLikeGameRequest(ask), true, ask);
  }
  for (const ask of ["fix the saving", "add a leaderboard", "don't build the game, just steps", "how do I make a game?"]) {
    assert.equal(looksLikeGameRequest(ask), false, ask);
  }
  const game = missingWorkPrompt(true);
  assert.match(game, /order to build in Studio now/);
  assert.match(game, /Do not repeat or rewrite steps/);
  assert.match(game, /execute_luau/);
  assert.match(game, /multi_edit/);
  assert.match(game, /build_ui/);
  assert.match(game, /core loop/);
  assert.match(game, /Never say something exists/);
  assert.match(missingWorkPrompt(false), /Do the work now/);
});

test("a steps-only reply is recognized so the app can say nothing ran", () => {
  assert.equal(looksLikeStepsReply("Step 1: Open Studio\nStep 2: Add a part\nStep 3: Add a script"), true);
  assert.equal(looksLikeStepsReply("Steps: open Studio, add a part, press Play."), true);
  assert.equal(looksLikeStepsReply("Plan: make a map, add a script, play."), true);
  assert.equal(looksLikeStepsReply("Here are the steps:\n1. Make a part\n2. Add a script\n3. Play"), true);
  assert.equal(looksLikeStepsReply("1. Add a part 2. Add a script 3. Play"), true);
  assert.equal(looksLikeStepsReply("I cannot build it, but here is how: add a part and a script."), true);
  assert.equal(looksLikeStepsReply("```lua\nprint('hi')\n```"), true);
  assert.equal(looksLikeStepsReply("Done. I built the obby in Workspace and the HUD in StarterPlayerScripts."), false);
  assert.equal(looksLikeStepsReply("Which team color do you want?"), false);
});

test("the always-sent rules and app loop push game requests into Studio instead of steps", () => {
  assert.match(STUDIO_SYSTEM_PROMPT, /order to build it in Studio now/);
  assert.match(STUDIO_SYSTEM_PROMPT, /Do not reply with steps, a plan or code blocks alone/);
  assert.match(STUDIO_SYSTEM_PROMPT, /If the user did not name a genre, choose a simple one/);
  assert.doesNotMatch(STUDIO_SYSTEM_PROMPT, /do not guess the game genre/i, "the genre rule must not contradict the build order");
  assert.match(buildGuidance("Build"), /never end the turn at the plan/i);
  assert.match(buildGuidance("Build"), /Do not stop at a plan, a list of steps/i);
  assert.match(CODING_VOICE, /Do not answer with steps, a plan or code alone/);
  assert.match(CODING_VOICE, /Only when the user asks for a plan or for steps/);
  assert.doesNotMatch(FORGE_CHAT_VOICE, /Only when the user asks for a plan or for steps/, "the shared coding standards own the plan rule");
  const root = path.join(__dirname, "..");
  const main = fs.readFileSync(path.join(root, "electron", "main.ts"), "utf8");
  assert.match(main, /looksLikeGameRequest/);
  assert.match(main, /missingWorkPrompt\(gameBuildRequest\)/);
  assert.match(main, /gameBuildRequest \? 3 : 2/);
  assert.match(main, /No game was built yet/);
  assert.match(main, /let changedThisTurn = false;/);
  assert.match(main, /changedThisTurn = true;/);
  assert.match(main, /const failedBuildTurn = studioBuildRequest && !changedThisTurn && !generatedAssetThisTurn && workNudges > 0;/);
  assert.match(main, /generatedAssetThisTurn = true;/, "local asset tools must not trigger Studio build nudges");
  assert.match(main, /const lessonMinChars = forgeChatMinAnswerChars\(turnQuestion\);/);
  assert.match(main, /trim\(\)\.length >= lessonMinChars && !failedBuildTurn/, "a failed build reply is not learned as a chat lesson");
  assert.match(main, /optsOutOfStudioBuild\(answered\)/, "an ask_user answer can opt out of building");
  assert.doesNotMatch(main, /MAX_WORK_NUDGES/);
  const training = fs.readFileSync(path.join(root, "electron", "forgeChatTraining.ts"), "utf8");
  assert.match(training, /Only when the user asks for a plan or for steps/);
});
