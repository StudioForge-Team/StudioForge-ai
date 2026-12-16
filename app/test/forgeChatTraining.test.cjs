const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { createDom, types } = require("rbx-dom");

const {
  buildForgeChatIndex,
  forgeChatKindCounts,
  forgeChatMemoryBlock,
  forgeChatSeedRecords,
  readForgeChatFile,
  redactForgeChatText,
  searchForgeChatIndex,
} = require("../dist-electron/forgeChatCorpus.js");
const {
  FORGE_CHAT_CHECKS,
  FORGE_CHAT_CHECK_COUNT,
  FORGE_CHAT_PARAPHRASE_CHECKS,
  FORGE_CHAT_PARAPHRASE_COUNT,
  forgeChatQuality,
} = require("../dist-electron/forgeChatEval.js");
const { FORGE_CHAT_CONTEXT, FORGE_CHAT_REQUEST_CONTEXT } = require("../dist-electron/forgeChat.js");
const { FREE_DEFAULT } = require("../dist-electron/freeDefault.js");
const { contextLabel } = require("../dist-chat/modelChoices.js");

function tagged(type, value) {
  return types.taggedVariant(type, value);
}

function part(name, position, size) {
  return {
    className: "Part",
    name,
    properties: {
      Size: tagged("Vector3", types.vector3(...size)),
      CFrame: tagged("CFrame", types.cframeFromPosition(types.vector3(...position))),
      Color: tagged("Color3", types.color3(0.3, 0.5, 0.2)),
    },
  };
}

function writePlace(file, source) {
  const dom = createDom({
    className: "DataModel",
    children: [
      {
        className: "Workspace",
        children: [
          {
            className: "Model",
            name: "Oak Tree",
            children: [
              part("Trunk", [0, 4, 0], [2, 8, 2]),
              part("Crown", [0, 10, 0], [8, 5, 8]),
              part("Rock", [3, 1, 0], [3, 2, 3]),
              { className: "Script", name: "SaveData", properties: { Source: source } },
            ],
          },
        ],
      },
      {
        className: "ServerScriptService",
        children: [{ className: "ModuleScript", name: "Shop", properties: { Source: source } }],
      },
    ],
  });
  fs.writeFileSync(file, dom.toBinary({ compression: "none" }));
}

test("the file reader extracts coding and planning patterns from a local place", () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-chat-test-"));
  const file = path.join(folder, "forest.rbxl");
  try {
    writePlace(file, [
      "local DataStoreService = game:GetService(\"DataStoreService\")",
      "local token = \"super-secret-value\"",
      "local store = DataStoreService:GetDataStore(\"Saves\")",
      "local function save(player)",
      "  store:UpdateAsync(tostring(player.UserId), function(old)",
      "    return { coins = (old and old.coins or 0) + 1 }",
      "  end)",
      "end",
      "game.Players.PlayerRemoving:Connect(save)",
    ].join("\n"));
    const learned = readForgeChatFile(file);
    assert.equal(learned.source, "forest.rbxl");
    const learnedSearch = searchForgeChatIndex(
      buildForgeChatIndex([...forgeChatSeedRecords(), ...learned.records]),
      "SaveData DataStore coins",
      10,
    );
    assert.ok(learnedSearch.some((record) => record.source === "forest.rbxl" && record.kind === "coding"));
    assert.equal(learned.scripts, 2);
    assert.ok(learned.parts >= 3);
    assert.ok(learned.records.some((record) => record.kind === "coding"));
    assert.ok(learned.records.some((record) => record.kind === "planning"));
    assert.equal(learned.records.some((record) => record.text.includes("super-secret-value")), false);
    assert.match(learned.records.find((record) => record.kind === "coding").text, /UpdateAsync/);
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

test("a Toolbox model becomes a building example", () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-chat-test-"));
  const file = path.join(folder, "oak.rbxm");
  try {
    const dom = createDom({
      className: "DataModel",
      children: [{
        className: "Model",
        name: "Oak Tree",
        children: [
          part("Trunk", [0, 4, 0], [2, 8, 2]),
          part("Crown", [0, 10, 0], [8, 5, 8]),
          part("Rock", [3, 1, 0], [3, 2, 3]),
        ],
      }],
    });
    fs.writeFileSync(file, dom.toBinary({ compression: "none" }));
    const learned = readForgeChatFile(file);
    const building = learned.records.find((record) => record.kind === "building");
    assert.ok(building);
    assert.match(building.text, /3 visible parts/);
    assert.match(building.text, /Oak Tree/);
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

test("the local trainer indexes coding, planning and voice examples", () => {
  const seeds = forgeChatSeedRecords();
  const counts = forgeChatKindCounts(seeds);
  assert.ok(counts.coding >= 2);
  assert.ok(counts.planning >= 2);
  assert.ok(counts.speech >= 3);
  assert.ok(counts.building >= 1);

  const index = buildForgeChatIndex(seeds, "2026-12-12T00:00:00.000Z");
  assert.equal(index.count, seeds.length);
  assert.equal(index.trainedAt, "2026-12-12T00:00:00.000Z");
  const save = searchForgeChatIndex(index, "datastore save player coins", 2);
  assert.ok(save.length);
  assert.equal(save[0].kind, "coding");
  const plan = searchForgeChatIndex(index, "plan a tycoon game loop", 2);
  assert.ok(plan.length);
  assert.equal(plan[0].kind, "planning");
  const voice = searchForgeChatIndex(index, "how should Forge explain and talk", 2);
  assert.ok(voice.length);
  assert.equal(voice[0].kind, "speech");
  const cooldown = searchForgeChatIndex(index, "server cooldown for a repeatable action", 2);
  assert.equal(cooldown[0].kind, "coding");
  assert.match(cooldown[0].title, /cooldown/i);
  const obby = searchForgeChatIndex(index, "design an obby for new players", 2);
  assert.equal(obby[0].kind, "planning");
  assert.match(obby[0].title, /obby/i);
  const duplicate = searchForgeChatIndex(index, "stop players duplicating a purchase", 2);
  assert.equal(duplicate[0].kind, "coding");
  assert.match(duplicate[0].text, /duplicate/i);
  const mobile = searchForgeChatIndex(index, "mobile game is laggy", 2);
  assert.equal(mobile[0].kind, "planning");
  assert.match(mobile[0].text, /mobile/i);
  const sword = searchForgeChatIndex(index, "make a sword tool", 2);
  assert.equal(sword[0].kind, "coding");
  assert.match(sword[0].title, /sword/i);
  const doubleJump = searchForgeChatIndex(index, "add a double jump", 2);
  assert.equal(doubleJump[0].kind, "coding");
  assert.match(doubleJump[0].title, /double jump/i);
  const lobby = searchForgeChatIndex(index, "create a lobby", 2);
  assert.equal(lobby[0].kind, "planning");
  assert.match(lobby[0].title, /lobby/i);
  const sessionLock = searchForgeChatIndex(index, "lock a player save during an update", 2);
  assert.equal(sessionLock[0].kind, "coding");
  assert.match(sessionLock[0].title, /lock a player save/i);
  const remote = searchForgeChatIndex(index, "validate a remote event on the server", 2);
  assert.equal(remote[0].kind, "coding");
  assert.match(remote[0].title, /remote event/i);
  const errorVoice = searchForgeChatIndex(index, "how should Forge explain an error", 2);
  assert.equal(errorVoice[0].kind, "speech");
  assert.match(errorVoice[0].title, /explain an error/i);
  const gamepass = forgeChatSeedRecords().find((record) => record.title === "Check gamepass ownership on the server");
  assert.ok(gamepass);
  assert.match(gamepass.text, /PromptGamePassPurchaseFinished/);
  assert.doesNotMatch(gamepass.text, /ProcessReceipt/);
  const developerProduct = forgeChatSeedRecords().find((record) => record.title === "Grant a developer product once");
  assert.ok(developerProduct);
  assert.match(developerProduct.text, /ProcessReceipt/);
  assert.match(developerProduct.text, /PurchaseId/);
  for (const seedItem of seeds) assert.doesNotMatch(seedItem.text, /\[redacted\]/, `${seedItem.title} has redacted seed code`);
  const lighting = searchForgeChatIndex(index, "improve the lighting in my game", 2);
  assert.equal(lighting[0].kind, "building");
  assert.match(lighting[0].title, /lighting/i);
  const rejoin = searchForgeChatIndex(index, "players lose their coins when they rejoin", 2);
  assert.equal(rejoin[0].kind, "coding");
  const teams = searchForgeChatIndex(index, "teams are uneven when the round starts", 2);
  assert.equal(teams[0].kind, "planning");
  const dark = searchForgeChatIndex(index, "the map is too dark on phones", 2);
  assert.equal(dark[0].kind, "building");
  const spam = searchForgeChatIndex(index, "the remote can be spammed", 2);
  assert.equal(spam[0].kind, "coding");
  assert.equal(forgeChatQuality(index), 100, `reference match is ${forgeChatQuality(index)}%`);
});

test("the expanded chat pack covers 100 patterns and passes all 100 checks exactly", () => {
  const seeds = forgeChatSeedRecords();
  assert.equal(seeds.length, 100);
  assert.equal(FORGE_CHAT_CHECK_COUNT, 100);
  assert.equal(new Set(seeds.map((record) => record.id)).size, seeds.length);
  const index = buildForgeChatIndex(seeds, "2026-12-13T00:00:00.000Z");
  assert.equal(index.version, 3);
  assert.ok(index.documents.every((document) => document.phrases && typeof document.phrases === "object"));
  assert.equal(forgeChatQuality(index), 100);
  for (const check of FORGE_CHAT_CHECKS) {
    const hits = searchForgeChatIndex(index, check.query, 3);
    assert.equal(hits[0]?.kind, check.kind, `wrong top kind for: ${check.query}`);
    assert.ok(
      hits.some((hit) => `${hit.title} ${hit.text}`.toLowerCase().includes(check.phrase)),
      `missing phrase "${check.phrase}" for: ${check.query}`,
    );
  }
});

test("natural paraphrases stay separate from the coverage fixtures and still hit the right pattern", () => {
  const index = buildForgeChatIndex(forgeChatSeedRecords());
  assert.equal(FORGE_CHAT_PARAPHRASE_COUNT, 23);
  for (const check of FORGE_CHAT_PARAPHRASE_CHECKS) {
    const hits = searchForgeChatIndex(index, check.query, 3);
    assert.equal(hits[0]?.kind, check.kind, `wrong top kind for paraphrase: ${check.query}`);
    assert.ok(
      hits.some((hit) => `${hit.title} ${hit.text}`.toLowerCase().includes(check.phrase)),
      `missing phrase "${check.phrase}" for paraphrase: ${check.query}`,
    );
  }
});

test("the corrected practical examples keep their required setup and cleanup", () => {
  const seeds = forgeChatSeedRecords();
  const find = (title) => seeds.find((record) => record.title === title);
  const sprint = find("Sprint stamina with server checks");
  assert.ok(sprint);
  assert.match(sprint.text, /remote:FireClient/);
  assert.doesNotMatch(sprint.text, /coins = 0/);
  const conveyor = find("Conveyor belt with AssemblyLinearVelocity");
  assert.match(conveyor.text, /humanoid:Move/);
  assert.match(conveyor.text, /not set AssemblyLinearVelocity on an anchored part/);
  const trampoline = find("Trampoline with a capped launch");
  assert.match(trampoline.text, /originalJumpPower/);
  const coin = find("Spinning coin with TweenService");
  assert.match(coin.text, /RunService.Heartbeat/);
  const gun = find("Raycast gun with a server hit check");
  assert.match(gun.text, /RaycastParams.new\(\)/);
  assert.match(gun.text, /muzzle/);
  const killBrick = find("Kill brick with a server debounce");
  assert.match(killBrick.text, /do not destroy the brick/i);
});

test("common words reach the right pattern through synonyms and phrases", () => {
  const index = buildForgeChatIndex(forgeChatSeedRecords());
  const cash = searchForgeChatIndex(index, "cash reward for touching a part", 3);
  assert.ok(cash.some((hit) => /coins/i.test(hit.text)), "cash reaches the coin patterns");
  const gun = searchForgeChatIndex(index, "gun raycast damage", 3);
  assert.ok(gun.some((hit) => /Raycast/.test(hit.text)), "gun reaches the raycast pattern");
  const kill = searchForgeChatIndex(index, "how do I make a kill brick", 1)[0];
  assert.match(kill.title, /kill brick/i);
  const health = searchForgeChatIndex(index, "how do I make a health bar", 1)[0];
  assert.match(health.title, /health bar/i);
  const tower = searchForgeChatIndex(index, "how do I plan a tower defense", 1)[0];
  assert.equal(tower.kind, "planning");
  assert.match(tower.title, /tower defense/i);
  const terrain = searchForgeChatIndex(index, "how do I build terrain", 1)[0];
  assert.equal(terrain.kind, "building");
  const voice = searchForgeChatIndex(index, "how should Forge explain a code change", 1)[0];
  assert.equal(voice.kind, "speech");
});

test("redaction keeps a pattern but removes a secret", () => {
  const redacted = redactForgeChatText('local apiKey = "abc123456789"\nlocal token = "xyz987654321"\nlocal key = "player_"');
  assert.doesNotMatch(redacted, /abc123456789|xyz987654321/);
  assert.match(redacted, /\[redacted\]/);
  assert.match(redacted, /local key = "player_"/, "a normal DataStore key must not be redacted");
  assert.match(redactForgeChatText('local key = "actual-private-key"'), /\[redacted\]/, "a secret bare key must still be redacted");
});

test("older turns are retrieved when the chat is over the request limit", () => {
  const messages = Array.from({ length: 10 }, (_, index) => ({
    role: index % 2 === 0 ? "user" : "assistant",
    content: index === 1
      ? "The blue keycard opens the west vault, and the guard patrols the long west hall at midnight."
      : `Short turn ${index}.`,
  }));
  const block = forgeChatMemoryBlock(messages, "where is the blue keycard used?");
  assert.match(block, /Earlier chat memory/);
  assert.match(block, /blue keycard/);
  assert.match(block, /Forge:/);
  assert.equal(forgeChatMemoryBlock(messages, "a" ), "", "a query without useful terms adds no memory");
});

test("Forge AI keeps 5M local memory and asks the local engine for up to 16K", () => {
  assert.equal(FORGE_CHAT_CONTEXT, 5_000_000);
  assert.equal(FORGE_CHAT_REQUEST_CONTEXT, 16_384);
  assert.equal(FREE_DEFAULT.modelContext, 16_384);
  assert.equal(contextLabel(FORGE_CHAT_CONTEXT), "5M context");
});
