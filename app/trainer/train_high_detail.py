"""Train the 64³ high-detail StudioForge model.

This is the GPU/cloud path. It prepares a 64³ corpus when needed, initializes from the
shipped 32³ checkpoint (every convolution is resolution-agnostic; the constant is
interpolated and the two prompt heads are rebuilt), trains, evaluates, and writes an
installable own-model.json.

A CUDA GPU is strongly recommended. On CPU the same command works but is roughly an
order of magnitude slower, so use a small --steps value to prove the pipeline first.

    python trainer/train_high_detail.py --base own-model.json --prepare
    python trainer/train_high_detail.py --base own-model.json --steps 20000 --batch 8

The app installs the result automatically when own-model-64.json is in Downloads or the StudioForge imports folder.
"""
from __future__ import annotations

import argparse
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))


def run(command: list[str]) -> None:
    print("+", " ".join(command), flush=True)
    subprocess.run(command, check=True, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--base", default=os.path.join(HERE, "..", "release", "win-unpacked", "resources", "trainer", "own-model.json"),
                        help="32³ own-model.json to initialize from")
    parser.add_argument("--cache", default=os.path.join(HERE, "scenes_cache_64.npz"))
    parser.add_argument("--data", default=os.path.join(HERE, "data"))
    parser.add_argument("--out", default=os.path.join(HERE, "own-model-64.json"))
    parser.add_argument("--checkpoint", default=os.path.join(HERE, "own-unet-64.pt"))
    parser.add_argument("--steps", type=int, default=20000)
    parser.add_argument("--batch", type=int, default=8)
    parser.add_argument("--lr", type=float, default=1.5e-4)
    parser.add_argument("--device", choices=["auto", "cpu", "cuda", "directml"], default="auto")
    parser.add_argument("--threads", type=int, default=max(1, (os.cpu_count() or 4) - 1))
    parser.add_argument("--minutes", type=float, default=0)
    parser.add_argument("--prepare", action="store_true", help="download and voxelise the 64³ corpus first")
    parser.add_argument("--shards", default="0")
    parser.add_argument("--workers", type=int, default=max(1, (os.cpu_count() or 4) - 1))
    parser.add_argument("--test-report", default="")
    args = parser.parse_args()

    cache = os.path.abspath(args.cache)
    if args.prepare or not os.path.exists(cache):
        if not args.prepare:
            raise SystemExit(f"{cache} is missing; rerun with --prepare to build the 64³ corpus")
        run([
            sys.executable, os.path.join(HERE, "train_anywhere.py"),
            "--prepare-only", "--grid", "64", "--cache", cache,
            "--data", os.path.abspath(args.data), "--shards", args.shards,
            "--workers", str(args.workers), "--keep-zip",
        ])

    command = [
        sys.executable, os.path.join(HERE, "train_unet.py"),
        "--cache", cache, "--grid", "64", "--out", os.path.abspath(args.checkpoint),
        "--export-json", os.path.abspath(args.out), "--steps", str(args.steps),
        "--batch", str(args.batch), "--lr", str(args.lr), "--device", args.device,
        "--threads", str(args.threads), "--label", "high-detail", "--no-status",
    ]
    if args.base and os.path.exists(args.base):
        command += ["--init-from-model", os.path.abspath(args.base)]
    else:
        print("no 32³ base checkpoint found; training the high-detail model from scratch", flush=True)
    if args.minutes > 0:
        command += ["--minutes", str(args.minutes)]
    if args.test_report:
        command += ["--test-report", os.path.abspath(args.test_report)]
    run(command)
    print(f"\nHigh-detail model written to {os.path.abspath(args.out)}", flush=True)
    print("Copy own-model-64.json to Downloads to install it automatically.", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
