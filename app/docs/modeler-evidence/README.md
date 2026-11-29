# Packaged modeler evidence

This directory is the launch and render evidence for the Windows unpacked build at
`app/release/win-unpacked/StudioForge AI.exe`. The build was launched on this Windows machine;
its page target was confirmed through Electron's remote-debugging endpoint, then driven with real
page input events (pointer presses, key input and text insertion) rather than changing state from
a script. Roblox Studio was not connected, so this evidence covers local model generation only.

## Launch

![Launch](00-app-launch.png)

Command:

```text
app/release/win-unpacked/StudioForge AI.exe \
  --remote-debugging-port=9222 \
  --user-data-dir=<temporary profile>
```

The CDP target reported `StudioForge AI` and loaded
`release/win-unpacked/resources/app.asar/dist-renderer/index.html`. The launch log is
[`launch.txt`](launch.txt). The modeler screen was opened from the left rail and the balanced
topology preset was selected before the builds.

## Rendered results

### House

![House with pitched gable, chimney, stone walls and glass windows](02-house.png)

Prompt: `a small house`. The packaged build completed and rendered this model with a
three-dimensional pitched gable roof (not a flat slab), a chimney above the ridge, stone wall
surfaces, two blue glass windows with stone casing, a wood door, and a front step. The window
geometry is on the front face; the previous build had the glazing buried inside the wall and
therefore rendered as blank stone.

### Door

![Wooden door with panel, frame, hinges and knob](03-door.png)

Prompt: `a wooden door`. The packaged result reports 19,000 triangles. The result is one
continuous surface with a single wood slab, side posts, top rail/lintel, bottom sill, raised
panel stiles and rails, iron hinges and a knob. It is visibly a door rather than the old generic
panel/fallback shape.

### Pine/conifer tree

![Pine tree with three tiered crowns](04-conifer.png)

Prompt: `a pine tree`. The packaged result reports 19,000 triangles. The render has three
distinct conical crown tiers over a wooden trunk, so the pine branch is not a broadleaf blob.

The generator screen before building is in [01-generator.png](01-generator.png).

Measured inference and draft/revision speedups are documented in
[performance.md](performance.md).

## Validation

- `npm test`: 127 tests passed, 0 failed (`duration_ms` 574022).
- `npm run typecheck`: passed.
- `npm run package`: completed successfully, including the Windows NSIS installer and
  `release/win-unpacked`.
- Packaged `app.asar` contains the `CasingLTop` and `WindowL` authored house geometry; the
  visible result above confirms it at runtime.
- The packaged trainer runtime still imports `numpy` and `torch` after trimming:
  `trainer-ok 2.15.0+cpu`.
- The installer was not installed over the development machine; the current unpacked launcher was
  opened with a temporary profile and its renderer page loaded successfully. The receipt screenshots
  were captured from the unpacked build before the latency-only rebuild.

## Test-assertion audit

The two door assertions changed in the previous turn now have an explicit behavioural basis,
not a weakened check:

- A door now routes through the authored `furniture` recipe, so the generated metadata family is
  `furniture`. The test suite separately requires that recipe to contain `DoorPanel` and `PostL`;
  it also verifies exactly one `DoorPanel`, no window/glass part, and no double-door parts.
- The house construction check now requires `BackWall` exactly. It no longer accepts the old
  generic `Walls` name, so the routing regression cannot pass unnoticed.
- The house test now checks that both windows stand proud of the front wall and that all window
  casing carries the stone finish, matching the runtime screenshot.

No assertion was loosened to accommodate a failure.

## Package trim

Concrete sizes before and after this build are in [`sizes.txt`](sizes.txt): the installer changed
from 1,169,078,788 to 1,168,898,784 bytes, and the unpacked tree from 1,962,790,250 to
1,961,884,712 bytes. The asar no longer contains TypeScript source files. The remaining large
payloads (SDXS reference models, PyTorch runtime, trained shape weights and ONNX Runtime DLLs)
are required by local generation or training and were deliberately retained. No duplicate native
copy was found in `app.asar`; the ONNX Runtime DLLs live in `app.asar.unpacked` only.

## Artifact

- Installer: `app/release/StudioForge.Installer.exe`
- Size: 1,168,898,784 bytes
- SHA-256: `50499ceb5b09bf3ea7abd1f7c334305e07f3baa4845b7a454d34c5d2c889ec80`
- `latest.yml` sha512 and size match this installer
- The current installer was rebuilt after the latency-only kernel and parallel-candidate changes.
  The receipt screenshots above were captured before that rebuild; the exact legacy GLB hash test
  and matching sequential/parallel candidate hashes verify that geometry output did not change.
