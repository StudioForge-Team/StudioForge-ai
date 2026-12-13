/**
 * Held-out checks for the local Forge chat reference index.
 *
 * These prompts are not copies of seed titles. They measure whether a real request finds the
 * right kind of reference. They do not measure the base model's answer quality.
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
];

export const FORGE_CHAT_CHECK_COUNT = CHECKS.length;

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
  return Math.round((earned / (CHECKS.length * 2)) * 100);
}
