"""Train StudioForge's spatial 3D model.

The original trainer is a 192-unit MLP over a flattened 32³ grid. It has no spatial
inductive bias and gets 0.30 held-out IoU from text alone. This trainer keeps the same
cached Cap3D/ABO corpus and text/image conditioning, but replaces the MLP with a small
conditional 3D U-Net: a 2D silhouette encoder, a text encoder, and a 3D decoder that
starts from a learned 4³ feature volume and upsamples to 32³.

It runs on the packaged CPU runtime, or on a system CUDA/DirectML PyTorch runtime when the
app finds one. The export format is identical; the device only changes how a pass computes.
It is not a TripoSG-scale model; it is the strongest spatial model that fits the local corpus
and hardware.

Improvements over the first run:
  - CUDA and DirectML are selected automatically, with a CPU fallback.
  - EMA weights are evaluated beside the raw weights; the better one is kept.
  - Token dropout teaches the text branch from partial prompts instead of only whole
    descriptions.
  - --minutes, --duty and --gpu-share let the app run a quiet pass without pinning the machine.
  - Best checkpoints and JSON exports are written atomically, and only when held-out
    image+text IoU actually improves.
  - A resumed pass also restores the AdamW moments and the weight EMA, so consecutive
    fifteen-minute passes accumulate instead of re-warming from scratch every time.
  - The held-out split is fixed by each scene's own identity, so scores measured after the
    library grows are still comparable with the checkpoint they are replacing.
  - An image+text improvement is refused when it costs text-only accuracy, because the app
    builds from the prompt alone far more often than from reference views.
  - New passes train in the canonical centred/scaled frame from one shared implementation, so a
    translated or rescaled scene is the same shape. A checkpoint records its frame and keeps
    using it, so an existing best checkpoint still scores exactly as it did.

Run:
    python trainer/train_unet.py --steps 12000 --batch 8
"""

from __future__ import annotations

import argparse
import atexit
import base64
import json
import math
import os
import re
import sys
import time
import zipfile
from datetime import datetime, timezone

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
from torch.utils.data import ConcatDataset, DataLoader

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import train_anywhere as data  # noqa: E402


GRID = 32
COLOUR_GRID = 16
BLOCK_GRID = 16
BLOCK_COLOUR = 8


def set_grid(grid: int) -> int:
    """Choose the occupancy resolution a process trains or evaluates.

    The architecture is fully convolutional in 3D, so every weight except the three
    resolution-shaped tensors (the constant, the prompt volume and the coarse prompt head)
    transfers between grids. Keeping the grid in one module global matches the existing
    trainer scripts and lets a 64³ checkpoint resume from a 32³ one instead of starting over.
    """
    global GRID, COLOUR_GRID
    value = int(grid)
    if value < 32 or value % 8 != 0 or value // 8 < 4:
        raise ValueError(f"grid must be a multiple of 8 and at least 32, got {value}")
    GRID = value
    # The colour head averages the decoder by 2, so its natural side is half the occupancy
    # grid: 16³ at 32 and 32³ at 64. This adds colour detail without any new convolution.
    COLOUR_GRID = value // 2
    return GRID


class FiLMBlock(nn.Module):
    def __init__(self, channels: int, condition: int):
        super().__init__()
        groups = 8 if channels % 8 == 0 else 4
        self.norm1 = nn.GroupNorm(groups, channels)
        self.conv1 = nn.Conv3d(channels, channels, 3, padding=1)
        self.norm2 = nn.GroupNorm(groups, channels)
        self.conv2 = nn.Conv3d(channels, channels, 3, padding=1)
        self.film = nn.Linear(condition, channels * 2)
        nn.init.zeros_(self.film.weight)
        nn.init.zeros_(self.film.bias)

    def forward(self, x: torch.Tensor, condition: torch.Tensor) -> torch.Tensor:
        h = self.conv1(F.silu(self.norm1(x), inplace=True))
        h = self.conv2(F.silu(self.norm2(h), inplace=True))
        scale, shift = self.film(condition)[:, :, None, None, None].chunk(2, dim=1)
        return x + h * (1.0 + scale) + shift


class TextFeatureHead(nn.Module):
    """Tiny prompt heads that predict the frozen image encoder's condition and spatial deltas.

    Trained by regression against the frozen image branch, without backprop through the 3D
    decoder. At text-only inference their predictions are added to the zero-image branch, so the
    frozen decoder gets image-like guidance from the prompt alone. The reference-image path never
    uses them.
    """

    def __init__(self, condition: int = 256, side: int = 4):
        super().__init__()
        self.cond = nn.Sequential(
            nn.Linear(condition, 256),
            nn.SiLU(),
            nn.Linear(256, condition),
        )
        self.spatial = nn.Sequential(
            nn.Linear(condition, 256),
            nn.SiLU(),
            nn.Linear(256, 64 * side * side),
        )


DEFAULT_COARSE_SCALE = 0.9
LEGACY_COARSE_SCALE = 0.5
COARSE_SCALE_MIN = 0.05
COARSE_SCALE_MAX = 2.0


def valid_coarse_scale(value: float) -> bool:
    return math.isfinite(value) and COARSE_SCALE_MIN <= value <= COARSE_SCALE_MAX


def saved_coarse_scale(saved: dict | None, default: float = LEGACY_COARSE_SCALE) -> float:
    """Read the prompt residual scale from a checkpoint; old files default to 0.5."""
    if not saved or saved.get("coarseScale") is None:
        return default
    value = float(saved["coarseScale"])
    if not valid_coarse_scale(value):
        raise ValueError(f"coarseScale {value} is outside {COARSE_SCALE_MIN}-{COARSE_SCALE_MAX}")
    return value


class SpatialModel(nn.Module):
    """Text + three silhouettes -> grid³ occupancy and 16³ colour."""

    def __init__(self, vocab: int = 606, condition: int = 256, base: int = 64,
                 grid: int | None = None):
        super().__init__()
        self.grid = int(grid or GRID)
        self.condition_width = condition
        self.base_side = self.grid // 8
        self.coarse_side = self.grid // 4
        self.text_feat = None
        self.embedding = nn.Embedding(vocab, 64, padding_idx=0)
        self.attention = nn.Linear(64, 1)
        nn.init.zeros_(self.attention.weight)
        nn.init.zeros_(self.attention.bias)
        self.text = nn.Sequential(nn.Linear(64, condition), nn.SiLU(), nn.Linear(condition, condition))
        # A prompt-conditioned coarse volume prior. FiLM can only rescale channels globally, so
        # the old text-only path collapsed toward one average blob. This low-rank projection
        # gives each prompt its own spatial code before the decoder expands to the full grid. The last
        # layer starts at zero, so an existing checkpoint resumes with exactly its old output.
        self.text_volume = nn.Sequential(
            nn.Linear(condition, 32),
            nn.SiLU(),
            nn.Linear(32, base * self.base_side ** 3),
        )
        nn.init.zeros_(self.text_volume[2].weight)
        nn.init.zeros_(self.text_volume[2].bias)
        # A directly supervised prompt-to-shape head. The feature prior above has to learn
        # through several upsampling blocks; this occupancy head gets its own coarse target
        # and is added back to the full-grid logits, so a caption cannot collapse to one average blob.
        self.text_coarse = nn.Sequential(
            nn.Linear(condition, 256),
            nn.SiLU(),
            nn.Linear(256, self.coarse_side ** 3),
        )
        nn.init.zeros_(self.text_coarse[2].weight)
        nn.init.zeros_(self.text_coarse[2].bias)
        # The coarse head is a residual prior, not a replacement for the decoder. Checkpoints and
        # app exports record the chosen value as coarseScale; 0.5 stays the default for older
        # files that predate the field. New training passes use 0.9 unless resumed.
        self.coarse_scale = LEGACY_COARSE_SCALE

        self.image = nn.Sequential(
            nn.Conv2d(3, 32, 3, stride=2, padding=1),
            nn.GroupNorm(8, 32),
            nn.SiLU(),
            nn.Conv2d(32, 64, 3, stride=2, padding=1),
            nn.GroupNorm(8, 64),
            nn.SiLU(),
            nn.Conv2d(64, 128, 3, stride=2, padding=1),
            nn.GroupNorm(8, 128),
            nn.SiLU(),
        )
        self.image_projection = nn.Linear(128, condition)
        # Keep the silhouette's layout, not only its average: a spatial map is added to the
        # learned constant so the decoder knows where the subject is in the frame.
        self.image_spatial = nn.Conv2d(128, base, 1)
        # Skip connections carry the input contours into every decoder resolution. Without them
        # the decoder only sees a 4x4 average and cannot recover thin legs, handles or horns.
        self.image_skip8 = nn.Conv2d(64, base // 2, 1)
        self.image_skip16 = nn.Conv2d(32, base // 4, 1)
        self.image_skip32 = nn.Conv2d(3, base // 4, 1)
        self.condition = nn.Sequential(nn.Linear(condition, condition), nn.SiLU())

        self.base = base
        self.constant = nn.Parameter(torch.zeros(1, base, self.base_side, self.base_side, self.base_side))
        nn.init.normal_(self.constant, 0.0, 0.02)
        self.block1 = FiLMBlock(base, condition)
        self.up1 = nn.ConvTranspose3d(base, base // 2, 4, stride=2, padding=1)
        self.block2 = FiLMBlock(base // 2, condition)
        self.up2 = nn.ConvTranspose3d(base // 2, base // 4, 4, stride=2, padding=1)
        self.block3 = FiLMBlock(base // 4, condition)
        self.up3 = nn.ConvTranspose3d(base // 4, base // 4, 4, stride=2, padding=1)
        self.block4 = FiLMBlock(base // 4, condition)
        self.occupancy = nn.Conv3d(base // 4, 1, 1)
        self.colour = nn.Conv3d(base // 4, 3, 1)

    def enable_text_feat(self) -> "TextFeatureHead":
        """Attach the optional prompt-to-image-feature heads (32³ layout only)."""
        if self.text_feat is None:
            if self.grid != 32:
                raise ValueError("text-feature heads are defined for the 32³ layout only")
            self.text_feat = TextFeatureHead(self.condition_width, self.grid // 8)
        return self.text_feat

    def load_state_dict(self, state_dict, strict: bool = True, assign: bool = False):
        """Load a checkpoint, adapting the three resolution-shaped tensors.

        Every convolution is resolution-agnostic; only the constant and the two prompt
        heads change size with the grid. A 32³ checkpoint can therefore initialize a 64³
        model: the constant is interpolated to the new grid, and the prompt heads start at
        their zero initialisation. Any other shape mismatch is still an error.

        A checkpoint with ``text_feat.*`` tensors attaches those heads on a 32³ model. On a
        different grid they are dropped, because the spatial delta map has a grid-specific shape.
        """
        if any(name.startswith("text_feat.") for name in state_dict):
            if self.grid == 32:
                self.enable_text_feat()
            else:
                state_dict = {name: tensor for name, tensor in state_dict.items()
                              if not name.startswith("text_feat.")}
        own = self.state_dict()
        adapted = {}
        for name, tensor in state_dict.items():
            if name not in own:
                adapted[name] = tensor
                continue
            if tensor.shape == own[name].shape:
                adapted[name] = tensor
                continue
            if name == "constant":
                source = tensor.reshape(1, self.base, tensor.shape[-3], tensor.shape[-2], tensor.shape[-1])
                adapted[name] = F.interpolate(
                    source.float(), size=(self.base_side, self.base_side, self.base_side),
                    mode="trilinear", align_corners=False,
                ).reshape(own[name].shape)
                continue
            if name == "text_volume.2.weight":
                # A prompt head is a spatial map, not an arbitrary matrix. Upsample its 4³/8³
                # map instead of throwing the learned text prior away when the grid changes.
                old = round((tensor.shape[0] / self.base) ** (1 / 3))
                width = tensor.shape[1]
                w = tensor.reshape(self.base, old, old, old, width).permute(0, 4, 1, 2, 3)
                w = w.reshape(-1, 1, old, old, old)
                new = round((own[name].shape[0] / self.base) ** (1 / 3))
                w = F.interpolate(w.float(), size=(new, new, new), mode="trilinear", align_corners=False)
                adapted[name] = w.reshape(self.base, width, new ** 3).permute(0, 2, 1).reshape(own[name].shape)
                continue
            if name == "text_volume.2.bias":
                old = round((tensor.shape[0] / self.base) ** (1 / 3))
                b = tensor.reshape(1, self.base, old, old, old)
                new = round((own[name].shape[0] / self.base) ** (1 / 3))
                b = F.interpolate(b.float(), size=(new, new, new), mode="trilinear", align_corners=False)
                adapted[name] = b.reshape(own[name].shape)
                continue
            if name == "text_coarse.2.weight":
                old = round(tensor.shape[0] ** (1 / 3))
                width = tensor.shape[1]
                w = tensor.reshape(old, old, old, width).permute(3, 0, 1, 2).unsqueeze(1)
                new = round(own[name].shape[0] ** (1 / 3))
                w = F.interpolate(w.float(), size=(new, new, new), mode="trilinear", align_corners=False)
                adapted[name] = w.squeeze(1).permute(1, 2, 3, 0).reshape(own[name].shape)
                continue
            if name == "text_coarse.2.bias":
                old = round(tensor.shape[0] ** (1 / 3))
                b = tensor.reshape(1, 1, old, old, old)
                new = round(own[name].shape[0] ** (1 / 3))
                b = F.interpolate(b.float(), size=(new, new, new), mode="trilinear", align_corners=False)
                adapted[name] = b.reshape(own[name].shape)
                continue
            if name.startswith("text_volume.") or name.startswith("text_coarse."):
                # Earlier layers of the prompt heads are grid-independent; a mismatch here is
                # not a resolution change and must not be silently dropped.
                raise RuntimeError(f"checkpoint tensor {name} has shape {tuple(tensor.shape)}, expected {tuple(own[name].shape)}")
            raise RuntimeError(f"checkpoint tensor {name} has shape {tuple(tensor.shape)}, expected {tuple(own[name].shape)}")
        state_dict = adapted
        # Checkpoints written before the text-volume branch have no text_volume.* tensors.
        # Missing only those leaves the new branch at its zero initialisation and reproduces
        # the old model exactly; any other mismatch is still a hard error.
        if strict:
            own = self.state_dict()
            allowed = {name for name in own if name.startswith("text_volume.") or name.startswith("text_coarse.")}
            missing = [name for name in own if name not in state_dict and name not in allowed]
            unexpected = [name for name in state_dict if name not in own]
            if missing or unexpected:
                return super().load_state_dict(state_dict, strict=True, assign=assign)
            return super().load_state_dict(state_dict, strict=False, assign=assign)
        return super().load_state_dict(state_dict, strict=False, assign=assign)

    def forward(self, tokens: torch.Tensor, image: torch.Tensor, return_coarse: bool = False,
                apply_coarse: bool = True, apply_feature: bool | None = None):
        # The public callers keep the two-output signature; training also asks for the coarse
        # logits so they can be supervised directly against an 8³ target. The coarse residual is
        # used only on the no-reference path; with a real silhouette the decoder already has the
        # detail and the prior must not perturb the reference result.

        use_feature = apply_coarse if apply_feature is None else apply_feature
        mask = tokens.ne(0)
        embedded = self.embedding(tokens)
        scores = self.attention(embedded).squeeze(-1).masked_fill(~mask, -1e4)
        weights = torch.softmax(scores, dim=1) * mask.float()
        weights = weights / weights.sum(1, keepdim=True).clamp(min=1.0)
        text = (embedded * weights.unsqueeze(-1)).sum(1)
        text = self.text(text)
        volume_prior = self.text_volume(text).reshape(-1, self.base, self.base_side, self.base_side, self.base_side)
        coarse_logits = self.text_coarse(text).reshape(-1, 1, self.coarse_side, self.coarse_side, self.coarse_side)
        raw_image = image.reshape(-1, 3, self.grid, self.grid)
        image16 = self.image[:3](raw_image)
        image8 = self.image[3:6](image16)
        feature = self.image[6:](image8)
        pixels = feature.mean((2, 3))
        condition_input = text + self.image_projection(pixels)
        spatial_map = self.image_spatial(feature)
        # The teacher predicts deltas from the zero-image branch only; never apply it on top of a
        # real silhouette (generated drafts can have apply_coarse=True together with an image).
        if (use_feature and self.text_feat is not None and not bool(raw_image.any())):
            side = self.grid // 8
            condition_input = condition_input + self.text_feat.cond(text)
            spatial_map = spatial_map + self.text_feat.spatial(text).reshape(-1, 64, side, side)
        condition = self.condition(condition_input)
        spatial = spatial_map.unsqueeze(2).expand(-1, -1, self.base_side, -1, -1)
        x = self.block1(self.constant.expand(tokens.shape[0], -1, -1, -1, -1) + spatial + volume_prior, condition)
        skip8 = self.image_skip8(image8).unsqueeze(2).expand(-1, -1, self.grid // 4, -1, -1)
        x = self.block2(self.up1(x) + skip8, condition)
        skip16 = self.image_skip16(image16).unsqueeze(2).expand(-1, -1, self.grid // 2, -1, -1)
        x = self.block3(self.up2(x) + skip16, condition)
        skip32 = self.image_skip32(raw_image).unsqueeze(2).expand(-1, -1, self.grid, -1, -1)
        x = self.block4(self.up3(x) + skip32, condition)
        occupancy = self.occupancy(x)
        if apply_coarse:
            occupancy = occupancy + self.coarse_scale * F.interpolate(coarse_logits, size=self.grid, mode="nearest")
        colour = self.colour(F.avg_pool3d(x, 2))
        if return_coarse:
            return occupancy, colour, coarse_logits
        return occupancy, colour


def projection_loss(logits: torch.Tensor, image: torch.Tensor) -> torch.Tensor:
    """Match the generated volume's front/right silhouettes to the input reference."""
    probability = torch.sigmoid(logits)
    # The trainer's silhouette() flips rows after projecting, so preserve that convention.
    front = probability.max(dim=4).values.squeeze(1).permute(0, 2, 1).flip(1)
    # The right camera looks down X, so collapse X and keep (Z, Y), matching
    # silhouette(transpose(occ, (1, 2, 0))). Collapsing Y here compared a top-down view with the
    # side target and taught the network the wrong projection.
    right = probability.max(dim=2).values.squeeze(1).permute(0, 2, 1).flip(1)
    target = image.reshape(-1, 3, GRID, GRID)
    keep = (target.abs().sum((1, 2, 3)) > 0).float()
    if keep.sum() == 0:
        return probability.sum() * 0.0
    error = ((front - target[:, 0]) ** 2).mean((1, 2)) + ((right - target[:, 1]) ** 2).mean((1, 2))
    return (error * keep).sum() / keep.sum()


def coarse_occupancy_loss(logits: torch.Tensor, truth: torch.Tensor) -> torch.Tensor:
    """Unweighted coarse BCE + Dice; this calibrates the prompt's 8³ shape prior."""
    bce = F.binary_cross_entropy_with_logits(logits, truth)
    probability = torch.sigmoid(logits)
    intersection = (probability * truth).sum((1, 2, 3, 4))
    dice = (2 * intersection + 1) / (probability.sum((1, 2, 3, 4)) + truth.sum((1, 2, 3, 4)) + 1)
    return bce + 2.0 * (1 - dice).mean()


def occupancy_loss(logits: torch.Tensor, truth: torch.Tensor) -> torch.Tensor:

    positive = truth > 0.5
    weight = torch.where(positive, torch.full_like(truth, 4.0), torch.ones_like(truth))
    stable = torch.clamp(-logits, min=0) + torch.log1p(torch.exp(-torch.abs(logits)))
    bce = ((stable + (1.0 - truth) * logits) * weight).mean()
    probability = torch.sigmoid(logits)
    intersection = (probability * truth).sum((1, 2, 3, 4))
    dice = (2 * intersection + 1) / (probability.sum((1, 2, 3, 4)) + truth.sum((1, 2, 3, 4)) + 1)
    # A stronger Dice term calibrates the predicted volume. The shipped text path produced
    # 7,106 occupied voxels for 3,151 truth voxels; improving overlap while shrinking the blob
    # requires calibration, not just more BCE.
    return bce + 3.0 * (1 - dice).mean()


def colour_loss(logits: torch.Tensor, truth: torch.Tensor) -> torch.Tensor:
    probability = torch.sigmoid(logits)
    mask = truth.sum(1, keepdim=True) > 0.01
    mask = mask.expand_as(truth)
    return (((probability - truth) ** 2) * mask).sum() / (mask.sum() + 1e-6)


def configure_data(cache: str, frame: str = data.FRAME_LEGACY):
    data.set_frame(frame)
    data.ARGS = argparse.Namespace(
        cache=cache,
        grid=GRID,
        hidden=192,
        embed=64,
        image_size=GRID,
        image_channels=3,
        texture_width=32,
        texture_height=16,
    )
    data.TEXTS = []
    data.BLOCK_GRID, data.BLOCK_COLOUR = BLOCK_GRID, BLOCK_COLOUR


def build_dataset(cache: str, aug: int, frame: str = data.FRAME_LEGACY):
    _require_cache_grid(cache)
    configure_data(cache, frame)
    occupancy, colour, texts = data.load_cache()
    data.TEXTS = texts
    tokeniser = data.Tokeniser(data.build_vocab(512), 512)
    return occupancy, colour, texts, tokeniser


def build_store(cache: str, frame: str = data.FRAME_LEGACY):
    """Lazy corpus for ordinary passes: no full-corpus RAM copy."""
    _require_cache_grid(cache)
    configure_data(cache, frame)
    tokeniser = data.Tokeniser(data.build_vocab(512), 512)
    store = data.open_scene_store(cache, tokeniser)
    return store, tokeniser


def _require_cache_grid(cache: str) -> None:
    """Refuse to train a grid the cache cannot supply.

    A 32³ corpus opened by a 64³ run used to fail later inside a reshape, after the corpus
    had already been read. The trainer should say exactly which cache to prepare instead.
    """
    try:
        summary = data.cache_summary(cache)
    except Exception:
        return
    if not summary:
        return
    shape = tuple(int(part) for part in summary.get("grid_shape", ()))
    if shape and shape != (GRID, GRID, GRID):
        raise SystemExit(
            f"cache {cache} is {shape[0]}³, but --grid {GRID} needs a {GRID}³ cache. "
            f"Prepare one with: python trainer/train_anywhere.py --prepare-only --grid {GRID} "
            f"--cache {cache}"
        )


FOCUS_STOPWORDS = {
    "a", "an", "the", "of", "with", "and", "or", "for", "in", "on", "to", "from", "by",
    "this", "that", "into", "over", "under", "very", "made", "make", "style", "low",
    "poly", "3d", "model", "object", "royalty", "free", "high", "quality", "detailed",
}


def prompt_terms(text: str) -> list[str]:
    """Content words used to find corpus scenes that already contain the prompt's subject."""
    words = re.findall(r"[a-z0-9]{3,}", str(text).lower())
    return [word for word in words if word not in FOCUS_STOPWORDS][:16]


def stable_validation_split(identities, fraction: float, cap: int, seed: int, frame: str = "legacy"):
    """Hold scenes out by their own identity instead of their position in a shuffle.

    The library grows between passes on this PC, and a permutation over the current count moved
    every existing scene to a different side each time a refresh appended rows. Two passes then
    measured "best" on different scenes, so a checkpoint could be kept, replaced or refused for
    reasons that had nothing to do with its weights. A row's identity fixes its side for good:
    appended rows join one side or the other without disturbing the rows already held out.

    Returns the held-out indices, the training indices and a short signature of the split. The
    signature is stored in the checkpoint, so scores recorded against a different split are never
    treated as comparable.
    """
    count = len(identities)
    if count < 2:
        return np.zeros(0, dtype=np.int64), np.arange(count, dtype=np.int64), "00000000"
    fraction = min(0.5, max(0.005, float(fraction)))
    threshold = max(1, int(round(fraction * 10_000)))
    hashes = [data.fnv1a(f"{seed}:{index}\x1f{text}") for index, text in enumerate(identities)]
    ordered = sorted(range(count), key=lambda index: (hashes[index], index))
    held = [index for index in ordered if hashes[index] % 10_000 < threshold][: max(1, int(cap))]
    # A first run or a smoke test has too few rows to honour the share. The lowest-hash rows are
    # still deterministic, and at least one row always stays in training.
    minimum = min(count - 1, max(1, min(int(cap), max(4, int(round(count * fraction))))))
    if len(held) < minimum:
        held = ordered[:minimum]
    held_set = set(held)
    val_indices = np.asarray(sorted(held_set), dtype=np.int64)
    train_indices = np.asarray([index for index in range(count) if index not in held_set], dtype=np.int64)
    # The frame changes every target, so it belongs in the signature: a checkpoint measured on a
    # different frame is rescored instead of being compared. Legacy signatures are left exactly as
    # they were, so a checkpoint trained before the frame existed still matches its split.
    payload = ",".join(str(index) for index in val_indices)
    if frame != data.FRAME_LEGACY:
        payload = f"{frame}|{payload}"
    signature = format(data.fnv1a(payload), "08x")
    return val_indices, train_indices, signature


TRAINING_TARGETS = ("forge",)


def parse_targets(value: str) -> list[str]:
    """Read --targets. Forge 3D is the single 3D modeler target; library data is not separate."""
    targets = [part.strip().lower() for part in str(value).split(",") if part.strip()]
    unknown = [target for target in targets if target not in TRAINING_TARGETS]
    if unknown:
        raise SystemExit(f"unknown training target(s): {', '.join(unknown)}; use forge")
    if not targets:
        raise SystemExit("at least one training target is required")
    return list(dict.fromkeys(targets))


def load_focus_pack(path: str, prompt: str, frame: str = data.FRAME_LEGACY) -> tuple[np.ndarray, np.ndarray]:
    """Read the planner target the app wrote for this exact prompt."""
    with open(path, encoding="utf8") as handle:
        payload = json.load(handle)
    if payload.get("kind") != "studioforge-focus-scene":
        raise ValueError("not a StudioForge focus scene")
    if str(payload.get("prompt", "")).strip().lower() != prompt.strip().lower():
        raise ValueError("focus scene belongs to a different prompt")
    occupancy = np.frombuffer(base64.b64decode(payload["occupancy"]), dtype=np.uint8)
    expect = GRID ** 3
    if occupancy.size != expect:
        raise ValueError(f"focus occupancy has {occupancy.size} cells, expected {expect}")
    colour = np.frombuffer(base64.b64decode(payload["colours"]), dtype=np.float32)
    colour_expect = COLOUR_GRID ** 3 * 3
    if colour.size != colour_expect:
        raise ValueError(f"focus colour has {colour.size} values, expected {colour_expect}")
    occupancy = occupancy.reshape(GRID, GRID, GRID)
    colour = colour.reshape(COLOUR_GRID, COLOUR_GRID, COLOUR_GRID, 3)
    if frame == data.FRAME_CENTRED:
        # The app plans this target in its own frame; the shared rule maps it into the frame this
        # pass trains in, exactly like every corpus sample.
        occupancy, colour = data.canonical_volume(occupancy, colour)
    return np.asarray(occupancy, dtype=np.float32), np.asarray(colour, dtype=np.float32)


def use_channels_last_3d(model: nn.Module) -> None:
    """Keep the same weights, but let oneDNN use its faster NHWDC convolution path."""
    for module in model.modules():
        if isinstance(module, (nn.Conv3d, nn.ConvTranspose3d)):
            module.weight.data = module.weight.data.to(memory_format=torch.channels_last_3d)
            if module.bias is not None:
                module.bias.data = module.bias.data.contiguous()
        elif isinstance(module, nn.Conv2d):
            module.weight.data = module.weight.data.contiguous(memory_format=torch.channels_last)
            if module.bias is not None:
                module.bias.data = module.bias.data.contiguous()
    if isinstance(getattr(model, "constant", None), torch.Tensor):
        model.constant.data = model.constant.data.to(memory_format=torch.channels_last_3d)


def select_device(mode: str, gpu_share: int) -> tuple[torch.device, str, str]:
    """Pick the fastest available runtime without making a GPU mandatory."""
    share = min(100, max(1, int(gpu_share)))
    if mode in ("auto", "cuda") and torch.cuda.is_available() and torch.cuda.device_count() > 0:
        try:
            torch.cuda.set_device(0)
            if share < 100:
                # The U-Net is small, but a 5% VRAM slice can be too small for its activation
                # buffers. Keep a floor that fits the model; the duty cycle supplies the budget.
                torch.cuda.set_per_process_memory_fraction(max(0.2, share / 100.0), 0)
            name = torch.cuda.get_device_name(0)
            torch.backends.cuda.matmul.allow_tf32 = True
            torch.backends.cudnn.allow_tf32 = True
            torch.backends.cudnn.benchmark = True
            try:
                torch.set_float32_matmul_precision("high")
            except (RuntimeError, ValueError, AttributeError):
                pass
            return torch.device("cuda:0"), name, "cuda"
        except Exception as error:
            if mode == "cuda":
                raise SystemExit(f"CUDA was requested but could not be opened: {error}")
            print(f"CUDA unavailable ({error}); trying another runtime", flush=True)
    if mode == "cuda":
        raise SystemExit("CUDA was requested but this Python has no usable CUDA device")
    if mode in ("auto", "directml"):
        try:
            import torch_directml  # type: ignore

            if torch_directml.device_count() > 0:
                name = str(torch_directml.device_name(0) or "").replace("\x00", "").strip() or "DirectML GPU"
                return torch_directml.device(), name, "directml"
        except Exception:
            pass
    if mode == "directml":
        raise SystemExit("DirectML was requested but torch_directml has no device")
    return torch.device("cpu"), "CPU", "cpu"


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--cache", default=os.path.join(os.environ.get("LOCALAPPDATA", "."), "StudioForge", "trainer", "scenes_cache.npz"))
    parser.add_argument("--out", default=os.path.join(os.environ.get("LOCALAPPDATA", "."), "StudioForge", "trainer", "own-unet.pt"))
    parser.add_argument("--export-json", default="", help="also write a pure JSON model the app can import")
    parser.add_argument("--label", default="", help="internal run label for the training board")
    parser.add_argument("--display-name", default="", help="opt-in public contributor name; blank means Anonymous")
    parser.add_argument("--provider", default="local", help="provider label written into run-status.json")
    parser.add_argument("--no-status", action="store_true", help="skip writing run-status.json")
    parser.add_argument("--vocab", default=os.path.join(os.path.dirname(os.path.abspath(__file__)), "vocab.json"))
    parser.add_argument("--steps", type=int, default=12000)
    parser.add_argument("--batch", type=int, default=8)
    parser.add_argument("--lr", type=float, default=8e-4)
    parser.add_argument("--targets", default="forge",
                        help="kept for compatibility; Forge 3D is the only 3D target and trains on every scene")
    parser.add_argument("--val-fraction", type=float, default=0.05)
    parser.add_argument("--eval-every", type=int, default=500)
    parser.add_argument("--threads", type=int, default=max(1, (os.cpu_count() or 4) - 2))
    parser.add_argument("--device", choices=["auto", "cpu", "cuda", "directml"], default="auto",
                        help="auto uses CUDA, then DirectML, then CPU")
    parser.add_argument("--gpu-share", type=int, default=100, help="percent of this GPU's memory the run may use")
    parser.add_argument("--amp", choices=["auto", "off"], default="auto", help="autocast on a CUDA GPU")
    parser.add_argument("--resume", default="")
    parser.add_argument("--init-from-model", default="", help="continue from the installed own-model.json when no .pt checkpoint exists")
    parser.add_argument("--stop-file", default="", help="stop after the next step when this marker exists, then validate and save")
    parser.add_argument("--run-marker", default="", help="write this process's PID while the pass runs; the app uses it to avoid a duplicate trainer")
    parser.add_argument("--minutes", type=float, default=0, help="wall-clock budget for this pass; 0 means no limit")
    parser.add_argument("--duty", type=float, default=1.0, help="fraction of wall-clock time spent training, 0.05–1")
    parser.add_argument("--ema-decay", type=float, default=0.999, help="EMA decay; 0 disables EMA")
    parser.add_argument("--ema-every", type=int, default=4, help="update EMA every N steps; decay is rescaled to preserve its horizon")
    parser.add_argument("--token-dropout", type=float, default=0.05, help="drop individual prompt tokens while training")
    parser.add_argument("--short-prompt", type=float, default=0.35,
                        help="share of samples trained on a clipped, user-length version of the public caption")
    parser.add_argument("--text-dropout", type=float, default=0.10, help="drop the whole prompt for this fraction of a batch")
    parser.add_argument("--image-dropout", type=float, default=0.40,
                        help="drop the reference image for this fraction of a batch; text-only builds are the common case")
    parser.add_argument("--text-consistency", type=float, default=0.65,
                        help="weight for training the prompt-only path against the full image+prompt path on every step")
    parser.add_argument("--coarse-weight", type=float, default=1.0,
                        help="weight for the prompt-to-8³ occupancy head")
    parser.add_argument("--projection-weight", type=float, default=0.5)
    parser.add_argument("--anchor-weight", type=float, default=0.0,
                        help="pull long real captions toward the pass's starting predictions")
    parser.add_argument("--anchor-min-tokens", type=int, default=6,
                        help="in-batch anchor only: captions with fewer tokens are treated as short "
                             "prompts and skipped; --anchor-real-cache anchors every real row")
    parser.add_argument("--anchor-real-cache", default="",
                        help="real-caption cache used as a separate anchor stream, so every real prompt "
                             "(including short ones) stays close to the starting model; needs --anchor-weight")
    parser.add_argument("--anchor-real-batch", type=int, default=4,
                        help="batch for the separate real-caption anchor stream")
    parser.add_argument("--text-guard", type=float, default=0.003,
                        help="largest text-only IoU drop a checkpoint may accept")
    parser.add_argument("--select-text-weight", type=float, default=0.65,
                        help="share of the text-only score in checkpoint selection; text is the common app path")
    parser.add_argument("--focus-prompt", default="", help="train one user-supplied prompt toward a planned target")
    parser.add_argument("--focus-file", default="", help="planned focus scene written by the app (focus-scene.json)")
    parser.add_argument("--focus-scenes", type=int, default=96, help="matching corpus scenes to mix with the planned target")
    parser.add_argument("--focus-rehearsal", type=float, default=0.6, help="share of general scenes kept in a focused pass")
    parser.add_argument("--focus-guard", type=float, default=0.002, help="largest general-IoU drop a focused pass may accept")
    parser.add_argument("--test-report", default="", help="write automatic quality checks after the pass")
    parser.add_argument("--test-samples", type=int, default=8)
    parser.add_argument("--test-min-iou", type=float, default=0.45)
    parser.add_argument("--test-min-view-iou", type=float, default=0.45)
    parser.add_argument("--test-max-colour", type=float, default=0.30)
    parser.add_argument("--freeze-non-image", action="store_true",
                        help="train only the silhouette tower; every text/decoder weight keeps the value it resumed with")
    parser.add_argument("--freeze-text", action="store_true",
                        help="keep the text encoder and word embeddings fixed; the shared decoder can still learn Roblox geometry")
    parser.add_argument("--grid", type=int, default=32,
                        help="occupancy resolution; 64 is the high-detail model")
    parser.add_argument("--frame", choices=["auto", "centred", "legacy"], default="auto",
                        help="voxel frame for new passes; a resumed checkpoint keeps its own")
    parser.add_argument("--coarse-scale", type=float, default=None,
                        help="prompt residual multiplier; fresh passes default 0.9, resumed checkpoints keep their saved value")
    parser.add_argument("--seed", type=int, default=1234)
    parser.add_argument("--smoke", action="store_true")
    args = parser.parse_args()
    if args.coarse_scale is not None and not valid_coarse_scale(args.coarse_scale):
        parser.error(f"--coarse-scale must be between {COARSE_SCALE_MIN} and {COARSE_SCALE_MAX}")
    if args.anchor_real_cache and args.anchor_weight <= 0:
        raise SystemExit(
            "--anchor-real-cache needs --anchor-weight above 0; without a teacher there is nothing to anchor to"
        )

    def remove_run_marker() -> None:
        if not args.run_marker:
            return
        try:
            os.remove(args.run_marker)
        except OSError:
            pass

    if args.run_marker:
        try:
            with open(args.run_marker, "w", encoding="utf8") as marker:
                json.dump({"pid": os.getpid(), "started": time.time()}, marker)
            atexit.register(remove_run_marker)
        except OSError:
            pass

    if args.steps < 1:
        raise SystemExit("--steps must be at least 1")
    args.duty = min(1.0, max(0.01, args.duty))
    args.gpu_share = min(100, max(1, int(args.gpu_share)))
    device, gpu_name, backend = select_device(args.device, args.gpu_share)
    torch.manual_seed(args.seed)
    np.random.seed(args.seed)
    if backend == "cuda":
        torch.cuda.manual_seed_all(args.seed)
    torch.set_num_threads(max(1, args.threads))
    try:
        torch.set_num_interop_threads(1)
    except (RuntimeError, ValueError):
        pass
    # Convolution activations should not spend time preserving denormals on a CPU trainer.
    if backend == "cpu":
        try:
            torch.set_flush_denormal(True)
        except (RuntimeError, ValueError):
            pass
    print(f"device {device} · gpu {gpu_name} · gpu share {args.gpu_share}% · threads {args.threads}", flush=True)

    # A checkpoint keeps the voxel frame it was trained with, so an existing best checkpoint still
    # loads and reproduces the held-out score it recorded. A fresh pass starts in the canonical
    # frame; --frame pins either one explicitly.
    resume_payload: dict = {}
    if args.resume and os.path.exists(args.resume):
        resume_payload = torch.load(args.resume, map_location="cpu", weights_only=False)
    # A checkpoint fixes its own grid: opening a 64³ checkpoint as 32³ would silently mismatch
    # every target and tensor. A fresh pass takes the requested grid explicitly.
    set_grid(int(resume_payload.get("grid", args.grid)))

    def resolve_frame() -> str:
        recorded = resume_payload.get("frame")
        if isinstance(recorded, str) and recorded:
            return data.set_frame(recorded)
        if resume_payload:
            # A checkpoint from before the frame was recorded was trained on the library's own
            # frame. Treating it as canonical would change every target and its held-out score,
            # so a resumed lineage always keeps the frame it was trained with.
            return data.set_frame(data.FRAME_LEGACY)
        if args.init_from_model and os.path.exists(args.init_from_model):
            try:
                with open(args.init_from_model, encoding="utf8") as handle:
                    meta = json.load(handle).get("meta") or {}
                recorded = meta.get("frame")
                if isinstance(recorded, str) and recorded:
                    return data.set_frame(recorded)
            except (OSError, ValueError, AttributeError):
                pass
        return data.set_frame(data.FRAME_CENTRED if args.frame == "auto" else args.frame)

    frame = resolve_frame()
    print(f"voxel frame {frame}", flush=True)

    if args.coarse_scale is not None:
        coarse_scale = float(args.coarse_scale)
    elif resume_payload:
        try:
            coarse_scale = saved_coarse_scale(resume_payload)
        except ValueError as error:
            raise SystemExit(str(error))
    else:
        coarse_scale = DEFAULT_COARSE_SCALE

    focus_prompt = args.focus_prompt.strip().replace("  ", " ")
    # Prompt passes need to score caption matches over the corpus, so they keep the array path.
    # Ordinary contribution passes have no prompt search and use the disk-backed store instead;
    # their memory stays flat as the corpus grows.
    if focus_prompt:
        occupancy, colour, texts, tokeniser = build_dataset(args.cache, 8, frame)
        store = None
    else:
        store, tokeniser = build_store(args.cache, frame)
        occupancy = colour = None
        texts = []
    focus_index: int | None = None
    if focus_prompt and args.focus_file:
        try:
            focus_occ, focus_colour = load_focus_pack(args.focus_file, focus_prompt, frame)
            occupancy = np.concatenate([occupancy, focus_occ[None]], axis=0)
            colour = np.concatenate([colour, focus_colour[None]], axis=0)
            texts = texts + [focus_prompt]
            data.TEXTS = texts
            focus_index = len(texts) - 1
            print(f"focus target loaded from {args.focus_file}", flush=True)
        except Exception as error:
            print(f"ignored focus target {args.focus_file}: {error}", flush=True)
    scenes = len(store) if store is not None else len(occupancy)
    started_iso = datetime.now(timezone.utc).isoformat()
    status_path = os.path.join(
        os.path.dirname(os.path.abspath(args.export_json or args.out)),
        "run-status.json",
    )

    focus_matches = 0

    def write_status(total_step: int, loss_value: float | None, rate_value: float, note: str = "") -> None:
        """Small status file beside the export; the Training board and leaderboard discover it."""
        if args.no_status:
            return
        payload = {
            "kind": "studioforge-run",
            "label": args.label or "Anonymous",
            "displayName": (args.display_name or "").strip()[:32],
            "provider": args.provider,
            "gpu": gpu_name if backend != "cpu" else "CPU",
            "gpus": max(1, torch.cuda.device_count()) if backend == "cuda" else 1,
            "device": backend,
            "steps": int(total_step),
            "smooth": round(float(loss_value), 4) if loss_value is not None and math.isfinite(loss_value) else None,
            "block": None,
            "scenes": int(scenes),
            "targets": list(targets),
            "sourceCounts": dict(selected_counts),
            "rate": round(float(rate_value), 2),
            "batch": int(args.batch),
            "samplesPerSec": round(float(rate_value) * args.batch, 1),
            "amp": amp_label,
            "duty": round(float(args.duty), 3),
            "cpuThreads": int(args.threads),
            "updated": datetime.now(timezone.utc).isoformat(),
            "started": started_iso,
            "modelPath": os.path.abspath(args.export_json or args.out),
            "focusPrompt": focus_prompt,
            "focusMatches": int(focus_matches),
            "shortPrompt": round(float(args.short_prompt), 3),
            "imageDropout": round(float(args.image_dropout), 3),
            "textConsistency": round(float(args.text_consistency), 3),
            "selectTextWeight": round(float(args.select_text_weight), 3),
            "note": note,
        }
        try:
            temporary = status_path + ".tmp"
            with open(temporary, "w", encoding="utf8") as handle:
                json.dump(payload, handle)
            os.replace(temporary, status_path)
        except OSError:
            pass

    print(f"scenes {scenes:,} · grid {GRID}³ · device {device} · gpu {gpu_name} · threads {args.threads}", flush=True)

    rng = np.random.default_rng(args.seed)
    summary = None
    if store is not None:
        try:
            summary = data.cache_summary(args.cache)
        except Exception:
            summary = None
    caption_texts = [str(text) for text in (summary["texts"] if summary else texts)]
    # Split and report by source identity, not by caption. Many Roblox scenes share a caption
    # such as "a green bush"; using the caption made them one identity and hid their held-out
    # rows. The caption list stays separate for short-prompt augmentation.
    identities = data.scene_identities(
        summary, caption_texts if len(caption_texts) == scenes else [str(index) for index in range(scenes)]
    )
    val_indices, train_indices, val_signature = stable_validation_split(
        identities, args.val_fraction, 512, args.seed, frame)
    targets = parse_targets(args.targets)
    scenes = len(train_indices) + len(val_indices)
    if scenes == 0:
        raise SystemExit("no 3D training scenes found; add Forge 3D games or scene packs")
    selected_counts = {"forge": scenes}
    print(
        f"validation {len(val_indices):,} held out of {scenes:,} selected scenes · split {val_signature} · "
        f"targets {','.join(targets)}",
        flush=True,
    )
    print(f"selected data · Forge 3D {scenes:,} scenes", flush=True)
    # The planned target must be trained on, never used as a general validation scene.
    if focus_index is not None:
        val_indices = val_indices[val_indices != focus_index]
        if focus_index not in train_indices:
            train_indices = np.append(train_indices, focus_index)

    focus_related: list[int] = []
    focus_val_indices: list[int] = []
    focus_train_indices: list[int] = []
    focus_tokens: list[int] = []
    if focus_prompt:
        terms = prompt_terms(focus_prompt)
        scored: list[tuple[int, int]] = []
        for index in train_indices.tolist():
            if index == focus_index:
                continue
            words = set(re.findall(r"[a-z0-9]{3,}", texts[index].lower()))
            score = sum(1 for term in terms if term in words)
            # An exact phrase is a stronger match than the same words scattered in a description.
            if len(terms) > 1 and " ".join(terms[:4]) in texts[index].lower():
                score += 2
            if score > 0:
                scored.append((index, score))
        scored.sort(key=lambda row: (-row[1], row[0]))
        focus_related = [index for index, _ in scored[: max(1, args.focus_scenes)]]
        focus_matches = len(focus_related)
        if len(focus_related) >= 8:
            held = max(1, int(round(len(focus_related) * 0.2)))
            focus_val_indices = focus_related[:held]
            focus_related = focus_related[held:]
        elif focus_related:
            # Too few neighbours to hold one out cleanly; still use them for the prompt target.
            focus_val_indices = focus_related[-1:]
            focus_related = focus_related[:-1]
        focus_train_indices = focus_related + ([focus_index] if focus_index is not None else [])
        if focus_index is not None and not focus_val_indices:
            # A plan-only prompt has no held-out neighbour. Report fit on the plan instead of
            # pretending it is a validation scene.
            focus_val_indices = [focus_index]
        # Always include the planned target in the prompt score. Related scenes are useful
        # evidence, but the target is what the planner will build for this wording; scoring only
        # an unrelated held-out neighbour made a good target look like a bad prompt (and could
        # reject the checkpoint that learned it).
        focus_eval_indices = list(dict.fromkeys(focus_val_indices + ([focus_index] if focus_index is not None else [])))
        print(
            f"focus prompt “{focus_prompt}” · {focus_matches} matching scenes · "
            f"target {'plan' if focus_index is not None else 'corpus only'}",
            flush=True,
        )
        focus_tokens = tokeniser.encode(focus_prompt)

    if focus_prompt and focus_train_indices:
        focus_data = data.Scenes(occupancy, colour, tokeniser, 8, focus_train_indices, None, override_tokens=focus_tokens, blocks=False)
        # Keep a real share of general scenes so a focused correction does not turn the model into
        # a one-prompt special case. Focus is 8 augmented copies, hence the ratio conversion.
        focus_size = len(focus_train_indices) * 8
        rehearsal_ratio = min(0.8, max(0.05, args.focus_rehearsal))
        rehearsal_count = max(1, int(round(focus_size * rehearsal_ratio / max(1e-6, 1 - rehearsal_ratio))))
        general_pool = [int(index) for index in train_indices if index != focus_index]
        rehearsal_count = min(rehearsal_count, len(general_pool))
        rehearsal_indices = rng.choice(general_pool, size=rehearsal_count, replace=False) if rehearsal_count else []
        rehearsal_data = data.Scenes(occupancy, colour, tokeniser, 1, rehearsal_indices, None, blocks=False)
        train_data = ConcatDataset([focus_data, rehearsal_data])
        print(f"focus train {len(focus_train_indices):,} scenes (+{rehearsal_count:,} rehearsal)", flush=True)
    else:
        train_data = data.Scenes(occupancy, colour, tokeniser, 8, train_indices, None, blocks=False, store=store,
                                 captions=caption_texts, short_prompt=args.short_prompt)

    val_data = data.Scenes(occupancy, colour, tokeniser, 1, val_indices, None, blocks=False, store=store)
    pin_memory = backend == "cuda"
    train_loader = DataLoader(
        train_data,
        batch_size=args.batch,
        shuffle=True,
        drop_last=True,
        num_workers=0,
        pin_memory=pin_memory,
    )
    # Validation has no backward pass, so a larger batch amortizes the 3D convolution setup and
    # shortens the pause between training steps.
    val_batch = max(1, min(max(args.batch, 16), max(1, len(val_indices))))
    val_loader = DataLoader(val_data, batch_size=max(1, val_batch), shuffle=False,
                            num_workers=0, pin_memory=pin_memory)
    focus_loader = None
    if focus_prompt and focus_eval_indices:
        focus_val_data = data.Scenes(occupancy, colour, tokeniser, 1, focus_eval_indices, None, override_tokens=focus_tokens, blocks=False)
        focus_loader = DataLoader(focus_val_data, batch_size=max(1, min(max(args.batch, 16), len(focus_eval_indices))),
                                  shuffle=False, num_workers=0, pin_memory=pin_memory)
        print(f"focus evaluation {len(focus_eval_indices):,} scenes", flush=True)

    model = SpatialModel(grid=GRID).to(device)
    model.coarse_scale = coarse_scale
    print(f"parameters {sum(p.numel() for p in model.parameters()):,} · coarse scale {model.coarse_scale:g}", flush=True)
    resumed_score: float | None = None
    resumed_text = 0.0
    resumed_step = 0
    resumed_signature = ""
    initial_revision = 0
    if resume_payload:
        model.load_state_dict(resume_payload["model"])
        resumed_step = int(resume_payload.get("step", 0))
        resumed_score = float(resume_payload.get("imageIou", 0)) or None
        resumed_text = float(resume_payload.get("textIou", 0))
        resumed_signature = str(resume_payload.get("valSignature") or "")
        print(f"resumed {args.resume} at step {resumed_step:,} · image+text IoU {resumed_score or 0:.4f}", flush=True)
    elif args.init_from_model and os.path.exists(args.init_from_model):
        # A fresh PC has the bundled spatial JSON but no training checkpoint. Continue from those
        # weights instead of throwing away the 7,000 steps the app already ships with.
        try:
            from export_unet import ORDER
            with open(args.init_from_model, encoding="utf8") as handle:
                payload = json.load(handle)
            if payload.get("arch") != "spatial-unet":
                print(f"ignored {args.init_from_model}: not a spatial U-Net model", flush=True)
            else:
                source_grid = int(payload.get("grid", 32))
                source = SpatialModel(grid=source_grid)
                order = list(ORDER)
                if payload.get("textVolume") is False:
                    order = [name for name in order if not name.startswith("text_volume.")]
                if payload.get("textCoarse") is False:
                    order = [name for name in order if not name.startswith("text_coarse.")]
                if payload.get("textFeat") is True and source_grid == 32:
                    source.enable_text_feat()
                elif payload.get("textFeat") is not True:
                    order = [name for name in order if not name.startswith("text_feat.")]
                raw = base64.b64decode(payload["weights"])
                values = np.frombuffer(raw, dtype=np.float32)
                state = source.state_dict()
                offset = 0
                loaded = {}
                for name in order:
                    tensor = state[name]
                    count = tensor.numel()
                    if offset + count > values.size:
                        raise ValueError("model is shorter than its declared weights")
                    loaded[name] = torch.from_numpy(values[offset:offset + count].copy()).reshape(tensor.shape)
                    offset += count
                if offset != values.size:
                    raise ValueError(f"model has {values.size - offset} unused values")
                source.load_state_dict(loaded)
                # Adapt the 32³ constant and resample the resolution-shaped prompt maps when the
                # target is a different grid; every other weight transfers exactly.
                model.load_state_dict(source.state_dict())
                meta = payload.get("meta") or {}
                if args.coarse_scale is None and not resume_payload:
                    raw_scale = payload.get("coarseScale")
                    if raw_scale is None:
                        # JSON without the field was trained with the legacy 0.5 coefficient.
                        coarse_scale = LEGACY_COARSE_SCALE
                    else:
                        coarse_scale = float(raw_scale)
                        if not valid_coarse_scale(coarse_scale):
                            raise ValueError(f"invalid coarseScale {coarse_scale}")
                    model.coarse_scale = coarse_scale
                resumed_step = int(meta.get("steps", 0))
                resumed_score = float(meta.get("imageIou", 0)) or None
                resumed_text = float(meta.get("textIou", 0))
                initial_revision = int(meta.get("modelRevision", 0) or 0)
                print(f"initialized from {args.init_from_model} at step {resumed_step:,} · image+text IoU {resumed_score or 0:.4f}", flush=True)
        except Exception as error:
            print(f"could not initialize from {args.init_from_model}: {error}; starting fresh", flush=True)

    if args.freeze_non_image:
        # Every text and decoder weight stays exactly at the installed value, so a pass can
        # improve the reference-image route without touching the prompt-only route.
        frozen = 0
        for name, parameter in model.named_parameters():
            trainable = name.startswith("image")
            parameter.requires_grad_(trainable)
            if not trainable:
                frozen += parameter.numel()
        trainable_count = sum(p.numel() for p in model.parameters() if p.requires_grad)
        print(f"frozen text/decoder · {frozen:,} fixed weights · "
              f"{trainable_count:,} trainable image weights", flush=True)
    elif args.freeze_text:
        # Roblox captions are short and repetitive. Freezing the word/text encoder stops those
        # rows from erasing the broad Cap3D vocabulary while the decoder learns their geometry.
        frozen = 0
        for name, parameter in model.named_parameters():
            trainable = not name.startswith(("embedding.", "attention.", "text."))
            parameter.requires_grad_(trainable)
            if not trainable:
                frozen += parameter.numel()
        trainable_count = sum(p.numel() for p in model.parameters() if p.requires_grad)
        print(f"frozen text encoder · {frozen:,} fixed weights · "
              f"{trainable_count:,} trainable decoder weights", flush=True)

    if backend == "cpu":
        use_channels_last_3d(model)

    # Plan scenes teach silhouettes the real corpus never had, but they push the same text tower
    # away from the long public captions it already understands. Keep a frozen copy of the pass's
    # starting weights and anchor long captions to it, so new subjects are additive instead of
    # trading away the vocabulary the installed model already covers.
    anchor_teacher = None
    if args.anchor_weight > 0:
        anchor_teacher = SpatialModel(grid=GRID)
        anchor_teacher.coarse_scale = model.coarse_scale
        anchor_teacher.load_state_dict(
            {name: tensor.detach().clone() for name, tensor in model.state_dict().items()}
        )
        anchor_teacher.to(device).eval()
        if backend == "cpu":
            use_channels_last_3d(anchor_teacher)
        for parameter in anchor_teacher.parameters():
            parameter.requires_grad_(False)
        print(f"anchoring real captions to the starting weights · weight {args.anchor_weight:g}", flush=True)

    # Plans and real captions pull the shared text tower in different directions. Anchoring rows
    # inside the mixed batch only protects captions long enough to pass --anchor-min-tokens, and a
    # plan row that happens to be short is skipped anyway. A separate real-only stream anchors
    # every real caption - full and clipped - on every step. This limits drift from the starting
    # model on real prompts (at weight 4: full-caption IoU 0.2379 vs 0.2555, short 0.2344 vs
    # 0.2501), but it does not eliminate it: the plan share still trains the same weights.
    anchor_real_loader = None
    if anchor_teacher is not None and args.anchor_real_cache:
        try:
            real_occ, real_col, real_texts = data.read_cache(args.anchor_real_cache)
        except (OSError, EOFError, ValueError, KeyError, zipfile.BadZipFile) as error:
            raise SystemExit(f"could not read anchor cache {args.anchor_real_cache}: {error}")
        if len(real_occ) < max(1, args.anchor_real_batch):
            raise SystemExit(
                f"anchor cache {args.anchor_real_cache} has {len(real_occ):,} scenes, fewer than "
                f"--anchor-real-batch {max(1, args.anchor_real_batch)}; the loader would be empty"
            )
        if real_occ.ndim != 4 or tuple(real_occ.shape[1:]) != (GRID, GRID, GRID):
            raise SystemExit(
                f"anchor cache {args.anchor_real_cache} stores {real_occ.shape[1:]}, "
                f"but this pass is {GRID}³"
            )
        if len(real_texts) != len(real_occ):
            raise SystemExit(
                f"anchor cache {args.anchor_real_cache} has {len(real_texts):,} captions "
                f"for {len(real_occ):,} scenes"
            )
        # Scenes reads the module-level caption list when it is built; the mixed cache's list is
        # restored right after, because the main loader has already captured its own copy.
        mixed_texts = data.TEXTS
        data.TEXTS = real_texts
        try:
            anchor_real_data = data.Scenes(
                real_occ, real_col, tokeniser, 1, None, None, blocks=False,
                captions=real_texts, short_prompt=args.short_prompt,
            )
        finally:
            data.TEXTS = mixed_texts
        anchor_real_loader = DataLoader(
            anchor_real_data, batch_size=max(1, args.anchor_real_batch), shuffle=True,
            drop_last=True, num_workers=0, pin_memory=pin_memory,
        )
        print(f"real caption anchor stream {len(anchor_real_data):,} scenes · "
              f"batch {max(1, args.anchor_real_batch)}", flush=True)

    optimiser = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=1e-4)
    warmup = max(10, int(args.steps * 0.03))

    def lr_scale(step: int) -> float:
        if step < warmup:
            return (step + 1) / warmup
        progress = min(1.0, (step - warmup) / max(1, args.steps - warmup))
        return 0.08 + 0.92 * 0.5 * (1.0 + math.cos(math.pi * progress))

    scheduler = torch.optim.lr_scheduler.LambdaLR(optimiser, lr_lambda=lr_scale)
    # The learning-rate schedule is deliberately per pass: a fifteen-minute continuation starts
    # with a short warmup and anneals again. Adam's moments are not per pass, though: throwing
    # them away made every pass pay the bias-correction cold start over again.
    if isinstance(resume_payload.get("optimiser"), dict):
        try:
            saved_optimiser = resume_payload["optimiser"]
            saved_groups = saved_optimiser.get("param_groups")
            current_sizes = [len(group["params"]) for group in optimiser.param_groups]
            # A cached-head checkpoint can predate the appended feature-teacher parameters. Keep
            # the saved moments for every existing layer and let AdamW initialise the new heads.
            if (isinstance(saved_groups, list) and len(saved_groups) == len(optimiser.param_groups)
                    and all(len(group.get("params", [])) <= size for group, size in zip(saved_groups, current_sizes))):
                saved_state = saved_optimiser.get("state")
                used_ids = set(saved_state.keys()) if isinstance(saved_state, dict) else set()
                for group in saved_groups:
                    used_ids.update(int(value) for value in group.get("params", []))
                next_id = (max(used_ids) + 1) if used_ids else 0
                groups_copy = []
                for group, size in zip(saved_groups, current_sizes):
                    group_copy = dict(group)
                    params = [int(value) for value in group.get("params", [])]
                    if len(params) < size:
                        extra = list(range(next_id, next_id + size - len(params)))
                        next_id += len(extra)
                        params.extend(extra)
                    group_copy["params"] = params
                    groups_copy.append(group_copy)
                saved_optimiser = {**saved_optimiser, "param_groups": groups_copy}
            optimiser.load_state_dict(saved_optimiser)
            # The checkpoint carries the previous pass's learning rate in its param groups. This
            # pass's --lr is the rate it should actually train at, so restore it after the load.
            for group in optimiser.param_groups:
                group["lr"] = args.lr
            print(f"resumed the AdamW moments from the previous pass at lr {args.lr:g}", flush=True)
        except (KeyError, RuntimeError, ValueError) as error:
            print(f"could not resume the optimiser state ({error}); starting it fresh", flush=True)
    amp_enabled = backend == "cuda" and args.amp != "off"
    amp_dtype = torch.float16
    if amp_enabled:
        try:
            amp_dtype = torch.bfloat16 if torch.cuda.is_bf16_supported() else torch.float16
        except Exception:
            amp_dtype = torch.float16
    amp_label = ("bf16" if amp_dtype == torch.bfloat16 else "fp16") if amp_enabled else "off"
    autocast_device = "cuda" if backend == "cuda" else "cpu"
    print(f"amp {amp_label} · duty {args.duty:.2f} · gpu share {args.gpu_share}%", flush=True)
    scaler = None
    if amp_enabled and amp_dtype == torch.float16:
        try:
            scaler = torch.amp.GradScaler("cuda")
        except AttributeError:
            scaler = torch.cuda.amp.GradScaler()
    # A resumed run starts from the score the checkpoint already reached. Starting at -1 made the
    # first eval look like an improvement and overwrote a better checkpoint with a worse one.
    best_iou = resumed_score if resumed_score is not None else -1.0
    # A resumed focused pass keeps the prompt score it already reached, so a pass that cannot beat
    # it does not overwrite a better prompt-specific checkpoint. A different prompt has no
    # comparable score, so that pass starts from scratch.
    best_focus = -1.0
    if focus_prompt and str(resume_payload.get("focusPrompt") or "") == focus_prompt:
        stored_focus = float(resume_payload.get("focusIou") or 0.0)
        if math.isfinite(stored_focus) and stored_focus > 0:
            best_focus = stored_focus
    best_text = resumed_text
    select_text_weight = min(1.0, max(0.0, args.select_text_weight))
    best_combined = (1.0 - select_text_weight) * best_iou + select_text_weight * best_text
    best_state = None
    best_step = resumed_step
    best_ema = False
    started = time.time()

    ema_state = None
    ema_every = max(1, int(args.ema_every))
    if args.ema_decay > 0:
        # Keep the EMA on the training device. Moving 880k parameters to the host every step is a
        # stall on CUDA and makes a low duty cycle much less useful.
        ema_state = {name: tensor.detach().clone() for name, tensor in model.state_dict().items()}
        # A 0.999 EMA needs thousands of steps to become an average at all. Restarting it from
        # the raw weights every fifteen-minute pass meant the EMA candidate was always young; a
        # resumed average keeps its horizon across passes.
        saved_ema = resume_payload.get("ema")
        if isinstance(saved_ema, dict) and set(saved_ema) == set(ema_state):
            try:
                carried = {name: saved_ema[name].detach().to(device).clone() for name in ema_state}
                if all(carried[name].shape == ema_state[name].shape for name in ema_state):
                    ema_state = carried
                    print("resumed the weight EMA from the previous pass", flush=True)
            except (AttributeError, RuntimeError) as error:
                print(f"could not resume the weight EMA ({error}); starting it fresh", flush=True)

    def cpu_copy(value):
        """Checkpoints stay portable CPU tensors even when the pass trained on a GPU."""
        if isinstance(value, torch.Tensor):
            return value.detach().cpu().clone()
        if isinstance(value, dict):
            return {key: cpu_copy(item) for key, item in value.items()}
        if isinstance(value, (list, tuple)):
            return type(value)(cpu_copy(item) for item in value)
        return value

    def save_checkpoint(state, total_step: int, text_iou: float, image_iou: float, ema: bool,
                        focus_iou: float | None = None) -> None:
        directory = os.path.dirname(os.path.abspath(args.out))
        os.makedirs(directory, exist_ok=True)
        revision = max(5, initial_revision, int(resume_payload.get("modelRevision", 5) or 5))
        if model.text_feat is not None:
            revision = max(revision, 6)
        payload = {
            "format": 1,
            "arch": "spatial-unet",
            "grid": GRID,
            "colourGrid": COLOUR_GRID,
            "base": 64,
            "condition": 256,
            "vocab": 606,
            "step": total_step,
            "textIou": text_iou,
            "imageIou": image_iou,
            "valLoss": round(1.0 - image_iou, 4),
            "scenes": scenes,
            "targets": list(targets),
            "sourceCounts": dict(selected_counts),
            "ema": ema,
            "seed": args.seed,
            "valSignature": val_signature,
            "frame": frame,
            "coarseScale": float(model.coarse_scale),
            # Revision 5 marks the aligned-tokeniser protocol: Python training tokens now
            # match electron/ownVoxelModel.ts, so absolute validation scores from earlier
            # revisions are not directly comparable. 64³ exports map this to revision 4.
            "modelRevision": revision,
            "focusPrompt": focus_prompt,
            "focusIou": focus_iou,
            # Optimiser moments and the weight average carry the pass's learning into the next
            # one. They are part of the accepted checkpoint, so they travel with the weights.
            "optimiser": cpu_copy(optimiser.state_dict()),
            "ema": cpu_copy(ema_state) if ema_state is not None else None,
            # Checkpoints are portable CPU tensors even when the pass trained on a GPU.
            "model": {name: tensor.detach().cpu().clone() for name, tensor in state.items()},
        }
        temporary = args.out + ".tmp"
        torch.save(payload, temporary)
        os.replace(temporary, args.out)

    def unpack(batch):
        tokens, smooth, smooth_colour, _block, _block_colour, image, _texture = batch
        image = image.reshape(-1, 3, GRID, GRID).to(device, non_blocking=True)
        if backend == "cpu":
            image = image.contiguous(memory_format=torch.channels_last)
        return (
            tokens.long().to(device, non_blocking=True),
            smooth.reshape(-1, 1, GRID, GRID, GRID).to(device, non_blocking=True),
            smooth_colour.reshape(-1, 3, COLOUR_GRID, COLOUR_GRID, COLOUR_GRID).to(device, non_blocking=True),
            image,
        )

    @torch.no_grad()
    def evaluate_weights(weights=None) -> tuple[float, float]:
        backup = None
        if weights is not None:
            backup = {name: tensor.detach().clone() for name, tensor in model.state_dict().items()}
            model.load_state_dict(weights)
        model.eval()
        ious: list[float] = []
        image_ious: list[float] = []
        for batch in val_loader:
            tokens, truth, _colour_truth, image = unpack(batch)
            for use_image in (False, True):
                with torch.autocast(device_type=autocast_device, dtype=amp_dtype, enabled=amp_enabled):
                    logits, _ = model(
                        tokens, image if use_image else torch.zeros_like(image),
                        apply_coarse=not use_image,
                    )
                predicted = torch.sigmoid(logits) > 0.5
                intersection = (predicted & (truth > 0.5)).sum((1, 2, 3, 4)).float()
                union = (predicted | (truth > 0.5)).sum((1, 2, 3, 4)).float()
                per_scene = (intersection / union.clamp(min=1))
                score = per_scene.mean().item()
                (image_ious if use_image else ious).append(score)
        if backup is not None:
            model.load_state_dict(backup)
        model.train()
        text_iou = float(np.mean(ious)) if ious else 0.0
        image_iou = float(np.mean(image_ious)) if image_ious else 0.0
        print(f"  held-out Forge 3D · text IoU {text_iou:.4f} · image+text IoU {image_iou:.4f}", flush=True)
        return text_iou, image_iou

    @torch.no_grad()
    def evaluate_focus(weights=None) -> float | None:
        """IoU on the prompt's matching/held-out or planned target, using the new wording."""
        if focus_loader is None:
            return None
        backup = None
        if weights is not None:
            backup = {name: tensor.detach().clone() for name, tensor in model.state_dict().items()}
            model.load_state_dict(weights)
        model.eval()
        scores: list[float] = []
        for batch in focus_loader:
            tokens, truth, _colour_truth, image = unpack(batch)
            with torch.autocast(device_type=autocast_device, dtype=amp_dtype, enabled=amp_enabled):
                logits, _ = model(tokens, image, apply_coarse=False)
            predicted = torch.sigmoid(logits) > 0.5
            intersection = (predicted & (truth > 0.5)).sum((1, 2, 3, 4)).float()
            union = (predicted | (truth > 0.5)).sum((1, 2, 3, 4)).float()
            scores.append((intersection / union.clamp(min=1)).mean().item())
        if backup is not None:
            model.load_state_dict(backup)
        model.train()
        return float(np.mean(scores)) if scores else None

    step = 0
    last_eval = 0
    last_loss: float | None = None
    last_anchor = 0.0
    anchor_real_iter = None
    stop_reason = ""

    def anchor_text_loss(student_logits, anchor_tokens, anchor_image, keep=None):
        """BCE between this pass's prompt-only path and the frozen starting model."""
        with torch.no_grad():
            teacher_logits, _, _ = anchor_teacher(
                anchor_tokens, anchor_image, return_coarse=True, apply_coarse=True
            )
        if keep is not None:
            student_logits = student_logits[keep]
            teacher_logits = teacher_logits[keep]
        return F.binary_cross_entropy_with_logits(student_logits, torch.sigmoid(teacher_logits))

    def selection_score(text_iou: float, image_iou: float) -> float:
        """One number for checkpoint choice; the app's common path is text-only."""
        return (1.0 - select_text_weight) * image_iou + select_text_weight * text_iou

    def consider(text_iou: float, image_iou: float, weights, ema: bool, focus_iou: float | None = None) -> bool:
        nonlocal best_iou, best_focus, best_text, best_combined, best_state, best_step, best_ema
        # The floor is the accepted checkpoint this pass started from, not the best intermediate
        # score. A later step may trade 0.4% text for a much larger image gain and still be better
        # than the model the app already ships; comparing to the best intermediate point rejected
        # exactly that kind of improvement.
        text_floor = resumed_text if resumed_text > 0 else 0.0
        if focus_prompt:
            # A focused pass is selected by the prompt score, but never at the price of damaging
            # general generation. The guard matches the model store's validation tolerance.
            if focus_iou is None or focus_iou <= best_focus:
                return False
            if resumed_score is not None and image_iou < resumed_score - max(0.0, args.focus_guard):
                return False
            best_focus = focus_iou
        elif text_floor > 0 and text_iou < text_floor - max(0.0, args.text_guard):
            # The modeler builds from the prompt alone far more often than from reference views.
            # A checkpoint that wins on image+text by getting worse at the caption would ship a
            # model that regressed in the common case, so the starting text score is a hard floor.
            print(f"  skipped image+text {image_iou:.4f}: text IoU {text_iou:.4f} "
                  f"below the starting {text_floor:.4f} - {args.text_guard:g}", flush=True)
            return False
        else:
            combined = (1.0 - select_text_weight) * image_iou + select_text_weight * text_iou
            if combined <= best_combined:
                return False
        best_iou = image_iou
        best_text = text_iou
        best_combined = (1.0 - select_text_weight) * image_iou + select_text_weight * text_iou
        best_step = resumed_step + step
        # Snapshot EMA weights: the live EMA tensors keep changing after this best evaluation.
        best_state = {name: tensor.detach().cpu().clone() for name, tensor in weights.items()}
        best_ema = ema
        save_checkpoint(best_state, best_step, text_iou, image_iou, ema, focus_iou)
        suffix = f" · focus IoU {focus_iou:.4f}" if focus_iou is not None else ""
        print(f"  saved {args.out} at total step {best_step:,} · {'EMA' if ema else 'raw'} weights{suffix}", flush=True)
        # A focused pass is useful only once the app can actually use the weights. Export on each
        # improved focus checkpoint, so a closed window or a restarted installer cannot throw
        # away the prompt-specific progress that was already measured.
        if focus_prompt and args.export_json:
            try:
                from export_unet import export_checkpoint_json
                export_checkpoint_json(args.out, args.export_json, image_iou, text_iou, args.vocab)
            except Exception as error:
                print(f"focus export failed: {error}", flush=True)
        return True

    if resumed_score is not None and resumed_signature != val_signature:
        # Weights scored on another held-out split are not comparable with this pass's rows.
        # Rescore them once so the first improvement is judged against a real baseline instead of
        # either rejecting every change or accepting the first one blindly.
        text_iou, image_iou = evaluate_weights()
        resumed_score, resumed_text = image_iou, text_iou
        best_iou, best_text = image_iou, text_iou
        best_combined = (1.0 - select_text_weight) * image_iou + select_text_weight * text_iou
        best_state, best_step, best_ema = None, resumed_step, False
        print(f"validation split changed; rescored the checkpoint · text IoU {text_iou:.4f} · "
              f"image+text IoU {image_iou:.4f}", flush=True)

    model.train()
    for _epoch in range(1, 10_000):
        for batch in train_loader:
            if args.stop_file and os.path.exists(args.stop_file):
                # The app writes this marker before quitting. Finish the current step, then run
                # the normal final validation/save path instead of terminating the process and
                # losing the pass.
                stop_reason = "app closed"
                print("stop requested by the app; finishing this pass", flush=True)
                break
            if args.minutes > 0 and (time.time() - started) >= args.minutes * 60.0:
                stop_reason = f"{args.minutes:g} minute budget"
                break
            step_started = time.perf_counter()
            tokens, truth, colour_truth, image = unpack(batch)
            # Partial prompts make the text branch robust to the short, noisy descriptions users
            # actually type. A row with every token removed falls back to its original prompt.
            if args.token_dropout > 0:
                original = tokens
                tokens = tokens.clone()
                dropped = (torch.rand(tokens.shape, device=tokens.device) < args.token_dropout) & (tokens != 0)
                tokens[dropped] = 0
                empty = tokens.eq(0).all(dim=1)
                if empty.any():
                    tokens[empty] = original[empty]
            # Train text-only and image-only conditions as well as the full reference.
            if args.text_dropout > 0:
                text_drop = torch.rand(tokens.shape[0], device=tokens.device) < args.text_dropout
                tokens = tokens.clone()
                tokens[text_drop] = 0
            if args.image_dropout > 0:
                image_drop = torch.rand(tokens.shape[0], device=tokens.device) < args.image_dropout
                image = image.clone()
                image[image_drop] = 0
            # The prompt head sits at grid/4, so the pooling factor is always 4.
            coarse_truth = F.max_pool3d(truth, kernel_size=GRID // (GRID // 4))
            with torch.autocast(device_type=autocast_device, dtype=amp_dtype, enabled=amp_enabled):
                logits, colour_logits, coarse_logits = model(
                    tokens, image, return_coarse=True, apply_coarse=False
                )
                loss = occupancy_loss(logits, truth)
                loss = loss + args.projection_weight * projection_loss(logits, image)
                loss = loss + 2.0 * colour_loss(colour_logits, colour_truth)
                # The coarse head is for the prompt-only path; supervise it through that path
                # rather than adding an unused residual on every reference build.
                if args.text_consistency > 0 or anchor_teacher is not None:
                    # The text-only path is the one the app uses most, but image dropout alone
                    # leaves most steps without a direct prompt-only gradient. Run the same prompt
                    # through a zeroed image branch and train it to match both the scene and the
                    # full-condition prediction. The teacher is detached: the image branch keeps
                    # its own objective and the text branch learns from what the image already
                    # knows instead of averaging the two paths toward a blur.
                    text_logits, text_colour, text_coarse = model(
                        tokens, torch.zeros_like(image), return_coarse=True, apply_coarse=True
                    )
                    if args.text_consistency > 0:
                        text_loss = occupancy_loss(text_logits, truth) + 2.0 * colour_loss(text_colour, colour_truth)
                        text_loss = text_loss + args.coarse_weight * coarse_occupancy_loss(text_coarse, coarse_truth)
                        agreement = F.mse_loss(torch.sigmoid(text_logits), torch.sigmoid(logits).detach())
                        loss = loss + args.text_consistency * (text_loss + 0.5 * agreement)
                    # A probability MSE is tiny on sparse occupancy volumes, so it barely holds
                    # anything. Both anchor paths distil with BCE against the teacher's
                    # probabilities; its gradient is meaningful wherever the two disagree.
                    if anchor_teacher is not None and anchor_real_loader is None:
                        keep = (tokens != 0).sum(dim=1) >= max(1, args.anchor_min_tokens)
                        if bool(keep.any()):
                            anchor_loss = anchor_text_loss(
                                text_logits, tokens, torch.zeros_like(image), keep
                            )
                            last_anchor = float(anchor_loss.detach())
                            loss = loss + args.anchor_weight * anchor_loss
                    if anchor_teacher is not None and anchor_real_loader is not None:
                        # A dedicated real-caption batch: the teacher's predictions are the target,
                        # this pass's prompt-only path is the student. Only real rows are anchored;
                        # the plan share still trains the same weights, so the two objectives trade
                        # off rather than leaving plan learning untouched.
                        if anchor_real_iter is None:
                            anchor_real_iter = iter(anchor_real_loader)
                        try:
                            anchor_batch = next(anchor_real_iter)
                        except StopIteration:
                            anchor_real_iter = iter(anchor_real_loader)
                            anchor_batch = next(anchor_real_iter)
                        anchor_tokens, _anchor_truth, _anchor_colour, _anchor_image = unpack(anchor_batch)
                        anchor_blank = torch.zeros(
                            (anchor_tokens.shape[0], 3, GRID, GRID), device=device,
                        )
                        anchor_student, _, _ = model(
                            anchor_tokens, anchor_blank, return_coarse=True, apply_coarse=True
                        )
                        anchor_loss = anchor_text_loss(anchor_student, anchor_tokens, anchor_blank)
                        last_anchor = float(anchor_loss.detach())
                        loss = loss + args.anchor_weight * anchor_loss
            last_loss = float(loss.detach())
            optimiser.zero_grad(set_to_none=True)
            if scaler is not None:
                scaler.scale(loss).backward()
                scaler.unscale_(optimiser)
            else:
                loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
            if scaler is not None:
                scaler.step(optimiser)
                scaler.update()
            else:
                optimiser.step()
            scheduler.step()
            if backend == "cuda":
                # The step is asynchronous. Synchronize so the duty sleep below measures real GPU
                # work instead of only the time spent queuing kernels.
                torch.cuda.synchronize(device)
            step += 1

            # Copying 880k parameters every step is pure CPU overhead. Updating every few steps
            # with a rescaled decay keeps the same EMA horizon and cuts that copy traffic.
            if ema_state is not None and (step % ema_every == 0 or step == 1):
                decay = args.ema_decay ** ema_every
                with torch.no_grad():
                    for name, tensor in model.state_dict().items():
                        ema_state[name].mul_(decay).add_(tensor.detach(), alpha=1.0 - decay)

            if args.duty < 1.0:
                spent = time.perf_counter() - step_started
                time.sleep(max(0.0, spent * (1.0 / args.duty - 1.0)))

            # Frequent enough for the in-app Training monitor to draw a live curve without
            # flooding the contribution log with a line every step.
            if step % 20 == 0 or step == 1:
                if backend == "cuda":
                    torch.cuda.synchronize(device)
                rate = step / max(1e-6, time.time() - started)
                anchor_text = f" anchor {last_anchor:.3f}" if anchor_teacher is not None else ""
                print(f"step {step:,}/{args.steps:,} loss {float(loss.detach()):.4f}{anchor_text} {rate:.2f} it/s", flush=True)
                write_status(resumed_step + step, last_loss, rate, "training")
            if args.smoke:
                stop_reason = "smoke test"
                break
            if step >= args.steps:
                stop_reason = "step target"
                break
            if args.eval_every > 0 and step % args.eval_every == 0:
                text_iou, image_iou = evaluate_weights()
                ema_text, ema_iou = evaluate_weights(ema_state) if ema_state is not None else (text_iou, image_iou)
                focus_iou = evaluate_focus()
                ema_focus = evaluate_focus(ema_state) if ema_state is not None else focus_iou
                suffix = f" · EMA text {ema_text:.4f} / image+text {ema_iou:.4f}" if ema_state is not None else ""
                focus_suffix = f" · focus IoU {focus_iou:.4f}" if focus_iou is not None else ""
                print(f"  validation text IoU {text_iou:.4f} · image+text IoU {image_iou:.4f}{suffix}{focus_suffix}", flush=True)
                last_eval = step
                # Compare both candidates on the same text-weighted score. Choosing the EMA just
                # because its image+text IoU is higher discarded early raw checkpoints whose
                # prompt-only score was better, which is the regression this pass exists to avoid.
                raw_state = {name: tensor.detach().cpu().clone() for name, tensor in model.state_dict().items()}
                use_ema = ema_state is not None and selection_score(ema_text, ema_iou) >= selection_score(text_iou, image_iou)
                if use_ema:
                    consider(ema_text, ema_iou, ema_state, True, ema_focus)
                else:
                    consider(text_iou, image_iou, raw_state, False, focus_iou)
        if stop_reason:
            break

    # A short pass may stop before its first scheduled evaluation. Evaluate the final weights so
    # a 15-minute contribution pass still exports real progress instead of silently losing it.
    if step > last_eval:
        # Closing the app is a short finish, so evaluate the live weights once rather than also
        # evaluating EMA. Doubling this full validation was what pushed a quit past its deadline.
        if stop_reason == "app closed":
            text_iou, image_iou = evaluate_weights()
            focus_iou = evaluate_focus()
            focus_suffix = f" · focus IoU {focus_iou:.4f}" if focus_iou is not None else ""
            print(f"  final validation text IoU {text_iou:.4f} · image+text IoU {image_iou:.4f}{focus_suffix}", flush=True)
            consider(text_iou, image_iou, {name: tensor.detach().cpu().clone() for name, tensor in model.state_dict().items()}, False, focus_iou)
        else:
            text_iou, image_iou = evaluate_weights()
            ema_text, ema_iou = evaluate_weights(ema_state) if ema_state is not None else (text_iou, image_iou)
            focus_iou = evaluate_focus()
            ema_focus = evaluate_focus(ema_state) if ema_state is not None else focus_iou
            suffix = f" · EMA text {ema_text:.4f} / image+text {ema_iou:.4f}" if ema_state is not None else ""
            focus_suffix = f" · focus IoU {focus_iou:.4f}" if focus_iou is not None else ""
            print(f"  final validation text IoU {text_iou:.4f} · image+text IoU {image_iou:.4f}{suffix}{focus_suffix}", flush=True)
            raw_state = {name: tensor.detach().cpu().clone() for name, tensor in model.state_dict().items()}
            use_ema = ema_state is not None and selection_score(ema_text, ema_iou) >= selection_score(text_iou, image_iou)
            if use_ema:
                consider(ema_text, ema_iou, ema_state, True, ema_focus)
            else:
                consider(text_iou, image_iou, raw_state, False, focus_iou)

    write_status(resumed_step + step, last_loss, step / max(1e-6, time.time() - started),
                 stop_reason or "finished")

    if best_state is None:
        if resumed_score is not None:
            print(f"no improvement on {resumed_score:.4f}; keeping {args.resume}", flush=True)
            return 0
        # A fresh run with no evaluation at all still needs a usable checkpoint.
        try:
            text_iou, image_iou = evaluate_weights()
            ema_text, ema_iou = evaluate_weights(ema_state) if ema_state is not None else (text_iou, image_iou)
            focus_iou = evaluate_focus()
            ema_focus = evaluate_focus(ema_state) if ema_state is not None else focus_iou
            if ema_iou >= image_iou:
                consider(ema_text, ema_iou, ema_state, True, ema_focus)
            else:
                consider(text_iou, image_iou, {name: tensor.detach().cpu().clone() for name, tensor in model.state_dict().items()}, False, focus_iou)
        except Exception as error:
            print(f"final evaluation failed: {error}", flush=True)
            return 1

    if best_state is not None:
        model.load_state_dict(best_state)
    print(f"finished in {(time.time() - started) / 60:.1f} min; best image+text IoU {best_iou:.4f} "
          f"at step {best_step:,}{' (EMA)' if best_ema else ''}{'; ' + stop_reason if stop_reason else ''}", flush=True)

    if args.export_json and best_state is not None:
        from export_unet import export_checkpoint_json
        export_checkpoint_json(args.out, args.export_json, best_iou, best_text, args.vocab)
    elif args.export_json:
        print("no better checkpoint; skipped the JSON export", flush=True)

    # Automatic testing: the pass is not finished until the generated models have been
    # measured against real held-out items. A diagnostic failure does not turn a successful
    # training pass into a crash; the JSON report carries the verdict to the app.
    if args.test_report and os.path.exists(args.out):
        try:
            from test_generated import evaluate_checkpoint
            report = evaluate_checkpoint(
                args.out, args.cache, args.test_report,
                samples=args.test_samples, seed=args.seed, threads=args.threads,
                min_iou=args.test_min_iou, min_view_iou=args.test_min_view_iou,
                max_colour_mae=args.test_max_colour,
            )
            metrics = report["metrics"]
            geometry = metrics["geometryIou"] if metrics["geometryIou"] is not None else 0.0
            print(
                f"quality checks {'passed' if report['passed'] else 'failed'} · "
                f"geometry {geometry:.4f} · mesh ok {metrics['meshOkRate'] * 100:.0f}% · "
                f"{'; '.join(report['failures']) if report['failures'] else 'all checks met'}",
                flush=True,
            )
        except Exception as error:
            print(f"quality checks could not run: {error}", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
