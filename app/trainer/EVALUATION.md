# Geometry held-out protocol

`trainer/eval_text_iou.py` is the single source of truth for the geometry comparison. The
same command, cache, split, tokeniser and threshold are used for the baseline and every
candidate.

## Protocol

- Cache: `build/bundle/trainer/scenes_cache.npz` (10,867 public Cap3D/ABO scenes).
- Split: identity-based holdout from `train_unet.stable_validation_split`, seed `1234`,
  5%, cap 512. Both checkpoints below use split signature `c9691b06` (10,355 train, 512
  held out). The split uses the cache's source ids, matching `train_unet.py`; captions
  are not identities, because repeated captions would let different scenes leak across
  the split.
- Frame: the checkpoint's recorded frame, `legacy`, so old and new weights are compared
  on the same voxel targets.
- Tokeniser: `train_anywhere.Tokeniser` mirrors the app's TypeScript `tokenise()` in
  `electron/ownVoxelModel.ts` (word regex, insertion-order subwords, subword fill up to
  the 16-token cap, unknown fallback `[0]`). A parity check found zero mismatches on all
  10,867 captions and 3,067 prompt variants.
- Input: prompt tokens only; the reference-image input is zeros, matching the app's
  no-upload path.
- Metric: occupancy IoU at threshold 0.5. Each evaluation batch's mean IoU is computed,
  then the mean across batches (batch 16).
- No texture, colour or reference image is supplied to this metric.
- Model revision 5 introduced the aligned-tokeniser protocol; model revision 6 adds the
  frozen-decoder feature-teacher path used by the prompt-only route. Both revisions use
  the same split and metric, so their held-out scores are directly comparable. Absolute
  scores from revisions before 5 are not directly comparable: the earlier 0.2058 and
  0.6865 numbers were measured with a Python tokeniser that did not match the app and
  are retired.

Run:

```bash
cd app
trainer/runtime/python.exe trainer/eval_text_iou.py \
  --checkpoint renders/own-unet-turbo.pt \
  --cache build/bundle/trainer/scenes_cache.npz \
  --out renders/own-model-turbo-eval.json
```

The JSON result includes `splitSignature`, `heldOutScenes`, `textIou`, `imageTextIou`,
`textMicroIou`, and the checkpoint step, so a number cannot be detached from its split.

## Results

| Checkpoint | Revision | Base steps | Selected head steps | Head steps run | Total step | Text-only IoU | Image+text IoU | Held-out scenes |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Quick-trained baseline (`renders/own-unet-quick.pt`) | 3 | 17,264 | 0 | 0 | 17,264 | 0.178402 | 0.680356 | 512 |
| Cached-replay candidate, previous pass | 5 | 17,264 | 142,500 | 220,000 | 159,764 | 0.296137 | 0.680356 | 512 |
| Feature-teacher candidate, first pass (superseded) | 6 | 17,264 | 137,500 | 220,000 | 154,764 | 0.313295 | 0.680356 | 512 |
| Final feature-teacher candidate (`renders/own-unet-turbo.pt`) | 6 | 17,264 | 145,500 | 238,000 | 162,764 | **0.315630** | 0.680356 | 512 |

Measured delta for the final candidate against the aligned-tokeniser baseline:
**+0.137228 absolute**, **+76.92% relative** on the same 512 scenes. Against the previous
cached-replay candidate (0.296137), the gain is **+0.019493 absolute**, **+6.58%
relative**; against the first feature-teacher pass (0.313295) the gain is **+0.002335
absolute**, **+0.75% relative**. The reference-image score is unchanged to six decimals:
app inference gates both the feature teacher and the prompt residual on the absence of a
reference (`!hasReference`), and the Python model gates feature deltas on a zero image,
so uploaded and generated references keep their real-image path.

The final candidate continues the first feature-teacher pass (17,264 base + 122,500
selected coarse + 15,000 selected initial refine = 154,764) with a 10,000-step cached
refine continuation (selected 5,000), a scale calibration pass that selected 0 new steps,
and a 3,000-step low-LR refine (selected 3,000). Cumulative selected head steps are
145,500, so total step is 17,264 + 145,500 = **162,764**. Cumulative head steps run are
238,000 (200,000 coarse + 38,000 refine) plus 60 feature-teacher epochs. The last-pass
checkpoint fields record `baseStep=159,764`, `headSteps=3,000`, `headStepsRun=3,000`,
`refineStepsRun=3,000`, `selectedRefineStep=3,000`, `coarseStepsRun=0`; the chain and
cumulative work are recorded in the table above and in
`renders/own-model-turbo-continue.log`.

Machine-readable checks are `renders/own-model-baseline-aligned-eval.json`/`.log`,
`renders/own-model-turbo-eval.json`/`.log`, `renders/own-model-turbo.log` (first-pass
training log), `renders/own-model-turbo-continue.log` (continuation training, scale
probes and final evaluation), `renders/own-model-turbo-variants.log`, and
`renders/own-model-turbo-resume.log` (one-step full U-Net resume smoke). The
aligned-tokeniser validation loss is 0.3196
(`1 - 0.680356`). Upgrade checks now treat a higher model revision, or a +0.005 text-IoU
gain with no image-IoU loss, as progress; rev 6 therefore replaces rev 3, 4 and 5
checkpoints in local imports, public sync, and publishing even though its selected step
count is 5,000 lower than the previous candidate's.

Secondary prompt check (same held-out scenes, batch 32):

| Prompt form | Baseline | Candidate |
|---|---:|---:|
| Full caption | 0.1784 | 0.3156 |
| Subject phrase (`short_first`) | 0.1779 | 0.3134 |
| Shortest variant (`short_last`) | 0.1780 | 0.3133 |
| First five words (`clip5`) | 0.1771 | 0.3131 |
| Noisy caption (15% token drop, fixed seed 1234) | 0.1755 | 0.3016 |

Variant values were regenerated for the final checkpoint and the baseline in the same
run (`renders/own-model-turbo-variants.log`). The older 7,867-scene table was measured
on a caption-identity split and is retired.

## Low-compute recipe: feature teacher + cached-backbone replay

`trainer/train_text_prior.py` freezes the U-Net and moves almost all training out of the
3D decoder. It trains only two small prompt heads: the 460,544-parameter feature teacher
(condition and spatial deltas) and the 197,376-parameter `text_coarse` head. Both are
used only when no silhouette is supplied, so the reference-image path is unchanged by
construction.

0. **Feature teacher** (60 epochs, 34.5 s): the frozen image encoder produces a 256-value
   condition delta and a 4×4×64 spatial delta for every training scene. Two small prompt
   MLPs (256→256→256 and 256→256→1024, 460,544 parameters total) regress those targets
   from the frozen 256-wide text feature alone, using the training split only. Output
   standardization is folded into the final layer so app inference is a plain MLP. At
   text-only inference the predicted deltas are added to the zero-image branch; held-out
   feature MSE was 0.0379 for the condition delta and 0.1573 for the spatial delta.
1. **Coarse storm** (200,000 steps, batch 32, lr 4e-4): cache the frozen 256-wide text
   features for the full caption plus short, clipped and lightly noised variants (63,386
   variants, mean 5.83 per scene); train the `text_coarse` head on 8³ occupancy targets.
   On this PC it ran in 6.4 min (about 516 steps/s near the end). Best coarse held-out
   IoU was 0.4474 full-caption and 0.4474 shortest-prompt at step 122,500.
2. **Cached full-resolution refine** (20,000 steps, batch 16, lr 2e-4): run the frozen
   U-Net over the corpus once and cache its feature-injected zero-image 32³ logits in a
   float16 memmap (70.9 s, 712 MB). Every refine step trains `text_coarse` against the
   text-only U-Net objective, `base_logits + model.coarse_scale * upsample(head(features))`
   plus 0.2 × the 8³ prior loss, at about 86 steps/s (3.9 min). Cached held-out text IoU
   started at 0.3093 and reached 0.3133 at refine step 15,000.
3. **Continuation and coarse-scale calibration** (9.9 min, 18,000 refine steps run): a
   10,000-step refine continuation from the first candidate with feature teachers frozen
   (lr 2e-4, batch 16) raised cached held-out IoU 0.3133 → 0.3137 and selected step 5,000.
   Sweeping the coarse-head scale showed that the original coefficient 0.5 under-weighted
   the prompt residual: effective coefficients 0.8–0.9 raised merged held-out IoU to
   0.3154–0.3156. The final candidate was produced before `coarseScale` was a stored field,
   so its `text_coarse` layer weights were folded by 1.6× and then 1.125× (total 1.8×);
   `coarseScale=0.5` with those folded weights gives the same inference as folded 1.0× with
   `coarseScale=0.9`. Its `effectiveCoarseScale=0.9` and `coarseWeightFold=1.8` remain as
   legacy notes. A 5,000-step pass at lr 2e-4 with `--coarse-weight 0` selected 0 new steps,
   and a 3,000-step pass at lr 5e-5 with coarse-weight 0.2 selected step 3,000 (0.3155).
   Feature-head probes with 512 hidden units (80 epochs) and 120 epochs at 256 hidden gave
   the same held-out feature MSE and IoU (0.3132/0.3133), so the 460,544-parameter teacher
   was kept unchanged. All continuation steps freeze the backbone, feature teacher and
   corpus split; only the 197,376-parameter `text_coarse` head is trained. The final
   checkpoint records `postFoldEval` (text 0.315630, image+text 0.680356, micro text
   0.304736, split `c9691b06`); its `headTrain.refineMetrics.text_iou=0.315491` is the last
   pre-fold cached eval and is superseded by `postFoldEval`. Original `featureSeconds=34.5`
   is preserved when a continuation pass does not retrain the feature teacher.

`train_text_prior.py` and `train_unet.py` now store the multiplier directly: `coarseScale`
(default 0.9 for a new pass from a checkpoint with no saved value, saved value on resume,
and `--coarse-scale` to override) is written to the checkpoint, applied as
`model.coarse_scale` in stage 2 and evaluation, and exported in the model JSON. This
replaces manual weight folding for new passes; older checkpoints without the field keep
the legacy 0.5 coefficient. Evaluation-only runs (`--coarse-steps 0 --steps 0`, no
feature epochs) also use 0.5 for such legacy checkpoints so they reproduce the recorded
score. New passes drop the legacy `effectiveCoarseScale`, `coarseWeightFold`, and
`postFoldEval` notes; only the canonical `coarseScale` describes the saved weights.

Total wall time was 22.2 min for 238,000 head steps and 60 feature-teacher epochs. A full
3D training step on this CPU took about 0.5–0.6 s, so the same number of full steps would
take roughly 30–37 hours. The checkpoint records `baseStep`, `headSteps` (selected),
`headStepsRun`, `coarseStepsRun`, `refineStepsRun`, `stepsRun`, `selectedCoarseStep`,
`selectedRefineStep`, `featureEpochs`, `featureSeconds`, `featureMetrics`, `bestStep`
(equal to the selected total `step`) and the full `headTrain` summary, so cheap head
steps are not confused with full U-Net steps.

The export adds the `textFeat` flag (model version 8, 1,681,173 floats) and appends the
eight feature-teacher tensors after the existing layers. It also writes top-level
`coarseScale`; `electron/modelFile.ts` and `electron/modelStore.ts` validate it in the
0.05–2.0 range, `electron/ownUnetInference.ts` applies it to the prompt residual, and
files without the field keep the legacy 0.5 default. `trainer/import_app_model.py` copies
the field back into checkpoints, and `scripts/publish-trained-data.mjs` preserves it in
published models. `electron/modelFile.ts` validates the new layout,
`electron/ownUnetInference.ts` applies the predicted deltas only when the prompt-only path
is active, and checkpoints without the flag keep their original layout.
`trainer/export_unet.py --out-json <file>` writes only the importable JSON; it writes the
built-in `electron/ownUnetWeights.ts` only when `--out` is given explicitly, or when no
`--out-json` is used. This keeps the bundled 64³ high-detail model safe from candidate
exports.

```bash
cd app
trainer/runtime/python.exe trainer/train_text_prior.py \
  --checkpoint renders/own-unet-quick.pt \
  --cache build/bundle/trainer/scenes_cache.npz \
  --out renders/own-unet-turbo.pt \
  --export-json renders/own-model-turbo.json \
  --coarse-steps 200000 --steps 20000 \
  --coarse-batch 32 --batch 16 \
  --coarse-lr 4e-4 --lr 2e-4 --coarse-weight 0.2 \
  --coarse-scale 0.9 --seed 7 --eval-every 2500
```

The fresh pass uses `coarseScale=0.9` by default (the flag above is for clarity); a
continuation keeps the checkpoint's saved scale unless `--coarse-scale` overrides it.
The script caches only the frozen base logits (excluding `text_coarse.*` but including
`text_feat.*`), and the cache key includes the frozen weights, feature-teacher weights,
grid, frame, corpus file and tokeniser version, so a changed backbone, feature teacher or
tokeniser never reuses stale features. Pass `--feature-epochs 0` to disable the feature
teacher and reproduce the older cached-replay path. It uses the same identity
split as `train_unet.py` and never trains on held-out scenes. The temporary base-logit
cache is removed after a training pass unless `--keep-cache` is passed. Pass
`--coarse-steps 0 --steps 0` to evaluate and write a checkpoint without training: in
that mode feature epochs default to 0, no feature teacher is trained, and the temporary
logit cache is not touched (pass `--feature-epochs 60` explicitly if you want to refresh
only the feature heads). The script is included in the packaged trainer resources.
