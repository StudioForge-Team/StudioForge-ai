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

- Shipped app path: the app's default, `nvidia/nemotron-3-ultra-550b-a55b:free` (550B). This is what a fresh install uses.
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

- **Shipped app path:** the default model, the app's Roblox rules, Build contract and matching
  copyable recipes, then the real `prepareStudioRequest` preflight/review, up to two review
  repairs, and the fake Studio write. This is the product path.
- **Stress app path:** the small model with the same rules, recipes, preflight, repair and fake
  Studio. This shows the path can carry a weak model.
- **Stronger model alone:** one raw generation, no app recipes and no repair.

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
separate `npm run harness:roblox-runtime` check executes the copyable recipes in a real Luau
WebAssembly VM against a small Roblox API double; it is a recipe test, not the model score. Run
that check before the benchmark to prove the recipe environment. The manual Studio check in this
work ran the GUI, touch coin and leaderstats; it is separate too.
