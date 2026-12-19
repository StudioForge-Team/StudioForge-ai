const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { ROBLOX_GAME_FACTS } = require("../dist-electron/robloxGameFacts.js");
const { ROBLOX_RULES } = require("../dist-electron/studioTools.js");
const { TRAINING_PACKS } = require("../dist-electron/training.js");
const FULL_GAME_PROMPTS = require("../benchmark/roblox-fullgame-prompts.json");

const UPPER_WORDS = /\b[A-Z][A-Za-z0-9]+\b/g;

// Unique facts and values for each full game, checked inside that game's own line of the data.
const GAME_FACTS = {
  "checkpoint obby": [
    "Workspace.Checkpoints", "StartPad", "Stage 0", "Finish attribute", "ObbyHud", "StageLabel", "WinsLabel",
    "adds 1 Win", "player:LoadCharacter()", "PivotTo(part.CFrame * CFrame.new(0, 4, 0))",
  ],
  "tycoon loop": [
    "Workspace.TycoonBase", "\"Upgrade\"", "TycoonHud", "CashLabel", "RateLabel", "StatusLabel", "UpgradeButton",
    "base Rate 5", "task.wait(2)", "cost 50", "adding 5 to Rate",
  ],
  "simulator loop": [
    "Workspace.Collectibles", "Workspace.SellPad", "\"Sell\"", "\"Rebirth\"", "SimulatorHud", "CashLabel",
    "OreLabel", "RebirthLabel", "StatusLabel", "SellButton", "RebirthButton", "collect gives 1 Ore",
    "cooldown 0.5", "sell price 5", "cost 100", "+0.5 sell bonus per Rebirth",
  ],
  "round arena": [
    "LobbySpawn", "ArenaSpawn", "\"Red\"", "\"Blue\"", "AutoAssignable=false", "\"RoundState\"", "\"Attack\"",
    "\"Waiting\"", "\"Intermission\"", "\"Playing\"", "\"Results\"", "FireAllClients", "60 seconds",
    "cooldown 0.45", "range 7", "damage 18", "+1 Win", "RoundHud", "RoundBanner", "WinsLabel",
  ],
};

test("built-in game facts carry the unique verified facts and values for each full game", () => {
  for (const [genre, facts] of Object.entries(GAME_FACTS)) {
    const line = ROBLOX_GAME_FACTS.split("\n").find((entry) => entry.startsWith(`[Full game: ${genre}]`));
    assert.ok(line, `missing the [Full game: ${genre}] data line`);
    for (const fact of facts) {
      assert.ok(line.includes(fact), `${genre}: missing ${fact}`);
    }
  }
});

test("the always-sent rules and game facts cover every required full-game benchmark behavior", () => {
  const alwaysSent = `${ROBLOX_RULES}\n${ROBLOX_GAME_FACTS}`;
  for (const game of FULL_GAME_PROMPTS) {
    for (const side of game.required) {
      for (const behavior of side.behaviors) {
        for (const token of behavior.label.match(UPPER_WORDS) ?? []) {
          const found = alwaysSent.includes(token) || alwaysSent.includes(token.replace(/s$/, ""));
          assert.ok(found, `${game.id} ${side.role}: missing ${token} from "${behavior.label}"`);
        }
      }
    }
    for (const word of ["leaderstats", "pcall", "task.wait", "Touched"]) {
      assert.ok(alwaysSent.includes(word), `${game.id}: missing ${word}`);
    }
  }
});

test("verified game data is part of the always-sent rules and is not a training pack", () => {
  const root = path.join(__dirname, "..");
  const main = fs.readFileSync(path.join(root, "electron", "main.ts"), "utf8");
  assert.match(main, /import \{ ROBLOX_GAME_FACTS \} from "\.\/robloxGameFacts";/);
  const start = main.indexOf("function skillIndexPrompt");
  const end = main.indexOf("// Windows groups taskbar");
  assert.ok(start > 0 && end > start, "skillIndexPrompt was not found");
  const prompt = main.slice(start, end);
  assert.ok(prompt.includes("${ROBLOX_GAME_FACTS}"), "the data block must be in the system prompt next to ROBLOX_RULES");
  assert.ok(
    prompt.indexOf("${ROBLOX_RULES}") < prompt.indexOf("${ROBLOX_GAME_FACTS}"),
    "the data block follows the Roblox rules",
  );
  assert.ok(ROBLOX_GAME_FACTS.length > 2_500 && ROBLOX_GAME_FACTS.length < 4_500, `unexpected data size ${ROBLOX_GAME_FACTS.length}`);
  assert.doesNotMatch(ROBLOX_GAME_FACTS, /https?:\/\//, "built-in data carries no external source or credit");
  for (const marker of ["Verified Roblox game data", "ObbyHud", "RoundHud", "SimulatorHud"]) {
    assert.equal(
      TRAINING_PACKS.some((pack) => pack.body.includes(marker)),
      false,
      `"${marker}" must stay out of the training packs`,
    );
  }
});
