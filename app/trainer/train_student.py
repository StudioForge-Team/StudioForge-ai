"""Train the Forge student with one command.

This is the easy path for a normal user. The AI teacher makes every lesson: on the
first run it writes a Luau and Roblox course (values, loops, functions, tables,
errors, closures, metatables, Roblox services and scripts, safe remote validation,
round logic, performance and sleep (event-driven work, task.wait() yields, anchored
parts), a server-owned game economy (prices, upgrades and one-time grants), complete
two-script games, plus non-code stages that teach step-by-step logic and plain
explanations, StudioForge's own tools in chat, Roblox Studio building without code,
game design, the wider coding world (Python, JavaScript, HTML and CSS, APIs, Git and
more, in plain words) and everyday school knowledge), then adds new
lessons every round. Coding lessons follow the shared coding and logic standards:
complete working code, current APIs, secure remotes, idempotent rewards, pcall
saving, one round phase value and a full-run test. No lesson list is stored in
the app. The student starts from random weights (there is no
pretrained base), learns on this PC, and must pass the code, logic and plain-answer check. The check also
requires a thinking step: the student writes a short plan first, then the code, and
the app shows the plan as the reply's reasoning. After it passes, the trainer keeps
adding lessons and continues training from our own checkpoint. A compact model, word
tokens, and length-bucketed batches make a full round finish quickly on a normal CPU.
The larger context window keeps a complete game lesson together. A fresh run can start a
bigger model with --model-size large (768 wide, 12 layers, about 86M parameters instead
of about 25M); a resumed checkpoint keeps its own size.

Training runs on a GPU when this PC has a Python with CUDA or torch-directml (AMD and
Intel GPUs on Windows): train_student.py finds that Python through SF_GPU_PYTHON or
"python" on PATH. With --device auto it first times one real training step on the CPU
and on the GPU and uses the GPU only when it is at least as fast (the check is saved in
the student folder). --device directml (or cuda) forces the GPU, and --device cpu forces
the CPU. The restarted trainer runs forge_student.py with the chosen device, and falls
back to the CPU if the device cannot train.

This trainer trains only Forge V1.0's own student model (model id `forge-own-v1`).
The AI teacher only writes lessons and is frozen: it is never trained or changed.

    python trainer/train_student.py

The first run needs Python and PyTorch. The default teacher uses the free keyless gateway.
With `--teacher local`, the on-PC Qwen teacher writes the lessons instead (start the Local AI
engine first; the teacher reads this PC's local-engine key). Qwen is only the teacher; the
student starts from random weights and is the only model that answers Forge V1.0 chat.
Press Ctrl+C to stop.
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TRAINER = ROOT / "trainer"
if str(TRAINER) not in sys.path:
    sys.path.insert(0, str(TRAINER))
from forge_teacher import PLANNED as COURSE_LESSONS  # noqa: E402
from gpu_runtime import benchmark_gpu, find_gpu_runtime  # noqa: E402
CONTEXT = 1536
TARGET_MODEL = "forge-own-v1"
# A new student is a small local LLM (512 wide, 8 layers, about 25M parameters), not the
# first tiny seed, so it can hold the whole course and plan before each answer. A resumed
# checkpoint keeps its own sizes. --model-size large starts a bigger fresh model
# (768 wide, 12 layers, hidden 2048, about 86M parameters).
MODEL_DIM = 512
MODEL_LAYERS = 8
MODEL_HEADS = 8
MODEL_HIDDEN = 1280
MODEL_SIZES: dict[str, tuple[int, int, int, int]] = {
    "standard": (MODEL_DIM, MODEL_LAYERS, MODEL_HEADS, MODEL_HIDDEN),
    "large": (768, 12, 12, 2048),
}


def run(command: list[str]) -> int:
    print("\n$ " + " ".join(command), flush=True)
    return subprocess.call(command, cwd=ROOT, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),)


def lesson_count(path: Path) -> int:
    if not path.exists():
        return 0
    return sum(1 for line in path.read_text(encoding="utf-8").splitlines() if line.strip())


def student_home() -> Path:
    """Keep AI-made lessons and checkpoints in a writable user-data folder."""
    base = os.environ.get("LOCALAPPDATA") or os.environ.get("APPDATA") or str(Path.home())
    folder = Path(base) / "StudioForge AI" / "student"
    folder.mkdir(parents=True, exist_ok=True)
    return folder


def add_lessons(count: int, workers: int, lessons: Path, teacher: str = "best") -> bool:
    if count <= 0:
        return True
    lessons.parent.mkdir(parents=True, exist_ok=True)
    command = [
        sys.executable, str(TRAINER / "bulk_teacher.py"),
        "--target", str(count),
        "--workers", str(workers),
        "--preset", teacher,
        "--out", str(lessons),
    ]
    code = run(command)
    if code != 0:
        print("The teacher could not add lessons. The trainer will retry.", flush=True)
        return False
    return True


def answer_loss(checkpoint: Path, lessons: Path) -> float | None:
    result = subprocess.run([
        sys.executable, str(TRAINER / "check_student.py"),
        "--checkpoint", str(checkpoint),
        "--lessons", str(lessons),
        "--loss",
    ], cwd=ROOT, capture_output=True, text=True, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),)
    if result.returncode != 0:
        return None
    try:
        return float(json.loads(result.stdout)["answer_loss"])
    except (KeyError, TypeError, ValueError):
        return None


def resume_lr(torch_module, checkpoint: Path) -> str:
    """Keep the old big byte model on its small learning rate; compact word models use a higher one."""
    try:
        payload = torch_module.load(checkpoint, map_location="cpu", weights_only=True)
        cfg = payload.get("config") or {}
        if int(cfg.get("dim", 320)) <= 256:
            return "6e-4"
    except Exception:
        pass
    return "8e-5"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--target", type=int, default=COURSE_LESSONS,
        help=f"lessons the AI teacher makes before the first training; one full course pass is {COURSE_LESSONS}",
    )
    parser.add_argument("--batch", type=int, default=10, help="new lessons the AI teacher adds each round")
    parser.add_argument("--rounds", type=int, default=0, help="rounds to run; 0 keeps going until stopped")
    parser.add_argument("--steps", type=int, default=1400)
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument(
        "--teacher",
        choices=("best", "local"),
        default="best",
        help="lesson teacher: best uses the free keyless AI teacher; local uses the on-PC Qwen teacher on port 11436 (start it first; use --workers 1)",
    )
    parser.add_argument("--threads", type=int, default=0, help="training threads; 0 picks a safe default")
    parser.add_argument(
        "--device",
        choices=("auto", "cpu", "cuda", "directml", "xpu", "mps"),
        default="auto",
        help="training device; auto uses a GPU Python only when the GPU beat the CPU in a one-time speed check; cuda/directml/xpu/mps force that GPU; cpu forces the CPU",
    )
    parser.add_argument(
        "--model-size",
        choices=tuple(MODEL_SIZES),
        default=None,
        help="size of a new student: standard is 512 wide, 8 layers, about 25M parameters; large is 768 wide, 12 layers, about 86M parameters. Applies to a fresh run (first run or --reset); a resumed checkpoint keeps its own size. Default comes from SF_MODEL_SIZE or standard",
    )
    parser.add_argument("--checkpoint", default="", help="checkpoint path; default is the user data folder")
    parser.add_argument("--lessons", default="", help="AI lesson file; default is the user data folder")
    parser.add_argument("--reset", action="store_true", help="delete the old checkpoint and start from random weights")
    args = parser.parse_args()
    if args.target < 0:
        parser.error("--target cannot be negative")
    if args.batch < 0:
        parser.error("--batch cannot be negative")
    if args.rounds < 0:
        parser.error("--rounds cannot be negative")
    if args.steps <= 0:
        parser.error("--steps must be greater than zero")
    if args.workers <= 0:
        parser.error("--workers must be greater than zero")
    model_size = args.model_size or (os.environ.get("SF_MODEL_SIZE") or "standard").strip().lower()
    if model_size not in MODEL_SIZES:
        parser.error(f"model size must be one of: {', '.join(MODEL_SIZES)} (check SF_MODEL_SIZE)")
    model_dim, model_layers, model_heads, model_hidden = MODEL_SIZES[model_size]

    if args.device != "cpu" and not os.environ.get("STUDIOFORGE_GPU_LAUNCHED"):
        # The bundled runtime is CPU-only. When another Python on this PC can train on the
        # GPU, run this same command with it, so every round trains on the GPU.
        runtime = find_gpu_runtime()
        if runtime and args.device == "auto":
            # Time one real step on both devices once and remember which one won. DirectML
            # on a small card can be much slower than the CPU on long lessons, so "auto"
            # keeps the CPU when the GPU does not help. --device directml forces the GPU.
            user_checkpoint = Path(args.checkpoint) if args.checkpoint else student_home() / "forge-student.pt"
            base_model = user_checkpoint if user_checkpoint.exists() else TRAINER / "forge-student.pt"
            if base_model.exists():
                speed = benchmark_gpu(runtime["python"], str(TRAINER), str(base_model), cpu_python=sys.executable)
                print(json.dumps({
                    "gpu_speed_check": {
                        "gpu": runtime["gpu"],
                        "device": runtime["device"],
                        "cpu_seconds": speed.get("cpu_seconds"),
                        "gpu_seconds": speed.get("gpu_seconds"),
                        "use_gpu": bool(speed.get("use_gpu")),
                        "cached": bool(speed.get("cached")),
                    },
                }), flush=True)
                if not speed.get("use_gpu"):
                    print(
                        f"The {runtime['device']} GPU is slower than the CPU in the speed check, so training uses the CPU. "
                        f"Pass --device {runtime['device']} to force the GPU.",
                        flush=True,
                    )
                    runtime = None
        if runtime:
            same = os.path.normcase(os.path.abspath(runtime["python"])) == os.path.normcase(os.path.abspath(sys.executable))
            print(json.dumps({
                "gpu_runtime": {
                    "python": runtime["python"],
                    "device": runtime["device"],
                    "gpu": runtime["gpu"],
                    "restart": not same,
                },
            }), flush=True)
            if not same:
                env = dict(os.environ)
                env["STUDIOFORGE_GPU_LAUNCHED"] = "1"
                if args.device == "auto":
                    # Keep the forced device on the restarted run, so it does not check again.
                    argv = [arg for arg in sys.argv[1:]]
                    if "--device" in argv:
                        argv[argv.index("--device") + 1] = runtime["device"]
                    else:
                        argv += ["--device", runtime["device"]]
                else:
                    argv = sys.argv[1:]
                return subprocess.call(
                    [runtime["python"], str(Path(__file__).resolve()), *argv],
                    cwd=str(ROOT), env=env,
                )
            os.environ["STUDIOFORGE_GPU_LAUNCHED"] = "1"

    try:
        import torch  # noqa: F401
    except ImportError:
        print("PyTorch is missing. Install it with: python -m pip install torch", flush=True)
        return 1

    threads = args.threads or max(1, min(16, (os.cpu_count() or 4) - 1))
    lessons = Path(args.lessons) if args.lessons else None
    checkpoint = Path(args.checkpoint) if args.checkpoint else None
    if lessons is None or checkpoint is None:
        home = student_home()
        if lessons is None:
            lessons = home / "lessons.jsonl"
        if checkpoint is None:
            checkpoint = home / "forge-student.pt"
    count = lesson_count(lessons)
    fresh_start = args.reset or not checkpoint.exists()
    print(json.dumps({
        "lesson_source": "AI teacher",
        "lessons": count,
        "target": args.target,
        "batch": args.batch,
        "rounds": args.rounds or "endless",
        "lesson_file": str(lessons),
        "checkpoint": str(checkpoint),
        "fresh_start": fresh_start,
        "context": CONTEXT,
        "device": args.device,
        "teacher": args.teacher,
        "thinking": "plan then answer",
        "trains_only": TARGET_MODEL,
        "model_size": model_size,
        "model": {
            "dim": model_dim if fresh_start else "checkpoint",
            "layers": model_layers if fresh_start else "checkpoint",
            "heads": model_heads if fresh_start else "checkpoint",
            "hidden": model_hidden if fresh_start else "checkpoint",
        },
        "fresh_model": {"dim": model_dim, "layers": model_layers, "heads": model_heads, "hidden": model_hidden},
    }), flush=True)

    passed = False
    round_number = 0
    try:
        while args.rounds == 0 or round_number < args.rounds:
            round_number += 1
            before = lesson_count(lessons)
            missing = max(0, args.target - before)
            need = max(args.batch, missing) if round_number > 1 else (missing or args.batch)
            if need > 0:
                if not add_lessons(need, args.workers, lessons, args.teacher):
                    time.sleep(10)
            count = lesson_count(lessons)
            if round_number > 1 and need > 0 and count == before:
                print("No new lessons were added. Waiting before the next try.", flush=True)
                time.sleep(10)
                continue
            print(json.dumps({
                "round": round_number,
                "lessons": count,
                "fresh_start": fresh_start,
                "gate_passed": passed,
            }), flush=True)

            target = checkpoint
            resume_from = checkpoint
            if checkpoint.exists() and not fresh_start:
                target = checkpoint.with_name(checkpoint.stem + ".next" + checkpoint.suffix)
                # A leftover .next file means the last round stopped before its gate check,
                # so keep the progress saved by --save-every and continue from it.
                if target.exists():
                    resume_from = target
            command = [
                sys.executable, str(TRAINER / "forge_student.py"),
                "--lessons", str(lessons),
                "--steps", str(args.steps),
                "--checkpoint", str(target),
                "--context", str(CONTEXT),
                "--device", args.device,
                "--keep-final",
                "--holdout-every", "0",
                "--eval-every", "100",
                "--threads", str(threads),
                "--weight-decay", "0.01",
                "--length-weight", "1.0",
                "--prompt-dropout", "0.15",
                "--save-every", "500",
            ]
            if fresh_start:
                command += [
                    "--reset", "--dropout", "0.0",
                    "--dim", str(model_dim),
                    "--layers", str(model_layers),
                    "--heads", str(model_heads),
                    "--hidden", str(model_hidden),
                    "--lr", "6e-4",
                    "--warmup", "80",
                ]
            else:
                command += ["--resume", str(resume_from), "--lr", resume_lr(torch, resume_from), "--warmup", "20"]
            code = run(command)
            if code != 0:
                print("Training failed. The trainer will try again with more lessons.", flush=True)
                time.sleep(10)
                continue
            fresh_start = False

            gate_code = run([
                sys.executable, str(TRAINER / "check_student.py"),
                "--checkpoint", str(target),
            ])
            if gate_code == 0:
                if target != checkpoint:
                    os.replace(target, checkpoint)
                if not passed:
                    print("\nThe student passed the code, logic and plain-answer check. Training will continue with new lessons.", flush=True)
                else:
                    print("\nThe student passed the code, logic and plain-answer check again with the new lessons.", flush=True)
                passed = True
            elif target != checkpoint:
                old_loss = answer_loss(checkpoint, lessons)
                new_loss = answer_loss(target, lessons)
                keep = new_loss is not None and (old_loss is None or new_loss < old_loss)
                if keep:
                    os.replace(target, checkpoint)
                    print("\nThe new training step did not pass yet, but it lowered the lesson loss. Training will continue from it.", flush=True)
                else:
                    try:
                        target.unlink()
                    except OSError:
                        pass
                    print("\nThe new training step did not pass. The last better checkpoint is kept.", flush=True)
            else:
                passed = False
                print("\nThe student did not pass. The trainer will add more lessons and keep training.", flush=True)

            if args.batch == 0:
                time.sleep(2)
    except KeyboardInterrupt:
        print("\nStopped by user.", flush=True)

    print(json.dumps({
        "ok": passed,
        "rounds": round_number,
        "lessons": lesson_count(lessons),
        "checkpoint": str(checkpoint),
        "gate_passed": passed,
    }, indent=2), flush=True)
    return 0 if passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
