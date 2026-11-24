# 3D library, training and quality checks

> The packaged contribution trainer and its bundled Python runtime are Windows-only. The Python
> scripts can also run from a development checkout on macOS or Linux when Python and PyTorch are
> installed; the packaged macOS app does not offer training.

StudioForge trains one local model on text and a reference image. The library is the
trainer's scene cache; it grows append-only and never replaces old scenes.

## The library

One row of `scenes_cache.npz` is one 3D item:

| Field | Meaning |
| --- | --- |
| `texts` | the item's description / caption |
| `ids` | the source object id; `text:<caption>` when the source has none |
| `views` | four uint8 RGB renders: front, right, back, left |
| `occ` | the item's voxel occupancy, packed to bits |
| `col` | the item's 16³ colour grid |
| `shape`, `packed` | layout metadata |

The occupancy and colour grid are the matching voxel mesh. The app's mesher and
`trainer/library_item.py` both build the surface from that row. To materialise an item:

```bash
python trainer/library_item.py --cache scenes_cache.npz --index 42 --out library/42
```

That writes `mesh.obj`, `reference.png`, `angle-0..3.png` and `meta.json`.

### Collection

`trainer/fetch_more_scenes.py` streams Cap3D/Objaverse shards from Hugging Face over
HTTP ranges, voxelises each point cloud and renders the four angles. It writes the id,
description, views and mesh together. `--scan N` tries consecutive shards when one has
no unseen objects left.

The identity is the source object id, not the caption, so two different chairs called
"a chair" are both kept. That is what stops the library at the number of unique
captions. Older caches and packs without ids fall back to the caption, and the merge
renders views for those rows.

### Growth

Automatic refreshes append a fresh batch and never drop old scenes. There is no size
cap in `electron/trainingData.ts`. The SQLite mirror is extended with only the new rows;
it is not rebuilt on every refresh. A trim (`--keep`) is still supported for manual
jobs and rebuilds the mirror because row order changes.

## Training

`trainer/train_unet.py` trains the spatial U-Net on the library. The text branch reads
the description; the image branch reads front/right/rear silhouettes at 32×32. That is
the same input contract the app uses for an uploaded reference, so training and
inference agree. The model outputs a 32³ occupancy grid and a 16³ colour grid.

## Policy A

- A pass starts from the best accepted checkpoint. That checkpoint is only written when
  held-out image+text IoU improves.
- Before a pass, `contribute.ts` copies the checkpoint to
  `trainer/recovery/own-unet-<timestamp>.pt` and keeps the three newest snapshots.
- A pass that does not improve leaves the checkpoint untouched: the failed experiment is
  discarded. The recovery snapshot covers a crash or a corrupted write.
- The trainer never resumes optimizer state from an unfinished experiment; only the
  accepted weights are inherited.

## Automatic quality checks

Every contribution pass runs `trainer/test_generated.py` on held-out library items and
writes `contribute/quality-report.json`:

- geometry: occupancy IoU with text only and with text + reference image;
- texture: colour error over the occupied voxels;
- views: rendered front/right/back/left masks against the stored reference angles;
- prompt: a colour named in the description against the predicted average colour;
- mesh: the generated volume's exposed surface is non-empty, watertight, has no
  non-manifold edges, and stays inside the triangle budget.

The report carries per-sample values, thresholds and a `passed` flag. A failed check is
reported, not hidden: the pass still exits successfully so the next queued experiment
can run.

Run it directly:

```bash
# Windows package:
trainer/runtime/python.exe trainer/test_generated.py \
  --checkpoint own-unet.pt --cache scenes_cache.npz --report quality.json

# Development checkout on macOS/Linux:
python3 trainer/test_generated.py \
  --checkpoint own-unet.pt --cache scenes_cache.npz --report quality.json
```

## Notes

- The public Cap3D/Objaverse shards are free but finite. Append-only growth and
  id identity make the library unbounded until those shards are exhausted; a local
  procedural source is the way to keep growing with no network. Do not train only on
  the app's own generator output without a real-data mix, or the model reinforces its
  own biases.
- The corpus cache is bundled with the installer for first run. A user's existing cache
  always wins over the bundled copy.
