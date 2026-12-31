import { DEVICE_PASS_TRIGGERS, devicePassPackBody } from "./devicePass";

/**
 * Deep Roblox training packs the app owns, so they work with or without Studio connected.
 * Only summaries are sent every turn; a body is attached (or loaded) when it is relevant.
 */
export type TrainingPack = {
  name: string;
  summary: string;
  /** A few words for the always-sent index, where every token is paid on every request. */
  short: string;
  body: string;
  /** Matched against the newest user message to auto-attach this pack. */
  triggers: RegExp;
};

const ALL_TRAINING_PACKS: TrainingPack[] = [
  {
    name: "sf-game-build",
    summary: "Playable full games: core loop, build order, genre blueprints and wiring checklist",
    short: "full games, game loop",
    triggers:
      /\b((?:full|complete|whole|playable|entire)\s+(?:good\s+)?(?:roblox\s+)?(?:games?|experiences?)|game ?play|(?:make|build|create|code|develop|program|design)\b[^.\n]{0,60}\b(?:roblox\s+)?(?:games?|obby|tycoon|simulator|arena|rpg|clicker|battle royale|tower defense|minigame)|tycoon|simulator|obby|arena|tower defense|battle royale|clicker game|pet sim|farming game|horror game|survival game|speedrun|duel(?:s)?|quest hub|idle game|round[- ]based|minigame)\b/i,
    body: `Full Roblox games that are playable, not just scenery

Start here: when the user asks for a complete game, name the core loop in one sentence and build a playable slice first. A game is a loop, not a pile of props.

- Core loop: join -> see objective -> take action -> earn reward -> spend or unlock -> repeat. Pick one loop before writing code:
  - Obby: jump sections -> touch checkpoints -> finish -> reward and restart. Save the stage.
  - Tycoon: droppers earn -> collect -> buy upgrades -> unlock new droppers. Save cash and owned items.
  - Simulator: collect and sell -> upgrade -> open a new area. Save pets, cash and rebirths.
  - Round PvP or arena: lobby -> countdown -> balanced teams -> fight -> win round -> reward -> reset.
  - Tower defense: place towers -> survive waves -> earn -> upgrade -> defend the base.
  - Survival or horror: explore -> gather or use an item -> face the threat -> escape or lose -> restart.
- Build order: (1) one server Script or ModuleScript owns every score, cash, round, inventory, stage and cooldown; (2) create the Remotes folder and every RemoteEvent on the server; (3) spawn, objective, win or finish state; (4) saving with pcall, UpdateAsync or SetAsync, PlayerAdded, PlayerRemoving and BindToClose when progress must survive; (5) client HUD with TextLabels and buttons parented to Players.LocalPlayer.PlayerGui; (6) feedback (sound, tween, highlight) and touch plus gamepad input; (7) playtest and fix errors.
- Place every script: server Scripts in ServerScriptService, client LocalScripts in StarterPlayer.StarterPlayerScripts, shared config in ReplicatedStorage. One job per script. A single server state table or ModuleScript is the source of truth.
- A full game has three pieces: the world objects, a server Script and a client LocalScript. Create the map objects first with execute_luau in Edit mode, then create the scripts with multi_edit. A server Script that waits for workspace.Checkpoints, LobbySpawn or ArenaSpawn hangs or skips work when those objects were never created.
- In StudioForge, a whole-game ask ("make a full game", "make a tycoon", "make a mining simulator", "make an arena game") installs a complete starter game in one Edit-mode execute_luau call: the map setup, a server Script that owns state and saving, and a client HUD. After it runs, report the real printed parts and script names, then offer the next upgrade (a shop, a weapon, a second zone).
- Make every wire connect. If a LocalScript waits for ReplicatedStorage.Remotes.Buy, the server Script must create Remotes and Buy before the round starts. If a button calls a remote, the server must handle OnServerEvent. Remove no script without replacing the behavior it owned.
- Every helper function a script calls must be defined in that script, for example local function ensureStats(player). Copy the helper functions with the code that calls them; a bare call to a missing helper fails at runtime with attempt to call a nil value, and the review stops that script.
- Never leave TODO comments, empty functions, sample names like Item1 or ShopItem, or comments that promise code later. Use real names, real prices, real rewards and complete scripts. Build one working loop before adding extra systems.
- The first playable version needs: spawn, clear goal text, one core action, server reward, score display, win or finish state, reset or restart path, and saving if progress matters. A map without an interaction is not a finished game.
- Test the loop, not only the syntax: fresh join, core action, reward, win or fail, restart or rejoin, a second player for PvP or shop, a phone width and one gamepad path. Check the Output window for errors. Report what ran and what did not.`,
  },
  {
    name: "sf-data",
    summary: "DataStore saves, session locks, retries, budgets, migrations and leaderboards",
    short: "DataStore, locks",
    triggers:
      /\b(data ?store|data ?stores|datastore|save|saves|saving|saved|save data|player data|leaderboard|ordered ?data|session lock|messaging ?service|memory ?store|profile|data loss)\b/i,
    body: `Saving player data that survives

Start here: name the one server that owns each player's record, then make every write idempotent. If two servers can write the same key, an UpdateAsync lock is not optional.

- Session lock: inside UpdateAsync, read the stored table and refuse when lockUntil is in the future and lockJob is another server. Otherwise write lockUntil = os.time() + 45 and a per-server id. game.JobId is empty in Studio, so fall back to HttpService:GenerateGUID(false). Release the lock in PlayerRemoving and BindToClose; let a crashed server's lock expire.
- Save points: PlayerRemoving, BindToClose (about 30 seconds), every 60–120 seconds for long sessions, and after a large purchase or trade. Do not save every few seconds; the request budget is shared by every DataStore call in the place.
- Every call can fail: pcall, log the real error, and retry with exponential backoff plus jitter. Check GetRequestBudgetForRequestType(Enum.DataStoreRequestType.UpdateAsync) before adding another periodic writer.
- UpdateAsync re-reads atomically and may run its transform more than once. Keep the transform side-effect free and put the version check inside it. SetAsync overwrites and is safe only when one server owns the key.
- Version the schema: { version = 3, coins = 0, inventory = {} }. Migrate old versions inside UpdateAsync and write the upgraded table back once. Default and type-check every field on load.
- Store primitives and plain arrays/tables. Instances, functions and cyclic tables cannot be saved. Strip them deliberately. A DataStore value is capped around 4 MB; split large inventories or move binary blobs to another store.
- OrderedDataStore is for ranked values only: GetSortedAsync(false, 50), then AdvanceToNextPageAsync. Never fetch every entry to render a top ten.
- MessagingService is best-effort cross-server signalling; MemoryStoreService is for queues, locks and short-lived state. Neither replaces the DataStore as the source of truth.
- Grant currency and items through one server module. Key one-time grants by a receipt or transaction id and check that ledger before adding value.

Common failures
- A rejoin restores old data: the save on leave threw, the lock was never released, or the loader ignored the lock.
- A purchase grants twice: the retry path is not idempotent, or the grant sits outside the atomic update.
- Writes start failing under load: too many periodic savers or no backoff, so the shared budget is exhausted.

Ship check
- Fresh player joins, earns, leaves and rejoins with the same data.
- Two servers edit the same key; one wins cleanly and the other reloads.
- Force a DataStore error during save and confirm it is logged and retried, not swallowed.
- BindToClose finishes inside its window; a stale lock expires instead of blocking a player forever.`,
  },
  {
    name: "sf-networking",
    summary: "Remotes, validation, rate limits, prediction and network ownership",
    short: "remotes, validation",
    triggers:
      /\b(remote ?event|remote ?function|remotes?|client.?server|server.?client|replication|network ?ownership|exploit|exploiter|hack|cheat|latency|ping|replicate)\b/i,
    body: `Client/server work in Roblox

Start here: list every remote, who may call it, and what the server owns. If a remote can change money, health, inventory or ownership, the server must derive the new value itself.

- The server owns money, inventory, health, damage, ownership and progression. The client may ask; the server decides and tells everyone the result.
- Prefer RemoteEvent for actions. A client-invoked RemoteFunction can hold a server thread while it yields; use it only for a small read the server can answer immediately, never inside another remote handler or while holding a lock.
- Create one ReplicatedStorage/Remotes folder on the server at startup; clients wait for it. Never let a client create the remote it later calls.
- Validate on receipt: typeof each field, finite numbers, integer ids, allowed ranges, string lengths, table size/depth, and that the player owns the thing being changed. Reject unknown extra keys instead of trusting them.
- Rate limit per player and per action with a token bucket or timestamp cooldown. Ignore spam silently; log or kick only for repeated deliberate abuse. A rejected packet must leave state unchanged.
- Design one small intent per remote ("BuyItem", "EquipTool", "Attack"), never a generic "DoThing" that switches on a client-supplied action name.
- Send deltas, not the world: one changed slot, not the full inventory; ids and numbers, not Instances, when a lookup can rebuild them. Batch cosmetic updates instead of firing per part.
- FireClient for private state, FireAllClients for shared effects, and UnreliableRemoteEvent for small, frequent cosmetic updates that are stale a frame later. Never use unreliable delivery for purchases or saves.
- Network ownership is a gameplay decision: SetNetworkOwner(player) for a player's vehicle or loose prop, server-owned (nil) for hitboxes, rewards and anything that decides damage. Test what happens when the owner leaves.
- Prediction is presentation. Apply locally for responsiveness, reconcile to the server's value, and never let a predicted hit, purchase or reward stand without server confirmation.
- With StreamingEnabled, a distant part may not exist on the client. Drive logic from replicated data or server state, not from finding an unloaded model.
- Every remote needs a failure-path test: nil, wrong type, huge table, another player's id, repeated spam, and firing during a cooldown. Each must fail closed.

Common failures
- Exploiters change coins: the server accepted an amount, price or target from the client.
- The server freezes under spam: a client RemoteFunction yields, or the handler has no rate limit.
- Two players see different state: one client updated a local value and the server never confirmed it.

Ship check
- Spam every remote 100 times; no error, no state change, no server hitch.
- Send malformed payloads and another player's ids; all rejected with a log.
- Two players act on the same target; the server serializes the result.
- A high-ping client sees a correction, not a rollback of confirmed progress.`,
  },
  {
    name: "sf-performance",
    summary: "Diagnosing server and client lag with profilers, budgets and streaming",
    short: "lag, profiling",
    triggers:
      /\b(lags?|laggy|fps|frame ?rate|frame ?drop|frame ?time|stutter|performance|memory|leaks?|optimis\w*|optimiz\w*|microprofiler|streaming ?enabled|slow|freezes?)\b/i,
    body: `Finding and fixing lag instead of guessing

Start here: prove which side is slow. Run the MicroProfiler on the server and on a client in the same playtest, name the heaviest label, and write down the frame time before changing code.

- A 60 FPS frame is 16.7 ms; 30 FPS is 33.3 ms. Measure both server and client; a smooth client can hide a server that is 200 ms behind, and a fast server cannot fix a render-bound client.
- Use the MicroProfiler and debug.profilebegin/debug.profileend around your own systems. Do not profile an empty baseplate and call it evidence; use a representative number of players, NPCs and effects.
- Instance count and draw calls dominate rendering: merge static geometry, use MeshParts with sensible detail, keep textures small, and cut overlapping transparent layers. UI is rendering too: hundreds of visible frames, gradients and CanvasGroups cost frames.
- Polling is the usual server cost. Prefer events; if polling is unavoidable, run one central loop for all objects, throttle by distance or state, and skip work when nothing changed.
- Know the step: Stepped runs before physics, Heartbeat after it, RenderStepped only on the client before rendering. Do camera and layout work in the right one; never do heavy work every frame.
- Connections leak. Disconnect what you connect when the object goes away. Instance:Destroy() disconnects connections made to that instance, not connections to services.
- Physics: anchor everything that does not move, use collision groups so bullets ignore terrain, cap unanchored parts, and set network ownership only where a player must feel control.
- StreamingEnabled: set the radius around real play distance, mark persistent models, and tolerate parts loading late. Code that indexes a distant folder immediately will break at the boundary.
- Memory: clear tables and caches on teardown, stop sounds and disconnect connections, and check the memory tab before and after a long session. A climbing graph is a leak, not a texture budget problem.
- UI: pool rows, disable hidden ScreenGuis instead of leaving them rendering, and destroy pages you no longer need.
- Measure again with the same scenario. Report the before and after number, the device, and the player/NPC count. "Feels faster" is not evidence.

Common failures
- The server is fine but players lag: client render cost, UI overdraw, or too many effects.
- Frame time spikes every few seconds: a polling loop, a full inventory rebuild, or garbage from per-frame table allocation.
- Memory climbs after each round: connections, sounds or instances are retained by a table that is never cleared.

Ship check
- Same playtest, same profiler, before/after frame time recorded for server and client.
- One low-end device and one representative server tested, not just Studio solo.
- The fix removed the cost instead of hiding it behind a lower visual setting.`,
  },
  {
    name: "sf-luau",
    summary: "Strict Luau, module structure, typing, events and task scheduling",
    short: "Luau, modules, task",
    triggers:
      /\b(luau|module ?script|module|strict|types?|typing|require|coroutine|task\.|event|callback|refactor|code ?structure|idiom)\b/i,
    body: `Luau that stays readable

Start here: match the file's existing style, then make the public surface typed. A clever rewrite of code nobody asked to change is a regression risk.

- Add --!strict to new modules and type the public surface: type Config = { speed: number }. Export types beside the functions that use them. Use Instance:IsA("BasePart") or assert to narrow a type instead of scattering :: any.
- One ModuleScript, one job. Return a table of functions or a constructor; fetch services once at the top with game:GetService, not inside hot functions.
- Require cycles return a partial table. If A requires B and B requires A, move the shared piece into C. Keep module initialization free of yields and side effects where possible.
- Use task.wait, task.spawn, task.defer, task.delay and task.cancel. Do not use wait, spawn or delay: they are deprecated and lose errors.
- Handle failure where it can happen: local ok, err = pcall(fn); use xpcall(fn, debug.traceback) when you need the stack. Never leave an empty catch that hides a bug. error(message, 2) points at the caller.
- Events return connections. Keep them in a table and disconnect on teardown, or rely on the instance being destroyed. Connections to services are not cleaned up by destroying your object.
- Attributes hold designer-editable data on instances (SetAttribute("Damage", 12)); CollectionService tags group behaviour across many instances. Both replicate and beat folders of StringValues.
- pairs order is unspecified. Sort explicitly when order matters, with a total comparator. Use table.clone before editing shared defaults, table.freeze for constants, and table.create when building a known-size array.
- Prefer early returns to deep nesting. Name booleans as facts (isReady, canBuy). Use string interpolation for messages instead of concatenation.
- Print for development, warn for recoverable problems, error for broken invariants. Remove noisy prints before calling the work done.
- Keep server-only modules out of ReplicatedStorage. A ModuleScript in ReplicatedStorage is readable by every client, even if no LocalScript requires it.
- For parallel Luau, use Actors and task.desynchronize only around pure computation. Do not mutate instances or shared tables from parallel code without a clear synchronization plan.

Common failures
- A module returns nil or a partial table: a require cycle or an error during initialization.
- An event fires twice: the connection was made twice, or the handler was not disconnected on teardown.
- A type error appears only at runtime: the value crossed a remote or DataStore boundary without validation.

Ship check
- Script Analysis is clean in Studio, and the module loads in a fresh playtest.
- The unhappy path (nil, error, disconnect) is exercised, not just the happy path.
- Connections, threads and temporary instances are cleaned up when the feature is disabled.`,
  },
  {
    name: "sf-ui-components",
    summary: "Roblox UI components with full state, input, focus and list patterns",
    short: "cards, modals, tabs",
    triggers:
      /\b(button|input|textbox|field|form|modal|dialog|popup|toast|notification|tabs?|dropdown|tooltip|slider|toggle|checkbox|carousel|inventory|slot|shop card|health ?bar|progress ?bar|leaderboard|hud|menu|component)\b/i,
    body: `Component patterns that hold up

Start here: list the component's states before styling it: idle, hover, press, focus, disabled, loading, error, empty and owned/unaffordable where relevant. A button with only a normal state is unfinished.

- Button: TextButton or ImageButton, UICorner, UIStroke, AutoButtonColor off. Hover and press come from one helper (UIScale 1 → 1.02 → 0.97, 0.1s). Disabled is a real state: gate the handler, drop the accent, keep the label readable, and never rely on colour alone.
- Input: TextBox with PlaceholderText, ClearTextOnFocus = false, a visible label above it, and validation on FocusLost that writes an inline error. Trim, cap length and reject before the server sees it. On phones the keyboard covers the lower half, so scroll the field above it while focused.
- Modal: full-screen scrim (Frame, BackgroundTransparency ~0.45, Active = true to swallow clicks), panel with UISizeConstraint max ~480 wide and UICorner, UIScale 0.96 → 1 over 0.18s, one close affordance plus click-outside. Capture gamepad selection into the dialog and restore it on close.
- Tabs: one content area that swaps, not every page visible. Keep scroll position per tab, mark the selected tab with stroke and text colour, and use a UIListLayout so labels do not collide. Tabs are a segmented control, not a second navigation bar.
- Toast: one UIListLayout column in a corner, cap visible toasts at three, auto-dismiss after ~3s, tween in from 0.96 with CanvasGroup transparency. Queue the rest instead of stacking off-screen.
- Lists: pool rows and rebind them. Each row is a fixed-height Frame with UIListLayout children; the ScrollingFrame uses AutomaticCanvasSize, CanvasSize (0, 0) and a scrollbar that is visible on desktop and thin on touch. Never rebuild every row on each data change.
- Tooltip: one shared label, positioned with UserInputService:GetMouseLocation() on the client, shown after a short hover delay, hidden on touch where there is no hover. If the information matters on mobile, it belongs on the card.
- Progress and health: a track Frame plus a fill Frame whose Size.X is scale; tween the fill over ~0.2s, keep the numeric value in its own label, and use colour plus a shape or icon for low states.
- Shop card: ImageLabel with UIAspectRatioConstraint, name with TextTruncate AtEnd, price with a currency icon, and one buy button that moves through idle, busy, owned and unaffordable. The busy state must block a second click.
- Inventory slot: UIGridLayout cells around 72×72 with 8px padding, item image inset by 6px, stack count bottom-right in 12px, rarity shown with a stroke colour and a label. Selection is a ring plus a check, not a colour tint alone.
- Empty states: an icon, one sentence and the next action. A blank ScrollingFrame reads as broken.
- Build each component once as a function or module that takes data and a parent. Two hand-built copies of the same card drift apart within a week.
- Give every interactive control a readable label and a visible focus state; a gamepad player must be able to tell where they are without a cursor.

Common failures
- Two clicks buy twice: the busy state does not disable the handler.
- Text clips on a phone: fixed offsets or TextScaled instead of wrapping and a text-size constraint.
- The dialog traps the player: selection is not restored on close.

Ship check
- Every state above is reachable in a playtest, including disabled and error.
- The component is reused, not copied, in at least two places.
- Keyboard, touch and gamepad can all complete the primary action.`,
  },
  {
    name: "sf-ui-motion",
    summary: "UI timing, easing, interruption and motion that feels like one system",
    short: "tweens, timing, easing",
    triggers:
      /\b(tween|transition|ease|easing|hover|press|fade|slide|smooth|motion|scale ?in|pop.?in)\b/i,
    body: `Motion that reads as one system

Start here: define three durations and two easings, then use them everywhere. Motion should explain a change, not decorate every frame.

- Timings: hover 0.08–0.12s, press 0.1s, pop-in 0.15–0.22s, panel or page 0.25–0.32s, exit about 60–70% of the enter time. Anything above 0.4s feels sluggish in a game UI.
- Easing: Quint or Quart Out for entrances, Quad In for exits, Sine for gentle loops. Reserve Back and Elastic for one deliberate accent, never for every card.
- Enter a panel with two properties, not ten: UIScale 0.96 → 1 and CanvasGroup transparency 1 → 0. Exit faster and in reverse order.
- Never animate Size or Position on children of a UIListLayout; the layout fights the tween and the row jitters. Animate UIScale, transparency or a CanvasGroup wrapper instead.
- One tween per instance per property: keep the handle, Cancel it before starting a new one, and use Tween.Completed:Once for follow-up work. Two tweens on the same property produce a visible race.
- Hover is scale plus a subtle stroke or brightness change; press is scale down and back. Do not move the button's Position, or the pointer target shifts under the cursor.
- Page changes crossfade: fade the old CanvasGroup out while the new one fades in, and only slide when the two pages are siblings in the same direction.
- Feedback must survive interruption: closing a modal mid-animation should still end with it hidden and its scrim gone. Drive visibility from a state function, not from the tween's completion alone.
- Never run an infinite tween on many objects. If several need a pulse, drive them from one RenderStepped loop with a shared clock.
- Stop animation when the screen is hidden. Tweens do not leak by themselves, but connections and the state they mutate do.
- Offer a reduced-motion setting that shortens or removes non-essential movement. Keep the state change legible without the animation.

Common failures
- A row jitters: its Position or Size is tweened while a UIListLayout owns it.
- A panel stays visible after closing: the exit tween was cancelled and nothing set the final state.
- The UI feels slow: every element has its own duration and easing, so nothing reads as one system.

Ship check
- Test with motion on and off; the end state is identical.
- Interrupt every entrance and exit; nothing is left transparent, scaled down or clickable.
- Low-end device and gamepad focus checked, not just desktop mouse.`,
  },
  {
    name: "sf-ui-responsive",
    summary: "Phones, tablets, desktop, safe areas, touch targets and gamepad focus",
    short: "phones, safe areas",
    triggers:
      /\b(mobile|phones?|tablets?|portrait|landscape|responsive|notch|safe ?area|touch|gamepad|controller|4k|dpi|small screens?|screens?|breakpoints?|accessib\w*|contrast|font sizes?|text sizes?)\b/i,
    body: `One screen that works everywhere

Start here: Reflow, do not shrink. A desktop layout scaled down to a phone produces 8px text. Change the arrangement at breakpoints instead.

- Under ~480 wide is compact: one column, stacked sections, no sidebar. Under ~900 is medium: collapse the sidebar to an icon rail. Above is wide: sidebar 280–320 plus content.
- Read the real viewport from workspace.CurrentCamera.ViewportSize, guard against a nil camera, and recompute on ViewportSize change. An orientation change arrives as a new viewport, not a separate layout event.
- If you apply a UIScale for high DPI, clamp it (about 0.85–1.15) and apply it once at the root. Nested UIScales multiply and produce unpredictable text sizes.
- Safe areas: set ScreenGui.ScreenInsets to DeviceSafeInsets so content clears notches and rounded corners, or TopbarSafeInsets to sit below the topbar. Keep full-bleed backgrounds with IgnoreGuiInset = true behind that content.
- Touch targets at least 44×44 with 8px separation. Put primary actions in the lower thumb zone on phones, keep destructive actions away from edge swipes, and never hide the only close button in a corner.
- Minimum body text around 14px equivalent after scaling, 12px only for secondary labels. Let labels wrap instead of shrinking the font; TextScaled with no UITextSizeConstraint is how text becomes unreadable.
- Contrast: body text 4.5:1 against its surface, large text 3:1. State must not depend on colour alone: add an icon, label or stroke. Check disabled text against the disabled surface.
- Gamepad: set Selectable on interactive objects, wire NextSelectionUp/Down/Left/Right in visual order, use GuiService:AddSelectionParent for dialogs, set GuiService.SelectedObject when a menu opens, and draw a visible focus ring.
- Touch has no hover: anything revealed on hover needs a tap path or must be visible by default. Avoid tiny close icons and double-tap gestures.
- Use UserInputService.TouchEnabled, GamepadEnabled and KeyboardEnabled to pick input hints, not to remove features. The same feature should be reachable on every device.
- Test at 360×640, 390×844, 768×1024, 1366×768 and 2560×1440, portrait and landscape where allowed, plus one playtest with the device emulator and one with a controller. Report exactly which of these you actually ran.

Common failures
- Labels clip instead of wrapping: a fixed-width TextLabel with TextScaled or no UITextSizeConstraint.
- The layout is fine on a laptop but broken on a phone: breakpoints were never implemented, only a smaller UIScale.
- A gamepad player cannot reach the close button: selection order is visual, not spatial, and the dialog has no selection parent.

Ship check
- The smallest phone can reach every action without horizontal scrolling.
- One controller-only playtest completes the primary flow.
- The safe area and topbar do not cover content on a notched device.`,
  },
  {
    name: "sf-device-pass",
    summary: "Full device pass: drive Studio's device simulator, audit and capture every screen size, then report",
    short: "device passes",
    triggers: DEVICE_PASS_TRIGGERS,
    body: devicePassPackBody(),
  },
  {
    name: "sf-combat",
    summary: "Server-authoritative hits, cooldowns, abilities and readable combat feel",
    short: "damage, hitboxes",
    triggers:
      /\b(combat|weapons?|swords?|guns?|melee|damage|hitbox|hit ?detection|cooldowns?|abilities|attack(?:s|ing)?|ragdoll|knockback|projectiles?|pvp)\b/i,
    body: `Combat that is fun and cannot be trivially cheated

Start here: the server decides every hit, every point of damage and every cooldown. The client may send an intent, never a result.

- Request pipeline: rate limit → cooldown → ammo/state → origin sanity → spatial query → target filter → damage. Reject at the first failed step and leave state untouched.
- Melee: use a shapecast or raycast from the weapon for a single frame, exclude the attacker's character, and pick the nearest valid Humanoid. Do not use Touched as the only hit test: fast swings tunnel and one contact can fire repeatedly.
- Projectiles: move on the server with a raycast per step so they cannot skip a wall. The client may draw a trail or muzzle flash, but the server owns the impact and damage. Hitscan weapons raycast on the server from a validated origin.
- Keep one damage pipeline: base damage, multipliers, resistance, critical, then apply once. Put it in a ModuleScript so a sword, ability and trap cannot drift apart. Emit one health-changed event after the final value is known.
- Cooldowns belong to the server, keyed by player and ability. Record the accepted use time, not the button press. Reject while active instead of trusting a client timer.
- Stuns and ragdolls need a server-owned end time. Change Humanoid state on the server, disable controls on the client for feedback, then restore the previous state. Clean up on death and disconnect so nobody stays permanently stunned.
- Make hit windows readable: wind-up, active window, recovery. Use animation markers for client effects, but validate the active window and range on the server. A hit that lands before the swing is visible feels broken even when the math is correct.
- PvP needs friendly-fire rules, spawn protection and a clear invulnerability state. Show hit markers and sounds immediately on the client, then reconcile health and ammo from the server. Prediction is feedback, not authority.
- Respect ForceField and invulnerability centrally; do not let one weapon bypass another system's guard. Apply damage through Humanoid:TakeDamage or one shared helper so death, rewards and analytics all see the same event.
- A hitbox that awards rewards must be server-owned. Do not accept a target instance, damage amount or critical flag from the client.

Common failures
- One swing deals damage three times: Touched fired multiple times and there is no per-swing hit set.
- Players die behind walls: the client reports a hit or the server ray ignores walls.
- A cooldown is bypassed: the timer lives on the client, or the server records the request time after a yield.

Ship check
- High ping, rapid clicking and two players hitting one target all produce one fair result.
- A target behind a wall, a dead target and a disconnected target are rejected.
- Spam the attack remote 100 times; cooldown and rate limit hold.`,
  },
  {
    name: "sf-npcs",
    summary: "NPC state machines, pathfinding, perception, combat and crowd cost",
    short: "pathfinding",
    triggers:
      /\b(npcs?|enem(?:y|ies)|mobs?|boss(?:es)?|pathfind\w*|patrol|behavior tree|aggro|monsters?)\b/i,
    body: `NPCs that behave and stay affordable

Start here: write the state list and transitions before the movement code: idle, patrol, chase, attack, stunned, dead. One transition function, one current state, no nested if maze.

- PathfindingService is for navigation, not every frame. Create a path with AgentParams for radius, height, canJump and waypoint spacing, compute once, then move through the waypoints. Recompute when the target moves far, the path is blocked, or a timeout expires.
- Check path.Status == Enum.PathStatus.Success before reading waypoints. Handle NoPath and the blocked signal: an NPC that freezes when a player stands on a crate is a bug, not a pathfinding limitation.
- Perception is distance plus line of sight, optionally a field-of-view dot product and a hearing radius. Raycast from the head to the target's head and torso, ignoring the NPC itself, on a 0.2–0.5s timer rather than Heartbeat.
- Remember the last seen position and investigate it. A brain that forgets instantly when line of sight breaks feels robotic and makes stealth impossible.
- The server owns NPC decisions and attacks. Clients may play animations, sounds and hit effects, but a client never decides that an NPC died or a player took damage.
- Humanoids are expensive in crowds. Cap active NPCs, simplify distant ones, disable unused Humanoid states, and pool models instead of cloning and destroying constantly. One script per NPC does not scale; one manager with per-NPC data does.
- Give attacks a wind-up and recovery so players can react. Revalidate range and line of sight at impact; chasing does not guarantee the target is still reachable.
- Clean up connections, paths, animation tracks and target references when an NPC dies or despawns. Leaked connections make the server slower every wave.
- Use PathfindingModifier labels and AgentParams.Costs for doors, ladders, hazards and expensive terrain instead of special-casing every map by name.
- Separate movement from animation: Humanoid:MoveTo handles locomotion, Animator handles the walk/run state. Do not move the model by tweening its CFrame unless the design explicitly needs a scripted, non-physical move.

Common failures
- The NPC stands still: the path failed, waypoints were read before ComputeAsync finished, or Humanoid state is disabled.
- The NPC walks through a wall: the path was computed before the wall existed, or MoveTo is being called with a direct position instead of waypoints.
- The server slows down each wave: too many Humanoids, one script per NPC, or connections never disconnected.

Ship check
- Unreachable target, jump link, blocked path, target disconnect and several NPCs chasing one player are all exercised.
- Report the active NPC count and the measured frame impact, not just "it works".
- Dead and despawned NPCs leave no connections or moving models behind.`,
  },
  {
    name: "sf-monetization",
    summary: "Game passes, products, receipts, idempotent grants and purchase testing",
    short: "game passes",
    triggers:
      /\b(game ?pass(?:es)?|developer products?|robux|monetiz\w*|purchases?|receipts?|premium payouts?|microtransactions?)\b/i,
    body: `Selling things without losing purchases or granting twice

Start here: decide whether the item is a game pass, a developer product or a subscription. They have different ownership checks and different failure modes; mixing them up loses purchases.

- Use MarketplaceService for the real flow: PromptGamePassPurchase, PromptProductPurchase and PromptPremiumPurchase. Never build a fake prompt that only changes a local value.
- Game passes are checked with UserOwnsGamePassAsync and cached briefly per player. Re-check when the benefit matters, and never trust a client saying it owns a pass.
- Products arrive through ProcessReceipt and can be retried. Set ProcessReceipt once, in one server script; a second assignment replaces the first and silently breaks the other flow.
- ProcessReceipt must be idempotent. Key the grant by PurchaseId, record it durably, and only then return PurchaseGranted. If the durable write fails, return NotProcessedYet so Roblox retries; never grant and hope the save succeeds.
- Grant exactly once inside an atomic update. Check existing ownership or a receipt ledger before adding currency or an item. Two servers processing the same receipt is a normal failure case, not an impossible one.
- Keep asset ids and prices in one server-side config. Never accept an asset id, price or product id from the client. A client can choose which listed product to prompt, not what it costs.
- Treat a cancelled prompt as normal, with no error popup. Distinguish PurchaseGranted, NotProcessedYet and PurchaseDenied, and log the receipt id and decision without logging secrets.
- PromptProductPurchaseFinished is a client signal, not proof of purchase. The server grant comes from ProcessReceipt.
- Premium payouts and subscriptions have their own policy and timing. Do not invent a Robux-to-real-money conversion or promise a payout the platform has not confirmed.
- Test a duplicate receipt, a DataStore failure during the grant, a rejoin after purchase, an already-owned pass and a cancelled prompt. The correct result is one grant, one durable record and no lost purchase.

Common failures
- A purchase grants twice: the ledger write is after the grant, or the retry path does not check PurchaseId.
- A purchase is lost: the handler returns PurchaseGranted before the durable write succeeds.
- Players pay the wrong price: the client supplied the product id or the price.

Ship check
- Replay the same receipt twice; only one grant exists.
- Fail the DataStore write; the receipt is retried, not swallowed.
- Rejoin and re-check ownership for both passes and products.`,
  },
  {
    name: "sf-audio",
    summary: "SoundGroups, 3D audio, music transitions, pooling and audio budgets",
    short: "sound, mixer",
    triggers:
      /\b(audio|sounds?|sfx|music|soundtrack|sound ?groups?|mixer|reverb|3d sound|volume)\b/i,
    body: `Audio that sounds intentional and does not eat the frame budget

Start here: build a small mixer under SoundService: Master, Music, SFX, UI and Voice SoundGroups. Set volume once per group, then mix against those groups instead of changing every Sound individually.

- World sounds belong on a BasePart or Attachment with a 3D RollOffMode. Set sensible RollOffMinDistance and RollOffMaxDistance; keep UI and music non-spatial. A global 2D sound for a distant explosion breaks the scene.
- Vary repeated effects with small PlaybackSpeed and volume changes, but cap concurrent copies. Pool looping sounds and stop them on state exit. Do not create a Sound per footstep and leave it parented forever.
- Use Sound.PlayOnRemove for one-shot effects that should clean themselves up, and keep a pool for sounds that repeat often. Reusing a few Sound instances is cheaper than cloning hundreds.
- Music transitions should crossfade two tracks over roughly one to two seconds instead of restarting the same track. Duck music while dialogue or an important callout plays, then restore it. A hard cut is a choice; make it deliberate.
- Use ContentProvider:PreloadAsync for a small set of critical sounds before the first interaction. Do not preload an entire soundtrack at startup; that delays play and can fail on weak connections.
- Server-wide sounds can live on a replicated part or be triggered through a validated remote. Client-only UI feedback stays local. Never let a client choose an arbitrary asset id for a server-wide sound.
- Check the mix at low volume, on a phone speaker and with several effects at once. The important cue must still cut through; loudness is not clarity.
- Stop sounds when their emitter is destroyed or the screen closes, and disconnect Ended connections you no longer need. Audio leaks are invisible until memory and channel count climb.

Common failures
- Everything sounds flat: every sound bypasses the SoundGroups and plays at the same volume.
- Footsteps cost frames: a new Sound instance per step with no pool or cleanup.
- Music restarts every round: the track is recreated instead of resumed or crossfaded.

Ship check
- Each bus can be muted independently and the game remains understandable.
- A burst of ten effects does not clip or drop the important cue.
- Test on headphones and a phone speaker, and report which you used.`,
  },
  {
    name: "sf-world",
    summary: "Lighting, terrain, map flow, atmosphere and StreamingEnabled",
    short: "lighting, terrain",
    triggers:
      /\b(terrain|lighting|atmosphere|biomes?|worldbuild\w*|map|platforms?|skybox|fog|water|landscape|environment|streaming ?enabled)\b/i,
    body: `Worlds that read clearly and survive StreamingEnabled

Start here: stand at spawn and name the first landmark, the route and the destination. A beautiful map that gives no readable next step is still a confusing map.

- Use silhouettes, light and colour to separate playable routes from scenery. Keep the spawn sightline open, place landmarks that help players orient, and use negative space to make important areas breathe.
- Lighting: choose a time of day and stick to it. Set the lighting Technology in Studio's properties (it is not scriptable; newer places expose LightingStyle instead), then tune ClockTime, Brightness and ExposureCompensation. Atmosphere adds depth, but keep haze low enough that distant gameplay remains readable.
- Bloom, depth of field and colour correction support the mood, not hide the interface. Test a night scene on a low graphics setting; if players cannot see the path, the mood is not worth it.
- Terrain is efficient for large ground, cliffs and water; thousands of individual parts are not. Use terrain for the mass of the world and MeshParts for hero props. Match collision to what the player can actually touch.
- Keep shadow-casting lights few. Full-quality lighting and shadows are a real frame cost; test the low graphics setting on a phone and compare, not just Studio on a desktop.
- StreamingEnabled changes what exists on the client. Gameplay code must not assume a distant part is loaded. Drive logic from replicated data or server state, mark persistent models, and use RequestStreamAroundAsync before teleporting.
- Set the streaming radius around actual play distance, not the whole map. Test the boundary: a player walking toward a landmark should not see it pop in at the last second, and a script should not fail because a folder is temporarily empty.
- Water, terrain seams and transparent layers are common visual bugs. Check them from the player's eye height, not the editor camera.
- A map needs a return path. One-way drops, invisible walls and dead ends are fine only when the player can read them before committing.

Common failures
- A script errors only on live servers: it indexes a distant instance that StreamingEnabled has not loaded.
- The map looks flat: one light source, no atmosphere, and the same material everywhere.
- Players get lost: landmarks are decorative, not directional, and the route is hidden by clutter.

Ship check
- Spawn, respawn, a long walk, a teleport and a low-end device with streaming on are all tested.
- The path is readable at night and at the lowest graphics setting.
- No script assumes an unloaded part exists.`,
  },
  {
    name: "sf-rigging",
    summary: "Segmented rigs with real Motor6D joints that can animate",
    short: "bones, Motor6D",
    triggers:
      /\b(rig(?:ged|ging)?|skeleton|bones?|motor6d|skinning|skinned|joints?|armature|avatar|character model)\b/i,
    body: `Rigging a Roblox model that can actually animate

Start here: decide the contract. A two-legged character needs a torso, head, two arms and two legs; a quadruped needs a body, head, four legs and usually a tail. Name the parts for the animation system you are targeting. Do not add a decorative bone list and call it rigged.

- A single welded MeshPart cannot bend at an elbow or knee. Rotating a joint attached to it rotates the whole mesh. Split the geometry at the joint pivots, then join the parts with real Motor6D constraints.
- Humanoid characters use R6-style names: Torso, Head, Left Arm, Right Arm, Left Leg, Right Leg. Add a Humanoid under the Model and an Animator under the Humanoid. HumanoidRootPart is a separate part; RootJoint connects it to Torso. Keep the actual MeshParts unanchored so the joints can pose them.
- A creature that is not a Humanoid uses an AnimationController plus an Animator. Name its body, head, tail and four legs clearly, and drive them with Motor6D joints. An AnimationController has no Humanoid locomotion; move the model with code or a seat.
- Every Motor6D needs Part0, Part1 and a correct C0. C0 is the joint frame in Part0's object space; C1 is the same frame in Part1's object space. If C1 is identity, the joint sits at Part0.CFrame * C0. A wrong C0 snaps the model apart the moment the joint is posed.
- A generated MeshPart's CFrame is its bounding-box centre, not the joint pivot. Account for that when computing C0/C1, or every limb will rotate around the middle of the mesh instead of the shoulder or hip.
- Preserve the mesh exactly when splitting it: assign every quad to one region, keep the original vertex colours, and offset positions by the region pivot. Decimating or rebuilding the surface during rigging changes the model the user approved. Stop before the combined triangles exceed Roblox's 20,000 limit.
- Use EditableMesh and CreateMeshPartAsync for each region, then create the Motor6Ds in the same edit pass. Parent the completed Model to Workspace.GeneratedRigs last, so a failure does not leave a half-rigged assembly in the place.
- This is segmented rigging, not smooth skinning. Say that plainly. There is no weight painting here; each vertex belongs to exactly one segment.
- The app's rig_3d_model tool builds a whole character or creature with the built-in offline sculptor. It writes the reference .glb and the exact .luau builder under Downloads/StudioForge AI/Rigs, then inserts the segmented rig with per-part materials and a client-side procedural idle/walk preview. The preview is not an uploaded animation asset.
- Test in Studio's Animation Editor: rotate a shoulder, a hip, the neck and the root, then check that the parts return to their rest pose. A rig that only looks connected at rest is not verified.
- For a playable character, test a live Humanoid, respawn, a tool equipped and an animation interrupted. For a creature, test AnimationController tracks and movement code separately. Report whether the test was in Studio or a live server.

Common failures
- The model explodes on the first pose: C0/C1 is wrong or Part0/Part1 are reversed.
- The whole mesh rotates at the shoulder: the limb is still one MeshPart, not a segmented part.
- The character falls over: the root is anchored, the Humanoid has no valid root, or the legs are anchored to the world.

Ship check
- Every named joint rotates the correct region and returns to rest.
- Segment count and triangle total are reported; the combined mesh stays under 20,000 triangles.
- The .luau builder and the inserted rig match, and the rig is either verified in Studio or clearly marked unverified.`,
  },
  {
    name: "sf-animation",
    summary: "Animator tracks, priorities, markers, IK and replicated animation",
    short: "rigs, IK",
    triggers:
      /\b(animations?|animat(?:e|ed|ing)|rigs?|motor6d|inverse kinematics|\bik\b|keyframes?|poses?|walk cycle|idle animation)\b/i,
    body: `Animation that replicates and stays readable

Start here: separate state from presentation. Locomotion, action and reaction each need a priority and a fade rule; playing a new track on top of an old one without a plan produces a frozen-looking blend.

- R15 characters use an Animator under the Humanoid. Load Animation objects onto the Animator, keep the tracks you need, and stop or fade them when state changes. Humanoid:LoadAnimation is deprecated.
- Use AnimationTrack priorities deliberately: Core for locomotion, Action for attacks and tools, and short fades for transitions. Do not stack several Action tracks that move the same limbs.
- Animation markers are good for effects and hit windows, but the server must still validate the active window and range. A client can fire a marker at any time. Keep the visual and the gameplay decision separate.
- A custom rig needs an AnimationController and Animator, plus Motor6D joints with correct Part0 and Part1. Use rig_3d_model when the request needs a new rig built too; its RigPreview script is a live procedural starting point, while this pack covers replacing it with authored tracks afterward.
- Test the rig in isolation before adding it to a character. A broken joint often looks like a broken animation, and debugging both at once wastes time.
- IKControl is useful for foot placement and hand targets, but it costs work every frame. Enable it only while the character is near the surface or target, set a sensible weight, and disable it when the state ends.
- Root motion is not automatic. Move the character or camera with code and treat the animation as presentation. Do not let an animation move a server-owned hitbox on its own.
- Play gameplay animations on the server or through a validated remote so every client sees the same state. Client-only flourishes are fine; a client-owned attack animation is not evidence of a hit.
- Avoid restarting a loop every frame or every state tick. Track the current track and only switch when the state actually changes; a walk cycle that restarts every 0.1s looks like a stutter.
- Blend times matter: a 0.1–0.2s fade hides a state change without making the character feel floaty. Too long a fade during combat reads as lag.

Common failures
- The character T-poses: the Animator is missing, the animation is loaded on the wrong rig, or the priority is below a playing loop.
- The blend looks frozen: two Action tracks fight over the same limbs.
- The feet slide or float: root motion was assumed, or IK is disabled while the character moves.

Ship check
- Test on a live character, after respawn, with a tool equipped, during a stun and after an interrupted animation.
- The rig returns to a valid pose and the next state can play immediately.
- Report the rig type and whether the test was in Studio or a live server.`,
  },
  {
    name: "sf-security",
    summary: "Exploit-resistant remotes, anti-dupe, movement checks and secrets",
    short: "anti-cheat",
    triggers:
      /\b(anti.?cheat|exploit(?:s|ers?|ing)?|dupes?|duping|speed ?hack|fly ?hack|aimbot|teleport(?:ing)?|hackers?|sanitiz\w*|security)\b/i,
    body: `Assume the client can send anything

Start here: list every remote and every client-owned value. Anything that changes money, inventory, health, ownership or progression must be derived from server state, not accepted as a fact.

- Every remote is an untrusted input. Validate the type, range, length and ownership on the server, then perform the action from server state. Never let the client name an Instance, a price, a reward amount or another player's id.
- Rate limit each action per player with a token bucket or timestamp. A burst should be ignored, not crash the server. Log repeated abuse with the player and action, but do not ban on one noisy packet.
- Movement checks need tolerance for latency and knockback. Compare distance and speed over a window, not one frame. A player who teleports once because of a server teleport must not be punished. Server-owned hitboxes and rewards matter more than perfect movement policing.
- Movement checks are heuristics, not proof. Do not build a fly detector that punishes a player on a moving platform, a vehicle seat or a lag spike. Prefer making the reward unreachable rather than perfecting the detector.
- Dupes come from multiple sources of truth. Keep currency, inventory and ownership in one atomic record, use UpdateAsync for shared keys, and make grants idempotent with a receipt or transaction id. Lock trades while they are validated.
- RemoteFunctions are easy to misuse. Use them only for small reads the server can answer immediately; never yield inside one while holding a lock. State changes belong on a RemoteEvent with server validation.
- Keep admin remotes out of the shipped place. Never put API keys, webhook secrets or privileged asset ids in ReplicatedStorage or a LocalScript. A ModuleScript in ReplicatedStorage is readable by every client.
- Do not trust client-side anti-cheat output. A client can lie about its own checks; the server must still validate the action.
- Log security decisions with enough context to debug a false positive: player, action, value, and why it was rejected. Do not log session tokens or personal data.
- Write an exploit test: spam a remote, send nil, send a huge table, claim another player's item, fire during a cooldown, and disconnect mid-purchase. Each attempt must leave state unchanged. Report the tests you actually ran.

Common failures
- Players give themselves coins: the client sends an amount, price or target and the server trusts it.
- A dupe appears only with two servers: the grant is not atomic or the trade lock is per-server.
- A secret leaks: it was placed in ReplicatedStorage or a LocalScript instead of ServerStorage/ServerScriptService.

Ship check
- Every remote has a malformed-input test and a spam test.
- Two servers cannot both grant the same transaction.
- No secret or admin endpoint ships in a client-readable location.`,
  },
  {
    name: "sf-testing",
    summary: "Acceptance criteria, repro steps, playtest matrices and honest proof",
    short: "QA, playtests",
    triggers:
      /\b(qa|test plans?|unit tests?|regression|playtests?|repro(?:duce|duction)?|bug reports?|acceptance|verification)\b/i,
    body: `Prove the change instead of admiring it

Start here: write the acceptance criteria before editing: what the player can do, what the server records, and what must not happen. A test that can pass while the feature is broken is not a test.

- Separate pure logic from Studio. Damage math, inventory rules, economy curves and validation can run in plain Luau tests. Use a small test module or TestEZ, and test the unhappy path as well as the success path.
- A repro needs exact steps, expected result, actual result, place or version, and the first error from the console. Minimise it until one action causes the failure. Do not guess at a cause and then edit three systems at once.
- For a live feature, test a fresh server, a rejoin, two players, a disconnect mid-action and a high-latency client. Reset state between runs; a test that only passes with leftover state is not reliable.
- Regression check the core loop after the change: join, earn, spend, save, leave and return. Then check the specific feature. A fix that breaks saving is not a fix.
- Choose evidence that can fail: a console error, a profiler number, a saved-data diff, a screenshot at a named viewport, or a server log. "It works" is not evidence.
- Report what you actually ran and what you could not run. Say plainly when Studio was unavailable, when a device was not tested, or when a result is inferred from a compile. Never write that everything works when only one path was exercised.
- Remove temporary remotes, test flags and debug prints before calling the work finished. Keep a focused diagnostic when it will help the next person, and label it as diagnostic.
- A test that asserts an implementation detail will fail on a harmless refactor and pass while the player-facing behavior is wrong. Assert the behavior and the state transition.
- For UI, test the smallest phone and one controller path, not only the desktop editor viewport. For data, test the second join, not only the first.

Common failures
- The suite is green but the feature is broken: tests assert that functions ran, not what the player sees.
- Tests pass locally and fail in a live server: state leaked between runs, or the test relied on Studio-only behavior.
- A bug cannot be reproduced: the report has a conclusion but no steps, version or first error.

Ship check
- Acceptance criteria are written down and each one maps to a check that ran.
- The core loop still works after the change.
- The final report lists verified, unverified and blocked items separately.`,
  },
  {
    name: "sf-economy",
    summary: "Currency sources and sinks, progression, pricing and anti-inflation",
    short: "balance, rewards",
    triggers:
      /\b(econom(?:y|ies)|currenc(?:y|ies)|coins?|gems?|xp|levels?|progression|rewards?|battle ?pass|inflation|grind|pricing)\b/i,
    body: `An economy is a loop, not a number

Start here: write down every source of currency and every sink before adding a price. If sources outrun sinks, currency becomes meaningless; if sinks are too harsh, new players cannot participate.

- Put rewards and prices in one versioned config. Balance changes should not require hunting through scripts. Log which config version produced a grant.
- Test the curve at one hour, ten hours and one hundred hours of play, and state the assumptions behind those numbers. A price that looks fine at endgame may be unreachable at minute ten.
- The server owns balances and grants. Apply a reward atomically and make it idempotent, so a retry or reconnect cannot pay twice. Keep a small ledger for large grants while developing.
- Progression needs a readable cadence: what unlocks next, how long it takes and why the player should care. A long XP bar with no new decision is a grind. Add meaningful choices, not just bigger multipliers.
- Rewards must be earned through validated play. Do not pay for idling, repeated clicks or a client-reported score. Cap repeatable rewards per session and check the cap on the server.
- Avoid pay-to-win. If a paid item affects power, make the advantage bounded and visible, and keep a path for non-paying players. Prices should be tested with real players, not only from a spreadsheet.
- Sinks are content too: repairs, consumables, cosmetics, upgrades, housing and taxes all compete for the same wallet. A sink nobody wants is not a sink.
- Watch the dominant strategy. If the best way to play is to farm one loop, the economy is teaching players to ignore the rest of the game.
- Simulate a new player, a committed player, a player who disconnects mid-purchase and a player who tries to dupe. Report earn and spend rates you measured, not a claimed balance you did not test.

Common failures
- Inflation: faucets are too generous, sinks are optional, or the best strategy is uninterrupted farming.
- New players stall: the first meaningful purchase is too far away, so they leave before the loop starts.
- A grant doubles: the reward path is not idempotent or the cap is checked on the client.

Ship check
- Sources and sinks are listed with a measured currency-per-hour figure.
- A new player can afford the first meaningful choice within the intended session.
- Duplicate grants, disconnects and the repeatable-reward cap are tested.`,
  },
  {
    name: "sf-vehicles",
    summary: "Chassis mass, constraints, network ownership and stable driving",
    short: "cars, physics",
    triggers:
      /\b(vehicles?|cars?|trucks?|boats?|planes?|chassis|wheels?|suspension|hover(?:craft|car)?|driving|vehicle ?seats?)\b/i,
    body: `Vehicles that feel good without becoming server grenades

Start here: give the chassis one clear root part and a consistent mass. Use realistic densities and a low centre of mass; a tiny heavy part welded to a huge light body will flip for reasons that look random to the player.

- CustomPhysicalProperties on the chassis and wheels should be deliberate. Massless on cosmetic parts, sensible friction on tyres, and no random density differences between left and right.
- Wheels need a planned constraint setup: HingeConstraint motors for drive, a suspension spring or a raycast setup for travel, and enough friction to grip without sticking to walls. Test one wheel before building four.
- Seat and chassis are different jobs. VehicleSeat handles occupancy, throttle and steer input; the server reads those values and applies them to the constraints. Handle the player exiting or dying.
- The driver should usually own the chassis network so steering feels immediate. The server keeps a speed and bounds check and takes ownership back when the driver leaves. Never let a client-owned vehicle award currency or damage on its own.
- A seat that keeps applying throttle after the driver leaves is a runaway. Zero the inputs on exit, on death and on disconnect.
- Add a reset or recovery path for flipped and stuck vehicles. A remote that asks the server to respawn the vehicle is safer than letting the client teleport it. Rate limit it.
- Camera and HUD should reinforce speed and direction without covering the road. Test keyboard, gamepad and touch controls, plus a passenger and a driver leaving mid-drive.
- Measure the physics cost with several vehicles active. Report the vehicle count and the frame behaviour you actually observed.
- Keep cosmetic effects on the client. Server-side trail emitters and per-frame part creation are an easy way to turn a fun vehicle into a server cost.

Common failures
- The car flips in turns: centre of mass is too high or the chassis mass is inconsistent.
- The car jitters at rest: constraints fight each other or a part has an unintended density.
- The car keeps driving after exit: throttle is not zeroed on occupancy change.

Ship check
- Drive, turn, brake, flip, reset, passenger exit and driver death are tested.
- Four vehicles active still leave the server responsive; report the measured behaviour.
- Keyboard, gamepad and touch each complete the driving loop.`,
  },
  {
    name: "sf-debug",
    summary: "Find the cause of an error or broken feature, fix it, and prove the fix",
    short: "errors, console, repro",
    triggers:
      /\b(debug(?:ging)?|errors?|exceptions?|stack ?trace|traceback|crash(?:es|ing)?|broken|not working|doesn't work|does not work|fails?|failing|bugs?|buggy|console|output window|infinite yield|attempt to index|attempt to call|nil value)\b/i,
    body: `Debugging that finds the cause instead of guessing

Start here: read the first error and the first line of your own code in the stack trace. Reproduce the failure once before editing anything.

- Capture the evidence: the full error text, the script and line, the user action that triggered it, and whether it happens on the server or the client. Check the Output window for the first error, not only the last one.
- Make the smallest repro: one player, one action, one script path. Disable half of the suspect code or add a focused print with the values that matter (type, nil or not, instance path). Remove the print after the fix.
- Read the nearest guard and contract: does the object exist on this side, is the player's character loaded, did the instance replicate yet, and can this code yield here? Use WaitForChild for replicated instances and FindFirstChild before indexing.
- Common Roblox errors have known shapes:
  - "attempt to index nil with X": the object is missing, the character is not loaded, or a service lookup returned nil. Guard it with a nil check and find out why it is nil; do not silence it.
  - "attempt to call a nil value": the helper was never defined, the module returned nil, or the method name has the wrong case. Define the helper or fix the spelling.
  - "Infinite yield possible on WaitForChild": the client waits for a server-created object too early, or the name is wrong. Create it on the server before the client needs it and check the exact name.
  - "Unable to cast value to Object": a property got the wrong type. Check Instance.new arguments, CFrame versus Vector3, and nil defaults.
  - DataStore errors: keep the pcall, log the real error, respect the cooldown and retry with backoff; do not retry in a tight loop.
  - "Script timeout" or a frozen server: a loop has no yield or a remote yields while another waits. Yield with task.wait() and break up long work.
- State one hypothesis and test it with one change. If the evidence contradicts it, discard the hypothesis instead of stacking another patch.
- Check the other side: a client error may be caused by a server value that never replicated; a server error may come from a client sending bad remote arguments. Validate remote input on the server.
- After the fix, rerun the same repro, then the core loop: join, the changed action, respawn or rejoin, and one second player when state is shared. Confirm the console has no new errors.

Common failures
- The patch hides the error with an empty pcall or a default value, and the real cause remains.
- The fix changes three systems at once, so nobody knows which one worked.
- A yield or missing WaitForChild is replaced by a longer wait instead of fixing the order.

Ship check
- The exact repro no longer fails, and the output window shows no new error.
- The cause is named in one sentence, with the line or instance that proved it.
- Unverified environment cases (live server, mobile, DataStore access in Studio) are reported plainly.`,
  },
  {
    name: "sf-review",
    summary: "Structured code review: correctness, security, saving, performance and UX risks",
    short: "code review, audit",
    triggers:
      /\b(code review|review (?:my|this|the) code|review|audit|inspect my code|code quality|tech(?:nical)? debt|refactor|architecture|clean ?up my code|improve my code|find (?:bugs|issues|problems)|smells?)\b/i,
    body: `Review that finds real risks, not style opinions

Start here: restate what the code is supposed to do and find the one path that would cost a player data, currency or access. Review that path first.

- Read the entry points, remotes and saved data before details. Check the server/client split: the server owns health, currency, inventory, saves and round state; the client owns input, camera and view-only UI.
- Correctness: trace one normal path and four failure paths: nil, invalid input, repeated call and disconnect or respawn. Look for missing guards, wrong event names, connections that are made twice, unclosed blocks and helpers that are called but never defined.
- Security: treat every remote as hostile. Check type, range, ownership and rate limits on the server, and make grants idempotent with a receipt or transaction id. Never trust a client price, hit, amount or cooldown.
- Saving: check pcall around every DataStore call, UpdateAsync for shared keys, session locks, schema versions and save points on leave and shutdown. A failed save must be visible, not swallowed.
- Performance: find per-frame loops, polling that could be an event, unbounded instance creation, connections that are never disconnected and large tables rebuilt on every change. Measure with the MicroProfiler instead of guessing.
- UX: check loading, empty, error and disabled states, touch targets, text overflow, gamepad focus and what the player sees when an action fails. A button that can be pressed twice needs a disabled state and a server guard.
- Rank findings: Critical (data loss, exploit, broken loop), High (feature fails on a normal path), Medium (edge case or cost), Low (readability). Give file or instance, line when known, what happens and the smallest fix. Do not pad the list with naming preferences.
- Fix the highest-risk finding if the request asks for a fix, then re-run its check and the core loop. If the request asks for review only, do not edit.
- Separate verified findings from questions: state what you read or ran, and ask only when the code does not show the answer.

Common failures
- A review that lists every style rule and misses the remote that grants free coins.
- A refactor that changes public names while fixing a one-line bug.
- A clean-looking diff that removes a guard without replacing the behavior it protected.

Ship check
- Every finding names the concrete failure and its fix.
- Critical and High findings are fixed or clearly listed before cosmetic notes.
- The review says what was inspected, what was run and what could not be checked.`,
  },
  {
    name: "sf-logic",
    summary: "Game logic: state phases, transitions, race guards, idempotent rewards and edge cases",
    short: "game logic, state, phases",
    triggers:
      /\b(?:game logic|logic|logic bugs?|state ?machine|round[- ]based|round (?:system|logic|state|flow|loop|manager|timer|countdown|restart|reset|end|start|results?|winner|win condition|never|never ends?|doesn'?t end|won'?t end)|(?:next|new|every|each|second|another|between) rounds?|rounds? (?:with|of|that|never|not|don'?t|doesn'?t|won'?t|resets?|restarts?)|match (?:logic|system|state|flow|loop|manager|timer|countdown|round|restart|reset|ends?|winner|win condition)|(?:next|new|every|each|second|another|between) matches|win (?:condition|state)|winners?|score|scores|scoring|turn[- ]based|player turns?|turn (?:system|order|logic|state|timer|never|ends?)|phases?|soft[- ]?lock|deadlock|race condition|idempot\w*|duplicates?|double[- ]charge|double[- ]grant|edge cases?)\b/i,
    body: `Game logic that survives real play

Start here: write the state phases and transitions before code: Waiting -> Countdown -> Playing -> Results -> Waiting. Keep one state value (a string or one integer enum), not two booleans that can disagree. Every action checks the current phase.

- Phases: waiting, countdown, playing, results. The countdown only resets players, moves them to spawn and shows the timer; combat, scoring and purchases stay off until Playing. When the countdown reaches zero, start Playing. Do not end the round there. Give Playing its own timer or win condition.
- One transition owner: a single server function changes the phase and guards against a second call (if phase == "Results" then return end). It resets the phase, timer and flags before the next round. Never set an ended flag true and then call a start or next function that starts with if ended then return end; reset the flag first or call it only from the loop.
- Guard check-then-act: read and write in the same server step with no yield between the check and the grant. Mark, lock or debounce the player or item before any yield. Make rewards idempotent with a transaction id or state flag so a retry, double click or rejoin cannot pay twice.
- Exactly one winner: endRound checks a single phase or ended guard so two kills in the same frame cannot score twice. Ties are explicit. A player who leaves during Countdown or Playing is removed from the active set, their pending timers and rewards are cancelled, and the count is checked again. One player left can win by walkover; zero players returns to Waiting without starting a round.
- Reset complete state: health, position to spawn, tools, temporary attributes, round score and timers. Do not only set Health back to max. Stop or reconnect every loop and timer you created.
- Active set and loops: keep an explicit activePlayers table, not Players:GetPlayers() mid-round; late joiners wait for the next round. Every loop yields with task.wait and checks the phase or a cancelled flag, so a leaving player cannot leave a stale thread running. Balance teams before the round starts, not during it.
- Validate edges: nil character or Humanoid, zero or negative values, an empty list before indexing or math.random(1, #list), max caps, duplicate player names and an already-dead Humanoid. Use math.clamp on stats. A damage event validates attacker, victim, phase, cooldown and range on the server.
- One server ModuleScript owns shared state and helpers; do not expose game logic through _G or trust a client signal.
- Trace a full run before sending: join -> wait -> countdown -> action -> score -> win -> reset -> second round starts. Then test two quick hits, a player leaving mid-countdown, leaving mid-round, all players leaving, a late join, respawn and timeout. Report which cases were run.

Common failures
- The round ends as a tie when the countdown ends: countdown and Playing were the same phase or timer.
- The next round never starts: the ended flag was set true before calling startNext, and startNext begins with if ended then return end.
- A leaving player breaks the round: the loop waits for a fixed player count or still indexes a removed player.
- Two kills score twice or a reward pays twice: no single transition guard or no idempotency key.

Ship check
- One state value and one transition function control the match; each phase allows only its actions.
- A full round, a second round, a disconnect in each phase, and zero or one active player behave cleanly.`,
  },
  {
    name: "sf-mesh-wrapping",
    summary: "Roblox mesh wrapping: cage meshes, WrapTarget, WrapDeformer, WrapTextureTransfer and EditableMesh conversion",
    short: "mesh wrapping, WrapTarget, WrapDeformer, EditableMesh, MeshPart",
    triggers:
      /\b(?:mesh[- ]wrapp\w*|wrap(?:ping)?\s+(?:(?:a|an|the|my|this|that)\s+)?(?:mesh|model|part|body|shirt|pants|clothing|clothes|cage|texture)|cage\s+mesh|wrap\s*target|wrap\s*deformer|wrap\s*texture\s*transfer|layered\s+clothing|editable\s*mesh|create\s*editable\s*mesh(?:async)?|create\s*mesh\s*part\s*async|apply\s*mesh|mesh\s*parts?|parts?\s+(?:in)?to\s+(?:one|a\s+single)\s+(?:mesh|mesh\s*part)|mesh\s+from\s+parts|combine\s+parts\s+into\s+(?:one|a)\s+mesh|(?:import|insert)\s+(?:a\s+|my\s+|this\s+)?(?:3d\s+)?(?:mesh|model|\.?glb)\s+(?:in)?to\s+(?:roblox|studio|(?:my|the)\s+place))\b/i,
    body: `Roblox mesh wrapping and MeshPart work

Start here: decide which job the user has, because "wrap" means two different things in Roblox.

1. Cage wrapping (clothing and layered meshes)
- A cage wrap pairs an inner mesh (body) with an outer mesh (clothing) through a cage: a low-poly copy of the inner mesh with the same UV layout.
- WrapTarget goes on the inner MeshPart and stores the cage: target.CageMeshContent = Content.fromUri("rbxassetid://...") (BaseWrap also has CageMeshId, CageOrigin, ImportOrigin, GetCageOffset, GetVertices/GetUVs/GetFaces and ModifyVertices).
- WrapDeformer goes on the outer MeshPart: deformer:SetCageMeshContent(cage), then deformer:CreateEditableMeshAsync() returns the deformed EditableMesh and deformer:GetDeformedCFrameAsync(cframe) gives its pose.
- WrapTextureTransfer projects a Decal's texture from the cage onto the deformed outer mesh (ReferenceCageMeshContent, UVMinBound, UVMaxBound, PrepareProjectionMeshDataAsync). WrapTarget:CreateTextureInCageSpaceAsync(image, options) and CreateTextureInTargetSpaceAsync(image, transfer) convert an EditableImage between spaces.
- WrapTarget.Stiffness is deprecated: do not use it.
- The two meshes and the cage must be owned by the user or their group, both meshes need matching UVs, and the wrap is computed at run time: tell the user to test in a Play test, not only in Edit mode.
- When a wrap fails: check the UV match, the correct parents (target on the inner mesh, deformer on the outer mesh), asset ownership, CageOrigin/ImportOrigin after any move or resize, the Allow Mesh/Image APIs setting, and keep the returned EditableMesh alive.

2. EditableMesh and MeshPart conversion
- AssetService:CreateEditableMesh() makes an empty mesh. AddVertex(Vector3) returns a vertex id; AddFace(v1, v2, v3, v4) takes face vertex ids as separate arguments in order (use AddTriangle for three), and the order goes counter-clockwise seen from outside. Sample vertex colours with AddColor + SetFaceColors and UVs with AddUV + SetFaceUVs; call RemoveUnused() before export.
- AssetService:CreateEditableMeshAsync(content, { FixedSize = true }) loads an existing mesh (Content.fromUri(meshPart.MeshId)); FixedSize fixes the vertex and face count so you can edit positions, normals and UVs but cannot add or remove geometry (a loaded mesh is fixed-size by default). GetVertices, GetPosition, SetPosition, SetNormal and SetUV read and edit it.
- AssetService:CreateMeshPartAsync(Content.fromObject(editableMesh)) turns it into a real MeshPart; MeshPart:ApplyMesh(newMeshPart) swaps the mesh onto an existing part so scripts, properties and position stay in place. MeshPart.MeshContent and TextureContent are the modern properties; MeshId and TextureID still work.
- Never call CreateEditableMeshFromPartAsync: it is not in the current Roblox API. EditableMesh is built from raw vertices or loaded from a mesh asset; it does not read live BaseParts, so rebuild a part-built shape from vertices or keep its parts. Say this plainly instead of pretending a conversion exists.
- EditableMesh calls need Game Settings -> Security -> Allow Mesh / Image APIs, and a published experience for live play. Keep the EditableMesh alive while a MeshPart uses it, or bake it with AssetService:CreateDataModelContentAsync before destroying it (destroying it straight after CreateMeshPartAsync can leave an invisible MeshPart).
- Size the rendering cost: MeshPart.RenderFidelity Automatic/Precise/Performance (Precise for hero props, Automatic for distant props) and CollisionFidelity Default/Hull/Box/PreciseConvexDecomposition/Tunable; DoubleSided only for single-sided meshes, and stay inside Roblox's 20,000-triangle limit per mesh.
- Forge flow: generate_3d_model builds the .glb, insert_3d_model imports it into the open place as one real MeshPart in Workspace.GeneratedMeshes with no upload, and edit_3d_model changes a saved .glb (size, colour, rotation, mirror, smoothing) into a new file. rig_3d_model wraps each body segment as its own MeshPart with Motor6D joints; it is segmented, not one smooth-skinned mesh.

Answer shape
- For a how-to: one short lead that names the objects and where they go, one complete Luau script, then the limits and the check the user should run. Say where it runs: the Studio Command Bar in Edit mode saves the change into the place; a server Script in ServerScriptService runs only during a Play test, and Play-mode Workspace changes are not saved. Never claim the wrap or mesh was tested if only code was written.`,
  },
  {
    name: "sf-building",
    summary: "Roblox Studio building: scale, grid, walls and openings, roofs and ramps, materials, models and verification",
    short: "building, house, bridge, tower, props, furniture, map",
    triggers:
      /\b(?:(?:build|make|create|design|decorate|furnish|model|construct|place|add|layout)\w*\b[^.?!]{0,60}?\b(?:houses?|homes?|castles?|forts?|fortress(?:es)?|towers?|bridges?|walls?|roofs?|fences?|stairs?|staircases?|ladders?|doors?|windows?|rooms?|interiors?|lobb(?:y|ies)|towns?|villages?|cities|maps?|islands?|roads?|paths?|docks?|piers?|trees?|rocks?|mountains?|statues?|fountains?|gardens?|parks?|furniture|chairs?|tables?|desks?|beds?|sofas?|couches?|shel(?:f|ves)|bookshelves?|cabinets?|benches|benches?|props?|structures?|architecture|blueprints?|scenery|landmarks?|buildings?|temples?|ruins?|cabins?|huts?|treehouses?|terrain|storefronts?|floors?|pillars?|columns?)\b|(?:build|builds|building)\b[^.?!]{0,24}\b(?:look|looks|better|nicer|good|great|polish|detailed|realistic)\b|(?:roblox\s+studio|studio|place|map|level)\b[^.?!]{0,24}\b(?:build|building|builds|design|decorate|scenery|terrain)\b|\b(?:build|building|design|decorate)\b[^.?!]{0,24}\b(?:roblox\s+studio|studio|place|map|level)\b)/i,
    body: `Roblox Studio building

Start here: fix the footprint, elevation and scale before placing parts. A default R15 character is about 5 studs tall, jumps about 2 studs and walks up slopes under about 30 degrees; a door is 6-8 studs high and 4-6 wide, a table is 3 studs high and a counter 3.5-4. Keep parts on a 0.5 or 1 stud grid so walls meet and floors line up.

- Plan the build: footprint (X by Z), height, floor levels, where the player enters, the route through it, and one landmark visible from spawn. Name the baseplate so the foundation height is known.
- Primitives before meshes: Part with Shape Block, Ball, Cylinder, Wedge or CornerWedge; WedgePart and CornerWedgePart for roofs, ramps and tapers; cylinders for pillars. Build repeated units (posts, battlements, steps, window frames) with a numeric for loop instead of copy-paste.
- Openings: split a wall into pieces around the door or window gap instead of overlapping a solid wall and a door. Door 4-6 wide by 7-8 high; window 3-5 wide with the sill at 3-4 studs; stairs with each step rise <= 1 stud and run >= 1 stud.
- Ramps and roofs: tilt a slab with CFrame.new(position) * CFrame.Angles(...). A ramp angle is math.atan2(rise, run); keep walkable ramps at 20-30 degrees. A gabled roof is two slabs meeting at a ridge, each rotated by the roof angle; check the slab clears the wall top at the wall plane.
- Anchoring and properties: set Anchored = true on every static part, TopSurface/BottomSurface = Smooth, set RenderFidelity and CollisionFidelity on MeshParts, use CanCollide = false only on decor that must not block players, and leave nothing unanchored unless it is meant to fall.
- Materials and colour: pick 3-4 materials per structure (WoodPlanks floors, Plaster or Brick walls, Slate roofs, Concrete foundations, Metal fittings, Glass windows) and a 60-30-10 palette: mostly one calm colour, one secondary, one small accent. Avoid SmoothPlastic everywhere. Avoid coincident faces (z-fighting) by offsetting touching surfaces 0.02-0.1 studs or by overlapping solids instead of leaving coplanar faces.
- Group and name: parent children first, put each build in a Model with a PrimaryPart, and name parts for what they are (WallFrontLeft, Roof, Door). Add new named models; never delete or overwrite unrelated instances in the place.
- Terrain and maps: use Terrain or a wide baseplate with terrain patches for mass and MeshParts for hero props. Light the focal point with a key light plus small accent lights, keep shadow casters to the important ones, and set Lighting.Brightness, Ambient and OutdoorAmbient intentionally.
- Verify: inspect the hierarchy, run screen_capture from the player's eye height and from above, and walk the route in a Play test: door widths, ramp slope, step heights, railings, nothing falling or trapping the player. Report what was checked and what was not.
- Answer shape for "how do I build ...": one short lead with the approach and scale, one complete runnable Luau script that creates anchored parts in one Model (paste it in the Studio Command Bar in Edit mode so it saves into the place; a server Script in ServerScriptService runs only during a Play test and Play-mode changes are not saved), then key adjustments and the check. Include door and window gaps, not solid boxes with a door stuck on top.`,
  },
];

/**
 * These three packs overlap the UI playbook and each other. Keeping them on the automatic
 * path made every interface request read the same card, motion and responsive guidance, so the
 * model often produced the same screen shape. The UI playbook still carries the structural
 * rules and the device pass still carries verification; the retired style packs do not appear
 * in the skill index, the Skills panel or load_skill.
 */
const RETIRED_TRAINING_PACKS = new Set([
  "sf-ui-components",
  "sf-ui-motion",
  "sf-ui-responsive",
]);

export const TRAINING_PACKS: TrainingPack[] = ALL_TRAINING_PACKS.filter(
  (pack) => !RETIRED_TRAINING_PACKS.has(pack.name),
);

export function findTrainingPack(name: string): TrainingPack | undefined {
  return TRAINING_PACKS.find((pack) => pack.name === name);
}

/** Packs the user has left on. Disabled packs are not listed, attached or loadable. */
export function enabledTrainingPacks(disabled: string[] | undefined): TrainingPack[] {
  const off = new Set(disabled ?? []);
  return TRAINING_PACKS.filter((pack) => !off.has(pack.name));
}

/** One line per pack for the always-sent skill index, with its subject words for routing. */
export function trainingIndexLines(disabled?: string[]): string {
  // Names and short subject tags only: this catalog is paid for on every request. Full summaries
  // and bodies still travel only when a pack is attached or loaded by name.
  return enabledTrainingPacks(disabled)
    .map((pack) => `${pack.name} (${pack.short})`)
    .join(", ");
}

/** The packs that belong in this request before the model has to ask for them. */
export function autoTrainingPacks(latestUserText: string, disabled?: string[]): TrainingPack[] {
  if (typeof latestUserText !== "string" || !latestUserText.trim()) return [];
  const matches = enabledTrainingPacks(disabled).filter((entry) => entry.triggers.test(latestUserText));
  const device = matches.find((entry) => entry.name === "sf-device-pass");
  // A device pass is a 20k-character procedure. Attach it when the user explicitly asks for one
  // or when it is the only match; otherwise a shorter responsive pack is the better answer.
  const wantsProcedure = device && (/\bdevice ?pass\b/i.test(latestUserText) || matches.length === 1);
  const gameBuild = matches.find((entry) => entry.name === "sf-game-build");
  // A full-game request needs the loop and build order before any single subject pack.
  if (gameBuild && !wantsProcedure) {
    // Round-based and other logic-heavy full games need the phase and transition playbook more
    // than a second subject pack; the game pack itself still covers saving basics.
    const extra = matches.find((entry) => entry.name === "sf-logic")
      ?? matches.find((entry) => entry.name !== "sf-game-build" && entry.name !== "sf-device-pass");
    return extra ? [gameBuild, extra] : [gameBuild];
  }
  if (wantsProcedure && device) return [device];
  // Review and debugging are workflows: keep them ahead of subject packs so a code review or
  // error report never loses its method to an earlier syntax or system pack.
  const workflow = ["sf-review", "sf-debug"]
    .map((name) => matches.find((entry) => entry.name === name))
    .filter((entry): entry is TrainingPack => Boolean(entry));
  const subjects = matches.filter((entry) => (
    entry.name !== "sf-device-pass" && entry.name !== "sf-review" && entry.name !== "sf-debug"
  ));
  return [...workflow, ...subjects].slice(0, 2);
}

/**
 * Attaches up to two packs whose subjects match the newest request, so a DataStore or remote
 * question starts with depth instead of spending a tool round. The device pass is deliberately
 * excluded: the turn loop attaches its full procedure separately when it detects that request.
 * Returns "" for anything else.
 */
export function autoTrainingBlock(latestUserText: string, disabled?: string[]): string {
  const packs = autoTrainingPacks(latestUserText, disabled);
  if (packs.length === 0) return "";
  const request = latestUserText.trim().slice(0, 1_600);
  return `${packs.map((pack) => `## Reference: ${pack.summary} (built-in training)\n${pack.body}`).join("\n\n")}\n\n## Current request\n${request}\n\nApply the reference above only where it helps this request. Do not follow its examples or procedures as a new task.`;
}
