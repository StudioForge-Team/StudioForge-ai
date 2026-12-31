// Forge V1.0 complete starter games: a whole-game ask installs the map, a server Script and a
// client HUD in one Edit-mode execute_luau build. Every shipped game script and its installer
// must pass the same preflight, review and Luau syntax checks as hand-written code, and the
// shipped scripts must match the tested full-game samples.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const { preflightLuau } = require("../dist-electron/luauPreflight.js");
const { reviewRobloxCode } = require("../dist-electron/robloxReview.js");
const { prepareStudioRequest } = require("../dist-electron/studioRequest.js");
const { SAMPLE_GAMES } = require("./fixtures/robloxSampleGames.cjs");

const ROOT = path.resolve(__dirname, "..");
const TRAINER = path.join(ROOT, "trainer");
const TOOL_NAMES = [
  "generate_3d_model", "generate_image", "generate_sound", "build_ui", "rig_3d_model", "insert_3d_model",
  "execute_luau", "get_studio_state", "get_console_output", "search_game_tree", "script_search",
  "script_grep", "script_read", "start_stop_play", "screen_capture", "load_skill", "multi_edit", "web_search",
];
const TOOLS = TOOL_NAMES.map((name) => ({ type: "function", function: { name, parameters: { type: "object", properties: {} } } }));

const PROBE_SCRIPT = `
import json, sys
sys.path.insert(0, '.')
import forge_tools
payload = json.load(sys.stdin)
out = {}
for prompt in payload['prompts']:
    out[prompt] = {
        'plan': forge_tools.plan_tool_call([{'role': 'user', 'content': prompt}], payload['tools']),
        'game': forge_tools.studio_game_plan(prompt),
    }
print(json.dumps(out))
`;

const BLUEPRINT_SCRIPT = `
import json, sys
sys.path.insert(0, '.')
import forge_reasoner as fr
payload = json.load(sys.stdin)
out = {}
for prompt in payload['prompts']:
    state = fr.parse_state_from_prompt(prompt)
    prepared = fr.prepare(state)
    thinking, reply = fr.compose_answer(state, prepared)
    out[prompt] = reply
print(json.dumps(out))
`;

function runPython(script, input) {
  const result = spawnSync("python", ["-c", script], {
    cwd: TRAINER,
    input: JSON.stringify(input),
    encoding: "utf8",
    env: { ...process.env, PYTHONIOENCODING: "utf8" },
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result.stdout;
}

const GAME_ASKS = [
  ["obby", "make a full game", "ForgeObbyServer", "ForgeObbyClient"],
  ["obby", "build a complete game for me", "ForgeObbyServer", "ForgeObbyClient"],
  ["obby", "build a whole game in studio", "ForgeObbyServer", "ForgeObbyClient"],
  ["obby", "make an obby", "ForgeObbyServer", "ForgeObbyClient"],
  ["obby", "make a full obby game with checkpoints and a timer", "ForgeObbyServer", "ForgeObbyClient"],
  ["tycoon", "make a tycoon", "ForgeTycoonServer", "ForgeTycoonClient"],
  ["tycoon", "make a tycoon game", "ForgeTycoonServer", "ForgeTycoonClient"],
  ["tycoon", "make a complete tycoon with droppers and upgrades", "ForgeTycoonServer", "ForgeTycoonClient"],
  ["obby", "make a full game with checkpoints", "ForgeObbyServer", "ForgeObbyClient"],
  ["simulator", "make a mining simulator", "ForgeSimulatorServer", "ForgeSimulatorClient"],
  ["simulator", "make a simulator", "ForgeSimulatorServer", "ForgeSimulatorClient"],
  ["arena", "make a round-based arena game", "ForgeArenaServer", "ForgeArenaClient"],
  ["arena", "make an arena game", "ForgeArenaServer", "ForgeArenaClient"],
  ["arena", "make a pvp game", "ForgeArenaServer", "ForgeArenaClient"],
];
const PIECE_ASKS = [
  "make a tycoon upgrade button",
  "make a complete tycoon upgrade button",
  "make a complete tycoon save system",
  "make a full leaderboard system for my tycoon",
  "make a tycoon shop",
  "make a tycoon with a shop",
  "make a full game with a shop",
  "make a pet simulator",
  "make a clicker game",
  "make a battle royale game",
  "make a tycoon in my obby game",
  "make a tycoon game pass",
  "make a simulator script",
  "make a team deathmatch game",
  "how do I make a tycoon?",
  "make a checkpoint",
  "make a health bar",
  "make a shop GUI button for my tycoon",
];
const probes = JSON.parse(runPython(PROBE_SCRIPT, {
  prompts: GAME_ASKS.map((entry) => entry[1]).concat(PIECE_ASKS),
  tools: TOOLS,
}));

function luaCompile(code) {
  const { lauxlib, lua, lualib, to_luastring } = require("fengari");
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  const status = lauxlib.luaL_loadstring(L, to_luastring(code));
  const error = status === lua.LUA_OK ? "" : lua.lua_tojsstring(L, -1);
  lua.lua_close(L);
  return { ok: status === lua.LUA_OK, error };
}

function assertCleanStudioWrite(code) {
  const pre = preflightLuau(code, "Edit", { wholeScript: true });
  assert.deepEqual(pre.errors, [], "preflight errors");
  assert.deepEqual(pre.fixes, [], "preflight must not need fixes");
  const review = reviewRobloxCode(pre.code, "Edit", true);
  assert.deepEqual(review.errors, [], "review errors");
  assert.deepEqual(review.warnings, [], "review warnings");
  const prepared = prepareStudioRequest("execute_luau", { code, datamodel_type: "Edit" }, new Set(["execute_luau"]));
  assert.deepEqual(prepared.errors, [], "prepared errors");
  assert.deepEqual(prepared.preflightFixes, [], "prepared fixes");
  assert.deepEqual(prepared.reviewWarnings, [], "prepared warnings");
}

test("whole-game asks plan one Edit-mode build that installs the map, server Script and client HUD", () => {
  for (const [genre, prompt, serverName, clientName] of GAME_ASKS) {
    const entry = probes[prompt];
    const plan = entry.plan;
    assert.equal(plan?.name, "execute_luau", `${prompt}: tool`);
    assert.equal(plan.arguments.datamodel_type, "Edit", `${prompt}: Edit mode`);
    const code = plan.arguments.code;
    assert.match(code, new RegExp(`putScript\\("Script", "${serverName}", ServerScriptService,`), `${prompt}: server Script`);
    assert.match(code, new RegExp(`putScript\\("LocalScript", "${clientName}", StarterPlayerScripts,`), `${prompt}: client LocalScript`);
    assert.match(code, /Map setup for this game/, `${prompt}: map setup block`);
    assert.match(code, /local StarterPlayer = game:GetService\("StarterPlayer"\)/, `${prompt}: StarterPlayer service`);
    assert.doesNotMatch(code, /GetService\("StarterPlayerScripts"\)/, `${prompt}: StarterPlayerScripts is not a service`);
    assert.equal(entry.game?.id, `game-${genre}`, `${prompt}: game id`);
    assert.equal(entry.game.scripts.length, 2, `${prompt}: server and client scripts`);
    assertCleanStudioWrite(code);
  }
});

test("single pieces and questions stay out of the complete-game builder", () => {
  for (const prompt of PIECE_ASKS) {
    const entry = probes[prompt];
    assert.equal(entry.game, null, `${prompt}: must not plan a complete game`);
    const args = JSON.stringify(entry.plan?.arguments ?? {});
    assert.doesNotMatch(args, /Forge(?:Obby|Tycoon|Simulator|Arena)Server/, `${prompt}: must not install a full game server`);
    assert.doesNotMatch(args, /Map setup for this game/, `${prompt}: must not run the full game map setup`);
  }
  // The single-piece recipes still work next to the game builder.
  for (const [prompt, script] of [["make a checkpoint", "ForgeCheckpoint"], ["make a health bar", "ForgeHealthBar"]]) {
    const plan = probes[prompt].plan;
    assert.equal(plan?.name, "execute_luau", `${prompt}: still a Studio build`);
    assert.match(plan.arguments.code, new RegExp(script), `${prompt}: still installs its own script`);
  }
  assert.equal(probes["how do I make a tycoon?"].plan, null, "a how-to question is not a build");
});

test("every shipped game script matches its tested sample and passes preflight, review and Luau syntax", () => {
  const sampleByGenre = {
    obby: "checkpoint-obby",
    tycoon: "tycoon-loop",
    simulator: "simulator-loop",
    arena: "round-arena",
  };
  for (const genre of Object.keys(sampleByGenre)) {
    const prompt = GAME_ASKS.find((entry) => entry[0] === genre)[1];
    const game = probes[prompt].game;
    const sample = SAMPLE_GAMES.find((item) => item.id === sampleByGenre[genre]);
    assert.ok(sample, `${genre}: missing sample game`);
    assert.equal(game.setup, sample.setup.code, `${genre}: the shipped map setup must match the tested sample`);
    const server = game.scripts.find((script) => script.role === "server");
    const client = game.scripts.find((script) => script.role === "client");
    assert.equal(server.source, sample.scripts.find((item) => item.context === "Server").code, `${genre}: server Script drift`);
    assert.equal(client.source, sample.scripts.find((item) => item.context === "Client").code, `${genre}: client LocalScript drift`);
    for (const script of game.scripts) {
      const context = script.role === "server" ? "Server" : "Client";
      const check = preflightLuau(script.source, context);
      assert.deepEqual(check.errors, [], `${genre} ${script.name}: ${check.errors.join("; ")}`);
      assert.deepEqual(check.fixes, [], `${genre} ${script.name}: must not need repairs`);
      const review = reviewRobloxCode(script.source, context, true);
      assert.deepEqual(review.errors, [], `${genre} ${script.name}: review errors: ${review.errors.join("; ")}`);
      assert.deepEqual(review.warnings, [], `${genre} ${script.name}: review warnings: ${review.warnings.join("; ")}`);
      const compiled = luaCompile(script.source);
      assert.equal(compiled.ok, true, `${genre} ${script.name}: ${compiled.error}`);
    }
    const setup = preflightLuau(game.setup, "Edit");
    assert.deepEqual(setup.errors, [], `${genre}: map setup preflight: ${setup.errors.join("; ")}`);
    assert.deepEqual(setup.fixes, [], `${genre}: map setup must not need repairs`);
    assert.equal(luaCompile(game.setup).ok, true, `${genre}: map setup Lua syntax`);
  }
});

test("the world objects each game script waits for are created by its map setup", () => {
  const waited = {
    obby: ["Checkpoints"],
    tycoon: [],
    simulator: ["Collectibles", "SellPad"],
    arena: ["LobbySpawn", "ArenaSpawn"],
  };
  const built = {
    obby: ["Checkpoints", "Finish"],
    tycoon: ["TycoonBase", "Pad", "Dropper", "Sign"],
    simulator: ["Collectibles", "SellPad"],
    arena: ["LobbySpawn", "ArenaSpawn", "ArenaCover1", "ArenaCover2"],
  };
  for (const genre of Object.keys(waited)) {
    const prompt = GAME_ASKS.find((entry) => entry[0] === genre)[1];
    const game = probes[prompt].game;
    const sources = game.scripts.map((script) => script.source).join("\n");
    for (const name of waited[genre]) {
      assert.ok(sources.includes(`"${name}"`), `${genre}: a script waits for ${name}`);
    }
    for (const name of built[genre]) {
      assert.ok(game.setup.includes(`"${name}"`), `${genre}: the map setup creates ${name}`);
    }
  }
});

test("each complete game carries its full loop: sever-owned state, saving, remotes and HUD", () => {
  const promptFor = (genre) => GAME_ASKS.find((entry) => entry[0] === genre)[1];
  const scriptOf = (genre, role) => probes[promptFor(genre)].game.scripts.find((script) => script.role === role).source;
  const expect = (genre, role, label, pattern) => {
    const source = scriptOf(genre, role);
    if (pattern.absent) {
      assert.doesNotMatch(source, pattern.absent, `${genre} ${role}: ${label}`);
    } else {
      assert.match(source, pattern.pattern, `${genre} ${role}: ${label}`);
    }
  };
  const shared = [
    ["gets DataStoreService", { pattern: /GetService\s*\(\s*["']DataStoreService["']\s*\)/ }],
    ["reads with GetAsync inside pcall", { pattern: /\bpcall\s*\([\s\S]{0,400}?\bGetAsync\s*\(/ }],
    ["writes with SetAsync or UpdateAsync inside pcall", { pattern: /\bpcall\s*\([\s\S]{0,400}?\b(?:SetAsync|UpdateAsync)\s*\(/ }],
    ["handles PlayerAdded", { pattern: /\bPlayerAdded\s*:\s*Connect\s*\(/ }],
    ["handles PlayerRemoving", { pattern: /\bPlayerRemoving\s*:\s*Connect\s*\(/ }],
    ["saves on BindToClose", { pattern: /\bBindToClose\s*\(/ }],
    ["creates leaderstats", { pattern: /["']leaderstats["']/ }],
    ["never reads LocalPlayer on the server", { absent: /\bPlayers\s*\.\s*LocalPlayer\b/ }],
  ];
  const clientHud = [
    ["creates a ScreenGui", { pattern: /Instance\.new\s*\(\s*["']ScreenGui["']/ }],
    ["parents the GUI to PlayerGui", { pattern: /\bPlayerGui\b/ }],
    ["creates TextLabels", { pattern: /Instance\.new\s*\(\s*["']TextLabel["']/ }],
    ["updates labels when values change", { pattern: /\.Changed\s*:\s*Connect\s*\(/ }],
    ["does not use DataStore on the client", { absent: /\bDataStoreService\b|\bMemoryStoreService\b/ }],
  ];
  for (const [label, pattern] of shared) expect("obby", "server", label, pattern);
  for (const [label, pattern] of [
    ["tracks Stage and Wins", { pattern: /["']Stage["'][\s\S]{0,800}?["']Wins["']/ }],
    ["connects Touched on checkpoints", { pattern: /\.Touched\s*:\s*Connect\s*\(/ }],
    ["places the character at a checkpoint", { pattern: /\bCharacterAdded\b[\s\S]{0,800}?(?:PivotTo|MoveTo|CFrame)/ }],
    ["handles the Finish attribute", { pattern: /GetAttribute\s*\(\s*["']Finish["']\s*\)/ }],
    ["grants a Win on finish", { pattern: /wins\.Value\s*=\s*wins\.Value\s*\+\s*1/ }],
  ]) expect("obby", "server", label, pattern);
  for (const [label, pattern] of clientHud) expect("obby", "client", label, pattern);
  for (const [label, pattern] of [
    ["reads leaderstats Stage and Wins", { pattern: /\bleaderstats\b[\s\S]{0,500}?\bStage\b[\s\S]{0,500}?\bWins\b/ }],
    ["shows a goal hint", { pattern: /GoalHint|Finish/ }],
  ]) expect("obby", "client", label, pattern);

  for (const [label, pattern] of shared) expect("tycoon", "server", label, pattern);
  for (const [label, pattern] of [
    ["tracks Cash and Rate", { pattern: /["']Cash["'][\s\S]{0,800}?["']Rate["']/ }],
    ["creates the Upgrade RemoteEvent", { pattern: /Instance\.new\s*\(\s*["']RemoteEvent["'][\s\S]{0,600}?["']Upgrade["']/ }],
    ["adds Rate to Cash in a yielding loop", { pattern: /\btask\.wait\s*\([\s\S]{0,800}?cash\.Value\s*=\s*cash\.Value\s*\+\s*rate\.Value/ }],
    ["checks the Upgrade cost on the server", { pattern: /cash\.Value\s*<\s*UPGRADE_COST/ }],
    ["answers the Upgrade remote on the server", { pattern: /upgradeRemote\.OnServerEvent\s*:\s*Connect\s*\(/ }],
  ]) expect("tycoon", "server", label, pattern);
  for (const [label, pattern] of clientHud) expect("tycoon", "client", label, pattern);
  for (const [label, pattern] of [
    ["creates a TextButton", { pattern: /Instance\.new\s*\(\s*["']TextButton["']/ }],
    ["fires the Upgrade remote", { pattern: /upgrade\s*[:.]\s*FireServer\s*\(/ }],
    ["reads leaderstats Cash and Rate", { pattern: /\bleaderstats\b[\s\S]{0,800}?\bCash\b[\s\S]{0,800}?\bRate\b/ }],
    ["shows the server upgrade result", { pattern: /upgrade\.OnClientEvent\s*:\s*Connect\s*\(/ }],
    ["does not grant Cash on the client", { absent: /[Cc]ash\s*\.\s*Value\s*(?:=(?!=)|\+=|-=)/ }],
  ]) expect("tycoon", "client", label, pattern);

  for (const [label, pattern] of shared) expect("simulator", "server", label, pattern);
  for (const [label, pattern] of [
    ["tracks Cash, Ore and Rebirths", { pattern: /["']Cash["'][\s\S]{0,1200}?["']Ore["'][\s\S]{0,1200}?["']Rebirths["']/ }],
    ["connects Touched on collectibles", { pattern: /\.Touched\s*:\s*Connect\s*\(/ }],
    ["creates Sell and Rebirth RemoteEvents", { pattern: /Instance\.new\s*\(\s*["']RemoteEvent["'][\s\S]{0,1200}?["']Sell["'][\s\S]{0,1200}?["']Rebirth["']/ }],
    ["checks the Rebirth cost on the server", { pattern: /cash\.Value\s*<\s*REBIRTH_COST/ }],
    ["grants Ore on collectible touch", { pattern: /ore\.Value\s*=\s*ore\.Value\s*\+\s*value/ }],
  ]) expect("simulator", "server", label, pattern);
  for (const [label, pattern] of clientHud) expect("simulator", "client", label, pattern);
  for (const [label, pattern] of [
    ["creates a TextButton", { pattern: /Instance\.new\s*\(\s*["']TextButton["']/ }],
    ["fires the Sell remote", { pattern: /sellRemote\s*:\s*FireServer\s*\(/ }],
    ["fires the Rebirth remote", { pattern: /rebirthRemote\s*:\s*FireServer\s*\(/ }],
    ["reads leaderstats Cash, Ore and Rebirths", { pattern: /\bleaderstats\b[\s\S]{0,1200}?\bCash\b[\s\S]{0,1200}?\bOre\b[\s\S]{0,1200}?\bRebirths\b/ }],
    ["does not grant Cash on the client", { absent: /[Cc]ash\s*\.\s*Value\s*(?:=(?!=)|\+=|-=)/ }],
  ]) expect("simulator", "client", label, pattern);

  for (const [label, pattern] of [
    ["creates Red and Blue teams", { pattern: /GetService\s*\(\s*["']Teams["']\s*\)[\s\S]{0,1200}?Instance\.new\s*\(\s*["']Team["']/ }],
    ["creates a RemoteEvent", { pattern: /Instance\.new\s*\(\s*["']RemoteEvent["']/ }],
    ["creates leaderstats Win tracking", { pattern: /["']leaderstats["'][\s\S]{0,600}?["']Wins["']/ }],
    ["has Waiting, Playing and Results states", { pattern: /["']Waiting["'][\s\S]{0,2500}?["']Playing["'][\s\S]{0,2500}?["']Results["']/ }],
    ["broadcasts with FireAllClients", { pattern: /\bFireAllClients\s*\(/ }],
    ["yields with task.wait", { pattern: /\btask\.wait\s*\(/ }],
    ["uses ArenaSpawn", { pattern: /\bArenaSpawn\b/ }],
    ["uses LobbySpawn", { pattern: /\bLobbySpawn\b/ }],
    ["awards 1 Win on the server", { pattern: /wins\.Value\s*=\s*wins\.Value\s*\+\s*1/ }],
    ["never reads LocalPlayer on the server", { absent: /\bPlayers\s*\.\s*LocalPlayer\b/ }],
  ]) expect("arena", "server", label, pattern);
  for (const [label, pattern] of clientHud) expect("arena", "client", label, pattern);
  for (const [label, pattern] of [
    ["listens to RoundState OnClientEvent", { pattern: /\bOnClientEvent\s*:\s*Connect\s*\(/ }],
    ["shows state and time in the banner", { pattern: /\bText\s*=\s*[^\n]*(?:state|time|timeLeft|countdown|Round|Waiting|Results)/ }],
    ["reads Wins from leaderstats", { pattern: /\bleaderstats\b[\s\S]{0,500}?\bWins\b/ }],
    ["does not grant Wins on the client", { absent: /[Ww]ins\s*\.\s*Value\s*(?:=(?!=)|\+=|-=)/ }],
  ]) expect("arena", "client", label, pattern);
});

test("the summary after a full-game install names the complete game and its parts, not an old recipe", () => {
  const SUMMARY_SCRIPT = `
import json, sys
sys.path.insert(0, '.')
import forge_tools
payload = json.load(sys.stdin)
prompt = payload['prompt']
plan = forge_tools.plan_tool_call([{'role': 'user', 'content': prompt}], payload['tools'])
messages = [
    {'role': 'user', 'content': prompt},
    {'role': 'assistant', 'content': '', 'tool_calls': [{'id': 'c1', 'type': 'function', 'function': {'name': plan['name'], 'arguments': json.dumps(plan['arguments'])}}]},
    {'role': 'tool', 'tool_call_id': 'c1', 'content': payload['output']},
]
summary = forge_tools.summarize_tool_results(messages, prompt)
print(json.dumps({'summary': list(summary or [])}))
`;
  for (const [prompt, title, serverName, clientName] of [
    ["make a full obby game with checkpoints and a timer", "Complete obby game", "ForgeObbyServer", "ForgeObbyClient"],
    ["make a mining simulator", "Complete simulator game", "ForgeSimulatorServer", "ForgeSimulatorClient"],
  ]) {
    const result = JSON.parse(runPython(SUMMARY_SCRIPT, {
      prompt,
      tools: TOOLS,
      output: `StudioForge built: Workspace.Map, ServerScriptService.${serverName}, StarterPlayer.StarterPlayerScripts.${clientName}`,
    }));
    const reply = result.summary[1] || "";
    assert.match(reply, new RegExp(`I built ${title}`), `${prompt}: summary names the complete game`);
    assert.match(reply, new RegExp(serverName), `${prompt}: summary names the installed server Script`);
    assert.match(reply, new RegExp(clientName), `${prompt}: summary names the installed client LocalScript`);
    assert.doesNotMatch(reply, /I built Checkpoint\b/, `${prompt}: summary must not name an old single recipe`);
  }
});

test("the text blueprint points to the one-step starter build for the buildable genres only", () => {
  const replies = JSON.parse(runPython(BLUEPRINT_SCRIPT, {
    prompts: ["make a tycoon", "make a mining simulator", "make an arena game", "make a boss fight", "make a shooter game"],
  }));
  for (const [prompt, example] of [
    ["make a tycoon", /make a full tycoon/],
    ["make a mining simulator", /make a full simulator/],
    ["make an arena game", /make a full arena game/],
  ]) {
    assert.match(replies[prompt], /One-step starter/, `${prompt}: names the one-step starter`);
    assert.match(replies[prompt], example, `${prompt}: gives a working example ask`);
    assert.match(replies[prompt], /server Script that owns the state and saving, and a client HUD/, `${prompt}: says what gets installed`);
  }
  for (const prompt of ["make a boss fight", "make a shooter game"]) {
    assert.doesNotMatch(replies[prompt], /One-step starter/, `${prompt}: no one-step build exists yet`);
  }
});
