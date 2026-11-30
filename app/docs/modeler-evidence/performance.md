# Local modeler speed

Measured on the Windows development machine with the locked dependency tree.

## Shape inference

A CPU profile of one complete shape build showed:

- `conv3d`: **75.8%** of samples
- `up3d`: **12.8%**
- all remaining work together: **11.4%**

Both kernels were doing per-tap bounds checks across every voxel. The convolution now splits
the one-cell boundary bands from the contiguous interior, unrolls the 27 interior taps in their
original order, and accumulates in the same order as before. `up3d` derives its valid tap ranges
once per source cell and initializes channels with `fill`; its arithmetic order is unchanged.

The focused legacy shape fixture (`test/frameInvariance.test.cjs`, exact GLB hash) measured
**21.32 s before** and **13.14 s after** in clean runs, a **38% reduction**. A repeat while the
machine was under load took 17.04 s, still below the old path. The exact output hash test passes:
the kernel changes do not alter the generated GLB.

## Draft and revision

The app builds a draft and an independent detailed revision, then compares their scores. These
passes now run concurrently in separate Electron utility processes when at least four cores are
available. The revision uses the same raw reference inputs and the same scoring/winner rule as
before. On the real Electron utility-process path:

| Mode | Two-candidate time |
|---|---:|
| sequential | **47.65 s** |
| parallel | **29.78 s** |

That is a **37.5% reduction** for the pair. Both candidates had byte-identical hashes in the
sequential and parallel runs:

- balanced: `c9e5ebd5cd9f973cb2f6b8b6b14aa02de1f337d5bad1ab9bab08db04a9366c10`
- detailed: `a5c1fc0cf92fcb8ae507dae5d7bd8a9ba93bd1d9af62ccd797dde797b43d4054`

The CPU-heavy shape work and the existing worker-offload contract are unchanged; the second
process is only used for the independent revision candidate.

## Validation

- `npm run build:electron`: passed.
- Focused exact-output hash test: passed after the kernel changes.
- Full suite: **132 passed, 0 failed** in 450,232 ms (the extra tests cover the material-intent
  and research-order regressions; the earlier suite was 127 tests in 668,695 ms).
- Typecheck: passed.
- Package build: **PACKAGE_EXIT:0**, including the NSIS installer and unpacked app. The unpacked
  launcher was opened with a temporary profile and its renderer page loaded; release hashes are in
  the root `SHA256SUMS.txt`.

## Material intent

The same `metal door` regression covers three paths:

- the authored door recipe, which now builds a riveted metal shell instead of a recoloured wooden
  panel;
- the occupancy field used by the trained model, where every occupied cell carries the metal
  surface code;
- the separate sculpt planner used by the rig tool, whose metal door skins and reinforcement
  parts are all metal.

The head-clause rule is generic: `a metal chair` covers every chair part, while a trailing
`with a wooden frame` still overrides only the frame. A bare noun keeps its existing default
material.

## Plan field and atlas packing

Two more stages were spending most of a build on work that could not change the result.

**Plan occupancy field.** Every cell evaluated every part's signed distance, so a 128³ plan with
56 parts made 117 million SDF calls. A part can only influence cells inside its bounds grown by
the distance the field can still read (inflation + contour width + blend radius + one cell), so
the loop now skips parts whose envelope does not contain the cell. The values, colours and
materials are unchanged: SHA-256 of the three field arrays matched the old build exactly on all
three prompts tested (`f394cd47a4807d21`, `02f732b170761880`, `5c34f4d3c16c94e1`).

| Plan field | Before | After |
|---|---:|---:|
| `a metal door`, 128³, 56 parts | 20,631 ms | **764 ms** |
| `a wooden door`, 128³ | 10,075 ms | **383 ms** |
| `a wooden chair`, 128³ | 7,102 ms | **276 ms** |
| `a metal door`, 144³ (Detailed) | — | **940 ms** |

**Atlas packing.** xatlas packs into a normalised 0–1 UV square, so its resolution sets chart
rasterisation, not the texels in the finished map. Packing at the output size cost 12.6 s for a
1024 bake; packing at 512 cost 6.0 s, packed tighter (89.1% vs 81.7% utilisation) and changed the
rendered image by 0.47/255 RMS (max channel difference 19, on texel edges). A 2048 packing for the
2K tier measured 9.9 s against 1.1 s at 1024 packing on the same mesh. The gutter is scaled with
the packing grid, so its fraction of UV space is unchanged.

**End-to-end, `a metal door`, Balanced, trained field → 19k budget → unwrap → bake:**
**49.1 s before, 22.9 s after** (2.1×). Stages after the change: field 10.2 s, budget 0.07 s,
unwrap 6.5 s, bake 6.0 s.

Validation: `npm run build:electron` passed; full suite **132 passed, 0 failed** in
**229,009 ms**; installer rebuilt from the same source with regenerated hashes.
