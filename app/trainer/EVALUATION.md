# Geometry held-out protocol

`trainer/eval_text_iou.py` is the single source of truth for the geometry comparison. The
same command, cache, split and threshold are used for the baseline and every candidate.

## Protocol

- Cache: `build/bundle/trainer/scenes_cache.npz` (7,867 public Cap3D/ABO scenes).
- Split: identity-based holdout from `train_unet.stable_validation_split`, seed `1234`,
  fraction `5%`, cap `512`. The shipped checkpoint and the candidate both use split
  signature `4a05ff99` (393 held-out scenes).
- Frame: the checkpoint's recorded frame, `legacy`, so old and new weights are compared
  on the same voxel targets.
- Input: prompt tokens only; the reference-image input is zeros, matching the app's
  no-upload path.
- Metric: occupancy IoU at threshold 0.5. Each evaluation batch's mean IoU is computed,
  then the mean across batches (batch 16). This exactly reproduces the shipped checkpoint's
  recorded validation protocol.
- No texture, colour or reference image is supplied to this metric.

Run:

```bash
cd app
python trainer/eval_text_iou.py \
  --checkpoint "$LOCALAPPDATA/StudioForge/trainer/own-unet.pt" \
  --cache build/bundle/trainer/scenes_cache.npz \
  --out build/eval-baseline.json
```

The JSON result includes `splitSignature`, `heldOutScenes`, `textIou`, `imageTextIou`,
`textMicroIou`, and the checkpoint step, so a number cannot be detached from its split.

## Results

| Checkpoint | Step | Text-only IoU | Image+text IoU | Held-out scenes |
|---|---:|---:|---:|---:|
| Shipped baseline | 14,961 | 0.245763 | 0.740352 | 393 |
| Candidate v7 (prompt shape prior) | 16,161 | **0.355035** | 0.740352 | 393 |

Measured delta: **+0.109272 absolute**, **+44.46% relative** on the same 393 scenes.
The image+text path is unchanged to six decimals because the candidate applies the coarse
prompt residual only when there is no reference image.

For reference, the older 13,811 export's recorded `textIou: 0.2733` was measured on a
different validation protocol. Re-scored with this evaluator it is 0.237466, so it was not
used as a candidate or as a baseline.

## Candidate recipe

The candidate keeps the 14,961 base weights. A prompt-to-8³ occupancy head (256 → 256 →
512) is trained for 1,200 steps on the 7,474 training identities while the U-Net is frozen;
its residual is added to the 32³ text-only logits at scale 0.5. The reference path does not
receive the residual. `trainer/train_text_prior.py` reproduces the head-training stage; the
export is written by `trainer/export_unet.py` with `modelRevision: 3` and
`texturePrior: true`.
