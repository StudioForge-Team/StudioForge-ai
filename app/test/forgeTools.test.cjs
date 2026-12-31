// Forge V1.0 native tool bridge: deterministic planner, grounded summaries, recipe
// installers that pass the real Studio write checks, and a live local-server E2E.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { spawn, spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const TRAINER = path.join(ROOT, 'trainer');
const { forgeChatWantsCode, reviewForgeChatReply } = require('../dist-electron/forgeChatReply.js');
const { prepareStudioRequest } = require('../dist-electron/studioRequest.js');
const { preflightLuau } = require('../dist-electron/luauPreflight.js');
const { reviewRobloxCode } = require('../dist-electron/robloxReview.js');

function runPython(script, input) {
  const result = spawnSync('python', ['-c', script], {
    cwd: TRAINER,
    input: input === undefined ? '' : input,
    encoding: 'utf8',
    env: { ...process.env, PYTHONIOENCODING: 'utf8' },
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result.stdout;
}

const TOOL_NAMES = [
  'generate_3d_model', 'generate_image', 'generate_sound', 'build_ui', 'rig_3d_model', 'insert_3d_model',
  'execute_luau', 'get_studio_state', 'get_console_output', 'search_game_tree', 'script_search',
  'script_grep', 'script_read', 'start_stop_play', 'screen_capture', 'load_skill',
  'multi_edit', 'web_search',
];
const TOOL_DEFS = TOOL_NAMES.map((name) => ({ type: 'function', function: { name, parameters: { type: 'object', properties: {} } } }));

const PLAN_SCRIPT = `
import json, sys
sys.path.insert(0, '.')
import forge_tools
payload = json.load(sys.stdin)
print(json.dumps({
    'plan': forge_tools.plan_tool_call(payload['messages'], payload['tools']),
    'summary': forge_tools.summarize_tool_results(payload['messages'], payload.get('request', '')),
}))
`;

const BUILD_PLAN_SCRIPT = `
import json, sys
sys.path.insert(0, '.')
import forge_tools
print(json.dumps(forge_tools.studio_build_plan(sys.stdin.read().strip())))
`;

function bridge(messages, tools = TOOL_DEFS, request = '') {
  return JSON.parse(runPython(PLAN_SCRIPT, JSON.stringify({ messages, tools, request })).trim());
}

function planFor(prompt, tools = TOOL_DEFS) {
  return bridge([{ role: 'user', content: prompt }], tools).plan;
}

function buildPlan(prompt) {
  return JSON.parse(runPython(BUILD_PLAN_SCRIPT, prompt).trim());
}

function assertCleanStudioWrite(code, context = 'Edit') {
  const pre = preflightLuau(code, context, { wholeScript: true });
  assert.deepEqual(pre.errors, [], 'preflight errors');
  assert.deepEqual(pre.fixes, [], 'preflight should not need fixes');
  const review = reviewRobloxCode(pre.code, context, true);
  assert.deepEqual(review.errors, [], 'review errors');
  const prepared = prepareStudioRequest('execute_luau', { code, datamodel_type: 'Edit' }, new Set(['execute_luau']));
  assert.deepEqual(prepared.errors, [], 'prepared errors');
  assert.deepEqual(prepared.preflightFixes, [], 'prepared fixes');
  assert.deepEqual(prepared.reviewWarnings, [], 'prepared warnings');
}

test('tool-action requests are not treated as code replies; coding requests still are', () => {
  for (const prompt of [
    'make a 3d model of a dragon',
    'generate an image of a shop icon',
    'make a sword sound',
    'make heavy footsteps audio',
    'rig a dragon',
    'insert the model into studio',
    'start a playtest',
    'take a screenshot',
    'read the console',
    'what is in my place?',
    'read the script Main',
    'search scripts for Coins',
    'run this code in studio in server mode:\n```lua\nprint(1)\n```',
    'how do I make a 3D model of a dragon?',
    'create a shop icon',
    'make a character icon',
  ]) {
    assert.equal(forgeChatWantsCode(prompt), false, prompt);
  }
  for (const prompt of [
    'make a health bar',
    'make a shop gui',
    'build a coin HUD',
    'make a sprint system and a double jump',
    'make a sound system',
    'make a chat system with a sound effect',
    'fix my DataStore script',
    'how do I make a kill brick',
    'how do I make a double jump script',
    'create a teleport pad with a cooldown and sound',
  ]) {
    assert.equal(forgeChatWantsCode(prompt), true, prompt);
  }
  // A grounded tool summary must never trigger the missing-code repair pass.
  const summary = 'I built a 3D model on this PC for: dragon. Saved at C:\\Users\\me\\Downloads\\dragon.glb. The GLB is local and was not inserted into Studio.';
  const check = reviewForgeChatReply(summary, { request: 'make a 3d model of a dragon', codeExpected: true });
  assert.deepEqual(check.errors, []);
});

test('planner uses only offered tools and ignores how-to questions', () => {
  const model = planFor('make a 3D model of a chunky low-poly dragon');
  assert.equal(model.name, 'generate_3d_model');
  assert.equal(model.arguments.prompt, 'a chunky low-poly dragon');
  assert.equal(model.arguments.style, 'block');
  assert.equal(planFor('how do I make a 3D model of a dragon?'), null);
  assert.equal(planFor('explain how to generate a 3D model'), null);

  // generate_3d_model is not offered (for example the setting is off or Plan mode is active).
  const without3d = TOOL_DEFS.filter((def) => def.function.name !== 'generate_3d_model');
  assert.equal(planFor('make a 3D model of a dragon', without3d), null);

  const image = planFor('generate a seamless texture icon of a lava rock');
  assert.equal(image.name, 'generate_image');
  assert.equal(image.arguments.kind, 'texture');

  assert.equal(planFor('show script Main contents').arguments.target_file, 'Main');
  assert.equal(planFor('read the script Main').arguments.target_file, 'Main');
  assert.equal(planFor('read Main script').arguments.target_file, 'Main');
  assert.equal(planFor('what is open in studio?').name, 'get_studio_state');
  assert.equal(planFor('what is in my workspace?').name, 'get_studio_state');
  // Audio requests that name a menu must not build UI.
  assert.equal(planFor('make a spooky sound effect for my main menu').name, 'generate_sound');
  assert.equal(planFor('make background music for the menu').name, 'generate_sound');
  const animate = planFor('animate a dragon');
  assert.equal(animate.name, 'rig_3d_model');
  assert.equal(animate.arguments.kind, 'quadruped');
  const rigImage = planFor('rig this image as a character');
  assert.equal(rigImage.name, 'rig_3d_model');
  assert.equal(rigImage.arguments.prompt, 'a stylized character');
  const decal = planFor('generate an image of a shop icon and use it as a decal');
  assert.equal(decal.name, 'generate_image');
  assert.equal(decal.arguments.kind, 'icon');
  assert.match(decal.arguments.prompt, /shop/);
  assert.doesNotMatch(decal.arguments.prompt, /use it/i);
  const tree = planFor('search the game tree for Coins');
  assert.equal(tree.name, 'search_game_tree');
  assert.equal(tree.arguments.path, undefined, 'a search phrase must not become a fake instance path');
  assert.equal(planFor('stop the playtest').arguments.is_start, false);

  const ui = planFor('build a shop UI titled "Coin Shop" with items Sword for 10 coins and Shield for 25 coins with buttons Close');
  assert.equal(ui.name, 'build_ui');
  assert.deepEqual(ui.arguments, {
    kind: 'shop',
    title: 'Coin Shop',
    items: [{ label: 'Sword', value: '10' }, { label: 'Shield', value: '25' }],
    actions: ['Close'],
  });

  // UI and Studio tools are not offered while Studio is disconnected.
  const localOnly = TOOL_DEFS.filter((def) => ['generate_3d_model', 'generate_image', 'generate_sound'].includes(def.function.name));
  assert.equal(planFor('build a shop UI', localOnly), null);
  assert.equal(planFor('make a health bar', localOnly), null);
  assert.equal(planFor('read the script Main', localOnly), null);

  for (const [prompt, name] of [
    ['read the script Main', 'script_read'],
    ['search scripts for Coins', 'script_grep'],
    ['find scripts named Shop', 'script_search'],
    ['what is in my place?', 'get_studio_state'],
    ['check the console output', 'get_console_output'],
    ['take a screenshot', 'screen_capture'],
    ['start a playtest', 'start_stop_play'],
    ['stop the playtest', 'start_stop_play'],
  ]) {
    const found = planFor(prompt);
    assert.equal(found?.name, name, prompt);
  }
  assert.equal(planFor('stop the playtest').arguments.is_start, false);
  assert.equal(planFor('start a playtest').arguments.is_start, true);
  assert.equal(planFor('insert the model into studio'), null, 'no known .glb path yet');
  assert.equal(planFor('how do I make a health bar?'), null);
});

test('planner runs pasted Luau only on an explicit run command', () => {
  const run = planFor("run this code in studio in server mode:\n```lua\nprint('hi')\n```");
  assert.equal(run.name, 'execute_luau');
  assert.equal(run.arguments.datamodel_type, 'Server');
  assert.equal(run.arguments.code, "print('hi')");
  const edit = planFor("execute this script in studio:\n```lua\nprint(1)\n```");
  assert.equal(edit.arguments.datamodel_type, 'Edit');
  assert.equal(planFor("make this code better:\n```lua\nprint(1)\n```")?.name, undefined);
});

test('whole-game asks plan one Edit-mode build that installs a complete starter game', () => {
  for (const [prompt, serverName, clientName] of [
    ['make a full game', 'ForgeObbyServer', 'ForgeObbyClient'],
    ['make an obby', 'ForgeObbyServer', 'ForgeObbyClient'],
    ['make a full obby game with checkpoints and a timer', 'ForgeObbyServer', 'ForgeObbyClient'],
    ['make a tycoon', 'ForgeTycoonServer', 'ForgeTycoonClient'],
    ['make a complete tycoon with droppers and upgrades', 'ForgeTycoonServer', 'ForgeTycoonClient'],
    ['make a mining simulator', 'ForgeSimulatorServer', 'ForgeSimulatorClient'],
    ['make a round-based arena game', 'ForgeArenaServer', 'ForgeArenaClient'],
  ]) {
    const plan = planFor(prompt);
    assert.equal(plan?.name, 'execute_luau', prompt);
    assert.equal(plan.arguments.datamodel_type, 'Edit', prompt);
    assert.match(plan.arguments.code, new RegExp(`putScript\\("Script", "${serverName}", ServerScriptService,`), prompt);
    assert.match(plan.arguments.code, new RegExp(`putScript\\("LocalScript", "${clientName}", StarterPlayerScripts,`), prompt);
    assert.match(plan.arguments.code, /local StarterPlayer = game:GetService\("StarterPlayer"\)/, prompt);
    assert.doesNotMatch(plan.arguments.code, /GetService\("StarterPlayerScripts"\)/, prompt);
  }
  for (const prompt of [
    'make a tycoon upgrade button', 'make a complete tycoon save system', 'make a full leaderboard system for my tycoon',
    'make a tycoon with a shop', 'make a pet simulator', 'make a tycoon game pass', 'make a simulator script',
  ]) {
    const plan = planFor(prompt);
    assert.doesNotMatch(JSON.stringify(plan?.arguments ?? {}), /Forge(?:Obby|Tycoon|Simulator|Arena)Server/, prompt);
  }
  assert.equal(planFor('how do I make a tycoon?'), null);
  const health = planFor('make a health bar');
  assert.equal(health.name, 'execute_luau');
  assert.match(health.arguments.code, /ForgeHealthBar/);
  assert.doesNotMatch(health.arguments.code, /ForgeObbyServer/);
});

test('planner builds Studio recipes as checked execute_luau installers', () => {
  const health = planFor('make a health bar');
  assert.equal(health.name, 'execute_luau');
  assert.equal(health.arguments.datamodel_type, 'Edit');
  assert.match(health.arguments.code, /putScript\("LocalScript", "ForgeHealthBar", StarterPlayerScripts/);
  assert.match(health.arguments.code, /HealthChanged/);
  assertCleanStudioWrite(health.arguments.code);

  const combo = planFor('build a sprint system and a double jump');
  assert.match(combo.arguments.code, /ForgeSprint/);
  assert.match(combo.arguments.code, /ForgeDoubleJump/);
  assertCleanStudioWrite(combo.arguments.code);

  const keycard = planFor('make a keycard door that opens with a key');
  assert.match(keycard.arguments.code, /putTool\("Keycard"/);
  assert.match(keycard.arguments.code, /putScript\("Script", "ForgeKeycardDoor", vDoor/);
  assertCleanStudioWrite(keycard.arguments.code);

  const quest = planFor('make a quest system');
  assert.match(quest.arguments.code, /putPart\("QuestGiver"/);
  assert.match(quest.arguments.code, /putPart\("QuestItem"/);
  assertCleanStudioWrite(quest.arguments.code);

  const jump = planFor('make a jump pad');
  assert.equal(jump.name, 'execute_luau');
  assert.match(jump.arguments.code, /putPart\("JumpPad"/);
  assert.match(jump.arguments.code, /ForgeJumpPad/);
  assertCleanStudioWrite(jump.arguments.code);

  const sword = planFor('make a sword tool');
  assert.equal(sword.name, 'execute_luau');
  assert.match(sword.arguments.code, /putTool\("Sword"/);
  assert.match(sword.arguments.code, /ForgeSword/);
  assertCleanStudioWrite(sword.arguments.code);

  const coin = planFor('make a coin pickup');
  assert.equal(coin.name, 'execute_luau');
  assert.match(coin.arguments.code, /putPart\("Coin"/);
  assert.match(coin.arguments.code, /ForgeCoinPickup/);
  assertCleanStudioWrite(coin.arguments.code);
  const healthPack = planFor('make a health pack');
  assert.equal(healthPack.name, 'execute_luau');
  assert.match(healthPack.arguments.code, /putPart\("HealthPack"/);
  assert.match(healthPack.arguments.code, /ForgeHealthPack/);
  assertCleanStudioWrite(healthPack.arguments.code);
  const touchDoor = planFor('make a door that opens when touched');
  assert.equal(touchDoor.name, 'execute_luau');
  assert.match(touchDoor.arguments.code, /putPart\("AutoDoor"/);
  assert.match(touchDoor.arguments.code, /ForgeTouchDoor/);
  assertCleanStudioWrite(touchDoor.arguments.code);
  const trap = planFor('make a trap that damages players');
  assert.equal(trap.name, 'execute_luau');
  assert.match(trap.arguments.code, /putPart\("Trap"/);
  assert.match(trap.arguments.code, /ForgeTrap/);
  assertCleanStudioWrite(trap.arguments.code);
  const checkpoint = planFor('make a checkpoint system');
  assert.equal(checkpoint.name, 'execute_luau');
  assert.match(checkpoint.arguments.code, /putPart\("Checkpoint"/);
  assert.match(checkpoint.arguments.code, /ForgeCheckpoint/);
  assertCleanStudioWrite(checkpoint.arguments.code);
  const ladder = planFor('make a ladder');
  assert.equal(ladder.name, 'execute_luau');
  assert.match(ladder.arguments.code, /putPart\("LadderBase"/);
  assert.match(ladder.arguments.code, /ForgeLadder/);
  assertCleanStudioWrite(ladder.arguments.code);
  const regen = planFor('make a health regen script');
  assert.equal(regen.name, 'execute_luau');
  assert.match(regen.arguments.code, /ForgeHealthRegen/);
  assert.match(regen.arguments.code, /ServerScriptService/);
  assertCleanStudioWrite(regen.arguments.code);
  const movingPlatform = planFor('make a moving platform');
  assert.equal(movingPlatform.name, 'execute_luau');
  assert.match(movingPlatform.arguments.code, /putPart\("MovingPlatform"/);
  assert.match(movingPlatform.arguments.code, /ForgeMovingPlatform/);
  assertCleanStudioWrite(movingPlatform.arguments.code);
  const conveyor = planFor('make a conveyor belt');
  assert.equal(conveyor.name, 'execute_luau');
  assert.match(conveyor.arguments.code, /putPart\("ConveyorBelt"/);
  assert.match(conveyor.arguments.code, /ForgeConveyor/);
  assertCleanStudioWrite(conveyor.arguments.code);
  const spinner = planFor('make a part spin');
  assert.equal(spinner.name, 'execute_luau');
  assert.match(spinner.arguments.code, /putPart\("Spinner"/);
  assert.match(spinner.arguments.code, /ForgeSpinner/);
  assertCleanStudioWrite(spinner.arguments.code);

  const disappearing = planFor('make a disappearing part');
  assert.equal(disappearing.name, 'execute_luau');
  assert.match(disappearing.arguments.code, /ForgeRewardPart/);
  const teams = planFor('make teams');
  assert.equal(teams.name, 'execute_luau');
  assert.match(teams.arguments.code, /ForgeTeams/);
  const saveCoins = planFor('make a save system for player coins');
  assert.equal(saveCoins.name, 'execute_luau');
  assert.match(saveCoins.arguments.code, /ForgeSaveMultiple/);
  assertCleanStudioWrite(saveCoins.arguments.code);

  // A recipe that needs external creator-store assets is not auto-built.
  assert.equal(planFor('make a wave enemy system with waves of zombies'), null);
  assert.equal(planFor('make a wall run system'), null);
});

test('image and texture asks plan clean painter prompts and reach generate_image', () => {
  // Texture asks strip the asset words, so the painter gets the material, not "a texture for ...".
  for (const [prompt, subject] of [
    ['make a seamless wood texture', 'wood'],
    ['make a seamless texture', 'abstract surface'],
    ['make a seamless material', 'abstract surface'],
    ['make a texture for a sword', 'a sword'],
    ['make a seamless texture for a sword', 'a sword'],
    ['make a texture for my part', 'abstract surface'],
    ['make a brick wall texture seamless', 'brick wall'],
    ['make a lava texture', 'lava'],
    ['make a pattern of checker squares', 'checker squares'],
    ['create a tileable grass texture', 'grass'],
    ['make a sword with a wood texture', 'wood surface for sword'],
  ]) {
    const found = planFor(prompt);
    assert.equal(found?.name, 'generate_image', prompt);
    assert.equal(found.arguments.kind, 'texture', prompt);
    assert.equal(found.arguments.prompt, subject, prompt);
  }
  // Icon subjects drop the asset noun too; art-only asks still reach the painter with a subject.
  for (const [prompt, kind, subject] of [
    ['make an icon for coins', 'icon', 'coins'],
    ['make a coin icon', 'icon', 'coin'],
    ['draw a logo', 'decal', 'game logo emblem'],
    ['make a logo', 'decal', 'game logo emblem'],
    ['make a poster', 'decal', 'poster artwork'],
    ['make a poster of a dragon', 'decal', 'a dragon'],
    ['paint a mural', 'ui', 'mural painting artwork'],
    ['paint a mural of a city', 'ui', 'a city'],
    ['make a wallpaper', 'ui', 'wallpaper background artwork'],
    ['make a wallpaper of a forest', 'ui', 'a forest'],
    ['make a backdrop', 'ui', 'game backdrop artwork'],
    ['paint a mural on my wall', 'ui', 'mural on my wall'],
    ['make a poster for my shop menu', 'ui', 'a poster for my shop menu'],
    ['make a wallpaper for my inventory screen', 'ui', 'a wallpaper for my inventory screen'],
  ]) {
    const found = planFor(prompt);
    assert.equal(found?.name, 'generate_image', prompt);
    assert.equal(found.arguments.kind, kind, prompt);
    assert.equal(found.arguments.prompt, subject, prompt);
  }
  // Questions and non-image asks stay unplanned.
  for (const prompt of ['how do I make a seamless texture?', 'make a texture', 'make an icon', 'draw a sword', 'make a pattern of floating platforms']) {
    assert.equal(planFor(prompt), null, prompt);
  }
  // Real interface asks still go to the UI builder, not the image painter.
  for (const prompt of ['make a UI for my shop', 'make a shop menu', 'build a shop GUI', 'make a GUI button']) {
    assert.equal(planFor(prompt)?.name, 'build_ui', prompt);
  }
});

test('planner reads asset styles, UI content and insert placement from natural phrasing', () => {
  const sculpt = planFor('sculpt a goblin');
  assert.equal(sculpt.name, 'generate_3d_model');
  assert.equal(sculpt.arguments.prompt, 'goblin');
  const named = planFor('make a 3D model of a treasure chest named LootChest size 12 studs');
  assert.equal(named.name, 'generate_3d_model');
  assert.equal(named.arguments.prompt, 'a treasure chest');
  assert.equal(planFor('make an untextured 3D model of a barrel').arguments.texture, false);

  // Image assets whose wording names a screen or menu must not build UI.
  for (const [prompt, kind, pattern] of [
    ['create a UI background for a fantasy shop', 'ui', /shop/],
    ['design a banner for the main menu', 'ui', /banner for the main menu/],
    ['create some art for my inventory screen', 'ui', /art for my inventory screen/],
    ['make a game icon', 'icon', /game icon/],
    ['make a background image', 'ui', /background image/],
  ]) {
    const found = planFor(prompt);
    assert.equal(found?.name, 'generate_image', prompt);
    assert.equal(found.arguments.kind, kind, prompt);
    assert.match(found.arguments.prompt, pattern, prompt);
  }

  // Sound kinds, length and loop come from the request.
  const roar = planFor('design a boss roar');
  assert.equal(roar.name, 'generate_sound');
  assert.deepEqual(roar.arguments, { prompt: 'boss', kind: 'roar', style: 'organic' });
  const tune = planFor('make a sad violin tune');
  assert.equal(tune.name, 'generate_sound');
  assert.equal(tune.arguments.kind, 'music-loop');
  assert.match(tune.arguments.prompt, /sad violin/);
  const loop = planFor('make a 10 second music loop');
  assert.equal(loop.name, 'generate_sound');
  assert.equal(loop.arguments.kind, 'music-loop');
  assert.equal(loop.arguments.duration, 10);
  assert.equal(loop.arguments.loop, true);
  assert.equal(planFor('make a click sound for a button').arguments.kind, 'ui-click');
  const ambience = planFor('create a spooky ambient forest loop');
  assert.equal(ambience.arguments.kind, 'ambience');
  assert.equal(ambience.arguments.loop, true);
  assert.equal(ambience.arguments.prompt, 'spooky forest');

  // A settings screen that mentions music and sound stays a UI build.
  const settings = planFor('make a settings UI with music toggle and sound slider');
  assert.equal(settings.name, 'build_ui');
  assert.equal(settings.arguments.kind, 'settings');
  assert.deepEqual(settings.arguments.items, [
    { label: 'Music', control: 'toggle', value: 'On' },
    { label: 'Sound', control: 'slider', value: '65%' },
  ]);

  const bareItems = planFor('build a shop UI with Sword, Shield and Potion');
  assert.equal(bareItems.name, 'build_ui');
  assert.deepEqual(bareItems.arguments.items, [{ label: 'Sword' }, { label: 'Shield' }, { label: 'Potion' }]);
  const priced = planFor('make a shop gui with items: Sword 100, Shield 50');
  assert.deepEqual(priced.arguments.items, [{ label: 'Sword', value: '100' }, { label: 'Shield', value: '50' }]);
  // Labels such as Settings or Shop in a button row must not change the screen kind.
  const menu = planFor('make a menu with Play, Settings and Quit buttons');
  assert.equal(menu.name, 'build_ui');
  assert.equal(menu.arguments.kind, 'menu');
  assert.deepEqual(menu.arguments.actions, ['Play', 'Settings', 'Quit']);
  const hud = planFor('build a HUD with health and coins');
  assert.equal(hud.arguments.kind, 'hud');
  assert.deepEqual(hud.arguments.items, [{ label: 'Health', value: '100%' }, { label: 'Coins', value: '0' }]);
  const dialog = planFor('make a dialogue box UI with Yes and No choices');
  assert.equal(dialog.arguments.kind, 'dialog');
  assert.deepEqual(dialog.arguments.actions, ['Yes', 'No']);
  const closeButton = planFor('make a shop UI with a close button');
  assert.equal(closeButton.name, 'build_ui');
  assert.deepEqual(closeButton.arguments.actions, ['Close']);
  // A background image inside a shop UI is still a UI build.
  assert.equal(planFor('build a shop UI with a background image').name, 'build_ui');
  const blueShop = planFor('make a blue bold shop UI with 2 tabs Weapons and Armor');
  assert.equal(blueShop.name, 'build_ui');
  assert.equal(blueShop.arguments.style, 'bold');
  assert.deepEqual(blueShop.arguments.tabs, ['Weapons', 'Armor']);
  assert.equal(blueShop.arguments.items, undefined, 'a tab list must not become shop items');
  const dialogBox = planFor('make a dialog box');
  assert.equal(dialogBox.name, 'build_ui');
  assert.equal(dialogBox.arguments.kind, 'dialog');
  const tracker = planFor('create a quest tracker');
  assert.equal(tracker.name, 'build_ui');
  assert.equal(tracker.arguments.title, 'Quest Tracker');
  // A UI system is reusable code, not one finished screen.
  assert.equal(planFor('make a UI system in Roblox'), null);
  // A working shop button is the tested recipe, not a static UI.
  const shopButton = planFor('make a shop GUI button');
  assert.equal(shopButton.name, 'execute_luau');
  assert.match(shopButton.arguments.code, /ForgeShopGui/);
});

test('planner handles settings screens, list combinations, vague asks and the wider Studio toolset', () => {
  // A settings menu with a slider, toggle and drop-down is a UI build, not a sound.
  const settingsMenu = planFor('make a settings menu with volume slider, music toggle, and graphics drop-down');
  assert.equal(settingsMenu.name, 'build_ui');
  assert.equal(settingsMenu.arguments.kind, 'settings');
  assert.deepEqual(settingsMenu.arguments.items, [
    { label: 'Volume', control: 'slider', value: '65%' },
    { label: 'Music', control: 'toggle', value: 'On' },
    { label: 'Graphics', control: 'button' },
  ]);
  const click = planFor('make a 0.5 second click');
  assert.equal(click.name, 'generate_sound');
  assert.equal(click.arguments.kind, 'ui-click');
  assert.equal(click.arguments.duration, 0.5);
  const uiClick = planFor('make a UI click sound');
  assert.equal(uiClick.name, 'generate_sound');
  assert.equal(uiClick.arguments.prompt, 'UI click sound');
  assert.equal(planFor('make a click button'), null);
  const jingle = planFor('make a retro game over jingle');
  assert.equal(jingle.name, 'generate_sound');
  assert.equal(jingle.arguments.prompt, 'retro game over');
  assert.equal(planFor('make sound for a button click').arguments.prompt, 'button click');

  // UI lists combine tabs, items and buttons without eating each other.
  const combo = planFor('make a shop UI with tabs Weapons, Armor and items Sword 10, Shield 20');
  assert.deepEqual(combo.arguments.tabs, ['Weapons', 'Armor']);
  assert.deepEqual(combo.arguments.items, [{ label: 'Sword', value: '10' }, { label: 'Shield', value: '20' }]);
  const counts = planFor('make a shop UI with 3 tabs and 4 items');
  assert.equal(counts.name, 'build_ui');
  assert.equal(counts.arguments.tabs, undefined);
  assert.equal(counts.arguments.items, undefined);
  const closeOnly = planFor('create a shop UI with 3 items and a close button');
  assert.deepEqual(closeOnly.arguments.actions, ['Close']);
  assert.equal(planFor('make an inventory UI with item icons').arguments.items, undefined);
  assert.equal(planFor('build a shop with UI').arguments.items, undefined);
  assert.equal(planFor('make a shop UI called "Bob\'s Shop"').arguments.title, "Bob's Shop");

  // Bare asset nouns without an object do not fire a generator.
  for (const prompt of ['make an image', 'make a decal', 'make a 3D model']) {
    assert.equal(planFor(prompt), null, prompt);
  }

  // Studio reads beyond the original set.
  const studioTools = [...TOOL_NAMES, 'inspect_instance', 'search_asset', 'insert_asset', 'http_get']
    .map((name) => ({ type: 'function', function: { name, parameters: { type: 'object', properties: {} } } }));
  const inspect = planFor('inspect Workspace.SpawnLocation', studioTools);
  assert.equal(inspect.name, 'inspect_instance');
  assert.equal(inspect.arguments.path, 'game.Workspace.SpawnLocation');
  const children = planFor('what are the children of Workspace.Model', studioTools);
  assert.equal(children.name, 'inspect_instance');
  assert.equal(children.arguments.path, 'game.Workspace.Model');
  const assetSearch = planFor('search the asset library for a sword mesh', studioTools);
  assert.equal(assetSearch.name, 'search_asset');
  assert.equal(assetSearch.arguments.query, 'sword mesh');
  assert.equal(planFor('find a tree model in the toolbox', studioTools).arguments.query, 'tree model');
  assert.deepEqual(planFor('insert asset 1234567', studioTools).arguments, { assetId: '1234567' });
  assert.deepEqual(planFor('get https://example.com/version.json', studioTools).arguments, { url: 'https://example.com/version.json' });
});

test('every supported recipe installer passes Studio preflight and review', () => {
  const ids = runPython(`
import json, sys
sys.path.insert(0, '.')
import forge_tools
out = {}
for rid in forge_tools._RECIPE_BUILD:
    built = forge_tools._single_recipe_parts(rid, rid.replace('_', ' ') + ' example for my game')
    assert built is not None, rid
    world, _unused, scripts, _titles = built
    out[rid] = forge_tools._installer_code(world, scripts)
print(json.dumps(out))
`);
  const all = JSON.parse(ids);
  assert.equal(Object.keys(all).length, 35);
  for (const [id, code] of Object.entries(all)) {
    assertCleanStudioWrite(code);
    assert.match(code, /print\("StudioForge built: "/, id);
  }
});

test('grounded summaries report real results and real failures without invented success', () => {
  const modelResult = [
    'Generated a local 3D model for: dragon',
    'Saved: C:\\Users\\me\\Downloads\\StudioForge AI\\Models\\dragon.glb',
    'Geometry: 1,200 triangles, 600 vertices.',
    'Nothing is in the place yet. Call insert_3d_model with path "C:\\Users\\me\\Downloads\\StudioForge AI\\Models\\dragon.glb" to import it.',
  ].join('\n');
  const messages = [
    { role: 'user', content: 'make a 3D model of a dragon' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'generate_3d_model', arguments: '{"prompt":"dragon"}' } }] },
    { role: 'tool', tool_call_id: 'c1', content: modelResult },
  ];
  const modelSummary = bridge(messages, TOOL_DEFS, 'make a 3D model of a dragon').summary;
  assert.match(modelSummary[1], /dragon\.glb/);
  assert.match(modelSummary[1], /not in the place yet/i);
  assert.equal(reviewForgeChatReply(modelSummary[1], { request: 'make a 3D model of a dragon', codeExpected: true }).errors.length, 0);

  const importFailed = bridge([
    { role: 'user', content: 'insert the model into studio' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'insert_3d_model', arguments: '{"path":"C:\\\\nope\\\\model.glb"}' } }] },
    { role: 'tool', tool_call_id: 'c1', content: 'Nothing was imported: C:\\nope\\model.glb was not found.' },
  ], TOOL_DEFS, 'insert the model into studio').summary;
  assert.match(importFailed[1], /^The tool did not finish/);
  assert.doesNotMatch(importFailed[1], /I imported|live MeshPart/i);

  const failed = bridge([
    { role: 'user', content: 'make a 3D model of a dragon' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'generate_3d_model', arguments: '{"prompt":"dragon"}' } }] },
    { role: 'tool', tool_call_id: 'c1', content: 'The local 3D build failed before producing a GLB: bad reference image.' },
  ], TOOL_DEFS, 'make a 3D model of a dragon').summary;
  assert.match(failed[1], /^The tool did not finish/);
  assert.match(failed[1], /bad reference image/);
  assert.doesNotMatch(failed[1], /I built a 3D model/);

  const declined = bridge([
    { role: 'user', content: 'make a health bar' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'execute_luau', arguments: '{"code":"print(1)"}' } }] },
    { role: 'tool', tool_call_id: 'c1', content: 'The user declined: Running Luau in Studio. Do not retry it unless they ask.' },
  ], TOOL_DEFS, 'make a health bar').summary;
  assert.match(declined[1], /nothing was changed/i);

  const preflightRefused = bridge([
    { role: 'user', content: 'make a health bar' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'execute_luau', arguments: '{"code":"print(1)"}' } }] },
    { role: 'tool', tool_call_id: 'c1', content: 'StudioForge preflight/review refused this write, so nothing was sent to Studio:\n- syntax error.' },
  ], TOOL_DEFS, 'make a health bar').summary;
  assert.match(preflightRefused[1], /nothing changed/i);

  const healthPlan = buildPlan('make a health bar');
  const built = bridge([
    { role: 'user', content: 'make a health bar' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'execute_luau', arguments: JSON.stringify({ code: healthPlan.code, datamodel_type: 'Edit' }) } }] },
    { role: 'tool', tool_call_id: 'c1', content: 'StudioForge built: StarterPlayerScripts.ForgeHealthBar' },
  ], TOOL_DEFS, 'make a health bar').summary;
  assert.match(built[1], /built Health bar/i);
  assert.match(built[1], /StarterPlayerScripts\.ForgeHealthBar/);

  // Fake "success" text from a model is never used: only tool output is summarized.
  assert.equal(bridge([{ role: 'user', content: 'make a health bar' }, { role: 'assistant', content: 'I built it!' }], TOOL_DEFS, 'make a health bar').summary, null);
});

test('planner uses multi_edit for targeted edits and new scripts, and web_search for internet lookups', () => {
  const edit = planFor('In script Main in ServerScriptService replace `print(1)` with `print(2)` and `print(3)` with `print(4)`');
  assert.equal(edit?.name, 'multi_edit');
  assert.deepEqual(edit.arguments, {
    file_path: 'game.ServerScriptService.Main',
    datamodel_type: 'Edit',
    edits: [
      { old_string: 'print(1)', new_string: 'print(2)' },
      { old_string: 'print(3)', new_string: 'print(4)' },
    ],
  });
  const preparedEdit = prepareStudioRequest(edit.name, edit.arguments, new Set(TOOL_NAMES));
  assert.equal(preparedEdit.errors.length, 0, preparedEdit.errors.join('; '));

  const created = planFor('create a LocalScript named CoinHUD in StarterPlayerScripts with this code:\n```lua\nlocal Players = game:GetService("Players")\nprint(Players.LocalPlayer.Name)\n```');
  assert.equal(created?.name, 'multi_edit');
  assert.equal(created.arguments.file_path, 'game.StarterPlayer.StarterPlayerScripts.CoinHUD');
  assert.equal(created.arguments.className, 'LocalScript');
  assert.equal(created.arguments.datamodel_type, 'Edit');
  assert.match(created.arguments.edits[0].new_string, /Players\.LocalPlayer\.Name/);
  const preparedCreate = prepareStudioRequest(created.name, created.arguments, new Set(TOOL_NAMES));
  assert.equal(preparedCreate.errors.length, 0, preparedCreate.errors.join('; '));

  const noMulti = TOOL_DEFS.filter((def) => def.function.name !== 'multi_edit');
  assert.equal(planFor('In script Main replace `print(1)` with `print(2)`', noMulti), null, 'multi_edit is only planned when offered');
  assert.equal(planFor('how do I edit a script in Roblox?'), null);

  const web = planFor('search the web for the latest Roblox Studio release notes');
  assert.equal(web?.name, 'web_search');
  assert.equal(web.arguments.query, 'the latest Roblox Studio release notes');
  assert.equal(planFor('how do I search the web?'), null);
  const howtoWeb = planFor('search the web for how to make a game');
  assert.equal(howtoWeb?.name, 'web_search');
  assert.equal(howtoWeb.arguments.query, 'how to make a game');
  assert.equal(planFor('look up the script Main')?.name, 'script_read', 'look up a local script must not become a web search');
  assert.notEqual(planFor('look up health bar in my scripts')?.name, 'web_search');
  assert.equal(planFor('search the web for Roblox docs', noMulti)?.name, 'web_search', 'web_search is independent of Studio tools');

  const editSummary = bridge([
    { role: 'user', content: 'In script Main replace `print(1)` with `print(2)`' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'multi_edit', arguments: JSON.stringify(edit.arguments) } }] },
    { role: 'tool', tool_call_id: 'c1', content: 'Success: edited Main' },
  ], TOOL_DEFS, 'In script Main replace `print(1)` with `print(2)`').summary;
  assert.match(editSummary[1], /2 targeted edits to game\.ServerScriptService\.Main with multi_edit/);
  const createSummary = bridge([
    { role: 'user', content: 'create a LocalScript named CoinHUD' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'multi_edit', arguments: JSON.stringify(created.arguments) } }] },
    { role: 'tool', tool_call_id: 'c1', content: 'Success: created CoinHUD' },
  ], TOOL_DEFS, 'create a LocalScript named CoinHUD').summary;
  assert.match(createSummary[1], /created the script game\.StarterPlayer\.StarterPlayerScripts\.CoinHUD.*multi_edit/);
  const webSummary = bridge([
    { role: 'user', content: 'search the web for Roblox release notes' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'web_search', arguments: '{"query":"Roblox release notes"}' } }] },
    { role: 'tool', tool_call_id: 'c1', content: 'StudioForge Search results for "Roblox release notes":\n1. Release notes: https://create.roblox.com/docs/release-notes' },
  ], TOOL_DEFS, 'search the web for Roblox release notes').summary;
  assert.match(webSummary[1], /searched the internet.*Roblox release notes.*StudioForge Search/);
  assert.match(webSummary[1], /create\.roblox\.com/);
});

test('planner chains generate_3d_model into insert_3d_model and stops after results', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-forge-insert-'));
  const glb = path.join(tmp, 'dragon.glb');
  fs.writeFileSync(glb, 'glTF');
  const result = `Generated a local 3D model for: dragon\nSaved: ${glb}\nGeometry: 10 triangles.\nCall insert_3d_model with path "${glb}" to import it.`;
  try {
    const messages = [
      { role: 'user', content: 'make a 3D model of a dragon and insert it into studio' },
      { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'generate_3d_model', arguments: '{"prompt":"dragon"}' } }] },
      { role: 'tool', tool_call_id: 'c1', content: result },
    ];
    const next = bridge(messages, TOOL_DEFS, 'make a 3D model of a dragon and insert it into studio').plan;
    assert.equal(next.name, 'insert_3d_model');
    assert.equal(next.arguments.path, glb);

    const afterInsert = [
      ...messages,
      { role: 'assistant', content: '', tool_calls: [{ id: 'c2', type: 'function', function: { name: 'insert_3d_model', arguments: JSON.stringify({ path: glb }) } }] },
      { role: 'tool', tool_call_id: 'c2', content: 'Imported dragon as a MeshPart model.' },
    ];
    assert.equal(bridge(afterInsert, TOOL_DEFS, 'make a 3D model of a dragon and insert it into studio').plan, null);
    const summary = bridge(afterInsert, TOOL_DEFS, 'make a 3D model of a dragon and insert it into studio').summary;
    assert.match(summary[1], /Generated a local 3D model|built a 3D model/i);
    assert.match(summary[1], /Imported dragon as a MeshPart model/);
    assert.doesNotMatch(summary[1], /not in the place yet/i, 'a successful insert must not leave a stale not-placed line');

    const insertFailed = [
      ...messages,
      { role: 'assistant', content: '', tool_calls: [{ id: 'c2', type: 'function', function: { name: 'insert_3d_model', arguments: JSON.stringify({ path: glb }) } }] },
      { role: 'tool', tool_call_id: 'c2', content: 'Nothing was imported: model file is unreadable.' },
    ];
    const failedSummary = bridge(insertFailed, TOOL_DEFS, 'make a 3D model of a dragon and insert it into studio').summary;
    assert.match(failedSummary[1], /not in the place yet: the import did not finish/i);
    assert.match(failedSummary[1], /model file is unreadable/);
    assert.doesNotMatch(failedSummary[1], /Imported dragon/i);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('planner passes insert name, size, position and rotation from the request', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-forge-place-'));
  const glb = path.join(tmp, 'dragon.glb');
  fs.writeFileSync(glb, 'glTF');
  const result = `Generated a local 3D model for: dragon\nSaved: ${glb}\nGeometry: 10 triangles.`;
  try {
    const insert = bridge([
      { role: 'user', content: 'make a 3D model of a dragon' },
      { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'generate_3d_model', arguments: '{"prompt":"dragon"}' } }] },
      { role: 'tool', tool_call_id: 'c1', content: result },
      { role: 'user', content: 'insert the model into studio at 0, 5, 0 facing 90 degrees named Dragon size 12 studs' },
    ], TOOL_DEFS, 'insert the model into studio at 0, 5, 0 facing 90 degrees named Dragon size 12 studs').plan;
    assert.equal(insert.name, 'insert_3d_model');
    assert.equal(insert.arguments.path, glb);
    assert.equal(insert.arguments.name, 'Dragon');
    assert.equal(insert.arguments.size, 12);
    assert.deepEqual(insert.arguments.position, [0, 5, 0]);
    assert.equal(insert.arguments.rotation, 90);

    const chained = bridge([
      { role: 'user', content: 'make a 3D model of a dragon and insert it at 4, 2, -6 facing 45 degrees' },
      { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'generate_3d_model', arguments: '{"prompt":"dragon"}' } }] },
      { role: 'tool', tool_call_id: 'c1', content: result },
    ], TOOL_DEFS, 'make a 3D model of a dragon and insert it at 4, 2, -6 facing 45 degrees').plan;
    assert.equal(chained.name, 'insert_3d_model');
    assert.deepEqual(chained.arguments.position, [4, 2, -6]);
    assert.equal(chained.arguments.rotation, 45);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('planner stops after the tool step limit', () => {
  const calls = [];
  const assistants = [];
  for (let index = 0; index < 4; index += 1) {
    calls.push({ role: 'assistant', content: '', tool_calls: [{ id: `c${index}`, type: 'function', function: { name: 'get_studio_state', arguments: '{}' } }] });
    assistants.push({ role: 'tool', tool_call_id: `c${index}`, content: 'place state' });
  }
  const seen = bridge([
    { role: 'user', content: 'take a screenshot' },
    ...calls.flatMap((call, index) => [call, assistants[index]]),
  ]).plan;
  assert.equal(seen, null);
});

// ---------------------------------------------------------------- live local server

function freePort() {
  return new Promise((resolve, reject) => {
    const server = require('node:net').createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}

async function waitForHealth(port, timeoutMs = 90000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`);
      if (res.ok) return;
    } catch { /* starting */ }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error('local student server did not start');
}

function parseSse(text) {
  const events = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith('data: ')) continue;
    const payload = line.slice(6).trim();
    if (payload === '[DONE]') { events.push({ done: true }); continue; }
    try { events.push(JSON.parse(payload)); } catch { /* ignore */ }
  }
  return events;
}

test('local Forge V1.0 server returns OpenAI tool calls (stream and non-stream) and grounded follow-up replies', { timeout: 150000 }, async () => {
  const port = await freePort();
  const key = 'forge-tools-test-engine-key-0123456789abcdef';
  const child = spawn('python', ['forge_student_server.py', '--checkpoint', 'forge-student.pt', '--port', String(port), '--threads', '4'], {
    cwd: TRAINER,
    env: { ...process.env, STUDIOFORGE_ENGINE_KEY: key },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += String(chunk); });
  try {
    await waitForHealth(port);
    const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` };

    // Non-streaming tool call.
    const plain = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ model: 'forge-own-v1', stream: false, tools: TOOL_DEFS, messages: [{ role: 'user', content: 'make a health bar' }] }),
    });
    assert.equal(plain.status, 200);
    const plainBody = await plain.json();
    assert.equal(plainBody.choices[0].finish_reason, 'tool_calls');
    const call = plainBody.choices[0].message.tool_calls[0];
    assert.equal(call.type, 'function');
    assert.equal(call.function.name, 'execute_luau');
    assert.match(call.function.arguments, /ForgeHealthBar/);
    assert.ok(call.id.startsWith('call_forge_'));
    assert.ok(plainBody.choices[0].message.reasoning_content.length > 10);

    // Streaming tool call.
    const streamed = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ model: 'forge-own-v1', stream: true, tools: TOOL_DEFS, messages: [{ role: 'user', content: 'make a 3D model of a chunky dragon' }] }),
    });
    assert.equal(streamed.status, 200);
    const events = parseSse(await streamed.text());
    assert.ok(events.some((event) => event.done), 'stream ends with [DONE]');
    const deltaCall = events.find((event) => event.choices?.[0]?.delta?.tool_calls?.[0])?.choices[0].delta.tool_calls[0];
    assert.equal(deltaCall.index, 0);
    assert.equal(deltaCall.type, 'function');
    assert.equal(deltaCall.function.name, 'generate_3d_model');
    assert.equal(JSON.parse(deltaCall.function.arguments).prompt, 'a chunky dragon');
    const finish = events.find((event) => event.choices?.[0]?.finish_reason);
    assert.equal(finish.choices[0].finish_reason, 'tool_calls');
    assert.equal(events.filter((event) => event.choices?.[0]?.delta?.content).length, 0);

    // Follow-up with the real-shaped tool result: grounded text reply, no new tool call.
    const followUp = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: 'forge-own-v1',
        stream: true,
        tools: TOOL_DEFS,
        messages: [
          { role: 'user', content: 'make a health bar' },
          { role: 'assistant', content: '', tool_calls: [{ id: call.id, type: 'function', function: { name: call.function.name, arguments: call.function.arguments } }] },
          { role: 'tool', tool_call_id: call.id, content: 'StudioForge built: StarterPlayerScripts.ForgeHealthBar' },
        ],
      }),
    });
    assert.equal(followUp.status, 200);
    const followEvents = parseSse(await followUp.text());
    const text = followEvents.map((event) => event.choices?.[0]?.delta?.content || '').join('');
    assert.match(text, /built Health bar/i);
    assert.match(text, /StarterPlayerScripts\.ForgeHealthBar/);
    assert.equal(followEvents.some((event) => event.choices?.[0]?.delta?.tool_calls), false);
    const stop = followEvents.find((event) => event.choices?.[0]?.finish_reason);
    assert.equal(stop.choices[0].finish_reason, 'stop');
    assert.ok(followEvents.some((event) => event.done));

    // A repair wrapper after a tool turn is not answered with another summary.
    const repair = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: 'forge-own-v1',
        stream: false,
        tools: TOOL_DEFS,
        messages: [
          { role: 'user', content: 'what is in my place?' },
          { role: 'assistant', content: '', tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'get_studio_state', arguments: '{}' } }] },
          { role: 'tool', tool_call_id: 'call_1', content: 'Workspace has a SpawnLocation.' },
          { role: 'assistant', content: 'The place has a SpawnLocation.' },
          { role: 'user', content: 'The app checked your last reply with its Luau preflight. Fix every issue below and rewrite the complete answer for the user\'s request.' },
        ],
      }),
    });
    assert.equal(repair.status, 200);
    const repairBody = await repair.json();
    assert.notEqual(repairBody.choices[0].message.tool_calls?.[0]?.function.name, 'get_studio_state');
    assert.doesNotMatch(repairBody.choices[0].message.content || '', /^Here is the Studio place state I read/);

    // Plain replies without a tool intent still use the normal student/answer path.
    const hello = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ model: 'forge-own-v1', stream: false, tools: TOOL_DEFS, messages: [{ role: 'user', content: 'hello' }] }),
    });
    assert.equal(hello.status, 200);
    const helloBody = await hello.json();
    assert.equal(helloBody.choices[0].finish_reason, 'stop');
    assert.equal(helloBody.choices[0].message.tool_calls, undefined);
    assert.ok((helloBody.choices[0].message.content || '').trim().length > 0);

    assert.doesNotMatch(stderr, /Traceback/);
  } finally {
    child.kill();
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 3000);
      child.once('exit', () => { clearTimeout(timer); resolve(); });
    });
  }
});
