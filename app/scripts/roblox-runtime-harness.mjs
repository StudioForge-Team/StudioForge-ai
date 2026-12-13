#!/usr/bin/env node
/**
 * Real Luau runtime smoke test for the copyable Roblox recipes.
 *
 * The parser proves syntax. This harness loads each recipe in a real Luau WebAssembly VM
 * (@luau-rs/luau) against a small Roblox API double, then drives the GUI, remote, touch,
 * shop, DataStore and combat events. It is not a Roblox server and it does not replace a live
 * Studio playtest; it catches the runtime errors a parser cannot see before the recipe is
 * offered to the model.
 *
 * Run: npm run harness:roblox-runtime
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { LuaWorker } from "@luau-rs/luau/worker";

const require = createRequire(import.meta.url);
const { ROBLOX_RECIPES } = require("../dist-electron/robloxRecipes.js");

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MOCK = fs.readFileSync(path.join(HERE, "roblox-runtime-mock.luau"), "utf8");

function recipe(id) {
  const found = ROBLOX_RECIPES.find((entry) => entry.id === id);
  if (!found) throw new Error(`Missing recipe ${id}`);
  return found;
}

function scriptsFor(id, indexes = null) {
  const entry = recipe(id);
  const scripts = indexes ? indexes.map((index) => entry.scripts[index]) : entry.scripts;
  if (scripts.some((script) => !script)) throw new Error(`Missing script in ${id}`);
  return [...scripts].sort((left, right) => {
    const order = { Server: 0, Edit: 1, Client: 2 };
    return (order[left.context] ?? 1) - (order[right.context] ?? 1);
  });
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
    id: "part-motion",
    label: "moving platform recipe loads and starts its task",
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
    console.log(`PASS ${scenario.id}: ${scenario.label}${result.coins !== undefined ? ` (coins=${result.coins})` : ""}${result.health !== undefined ? ` (health=${result.health})` : ""}`);
  }
  console.log(`\n${passed}/${scenarios.length} recipe scenarios ran in real Luau.`);
  console.log("HARNESS PASS");
}

main().catch((error) => {
  console.error(`HARNESS FAIL: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
