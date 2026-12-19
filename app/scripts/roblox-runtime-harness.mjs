#!/usr/bin/env node
/**
 * Real Luau runtime smoke test for the test sample games.
 *
 * The parser proves syntax. This harness loads each sample game in a real Luau WebAssembly VM
 * (@luau-rs/luau) against a small Roblox API double, then drives the GUI, remote, touch,
 * shop, DataStore and combat events. It is not a Roblox server and it does not replace a live
 * Studio playtest; it catches the runtime errors a parser cannot see in complete game scripts.
 *
 * Run: npm run harness:roblox-runtime
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { LuaWorker } from "@luau-rs/luau/worker";

const require = createRequire(import.meta.url);
const { SAMPLE_GAMES } = require("../test/fixtures/robloxSampleGames.cjs");

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MOCK = fs.readFileSync(path.join(HERE, "roblox-runtime-mock.luau"), "utf8");

function sample(id) {
  const found = SAMPLE_GAMES.find((entry) => entry.id === id);
  if (!found) throw new Error(`Missing sample game ${id}`);
  return found;
}

function scriptsFor(id, indexes = null) {
  const entry = sample(id);
  const scripts = indexes ? indexes.map((index) => entry.scripts[index]) : entry.scripts;
  if (scripts.some((script) => !script)) throw new Error(`Missing script in ${id}`);
  return [...scripts].sort((left, right) => {
    const order = { Server: 0, Edit: 1, Client: 2 };
    return (order[left.context] ?? 1) - (order[right.context] ?? 1);
  });
}

/** A full game runs in the real order: map setup first, then the server Script, then the client. */
function fullScripts(id) {
  const entry = sample(id);
  if (!entry.setup) throw new Error(`Missing Edit-mode setup in ${id}`);
  const scripts = [...entry.scripts].sort((left, right) => {
    const order = { Server: 0, Client: 1 };
    return (order[left.context] ?? 0) - (order[right.context] ?? 0);
  });
  return [{ label: entry.setup.label, context: "Edit", code: entry.setup.code }, ...scripts];
}

async function runScenario(id, setup, scripts, check) {
  const lua = new LuaWorker();
  const source = [
    MOCK,
    setup ? `-- scenario setup\n${setup}` : "",
    ...scripts.map((script) => `-- ${script.label}\n${script.code}`),
    `-- scenario check\n${check}`,
  ].join("\n\n");
  let result;
  try {
    result = await lua.execute(source);
  } catch (error) {
    throw new Error(`${id}: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    await lua.terminate?.();
  }
  if (!result.ok) {
    throw new Error(`${id}: Luau runtime failed: ${result.error?.message ?? JSON.stringify(result.error)}`);
  }
  const value = result.values?.[0];
  if (!value || typeof value !== "object" || value.ok !== true) {
    throw new Error(`${id}: runtime check failed: ${JSON.stringify(value)}`);
  }
  return value;
}

const scenarios = [
  {
    id: "gui-button",
    label: "GUI claim button and server grant",
    scripts: () => scriptsFor("gui-button", [0, 1]),
    setup: `
      P = __test.makePlayer("Tester", 1)
      __test.join(P)
    `,
    check: `
      local player = P
      local gui = player.PlayerGui:FindFirstChild("ClaimGui")
      assert(gui, "the LocalScript did not create ClaimGui")
      local button = gui:FindFirstChild("ClaimButton")
      assert(button, "the LocalScript did not create ClaimButton")
      button.Activated:Fire()
      local coins = __test.getCoins(player)
      return { ok = coins.Value == 10, coins = coins.Value }
    `,
  },
  {
    id: "touch-currency",
    label: "touch coin with one grant per cooldown",
    scripts: () => scriptsFor("touch-currency"),
    setup: `
      T = {}
      T.coin = __test.makeCoin("Coin")
      T.player = __test.makePlayer("Tester", 2)
      T.character = __test.makeCharacter(T.player)
      T.hit = Instance.new("Part", T.character)
      T.hit.Name = "Torso"
    `,
    check: `
      local coin = T.coin
      local player = T.player
      local hit = T.hit
      coin.Touched:Fire(hit)
      coin.Touched:Fire(hit)
      local coins = __test.getCoins(player)
      return { ok = coins.Value == 10, coins = coins.Value }
    `,
  },
  {
    id: "server-authority",
    label: "secure shop purchase",
    scripts: () => scriptsFor("server-authority"),
    check: `
      local player = __test.makePlayer("Tester", 3)
      __test.setCoins(player, 100)
      local remotes = ReplicatedStorage:FindFirstChild("Remotes")
      assert(remotes, "the server did not create Remotes")
      local buy = remotes:FindFirstChild("BuyItem")
      assert(buy, "the server did not create BuyItem")
      buy.OnServerEvent:Fire(player, "Sword")
      local coins = __test.getCoins(player)
      local inventory = player:FindFirstChild("Inventory")
      local sword = inventory and inventory:FindFirstChild("Sword")
      return { ok = coins.Value == 50 and sword ~= nil, coins = coins.Value, sword = sword ~= nil }
    `,
  },
  {
    id: "datastore-currency",
    label: "DataStore load, save and close",
    scripts: () => scriptsFor("datastore-currency"),
    check: `
      local player = __test.makePlayer("Tester", 4)
      __test.join(player)
      __test.setCoins(player, 42)
      __test.remove(player)
      local saved = __test.store["PlayerData_v1/player_4"]
      return { ok = saved ~= nil and saved.coins == 42, coins = saved and saved.coins or nil }
    `,
  },
  {
    id: "combat-hit",
    label: "server-authoritative melee hit",
    scripts: () => scriptsFor("combat-hit"),
    setup: `
      P = __test.makePlayer("Attacker", 5)
      __test.join(P)
    `,
    check: `
      local enemy = __test.makePlayer("Target", 6)
      __test.LocalPlayer = P
      Players.LocalPlayer = P
      local enemyCharacter = __test.makeCharacter(enemy)
      local enemyHumanoid = enemyCharacter:FindFirstChildOfClass("Humanoid")
      __test.setRaycastTarget(enemyCharacter:FindFirstChild("HumanoidRootPart"))
      __test.fireAction("StudioForgeAttack", Enum.UserInputState.Begin)
      return { ok = enemyHumanoid.Health == 82, health = enemyHumanoid.Health }
    `,
  },
  {
    id: "round-arena",
    label: "full arena setup, teams, remotes and client HUD",
    scripts: () => fullScripts("round-arena"),
    setup: `
      P = __test.makePlayer("Tester", 13)
    `,
    check: `
      local player = P
      __test.join(player)
      local teams = game:GetService("Teams")
      assert(teams:FindFirstChild("Red") and teams:FindFirstChild("Blue"), "the server did not create both teams")
      local remotes = ReplicatedStorage:FindFirstChild("Remotes")
      local roundState = remotes and remotes:FindFirstChild("RoundState")
      local attack = remotes and remotes:FindFirstChild("Attack")
      assert(roundState and attack, "the server did not create RoundState and Attack")
      local spawns = {}
      for _, name in ipairs({ "LobbySpawn", "ArenaSpawn" }) do
          local part = workspace:FindFirstChild(name)
          assert(part, "map setup did not create " .. name)
          spawns[name] = part
      end
      local gui = player.PlayerGui:FindFirstChild("RoundHud")
      assert(gui, "the client did not create RoundHud")
      roundState.OnClientEvent:Fire("Waiting", 0, 1, 2)
      local banner = gui:FindFirstChild("RoundBanner")
      assert(string.find(banner.Text, "Waiting") ~= nil, "the HUD did not show the round state")
      assert(__test.actions["ForgeArenaAttack"], "attack input is not bound")
      return { ok = true }
    `,
  },
  {
    id: "checkpoint-obby",
    label: "full obby loop: setup pads, saved stage, finish win, respawn and HUD",
    scripts: () => fullScripts("checkpoint-obby"),
    setup: `
      P = __test.makePlayer("Tester", 11)
    `,
    check: `
      local player = P
      local checkpoints = workspace:FindFirstChild("Checkpoints")
      assert(checkpoints, "map setup did not create Checkpoints")
      local startPad = checkpoints:FindFirstChild("StartPad")
      assert(startPad and startPad:GetAttribute("Stage") == 0, "StartPad is missing")
      __test.join(player)
      player.CharacterAdded:Fire(player.Character)
      __test.runTasks()
      local root = player.Character:FindFirstChild("HumanoidRootPart")
      assert(math.abs(root.Position.Y - (startPad.Position.Y + 4)) < 0.01, "the character did not spawn on StartPad")
      local stats = player:FindFirstChild("leaderstats")
      local stage = stats and stats:FindFirstChild("Stage")
      local wins = stats and stats:FindFirstChild("Wins")
      assert(stage and wins, "the server did not create Stage and Wins")
      __test.clock = 1
      local part3 = checkpoints:FindFirstChild("Checkpoint3")
      assert(part3 and part3:GetAttribute("Stage") == 3, "Checkpoint3 is missing")
      part3.Touched:Fire(player.Character:FindFirstChild("HumanoidRootPart"))
      assert(stage.Value == 3, "touching Checkpoint3 did not set Stage 3")
      assert(__test.store["ObbyProgress_v1/player_11"] == 3, "Stage 3 was not saved")
      __test.clock = 2
      local finish = checkpoints:FindFirstChild("Finish")
      assert(finish and finish:GetAttribute("Finish") == true, "Finish pad is missing the Finish attribute")
      finish.Touched:Fire(player.Character:FindFirstChild("HumanoidRootPart"))
      assert(wins.Value == 1, "touching Finish did not add a Win")
      assert(stage.Value == 0, "Finish did not reset Stage")
      assert(__test.store["ObbyProgress_v1/player_11"] == 0, "Finish did not save the reset stage")
      local after = player.Character:FindFirstChild("HumanoidRootPart")
      assert(math.abs(after.Position.Y - (startPad.Position.Y + 4)) < 0.01, "respawn did not return to StartPad")
      wins.Changed:Fire()
      stage.Changed:Fire()
      local gui = player.PlayerGui:FindFirstChild("ObbyHud")
      assert(gui, "the client did not create ObbyHud")
      assert(gui:FindFirstChild("StageLabel").Text == "Stage: 0", "the Stage label did not update")
      assert(gui:FindFirstChild("WinsLabel").Text == "Wins: 1", "the Wins label did not update")
      return { ok = true, wins = wins.Value }
    `,
  },
  {
    id: "tycoon-loop",
    label: "full tycoon loop: setup base, upgrade remote, saved cash and HUD",
    scripts: () => fullScripts("tycoon-loop"),
    setup: `
      P = __test.makePlayer("Tester", 12)
    `,
    check: `
      local player = P
      assert(workspace:FindFirstChild("TycoonBase"), "map setup did not create TycoonBase")
      __test.join(player)
      local stats = player:FindFirstChild("leaderstats")
      local cash = stats and stats:FindFirstChild("Cash")
      local rate = stats and stats:FindFirstChild("Rate")
      assert(cash and rate, "the server did not create Cash and Rate")
      assert(rate.Value == 5, "the base income rate is wrong")
      local remotes = ReplicatedStorage:FindFirstChild("Remotes")
      local upgrade = remotes and remotes:FindFirstChild("Upgrade")
      assert(upgrade, "the server did not create the Upgrade remote")
      local gui = player.PlayerGui:FindFirstChild("TycoonHud")
      assert(gui, "the client did not create TycoonHud")
      local panel = gui:FindFirstChild("Panel")
      local button = panel and panel:FindFirstChild("UpgradeButton")
      assert(button, "the client did not create the Upgrade button")
      cash.Value = 60
      button.Activated:Fire()
      assert(cash.Value == 10, "the upgrade charged the wrong amount")
      assert(rate.Value == 10, "the upgrade did not raise income")
      local status = panel:FindFirstChild("StatusLabel")
      assert(string.find(status.Text, "10") ~= nil, "the HUD did not show the upgrade result")
      __test.remove(player)
      local saved = __test.store["TycoonData_v1/player_12"]
      assert(type(saved) == "table" and saved.cash == 10 and saved.rate == 10, "the tycoon data was not saved")
      return { ok = true, cash = saved.cash, rate = saved.rate }
    `,
  },
  {
    id: "simulator-loop",
    label: "full simulator loop: setup gems, collect, sell, rebirth, saved progress and HUD",
    scripts: () => fullScripts("simulator-loop"),
    setup: `
      P = __test.makePlayer("Tester", 14)
    `,
    check: `
      local player = P
      local collectibles = workspace:FindFirstChild("Collectibles")
      local sellPad = workspace:FindFirstChild("SellPad")
      assert(collectibles and sellPad, "map setup did not create Collectibles and SellPad")
      local gem = collectibles:FindFirstChild("Gem1")
      assert(gem and gem:GetAttribute("Value") == 1, "Gem1 is missing its Value attribute")
      __test.join(player)
      local stats = player:FindFirstChild("leaderstats")
      local cash = stats and stats:FindFirstChild("Cash")
      local ore = stats and stats:FindFirstChild("Ore")
      local rebirths = stats and stats:FindFirstChild("Rebirths")
      assert(cash and ore and rebirths, "the server did not create Cash, Ore and Rebirths")
      local remotes = ReplicatedStorage:FindFirstChild("Remotes")
      local sell = remotes and remotes:FindFirstChild("Sell")
      local rebirth = remotes and remotes:FindFirstChild("Rebirth")
      assert(sell and rebirth, "the server did not create the Sell and Rebirth remotes")
      local gui = player.PlayerGui:FindFirstChild("SimulatorHud")
      local panel = gui and gui:FindFirstChild("Panel")
      local sellButton = panel and panel:FindFirstChild("SellButton")
      local rebirthButton = panel and panel:FindFirstChild("RebirthButton")
      assert(sellButton and rebirthButton, "the client did not create the Sell and Rebirth buttons")
      local root = player.Character:FindFirstChild("HumanoidRootPart")
      __test.clock = 1
      gem.Touched:Fire(root)
      assert(ore.Value == 1, "touching a gem did not add Ore")
      gem.Touched:Fire(root)
      assert(ore.Value == 1, "the collect cooldown did not block a second touch")
      __test.clock = 2
      gem.Touched:Fire(root)
      assert(ore.Value == 2, "the collect cooldown did not expire")
      sellButton.Activated:Fire()
      assert(cash.Value == 10, "selling 2 Ore did not add $10")
      assert(ore.Value == 0, "selling did not clear Ore")
      local status = panel:FindFirstChild("StatusLabel")
      assert(string.find(status.Text, "10") ~= nil, "the HUD did not show the sale result")
      cash.Value = 100
      rebirthButton.Activated:Fire()
      assert(rebirths.Value == 1, "rebirth did not increment Rebirths")
      assert(cash.Value == 0, "rebirth did not reset Cash")
      assert(string.find(status.Text, "Rebirth 1") ~= nil, "the HUD did not show the rebirth result")
      __test.remove(player)
      local saved = __test.store["SimulatorData_v1/player_14"]
      assert(type(saved) == "table" and saved.rebirths == 1 and saved.cash == 0, "the simulator data was not saved")
      return { ok = true, cash = saved.cash, rebirths = saved.rebirths }
    `,
  },
  {
    id: "part-motion",
    label: "moving platform sample loads and starts its task",
    scripts: () => scriptsFor("part-motion", [0]),
    setup: `
      P = Instance.new("Part")
      P.Name = "MovingPlatform"
      P.Anchored = true
      P.Parent = workspace
    `,
    check: `
      return { ok = P.Anchored == true, tasks = #__test.tasks }
    `,
  },
];

async function main() {
  let passed = 0;
  for (const scenario of scenarios) {
    const result = await runScenario(scenario.id, scenario.setup, scenario.scripts(), scenario.check);
    passed += 1;
    console.log(`PASS ${scenario.id}: ${scenario.label}${result.coins !== undefined ? ` (coins=${result.coins})` : ""}${result.health !== undefined ? ` (health=${result.health})` : ""}${result.cash !== undefined ? ` (cash=${result.cash}, rate=${result.rate})` : ""}${result.wins !== undefined ? ` (wins=${result.wins})` : ""}`);
  }
  console.log(`\n${passed}/${scenarios.length} sample game scenarios ran in real Luau.`);
  console.log("HARNESS PASS");
}

main().catch((error) => {
  console.error(`HARNESS FAIL: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
