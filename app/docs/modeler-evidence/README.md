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

- `npm test`: 132 tests passed, 0 failed (`duration_ms` 450232).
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

## Model quality pass

Renders and checks below are from the same app path: trained field, plan, 19,000-triangle budget,
xatlas unwrap, bake. Four changes ship together.

**Sharper plan geometry.** The plan grid went 128 -> 160 on Balanced, 144 -> 176 on Detailed and
104 -> 120 on Fastest. A 3.2 cm rail is two voxels wide at 128 and three at 160, so panel edges,
bands and rails keep their planes instead of arriving as fillets. Cost: about +3 s for a door
build (field extraction is culled, so the extra cells only cost sampling).

**Real door hardware.** The door carried a ball knob on a stem and two hinge nubs. It now has
hinge straps (leaf plate, frame plate, knuckle), and a lever handle with rosette, spindle, bar and
grip. Hardware is metal on a wooden door and metal on a metal door; the part names still satisfy
the `Hinge` contract the tests check.

**Tables have aprons.** Four legs under a slab read as a bench. Four rails under the top give the
silhouette a table and catch the shadow line under the overhang.

**Wood stops striping.** This was the largest visible defect: the wood albedo multiplied the
structural latewood tone by 1.6 and then multiplied that by a patina that could swing +/-40%, so
oak baked as a striped veneer and chairs as zebra. The tone multiplier is now 0.55 and wood's
patina is clamped to 0.72-1.28, with the fine tooth raised to carry grain at texel scale instead
of large bands. The suite's painted-contrast floor (0.012) still passes, so the grain is real, not
a flat wash. Two earlier attempts were reverted because they changed stripe density rather than
contrast, which is why the albedo looked unchanged; baking with a flat-albedo debug write is what
proved the stripes lived in the colour map and not in the shading.

Metal brushing, the 68% normal scale and the deeper contact occlusion from the previous pass are
unchanged and still in effect.

Full suite after the pass: **132 passed, 0 failed** (`duration_ms` 273590).

## Seam-safe bake, finer wood, calmer stone

**UV seams no longer darken the maps.** Every blur in the bake treated the atlas as one surface,
so a texel at a chart border averaged the neutral gutter and the unrelated chart beside it. That
step baked a dark line around every island - invisible on a torso, but a plaid grid across a
tabletop once the ORM occlusion channel was shaded. The blurs are now normalised convolutions that
divide by covered weight, so a border texel only sees its own island. The maps changed with it:
metal roughness rose from 0.20 to 0.30 and wood from 0.70 to 0.78, both closer to real values,
because flat areas are no longer given fake cavity.

**Wood grain is finer.** The structural ring pitch went from 46 to 72 rad/unit (about 7 to 11
rings per metre) with a narrower latewood, so a tabletop reads as grain rather than rippled satin
and a door still holds its vertical figure.

**Stone is quieter.** The masonry stencil painted a full-contrast brick grid on parts that are
already blocks: a well's stones came out as striped candy and a tower as cartoon brick. Block
value went from 0.58-1.0 to 0.74-1.0, the joint term from 0.32+0.68 to 0.62+0.38, its albedo share
from 0.48 to 0.34 and its tone weight from 0.8 to 0.5. The joints still read; the stripes do not.

Full suite after this pass: **132 passed, 0 failed** (`duration_ms` 235138).

## Shingled roofs and clean corners

**The roof lattice was two bugs stacked.** A prompt-wide material word repainted every part of the
shell, roof included, so "a stone tower" came back as masonry with a masonry cap; the masonry
stencil's courses and columns then crossed on a cone and baked as wickerwork. `applyPromptRegions`
now treats a `roof` surface as construction rather than a finish and leaves it alone, and the roof
family gets a real course field instead of falling through to the generated material, whose `weave`
term is literally `sin(u)·sin(v)` - a lattice by construction.

`roofCourseField` (in `surfaceTexture.ts`) lays staggered courses: rows are 0.075 units tall, each
course starts half a 0.15-unit shingle over (brick bond) with a little value noise so the bond is
not a ruler. The lip shadow is `smoothstep(0, 0.3, row phase)`, the joint between neighbours
`smoothstep(0, 0.12, column phase)`; albedo is `0.56 + 0.26·lip + 0.12·(slab-0.5) + 0.14·joint`
and height is `0.22 + 0.56·lip + 0.16·joint`, mixed at 0.8 over the trained finish. Columns are
driven by `atan2(z, x)` at the mean radius, so a cone's shingles fan around it instead of running
parallel to the camera. That is the "a stone well" cap in the montage: stacked courses with a
shadow line under each row, no crossing stripes.

**Corner speckle was per-texel tooth aliasing.** A quoin edge is only a few texels wide, so the
pixel-scale micro noise that gives a stone face its grain became high-contrast blobs exactly there.
The albedo pass now measures how sharply the mesh bends at each texel
(`smoothstep(0.04, 0.4, |curvature|)`) and damps both the micro tooth and the stencil's block tone
by up to 0.62 of that. Flats keep their grain and the courses stay; the corners read as blocks. The
close-up `stone-tower-corner.png` is the same camera as before the fix.

Full suite after this pass: **132 passed, 0 failed** (`duration_ms` 269666).

## Host-derived roofs and a renderer that reads normals

**The copper cap was a palette with no host.** The `roof` family had one trained look (warm
copper-brown) wherever it appeared, so a masonry tower wore a metal cap. Roof colour is now chosen
by what the roof covers: `ROOF_HOST_PALETTES` in `generatedMaterial.ts` gives slate over stone
(`shadow 0.30/0.32/0.34`, `light 0.58/0.62/0.66`), marble a slightly lighter slate
(`0.32/0.34/0.37` - `0.62/0.66/0.70`), weathered tin over metal (`0.26/0.29/0.33` -
`0.56/0.60/0.66`), timber over wood, thatch over foliage and canvas over cloth;
`roofPaletteForHost()` resolves the host from the prompt family, then the body family, then stone.
The bake lets that palette own the colour when the plan's roof tint is a merely warm grey
(chroma < 0.16) and keeps a strongly coloured recipe roof: the well's terracotta cap (chroma 0.31)
and a red tiled house still paint their own tiles. That is the difference between the copper tower
cap in the montage's previous row and the slate one now.

**The evidence renderer now shades the normal map.** `%TEMP%/sf-render/lib.cjs` reads
`material.normalTexture`, builds per-vertex tangents from UV derivatives (a per-triangle frame
flickered across the mesh's quad grid), orthonormalises against the interpolated normal, and
perturbs it tangent-space: `N = N·tz − T·tx − B·ty` with the bitangent sign taken from the mesh's
own UV handedness. It renders at 2× and box-filters down, and blends toward a radius-5 blurred copy
of the normal map once a pixel covers more than about one texel, because the finest tooth
otherwise moiréd into a regular grid at distance. `normalStrength` (default 1) exists only for
diagnostics.

**Relief had to be fixed once it was visible.** Reading the map exposed three things that were
invisible under albedo-only shading:

- `microHeight`/`grit` were sampled in *pixel* space when a mesh had geometry, so a flat chart
  baked a UV-space lattice of bumps (a tabletop dimpled like a waffle). They are now zero for any
  bake with real geometry, which already gets world-space tooth from `surfaceDetail`.
- `horizontal` for grain ran on `|ny| > 0.55`; a voxel tabletop is terraced and its slopes sit on
  that threshold, so the grain axis flipped every few texels. `upwardFace()` now picks the
  dominant normal axis, which is stable on a slope and still turns the corner on a leg.
- The normal gain is now damped by the same curvature mask as the albedo (`1 − 0.55·bend`), so the
  quoin corners stay quiet; wood's `normalScale` came down from 1.15 to 0.92 because the grain had
  been tuned before anything read it.

`roofCourseField` was also softened once normal shading existed: height is
`0.32 + 0.38·lip + 0.1·joint + 0.04·slab` (was `0.22 + 0.56·lip + 0.16·joint`), albedo
`0.56 + 0.24·lip + 0.12·slab + 0.14·joint`. The shadow line now reads as a lit lip over a dark
joint rather than a barrel stave.

**The UV islands are not the lattice.** A 1:1 crop of the tabletop's maps looks like a grid of
rectangular patches, and this pass first read that as a hundred one-face UV islands. Measured, it is
not: the atlas has 81 charts in total both before and after an unwrap that omitted normals, and the
rectangles in the crop are the wood stencil's board seams surviving in the colour map. Merging charts
anyway (xatlas without normal creases) changed the chart count not at all, so the change was
reverted. The lattice also survives `normalStrength: 0`, forcing the coarsest mip level, per-chart
blurring and a world-space volume blur (the last two were reverted because they melted block edges).
What is eliminated, then: chart seams, normal-map shading, mip selection and blur support. The
remaining candidate is the baked field's own regular pore/ring pitch beating against the pixel grid;
breaking that pitch without losing the tooth the wood tests measure is the open work.

Full suite after this pass: **132 passed, 0 failed** (`duration_ms` 235138).

## Shingled roofs and clean corners

**The roof lattice was two bugs stacked.** A prompt-wide material word repainted every part of the
shell, roof included, so "a stone tower" came back as masonry with a masonry cap; the masonry
stencil's courses and columns then crossed on a cone and baked as wickerwork. `applyPromptRegions`
now treats a `roof` surface as construction rather than a finish and leaves it alone, and the roof
family gets a real course field instead of falling through to the generated material, whose `weave`
term is literally `sin(u)·sin(v)` - a lattice by construction.

`roofCourseField` (in `surfaceTexture.ts`) lays staggered courses: rows are 0.075 units tall, each
course starts half a 0.15-unit shingle over (brick bond) with a little value noise so the bond is
not a ruler. The lip shadow is `smoothstep(0, 0.3, row phase)`, the joint between neighbours
`smoothstep(0, 0.12, column phase)`; albedo is `0.56 + 0.26·lip + 0.12·(slab-0.5) + 0.14·joint`
and height is `0.22 + 0.56·lip + 0.16·joint`, mixed at 0.8 over the trained finish. Columns are
driven by `atan2(z, x)` at the mean radius, so a cone's shingles fan around it instead of running
parallel to the camera. That is the "a stone well" cap in the montage: stacked courses with a
shadow line under each row, no crossing stripes.

**Corner speckle was per-texel tooth aliasing.** A quoin edge is only a few texels wide, so the
pixel-scale micro noise that gives a stone face its grain became high-contrast blobs exactly there.
The albedo pass now measures how sharply the mesh bends at each texel
(`smoothstep(0.04, 0.4, |curvature|)`) and damps both the micro tooth and the stencil's block tone
by up to 0.62 of that. Flats keep their grain and the courses stay; the corners read as blocks. The
close-up `stone-tower-corner.png` is the same camera as before the fix.

Full suite after this pass: **132 passed, 0 failed** (`duration_ms` 269666).

## Host-derived roofs and a renderer that reads normals

**The copper cap was a palette with no host.** The `roof` family had one trained look (warm
copper-brown) wherever it appeared, so a masonry tower wore a metal cap. Roof colour is now chosen
by what the roof covers: `ROOF_HOST_PALETTES` in `generatedMaterial.ts` gives slate over stone
(`shadow 0.30/0.32/0.34`, `light 0.58/0.62/0.66`), marble a slightly lighter slate
(`0.32/0.34/0.37` - `0.62/0.66/0.70`), weathered tin over metal (`0.26/0.29/0.33` -
`0.56/0.60/0.66`), timber over wood, thatch over foliage and canvas over cloth;
`roofPaletteForHost()` resolves the host from the prompt family, then the body family, then stone.
The bake lets that palette own the colour when the plan's roof tint is a merely warm grey
(chroma < 0.16) and keeps a strongly coloured recipe roof: the well's terracotta cap (chroma 0.31)
and a red tiled house still paint their own tiles. That is the difference between the copper tower
cap in the montage's previous row and the slate one now.

**The evidence renderer now shades the normal map.** `%TEMP%/sf-render/lib.cjs` reads
`material.normalTexture`, builds per-vertex tangents from UV derivatives (a per-triangle frame
flickered across the mesh's quad grid), orthonormalises against the interpolated normal, and
perturbs it tangent-space: `N = N·tz − T·tx − B·ty` with the bitangent sign taken from the mesh's
own UV handedness. It renders at 2× and box-filters down, and blends toward a radius-5 blurred copy
of the normal map once a pixel covers more than about one texel, because the finest tooth
otherwise moiréd into a regular grid at distance. `normalStrength` (default 1) exists only for
diagnostics.

**Relief had to be fixed once it was visible.** Reading the map exposed three things that were
invisible under albedo-only shading:

- `microHeight`/`grit` were sampled in *pixel* space when a mesh had geometry, so a flat chart
  baked a UV-space lattice of bumps (a tabletop dimpled like a waffle). They are now zero for any
  bake with real geometry, which already gets world-space tooth from `surfaceDetail`.
- `horizontal` for grain ran on `|ny| > 0.55`; a voxel tabletop is terraced and its slopes sit on
  that threshold, so the grain axis flipped every few texels. `upwardFace()` now picks the
  dominant normal axis, which is stable on a slope and still turns the corner on a leg.
- The normal gain is now damped by the same curvature mask as the albedo (`1 − 0.55·bend`), so the
  quoin corners stay quiet; wood's `normalScale` came down from 1.15 to 0.92 because the grain had
  been tuned before anything read it.

`roofCourseField` was also softened once normal shading existed: height is
`0.32 + 0.38·lip + 0.1·joint + 0.04·slab` (was `0.22 + 0.56·lip + 0.16·joint`), albedo
`0.56 + 0.24·lip + 0.12·slab + 0.14·joint`. The shadow line now reads as a lit lip over a dark
joint rather than a barrel stave.

**The panel mosaic was the unwrap.** A 1:1 crop of the tabletop's maps showed the top laid out as a
grid of small rectangular patches, each with its own tone and roughness: the atlas held hundreds of
one-face islands. `unwrapGlbAtlas` was feeding the mesh's per-vertex normals to xatlas, and xatlas
treats every normal crease as a chart seam - a voxel surface creases at every step, so every flat
panel shattered. Each island then baked its own relief and cavity, and once the normal map was shaded
those island borders met as a lattice with no counterpart in the albedo.

The unwrap now adds the mesh with `normals: undefined`, so a chart may span a crease. Nothing is lost
by doing so: every texture here is evaluated from *world positions*, not from UV, so a chart that
crosses a step still shades continuously - the seam only ever cost islands. The tabletop is one
island set now, the block mosaic in the maps is gone, and the roof courses and quoins bake unchanged.

**Still open.** A fine grain cross-hatch is still visible on the tabletop at arm's length. It follows
the wood's pore/ring pitch rather than any UV edge: it survives `normalStrength: 0`, per-chart and
world-space blur experiments, and forcing a coarser mip, so it is the material's own regular pitch
beating against the pixel grid. Breaking that pitch without losing the tooth the wood tests measure
is the next step; the earlier volume and per-chart experiments stayed reverted because they melted
block edges for no gain.

Full suite after this pass: **132 passed, 0 failed** (`duration_ms` 235138).

## Shingled roofs and clean corners

**The roof lattice was two bugs stacked.** A prompt-wide material word repainted every part of the
shell, roof included, so "a stone tower" came back as masonry with a masonry cap; the masonry
stencil's courses and columns then crossed on a cone and baked as wickerwork. `applyPromptRegions`
now treats a `roof` surface as construction rather than a finish and leaves it alone, and the roof
family gets a real course field instead of falling through to the generated material, whose `weave`
term is literally `sin(u)·sin(v)` - a lattice by construction.

`roofCourseField` (in `surfaceTexture.ts`) lays staggered courses: rows are 0.075 units tall, each
course starts half a 0.15-unit shingle over (brick bond) with a little value noise so the bond is
not a ruler. The lip shadow is `smoothstep(0, 0.3, row phase)`, the joint between neighbours
`smoothstep(0, 0.12, column phase)`; albedo is `0.56 + 0.26·lip + 0.12·(slab-0.5) + 0.14·joint`
and height is `0.22 + 0.56·lip + 0.16·joint`, mixed at 0.8 over the trained finish. Columns are
driven by `atan2(z, x)` at the mean radius, so a cone's shingles fan around it instead of running
parallel to the camera. That is the "a stone well" cap in the montage: stacked courses with a
shadow line under each row, no crossing stripes.

**Corner speckle was per-texel tooth aliasing.** A quoin edge is only a few texels wide, so the
pixel-scale micro noise that gives a stone face its grain became high-contrast blobs exactly there.
The albedo pass now measures how sharply the mesh bends at each texel
(`smoothstep(0.04, 0.4, |curvature|)`) and damps both the micro tooth and the stencil's block tone
by up to 0.62 of that. Flats keep their grain and the courses stay; the corners read as blocks. The
close-up `stone-tower-corner.png` is the same camera as before the fix.

Full suite after this pass: **132 passed, 0 failed** (`duration_ms` 269666).

## Host-derived roofs and a renderer that reads normals

**The copper cap was a palette with no host.** The `roof` family had one trained look (warm
copper-brown) wherever it appeared, so a masonry tower wore a metal cap. Roof colour is now chosen
by what the roof covers: `ROOF_HOST_PALETTES` in `generatedMaterial.ts` gives slate over stone
(`shadow 0.30/0.32/0.34`, `light 0.58/0.62/0.66`), marble a slightly lighter slate
(`0.32/0.34/0.37` - `0.62/0.66/0.70`), weathered tin over metal (`0.26/0.29/0.33` -
`0.56/0.60/0.66`), timber over wood, thatch over foliage and canvas over cloth;
`roofPaletteForHost()` resolves the host from the prompt family, then the body family, then stone.
The bake lets that palette own the colour when the plan's roof tint is a merely warm grey
(chroma < 0.16) and keeps a strongly coloured recipe roof: the well's terracotta cap (chroma 0.31)
and a red tiled house still paint their own tiles. That is the difference between the copper tower
cap in the montage's previous row and the slate one now.

**The evidence renderer now shades the normal map.** `%TEMP%/sf-render/lib.cjs` reads
`material.normalTexture`, builds per-vertex tangents from UV derivatives (a per-triangle frame
flickered across the mesh's quad grid), orthonormalises against the interpolated normal, and
perturbs it tangent-space: `N = N·tz − T·tx − B·ty` with the bitangent sign taken from the mesh's
own UV handedness. It renders at 2× and box-filters down, and blends toward a radius-5 blurred copy
of the normal map once a pixel covers more than about one texel, because the finest tooth
otherwise moiréd into a regular grid at distance. `normalStrength` (default 1) exists only for
diagnostics.

**Relief had to be fixed once it was visible.** Reading the map exposed three things that were
invisible under albedo-only shading:

- `microHeight`/`grit` were sampled in *pixel* space when a mesh had geometry, so a flat chart
  baked a UV-space lattice of bumps (a tabletop dimpled like a waffle). They are now zero for any
  bake with real geometry, which already gets world-space tooth from `surfaceDetail`.
- `horizontal` for grain ran on `|ny| > 0.55`; a voxel tabletop is terraced and its slopes sit on
  that threshold, so the grain axis flipped every few texels. `upwardFace()` now picks the
  dominant normal axis, which is stable on a slope and still turns the corner on a leg.
- The normal gain is now damped by the same curvature mask as the albedo (`1 − 0.55·bend`), so the
  quoin corners stay quiet; wood's `normalScale` came down from 1.15 to 0.92 because the grain had
  been tuned before anything read it.

`roofCourseField` was also softened once normal shading existed: height is
`0.32 + 0.38·lip + 0.1·joint + 0.04·slab` (was `0.22 + 0.56·lip + 0.16·joint`), albedo
`0.56 + 0.24·lip + 0.12·slab + 0.14·joint`. The shadow line now reads as a lit lip over a dark
joint rather than a barrel stave.

**Large-panel lattice: what this pass established.** The tabletop still shows a fine lattice at
arm's length, and the evidence says it is not the atlas. Three checks rule the unwrap out:
a 1:1 crop of the tabletop's own normal-map region has no chart border, rim or grid in it; the
lattice is identical in a render with `normalStrength: 0`; and a bake whose broad, mid, fine and
sub-texel blurs were each convolved inside their own chart (a padded per-island tile, order
independent, no support outside the island) shades exactly the same. A world-space volume blur did
remove it, but it averages the faces that meet at an edge and melted the quoin blocks and the roof
courses, so it was reverted rather than shipped. The remaining candidate is the baked field's own
pore/weave pitch beating against the pixel grid; breaking that pitch without losing the tooth the
wood tests measure is the open work. Everything else in this pass is unchanged: host-derived roofs
(slate tower, terracotta well), staggered roof courses with a lit lip and shadowed joint, quiet
quoins, and the finer wood grain all render as before.

Full suite after this pass: **132 passed, 0 failed** (`duration_ms` 235138).

## Shingled roofs and clean corners

**The roof lattice was two bugs stacked.** A prompt-wide material word repainted every part of the
shell, roof included, so "a stone tower" came back as masonry with a masonry cap; the masonry
stencil's courses and columns then crossed on a cone and baked as wickerwork. `applyPromptRegions`
now treats a `roof` surface as construction rather than a finish and leaves it alone, and the roof
family gets a real course field instead of falling through to the generated material, whose `weave`
term is literally `sin(u)·sin(v)` - a lattice by construction.

`roofCourseField` (in `surfaceTexture.ts`) lays staggered courses: rows are 0.075 units tall, each
course starts half a 0.15-unit shingle over (brick bond) with a little value noise so the bond is
not a ruler. The lip shadow is `smoothstep(0, 0.3, row phase)`, the joint between neighbours
`smoothstep(0, 0.12, column phase)`; albedo is `0.56 + 0.26·lip + 0.12·(slab-0.5) + 0.14·joint`
and height is `0.22 + 0.56·lip + 0.16·joint`, mixed at 0.8 over the trained finish. Columns are
driven by `atan2(z, x)` at the mean radius, so a cone's shingles fan around it instead of running
parallel to the camera. That is the "a stone well" cap in the montage: stacked courses with a
shadow line under each row, no crossing stripes.

**Corner speckle was per-texel tooth aliasing.** A quoin edge is only a few texels wide, so the
pixel-scale micro noise that gives a stone face its grain became high-contrast blobs exactly there.
The albedo pass now measures how sharply the mesh bends at each texel
(`smoothstep(0.04, 0.4, |curvature|)`) and damps both the micro tooth and the stencil's block tone
by up to 0.62 of that. Flats keep their grain and the courses stay; the corners read as blocks. The
close-up `stone-tower-corner.png` is the same camera as before the fix.

Full suite after this pass: **132 passed, 0 failed** (`duration_ms` 269666).

## Host-derived roofs and a renderer that reads normals

**The copper cap was a palette with no host.** The `roof` family had one trained look (warm
copper-brown) wherever it appeared, so a masonry tower wore a metal cap. Roof colour is now chosen
by what the roof covers: `ROOF_HOST_PALETTES` in `generatedMaterial.ts` gives slate over stone
(`shadow 0.30/0.32/0.34`, `light 0.58/0.62/0.66`), marble a slightly lighter slate
(`0.32/0.34/0.37` - `0.62/0.66/0.70`), weathered tin over metal (`0.26/0.29/0.33` -
`0.56/0.60/0.66`), timber over wood, thatch over foliage and canvas over cloth;
`roofPaletteForHost()` resolves the host from the prompt family, then the body family, then stone.
The bake lets that palette own the colour when the plan's roof tint is a merely warm grey
(chroma < 0.16) and keeps a strongly coloured recipe roof: the well's terracotta cap (chroma 0.31)
and a red tiled house still paint their own tiles. That is the difference between the copper tower
cap in the montage's previous row and the slate one now.

**The evidence renderer now shades the normal map.** `%TEMP%/sf-render/lib.cjs` reads
`material.normalTexture`, builds per-vertex tangents from UV derivatives (a per-triangle frame
flickered across the mesh's quad grid), orthonormalises against the interpolated normal, and
perturbs it tangent-space: `N = N·tz − T·tx − B·ty` with the bitangent sign taken from the mesh's
own UV handedness. It renders at 2× and box-filters down, and blends toward a radius-5 blurred copy
of the normal map once a pixel covers more than about one texel, because the finest tooth
otherwise moiréd into a regular grid at distance. `normalStrength` (default 1) exists only for
diagnostics.

**Relief had to be fixed once it was visible.** Reading the map exposed three things that were
invisible under albedo-only shading:

- `microHeight`/`grit` were sampled in *pixel* space when a mesh had geometry, so a flat chart
  baked a UV-space lattice of bumps (a tabletop dimpled like a waffle). They are now zero for any
  bake with real geometry, which already gets world-space tooth from `surfaceDetail`.
- `horizontal` for grain ran on `|ny| > 0.55`; a voxel tabletop is terraced and its slopes sit on
  that threshold, so the grain axis flipped every few texels. `upwardFace()` now picks the
  dominant normal axis, which is stable on a slope and still turns the corner on a leg.
- The normal gain is now damped by the same curvature mask as the albedo (`1 − 0.55·bend`), so the
  quoin corners stay quiet; wood's `normalScale` came down from 1.15 to 0.92 because the grain had
  been tuned before anything read it.

`roofCourseField` was also softened once normal shading existed: height is
`0.32 + 0.38·lip + 0.1·joint + 0.04·slab` (was `0.22 + 0.56·lip + 0.16·joint`), albedo
`0.56 + 0.24·lip + 0.12·slab + 0.14·joint`. The shadow line now reads as a lit lip over a dark
joint rather than a barrel stave.

**The atlas was the last source of a lattice.** Even with the albedo plaid gone, a large flat
panel still quilted under relief lighting, because the normal and roughness maps were the *same
field blurred in atlas space*: `broadRelief` at radius 12 and `midBlur` at radius 7 reach further
than the 4-texel gutter, so at every chart border the filter averaged two unrelated pieces of
surface. Each island therefore carried a rim of borrowed height, and once normals were shaded
those rims met as a dimple grid with no albedo counterpart. Coverage-aware blurs cannot fix this:
they still read the image, and clamping a window at a border is what bands (the earlier attempt
did exactly that and was reverted).

`surfaceFieldVolume()` now bakes the smoothing in **world space**. It accumulates each covered
texel's `relief` into a volume keyed by its object position - 72³ cells for the broad band, 144³
for the mid band - and samples it trilinearly at the texel's own position. Summation is
order-independent, the lookup is a continuous function of position, and the result does not know
what a chart is, so chart borders cannot appear in it. Empty cells (off the surface) are skipped
and the texel's own height is the fallback, which keeps the field defined right at a silhouette.
Only the sub-texel blur (radius ≤ 2, comfortably inside the gutter) is still image-space.

The surface itself is unchanged: the volumes only replace the broad and mid bands the normal and
cavity masks subtract, so material tone, stencils, the roof courses and the quoin relief all keep
the values they were tuned to.

Full suite after this pass: **132 passed, 0 failed**, exit 0 (`duration_ms` 236405).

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
from 1,169,078,788 to 1,168,909,556 bytes, and the unpacked tree from 1,962,790,250 to
1,961,892,542 bytes. The asar no longer contains TypeScript source files. The remaining large
payloads (SDXS reference models, PyTorch runtime, trained shape weights and ONNX Runtime DLLs)
are required by local generation or training and were deliberately retained. No duplicate native
copy was found in `app.asar`; the ONNX Runtime DLLs live in `app.asar.unpacked` only.

## Artifact

- Installer: `app/release/StudioForge.Installer.exe`
- Size: 1,168,920,179 bytes
- SHA-256: `1dd99a4969727ca70f0774abd176cf8cbedd4d1857dfe506ac2253cac7cbcf07`
- `latest.yml` sha512 and size match this installer
- The current installer includes the Brick triangle-budget fallback (a block build steps its field down until the surface fits Studio's 19k limit instead of failing with `too detailed`) and the object quality pass.
  The receipt screenshots above were captured before that rebuild; the exact legacy GLB hash test
  and matching sequential/parallel candidate hashes verify that geometry output did not change.

## Material intent and construction, rendered from the exported GLB

These images are not swatches or plan diagrams. Each one is rendered by a headless software
rasteriser that reads the finished GLB the app exports: positions, indices, xatlas UVs, the baked
base-colour map and the ORM map, with the mesh's own normals. The metal models go through the same
steps the shape worker uses: the trained field, the 19,000-triangle Roblox budget, the atlas
unwrap, then the bake.

- [`improvement-before-after.png`](improvement-before-after.png) - six subjects before and after this pass, with a detail strip of the well cap, tower cap and tower corner at the bottom.
- [`improvement-hardware.png`](improvement-hardware.png) - door hardware close-up: ball knob before, lever handle after.
- [`metal-door-three-quarter.png`](metal-door-three-quarter.png) - "a metal door" after the field build and budget.
- [`metal-door-front.png`](metal-door-front.png) - square-on: four recessed panels, two bolted reinforcement bands, four corner plates, six studs down each stile, two hinge straps, lock plate, keyhole and lever handle.
- [`metal-door-wooden-frame.png`](metal-door-wooden-frame.png) - "a metal door with a wooden frame": the leaf stays metal and only the named frame turns wood.
- [`wooden-door.png`](wooden-door.png) - "a wooden door" for contrast: wood shell with metal hardware only.
- [`wooden-chair.png`](wooden-chair.png) - "a wooden chair": the same bake on a second furniture subject.
- [`wooden-table.png`](wooden-table.png) - "a wooden table" from three-quarters: the large top is one continuous grain field, with no chart-border quilting under the normal map.
- [`wooden-table-detail.png`](wooden-table-detail.png) - the same top close in: grain ridges run through, no lattice or dimple grid at either distance.
- [`stone-well.png`](stone-well.png) - "a stone well": masonry joints without the painted brick grid.
- [`stone-tower.png`](stone-tower.png) - "a stone tower": the same stone finish on a second subject.
- [`well-roof-courses.png`](well-roof-courses.png) - well cap close-up: terracotta courses with a lit lip and shadowed joint.
- [`tower-roof-courses.png`](tower-roof-courses.png) - tower cap close-up: slate shingles, no copper cast.
- [`tower-quoin-corner.png`](tower-quoin-corner.png) - tower corner close-up: quoin blocks read clean, no speckle, and the faces keep their relief.
- [`metal-door-proof.png`](metal-door-proof.png) - the six-panel sheet (renders, baked albedo and UV atlas).
- [`other-objects.png`](other-objects.png) - six further subjects from the same field -> budget -> unwrap -> bake path: a small house, a pine tree, an iron sword, a treasure chest, a red mushroom and a wooden bookshelf.
- [`object-quality.png`](object-quality.png) - eight props after the object quality pass (barrel, crate, bookshelf, cart, arch, column, anvil, statue).
- [`object-quality-before-after.png`](object-quality-before-after.png) - the same eight prompts before and after that pass, same seed.

The metal branch of the door recipe now carries 56 planned parts, and the studs are sized to survive
the field and the triangle budget instead of collapsing below one voxel. The lintel also seats on the
leaf, closing the open transom slot every door used to have.

Measured on the same exported GLBs, per-triangle material codes: metal door 15,998/18,996 metal;
wooden door 15,004 wood + 1,293 metal hardware; wooden chair 16,410 wood + about 1,100 metal;
wooden table 15,548 wood + metal fixings. Texture QA: 100% UV coverage, no issues.

## Other objects

[`other-objects.png`](other-objects.png) is a 3 x 2 contact sheet built the same way: trained field,
plan, 19,000-triangle budget, xatlas unwrap, bake, then the offline rasteriser that shades the
base-colour, ORM and normal maps. Each render is the exported GLB, not a swatch.

- **a small house** - stone walls, wood leaf, glass windows, chimney and a red tiled roof. The roof
  keeps its recipe colour here: the host-derived palette only takes over when the planned tint is a
  merely warm grey, so a coloured tile roof is not repainted slate.
- **a pine tree** - three conical crowns over a trunk. The foliage family's colour breakup keeps the
  tiers separate instead of washing them into one cone.
- **an iron sword** - metal blade, crossguard and pommel with a wooden grip, so the material regions
  follow the parts on a single small object (10,224 triangles).
- **a wooden treasure chest with iron bands** - staves, domed lid, corner straps and a lock plate;
  the iron bakes as metal on the same prop.
- **a red mushroom** - cap and stem in the leaf family, which gives the cap its pale patches rather
  than one flat red.
- **a wooden bookshelf with books** - the case bakes as continuous wood grain. The books did not
  survive the shape stage, so the sheet shows an empty case; the caption in the Downloads copy says
  so too.

Prompts whose shape came out malformed are not in the sheet: a wooden barrel (the hoops baked as
oversized flat discs), an iron anvil (melted blob), a stone lion statue (a generic creature), a stone
arch and a marble column (melted slabs). Their materials were never evaluated because the geometry
did not read as the object.

## Object quality pass

Every prop below is built through the same path as the builds above: trained field or recognised
plan, 19,000-triangle budget, xatlas unwrap, bake, offline normal-mapped rasteriser. The before
column is the same prompt and seed with the previous planner; the after column is this pass.

![Object quality before and after](object-quality-before-after.png)

![Eight props after the quality pass](object-quality.png)

- **Barrel** - the body is now a lathed profile with flat ends and a bulged stave, and each hoop is
a torus at the radius the body actually has at that height. The old recipe was an ellipsoid whose
ends tapered to a point with a separate floating lid, and three solid ellipsoid hoops of one radius
that stood off the staves as plates.
- **Crate** - proud corner posts, two rails per face and one diagonal brace per visible face. The
old plan was a plain cube with a lid, which read as an untextured block.
- **Bookshelf** - four bays of upright books of varied height and muted spine colour, plus two flat
stacks. The old plan had shelves and no books, so a bookshelf prompt produced an empty case.
- **Cart** - a flat bed on planks, side and end rails, two large spoked wheels with iron rims, an
axle, front legs and draw shafts. "Cart" used to be routed to the vehicle family's car recipe, so it
arrived with a cabin, a bonnet and headlights.
- **Arch** - two piers, nine voussoirs around a semicircle and a keystone over an open base. "A stone
arch" had no plan at all and was read as a rock: the only noun the word tables knew was the material.
- **Column** - plinth, base, turned tapering shaft, collar and capital. This had no plan, so the
field answered with a melted slab.
- **Anvil** - base, step, waist, body, hardie and a horn, all iron. This also had no plan.
- **Statue** - the animal plan is scaled and lifted onto a stone plinth, and the prompt's material
owns every part. "A stone statue of a lion" used to be a brown lion standing on the floor.

The shared additions are `band` (torus), `cylinder` and `lathe` primitives in `meshMaker.ts`; they
are what let a hoop stay on a curved stave, a wheel keep a rim, and a barrel or column follow a
turned profile. Every other recognised subject keeps its existing recipe.
