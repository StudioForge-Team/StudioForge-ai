# High-detail 64³ model

The app ships a **64³** spatial U-Net (`3,116,565` weights, 32³ colour) as its built-in
high-detail model. A 32³ scene-library checkpoint (`1,077,237` weights, 16³ colour) trained
on local scenes can be installed alongside it; 32 cells across a character cannot hold hair
strands, cloth folds or faces, which is why the 64³ path exists. It is the same family, so a
32³ checkpoint initializes the 64³ trainer: every 3D convolution transfers, the constant is
interpolated, and the two prompt heads are rebuilt at the new resolution.

## What changes at 64³

| | Scene-library 32³ | Shipped high-detail 64³ |
|---|---:|---:|
| Occupancy | 32³ = 32,768 cells | 64³ = 262,144 cells |
| Colour | 16³ | 32³ |
| Weights | 1.08M | 3.12M |
| Image branch | 32² front/right/rear | 64² front/right/rear |
| App output | 44,032 values | 360,448 values |

The app's TypeScript inference reads `grid` and `colourGrid` from the installed checkpoint, so
both models coexist: choose either in **Settings → 3D model** and the next build uses it, with
no restart. Removing the installed copy returns to the built-in 64³ model; the automatic mode
follows the newest export that passes its quality checks.

## Train it

A CUDA GPU is strongly recommended. CPU works but is about an order of magnitude slower.
Install `torch`, `numpy` and `scipy` first. From `app/`:

```bash
# One command: prepare a 64³ corpus (downloads Cap3D/ABO), then train.
python trainer/train_high_detail.py \
  --base release/win-unpacked/resources/trainer/own-model.json \
  --prepare \
  --steps 20000 \
  --batch 8
```

Without `--prepare`, an existing `scenes_cache_64.npz` is reused. The cache is separate from
the 32³ `scenes_cache.npz`; a 32³ cache is refused with the exact command needed to build the
matching one.

For a quick proof on one machine:

```bash
python trainer/train_high_detail.py --base <own-model.json> --steps 200 --batch 1 --device cpu
```

The runner writes:

- `trainer/own-unet-64.pt` — checkpoint with optimizer and EMA state
- `trainer/own-model-64.json` — installable app model
- optional quality report from `--test-report`

## Install it

In the app: **Settings → 3D model → Import model file**, choose `own-model-64.json`. The next
build uses 64³ and pins that file. The model card reports the installed checkpoint; remove it
to fall back to the built-in 64³ model.

## Corpus and quality

The high-detail model is only as good as the 64³ targets. The ABO/Cap3D corpus is everyday
objects; it teaches surface fidelity but not the character/creature vocabulary in the
reference grid. For that, add scene packs with the current pipeline (`.npz` packs are merged
automatically) before training, or focus-train individual prompts. The architecture and the
app path are ready; the data/compute budget is the remaining ceiling.
