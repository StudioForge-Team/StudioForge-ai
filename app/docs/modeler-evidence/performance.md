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
