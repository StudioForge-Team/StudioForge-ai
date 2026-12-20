# Real Roblox benchmark

This benchmark compares three paths on the same five requests: the shipped app default, a
small-model stress path, and a stronger model alone. It uses real model calls, not a fake model.

## Run

```bash
npm run benchmark:roblox
```

The command builds the app, connects the fake Studio, calls the three paths, writes
`benchmark-results/roblox-benchmark.json` and `benchmark-results/roblox-benchmark.md`, and prints
the per-prompt and aggregate scores. It exits nonzero if the shipped app path loses any prompt;
the stress result is shown separately and does not change that exit rule.

## Models

- Shipped app path: Forge V1.0, the app's default, which runs on our free remote AI route: `nvidia/nemotron-3.5-super-vl:free` through Kilo's keyless gateway. This is what a fresh install uses.
- Stress app path: `nvidia/nemotron-3.5-lightning:free` (small, fast) with the same app rules and repair.
- Stronger model alone: `nvidia/nemotron-3-ultra-550b-a55b:free` (550B), one raw generation. Set another model to compare a paid frontier model.

All use the app's keyless Kilo gateway. No API key is needed for this route. To use another
route, set `STUDIOFORGE_BENCH_BASE_URL`, `STUDIOFORGE_BENCH_API_KEY`,
`STUDIOFORGE_BENCH_APP_MODEL`, `STUDIOFORGE_BENCH_WEAK_MODEL` and
`STUDIOFORGE_BENCH_STRONG_MODEL`. The shipped path uses the app default's own starting thinking
level; set `STUDIOFORGE_BENCH_REASONING` to override it for a run.

To compare against a specific frontier model, set the strong model and a key that can reach it.
For example, the gateway lists `anthropic/claude-opus-5.5`, but it is a paid route:

```bash
STUDIOFORGE_BENCH_API_KEY=... STUDIOFORGE_BENCH_STRONG_MODEL=anthropic/claude-opus-5.5 npm run benchmark:roblox
```

The default report does not claim an Opus result unless that call actually ran.

If the route is unavailable, the command stops with an error. It never replaces a failed real
call with a fake result.

## What each side gets

- **Shipped app path:** the default model, the app's Roblox rules, Build contract and
  auto-attached training packs, then the real `prepareStudioRequest` preflight/review, up to two
  review repairs, and the fake Studio write. The app supplies no copyable game recipes and does
  not add missing helper functions. This is the product path.
- **Stress app path:** the small model with the same rules, training, preflight, repair and fake
  Studio. This shows the path can carry a weak model.
- **Stronger model alone:** one raw generation, no app rules, training or repair.

Every side is judged by the same Luau preflight, Roblox review, the bundled Luau parser,
capability checks and fake Studio. This parser is the same implementation the app uses; it is not
an independent compiler. It accepts valid Luau type annotations, so a stronger model is not
punished for using `player: Player` or `local x: number`. The app is allowed to use its own repair
because that is part of the product. The report states this difference.

## Score

Each prompt is out of 100:

- 35 points: both required scripts were accepted by Studio.
- 30 points: capability checks passed.
- 15 points: no review errors.
- 10 points: no review warnings.
- 10 points: both scripts parse as Luau, including type annotations.

The five requests cover GUI, combat/remote, DataStore/persistence, leaderstats/economy and
touch/mobile input. The fixed prompts and checks are in `benchmark/roblox-prompts.json`.
The checks accept equivalent valid designs: RemoteEvent/FireServer or
RemoteFunction/InvokeServer, and `+=`/`-=` as well as an explicit `+ 10`/`- price`.

## Limits

The fake Studio checks parsing, preflight, context and write acceptance. It does not run a real
Roblox place. The capability checks are code-shape checks, not a proof of runtime behavior. A
separate `npm run harness:roblox-runtime` check executes the test-only sample games in a real Luau
WebAssembly VM against a small Roblox API double; it tests the runtime harness, not the model
score. The manual Studio check in this work ran the GUI, touch coin and leaderstats; it is
separate too.

## Full-game benchmark

The fixed five prompts each ask for one system. A second prompt set asks for four complete
game loops: a checkpoint obby with saved stages and a finish reward, a round-based team arena
with a HUD, a simulator with collectible ore, a sell pad and rebirth, and a tycoon with saved
income and an upgrade button. Each prompt requires a server Script and a client LocalScript and
checks the capabilities that make the loop playable.

The app supplies no recipe code for these requests. Each model must design the world objects,
the server Script and the client LocalScript from the app's training and Roblox rules. The
full-game benchmark asks the model to return only the requested Script and LocalScript entries;
a map setup block is not a Script and does not belong in the JSON. The test-only sample games in
`test/fixtures/robloxSampleGames.cjs` are not sent to the model or packaged in the app. They
prove that the prompt checks, review and runtime harness accept complete games, and the runtime
harness runs all four full-game samples plus the single-system samples in real Luau.

```bash
STUDIOFORGE_BENCH_PROMPTS=benchmark/roblox-fullgame-prompts.json npm run benchmark:roblox
```

The default endpoint is the free remote AI route behind Forge V1.0: Nemotron 3.5 Super VL
through Kilo's keyless gateway. No local engine is needed. Set `STUDIOFORGE_BENCH_BASE_URL` to
another route if needed. The report keeps every failed call and every repair, like the fixed
benchmark.
