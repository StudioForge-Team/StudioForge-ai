/**
 * Coverage checks for the local Forge chat reference index.
 *
 * These prompts describe practical tasks. Some share vocabulary with the built-in patterns;
 * they measure whether a request finds the right reference, not the quality of the model's answer.
 */
import { searchForgeChatIndex, type ForgeChatIndex, type ForgeChatKind } from "./forgeChatCorpus";

const CHECKS: Array<{ query: string; kind: ForgeChatKind; phrase: string }> = [
  { query: "stop players duplicating a purchase", kind: "coding", phrase: "duplicate" },
  { query: "mobile game is laggy", kind: "planning", phrase: "mobile" },
  { query: "make a sword tool", kind: "coding", phrase: "activated" },
  { query: "how do I save player progress", kind: "coding", phrase: "datastore" },
  { query: "make the UI show coins", kind: "coding", phrase: "coinslabel" },
  { query: "design an obby for new players", kind: "planning", phrase: "checkpoint" },
  { query: "how should Forge explain a tradeoff", kind: "speech", phrase: "short sentences" },
  { query: "place a tree from the toolbox", kind: "building", phrase: "toolbox" },
  { query: "plan a round based pvp loop", kind: "planning", phrase: "round states" },
  { query: "profile a lag report on this PC", kind: "planning", phrase: "microprofiler" },
  { query: "save a leaderboard for top players", kind: "coding", phrase: "ordereddatastore" },
  { query: "stop speed hackers", kind: "coding", phrase: "max_speed" },
  { query: "make a pet follow the player", kind: "coding", phrase: "heartbeat" },
  { query: "add touch controls for mobile", kind: "coding", phrase: "contextactionservice" },
  { query: "handle a gamepass purchase", kind: "coding", phrase: "promptgamepasspurchasefinished" },
  { query: "save an obby checkpoint", kind: "planning", phrase: "checkpoint" },
  { query: "add a double jump", kind: "coding", phrase: "extra jump" },
  { query: "create a lobby", kind: "planning", phrase: "lobby" },
  { query: "lock a player save during an update", kind: "coding", phrase: "session lock" },
  { query: "validate a remote event on the server", kind: "coding", phrase: "onserverevent" },
  { query: "how should Forge explain an error", kind: "speech", phrase: "symptom" },
  { query: "improve the lighting in my game", kind: "building", phrase: "atmosphere" },
  { query: "players lose their coins when they rejoin", kind: "coding", phrase: "datastore" },
  { query: "teams are uneven when the round starts", kind: "planning", phrase: "team" },
  { query: "the map is too dark on phones", kind: "building", phrase: "lighting" },
  { query: "the remote can be spammed", kind: "coding", phrase: "rate-limit" },
  { query: "grant a developer product once", kind: "coding", phrase: "processreceipt" },
    // Broader coverage checks. These cover the practical tasks a new Roblox developer asks
  // about most often. They are reference-lookup checks, not answer-quality checks.
  { query: "how do I make a kill brick", kind: "coding", phrase: "kill brick" },
  { query: "how do I make a sprint stamina bar", kind: "coding", phrase: "stamina" },
  { query: "how do I make a dash ability", kind: "coding", phrase: "dash" },
  { query: "how do I open a door with a keycard", kind: "coding", phrase: "keycard" },
  { query: "how do I make a moving platform", kind: "coding", phrase: "moving platform" },
  { query: "how do I make a conveyor belt", kind: "coding", phrase: "assemblylinearvelocity" },
  { query: "how do I make a trampoline", kind: "coding", phrase: "trampoline" },
  { query: "how do I make a coin spin", kind: "coding", phrase: "spinning coin" },
  { query: "how do I give coins when a player touches a part", kind: "coding", phrase: "leaderstats" },
  { query: "how do I make a health bar", kind: "coding", phrase: "healthchanged" },
  { query: "how do I make a hotbar inventory", kind: "coding", phrase: "hotbar" },
  { query: "how do I make an NPC talk", kind: "coding", phrase: "proximityprompt" },
  { query: "how do I save a quest", kind: "coding", phrase: "queststage" },
  { query: "how do I make a shop", kind: "coding", phrase: "price" },
  { query: "how do I make a round timer", kind: "coding", phrase: "countdown" },
  { query: "how do I balance teams", kind: "coding", phrase: "team" },
  { query: "how do I teleport a player to another place", kind: "coding", phrase: "teleportservice" },
  { query: "how do I award a badge", kind: "coding", phrase: "awardbadge" },
  { query: "how do I play a sound", kind: "coding", phrase: "soundservice" },
  { query: "how do I make music play in a zone", kind: "coding", phrase: "music zone" },
  { query: "how do I shake the camera", kind: "coding", phrase: "camera shake" },
  { query: "how do I make first person", kind: "coding", phrase: "firstperson" },
  { query: "how do I scale UI on mobile", kind: "coding", phrase: "uiscale" },
  { query: "how do I connect a button to the server", kind: "coding", phrase: "activated" },
  { query: "how do I retry a failed DataStore save", kind: "coding", phrase: "retry" },
  { query: "how do I stop connections leaking", kind: "coding", phrase: "connection" },
  { query: "should I use wait or task.wait", kind: "coding", phrase: "task.wait" },
  { query: "how do I handle errors with pcall", kind: "coding", phrase: "pcall" },
  { query: "how do I make a ModuleScript", kind: "coding", phrase: "modulescript" },
  { query: "how do I type Luau variables", kind: "coding", phrase: "strict" },
  { query: "how do I make a gun with raycast", kind: "coding", phrase: "raycast" },
  { query: "how do I make a melee hitbox", kind: "coding", phrase: "hitbox" },
  { query: "how do I make a ragdoll", kind: "coding", phrase: "ragdoll" },
  { query: "what happens when the humanoid dies", kind: "coding", phrase: "died" },
  { query: "how do I set spawn locations", kind: "coding", phrase: "spawnlocation" },
  { query: "how do I change a player's avatar", kind: "coding", phrase: "humanoiddescription" },
  { query: "how do I use CollectionService", kind: "coding", phrase: "collectionservice" },
  { query: "how do I use attributes", kind: "coding", phrase: "attribute" },
  { query: "how do I animate a UI frame", kind: "coding", phrase: "tweenservice" },
  { query: "how do I run code every frame", kind: "coding", phrase: "renderstepped" },
  { query: "how do I plan a tower defense", kind: "planning", phrase: "tower defense" },
  { query: "how do I plan a tycoon", kind: "planning", phrase: "dropper" },
  { query: "how do I plan a horror game", kind: "planning", phrase: "horror" },
  { query: "how do I plan a racing game", kind: "planning", phrase: "racing" },
  { query: "how do I plan a battle royale", kind: "planning", phrase: "storm" },
  { query: "how do I plan a farming game", kind: "planning", phrase: "crop" },
  { query: "how do I plan a pet simulator", kind: "planning", phrase: "pet" },
  { query: "how do I plan a clicker game", kind: "planning", phrase: "clicker" },
  { query: "how do I plan a roleplay game", kind: "planning", phrase: "roleplay" },
  { query: "how do I plan an RPG", kind: "planning", phrase: "rpg" },
  { query: "how do I plan a survival game", kind: "planning", phrase: "survival" },
  { query: "how do I plan a speedrun obby", kind: "planning", phrase: "speedrun" },
  { query: "how do I plan a PvP duel", kind: "planning", phrase: "duel" },
  { query: "how do I plan a quest hub", kind: "planning", phrase: "quest hub" },
  { query: "how do I plan an idle game", kind: "planning", phrase: "idle" },
  { query: "how do I build terrain", kind: "building", phrase: "terrain" },
  { query: "how do I lay out a UI screen", kind: "building", phrase: "layout" },
  { query: "how do I make a title screen", kind: "building", phrase: "title screen" },
  { query: "how do I build a lobby", kind: "building", phrase: "lobby" },
  { query: "how do I make signs readable", kind: "building", phrase: "sign" },
  { query: "how do I add effects without lag", kind: "building", phrase: "effects" },
  { query: "how should Forge explain a code change", kind: "speech", phrase: "three beats" },
  { query: "how should Forge ask for a missing asset", kind: "speech", phrase: "missing asset" },
  { query: "how should Forge report a verified fix", kind: "speech", phrase: "verified" },
  { query: "how should Forge admit it does not know", kind: "speech", phrase: "uncertainty" },
  { query: "how should Forge report a bug", kind: "speech", phrase: "reproduction" },
  { query: "how do I buy a shop item with coins", kind: "coding", phrase: "price" },
  { query: "how do I make a kill zone", kind: "coding", phrase: "damage" },
  { query: "how do I make a round countdown", kind: "coding", phrase: "countdown" },
  { query: "how do I connect a ProximityPrompt", kind: "coding", phrase: "proximityprompt" },
  { query: "how do I wire a button to a server action", kind: "coding", phrase: "activated" },
  { query: "how do I save an inventory", kind: "coding", phrase: "inventory" },
  { query: "how do I make team spawns", kind: "coding", phrase: "spawnlocation" },
];

export const FORGE_CHAT_CHECK_COUNT = CHECKS.length;
/** Exposed for diagnostics; the checks are read-only reference prompts, not training rows. */
export const FORGE_CHAT_CHECKS = CHECKS;

/**
 * Natural user paraphrases kept separate from the product coverage score. They do not reuse a
 * seed title and are a guard against ranking only the exact words in the training set.
 */
export const FORGE_CHAT_PARAPHRASE_CHECKS: Array<{ query: string; kind: ForgeChatKind; phrase: string }> = [
  { query: "a red block hurts players when they step on it", kind: "coding", phrase: "kill brick" },
  { query: "a bar that drains while the player runs", kind: "coding", phrase: "stamina" },
  { query: "a player bounces high off a pad", kind: "coding", phrase: "trampoline" },
  { query: "profile a phone that stutters", kind: "planning", phrase: "mobile" },
  { query: "my money disappears after I leave the game", kind: "coding", phrase: "datastore" },
  { query: "the shop button charges me twice", kind: "coding", phrase: "duplicate" },
  { query: "the door ignores my keycard", kind: "coding", phrase: "keycard" },
  { query: "show health above a player", kind: "coding", phrase: "healthchanged" },
  { query: "a platform carries players upward", kind: "coding", phrase: "moving platform" },
  { query: "a tool hits twice from one click", kind: "coding", phrase: "cooldown" },
  { query: "reset the match when one player is left", kind: "planning", phrase: "round" },
  { query: "my pet does not follow me", kind: "coding", phrase: "heartbeat" },
  { query: "store the player's items after a rejoin", kind: "coding", phrase: "inventory" },
  { query: "a screen with a play button", kind: "building", phrase: "title screen" },
  { query: "the map is too dark at night", kind: "building", phrase: "lighting" },
  { query: "dash quickly a short distance", kind: "coding", phrase: "dash" },
  { query: "a gamepass does not stay owned", kind: "coding", phrase: "gamepass" },
  { query: "the UI is tiny on phones", kind: "coding", phrase: "uiscale" },
  { query: "a shop that takes cash", kind: "coding", phrase: "price" },
  { query: "explain a change to a beginner", kind: "speech", phrase: "short sentences" },
  { query: "ask which map to use", kind: "speech", phrase: "question" },
  { query: "a trampoline launches too high", kind: "coding", phrase: "trampoline" },
  { query: "a conveyor moves the wrong way", kind: "coding", phrase: "conveyor" },
];
export const FORGE_CHAT_PARAPHRASE_COUNT = FORGE_CHAT_PARAPHRASE_CHECKS.length;

/** 0–100 reference lookup score. A wrong top kind costs more than a missing phrase. */
export function forgeChatQuality(index: ForgeChatIndex): number {
  if (!index.count) return 0;
  let earned = 0;
  for (const check of CHECKS) {
    const hits = searchForgeChatIndex(index, check.query, 3);
    const top = hits[0];
    earned += top?.kind === check.kind ? 1 : hits.some((hit) => hit.kind === check.kind) ? 0.4 : 0;
    earned += hits.some((hit) => `${hit.title} ${hit.text}`.toLowerCase().includes(check.phrase)) ? 1 : 0;
  }
  return Math.floor((earned / (CHECKS.length * 2)) * 100);
}
