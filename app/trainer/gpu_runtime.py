"""Find a Python interpreter that can train Forge V1.0 on a GPU, and check whether it is faster.

The app's bundled runtime (trainer/runtime) is CPU-only. On Windows, AMD and Intel
GPUs train through torch-directml, and NVIDIA GPUs through a CUDA torch build. This
module probes the interpreters a user already has. It installs nothing unless --setup
is asked for. --benchmark times one real training step on the CPU and on the GPU and
saves which one is faster, so automatic mode uses a GPU only when it helps.
--benchmark-chat does the same for Forge V1.0 chat: it times one short real generation
on the CPU and on the GPU and saves whether the GPU wins, so chat runs on a GPU only
when the GPU replies at least as fast as the CPU.

    python trainer/gpu_runtime.py --check
    python trainer/gpu_runtime.py --benchmark
    python trainer/gpu_runtime.py --benchmark-chat --threads 10
    python trainer/gpu_runtime.py --setup
    python trainer/gpu_runtime.py --check --python C:/Python312/python.exe
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

CACHE_VERSION = 1
CHAT_CACHE_VERSION = 1
SPEED_MARGIN = 1.15
CHAT_PROMPT = "how do I make a part disappear when it is touched"

PROBE = r'''
import json, sys
out = {"python": sys.executable, "cuda": False, "directml": False, "gpu": "", "ready": False}
try:
    import numpy
    import torch
    out["numpy"] = True
    out["torch"] = torch.__version__
    if torch.cuda.is_available() and torch.cuda.device_count() > 0:
        out["cuda"] = True
        out["gpu"] = torch.cuda.get_device_name(0)
    else:
        try:
            import torch_directml
            if torch_directml.device_count() > 0:
                out["directml"] = True
                out["gpu"] = str(torch_directml.device_name(0) or "").replace("\x00", "").strip() or "DirectML GPU"
        except Exception:
            pass
    out["ready"] = bool(out["cuda"] or out["directml"])
except Exception as error:
    out["error"] = str(error)
print(json.dumps(out))
'''

BENCH = r'''
import json, sys, time
try:
    import torch
    trainer_dir, checkpoint, device_arg, width, batch, steps = sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4]), int(sys.argv[5]), int(sys.argv[6])
    sys.path.insert(0, trainer_dir)
    import forge_student as fs
    payload = torch.load(checkpoint, map_location="cpu", weights_only=True)
    cfg = fs.Config(**payload["config"])
    chosen = fs.resolve_device(device_arg)
    if device_arg != "cpu" and chosen["kind"] != device_arg:
        raise RuntimeError(str(device_arg) + " is not available")
    device = chosen["device"]
    torch.manual_seed(0)
    model = fs.Student(cfg)
    model.to(device)
    model.train()
    optimizer = torch.optim.AdamW(model.parameters(), lr=1e-4)
    micro = fs.micro_batch_for_width(batch, width, chosen["kind"])
    gen = torch.Generator().manual_seed(1)
    ids = torch.randint(0, cfg.vocab, (batch, width), generator=gen, dtype=torch.long)
    labels = ids.clone()
    labels[:, : width // 3] = -100
    times = []
    for index in range(steps + 1):
        start = time.time()
        fs.backward_batch(model, ids, labels, device, micro, optimizer)
        torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
        optimizer.step()
        if index > 0:
            times.append(time.time() - start)
    print(json.dumps({"ok": True, "kind": chosen["kind"], "name": chosen["name"], "seconds": round(min(times), 3), "micro": micro}))
except Exception as error:
    print(json.dumps({"ok": False, "error": " ".join(str(error).split())[:240]}))
'''


CHAT_BENCH = r'''
import json, sys, time
try:
    import torch
    trainer_dir, checkpoint, device_arg, threads = sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4])
    if threads > 0:
        torch.set_num_threads(min(64, max(1, threads)))
    sys.path.insert(0, trainer_dir)
    import forge_student as fs
    chosen = fs.resolve_device(device_arg)
    if device_arg != "cpu" and chosen["kind"] != device_arg:
        raise RuntimeError(str(device_arg) + " is not available")
    model, _cfg = fs.load(checkpoint)
    if chosen["kind"] != "cpu":
        model = model.to(chosen["device"])
    prompt = "how do I make a part disappear when it is touched"
    model.generate_thought(prompt, max_new=8, temperature=0.3, repetition_penalty=1.05)
    times = []
    for _ in range(2):
        start = time.time()
        model.generate_thought(prompt, max_new=24, temperature=0.3, repetition_penalty=1.05)
        times.append(time.time() - start)
    print(json.dumps({"ok": True, "kind": chosen["kind"], "name": chosen["name"], "seconds": round(min(times), 3)}))
except Exception as error:
    print(json.dumps({"ok": False, "error": " ".join(str(error).split())[:240]}))
'''


def _run_flags() -> int:
    return getattr(subprocess, "CREATE_NO_WINDOW", 0)


def _resolve_exe(python: str) -> str:
    """Absolute executable path for one interpreter name or path."""
    exe = shutil.which(python) or python
    if os.path.exists(exe):
        # Windows does not run a relative executable path with forward slashes.
        exe = os.path.abspath(exe)
    return exe


def probe_python(python: str, timeout: float = 25.0) -> dict | None:
    """Ask one interpreter which GPU it can train on. Returns None if it cannot run."""
    try:
        done = subprocess.run(
            [_resolve_exe(python), "-c", PROBE],
            capture_output=True, text=True, timeout=timeout,
            creationflags=_run_flags(),
            env={**os.environ, "PYTHONIOENCODING": "utf-8"},
        )
    except (OSError, subprocess.SubprocessError):
        return None
    lines = [line for line in (done.stdout or "").splitlines() if line.strip()]
    if not lines:
        return None
    try:
        info = json.loads(lines[-1])
    except ValueError:
        return None
    if not isinstance(info, dict):
        return None
    device = "cuda" if info.get("cuda") else "directml" if info.get("directml") else "cpu"
    return {
        "python": str(info.get("python") or python),
        "device": device,
        "ready": bool(info.get("ready")),
        "gpu": str(info.get("gpu") or ""),
        "torch": str(info.get("torch") or ""),
        "numpy": bool(info.get("numpy")),
        "error": str(info.get("error") or ""),
    }


def candidate_pythons() -> list[str]:
    """Interpreters to probe: SF_GPU_PYTHON, python on PATH, then common installs."""
    values: list[str] = []
    configured = os.environ.get("SF_GPU_PYTHON", "").strip()
    if configured:
        values.append(configured)
    for name in ("python", "python3"):
        found = shutil.which(name)
        if found:
            values.append(found)
    local = os.environ.get("LOCALAPPDATA") or str(Path.home() / "AppData" / "Local")
    for folder in sorted((Path(local) / "Programs" / "Python").glob("Python3*"), reverse=True):
        exe = folder / "python.exe"
        if exe.exists():
            values.append(str(exe))
    values.append(sys.executable)
    seen: set[str] = set()
    unique: list[str] = []
    for value in values:
        key = os.path.normcase(os.path.abspath(value))
        if key in seen or not os.path.exists(value):
            continue
        seen.add(key)
        unique.append(value)
    return unique


def find_gpu_runtime() -> dict | None:
    """First interpreter that can train on a CUDA or DirectML GPU, or None."""
    for python in candidate_pythons():
        info = probe_python(python)
        if info and info["ready"]:
            return info
    return None


def student_home() -> Path:
    base = os.environ.get("LOCALAPPDATA") or os.environ.get("APPDATA") or str(Path.home())
    return Path(base) / "StudioForge AI" / "student"


def benchmark_path() -> Path:
    return student_home() / "gpu-benchmark.json"


def read_gpu_benchmark(gpu_name: str, device: str) -> dict | None:
    """The saved speed check for this GPU and device, or None when it is missing or stale."""
    try:
        cached = json.loads(benchmark_path().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(cached, dict) or int(cached.get("version", 0)) != CACHE_VERSION:
        return None
    if cached.get("gpu") != gpu_name or cached.get("device") != device or not isinstance(cached.get("use_gpu"), bool):
        return None
    return cached


def run_benchmark(
    python: str, trainer_dir: str, checkpoint: str, device: str,
    width: int = 384, batch: int = 8, steps: int = 2, timeout: float = 300.0,
) -> dict:
    """Time real training steps of the checkpoint's model on one interpreter and device."""
    try:
        done = subprocess.run(
            [_resolve_exe(python), "-c", BENCH, str(trainer_dir), str(checkpoint), device, str(width), str(batch), str(steps)],
            capture_output=True, text=True, timeout=timeout, creationflags=_run_flags(),
            env={**os.environ, "PYTHONIOENCODING": "utf-8"},
        )
    except (OSError, subprocess.SubprocessError) as error:
        return {"ok": False, "error": " ".join(f"{type(error).__name__}: {error}".split())[:240]}
    lines = [line for line in (done.stdout or "").splitlines() if line.strip()]
    for line in reversed(lines):
        try:
            info = json.loads(line)
        except ValueError:
            continue
        if isinstance(info, dict):
            return info
    tail = (done.stderr or "").strip().splitlines()
    return {"ok": False, "error": (tail[-1] if tail else f"the speed check exited with {done.returncode}")[:240]}


def benchmark_gpu(
    gpu_python: str, trainer_dir: str, checkpoint: str,
    width: int = 384, batch: int = 8, steps: int = 2,
    cpu_python: str | None = None, use_cache: bool = True,
) -> dict:
    """Time one real training step on the CPU and on the GPU; cache whether the GPU wins.

    A GPU is chosen only when it is within SPEED_MARGIN of the CPU (or faster). The cache
    lives in the student folder and is keyed by the GPU and device names.
    """
    gpu = probe_python(gpu_python)
    if not gpu or not gpu["ready"]:
        return {"ok": False, "use_gpu": False, "cached": False, "error": "no GPU Python with CUDA or DirectML was found"}
    if use_cache:
        cached = read_gpu_benchmark(gpu["gpu"], gpu["device"])
        if cached:
            return {**cached, "cached": True}
    cpu = run_benchmark(cpu_python or sys.executable, trainer_dir, checkpoint, "cpu", width, batch, steps)
    gpu_run = run_benchmark(gpu["python"], trainer_dir, checkpoint, gpu["device"], width, batch, steps)
    cpu_ok, gpu_ok = bool(cpu.get("ok")), bool(gpu_run.get("ok"))
    cpu_seconds = float(cpu["seconds"]) if cpu_ok and cpu.get("seconds") is not None else None
    gpu_seconds = float(gpu_run["seconds"]) if gpu_ok and gpu_run.get("seconds") is not None else None
    use_gpu = bool(cpu_seconds and gpu_seconds and gpu_seconds <= cpu_seconds * SPEED_MARGIN)
    result = {
        "ok": bool(cpu_ok and gpu_ok),
        "version": CACHE_VERSION,
        "gpu": gpu["gpu"],
        "device": gpu["device"],
        "gpu_python": gpu["python"],
        "cpu_seconds": round(cpu_seconds, 3) if cpu_seconds is not None else None,
        "gpu_seconds": round(gpu_seconds, 3) if gpu_seconds is not None else None,
        "use_gpu": use_gpu,
        "cached": False,
        "error": "" if (cpu_ok and gpu_ok) else str(gpu_run.get("error") or cpu.get("error") or "the speed check failed"),
        "at": int(time.time()),
    }
    if cpu_ok:
        try:
            path = benchmark_path()
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(json.dumps(result, indent=2), encoding="utf-8")
        except OSError:
            pass
    return result


def chat_benchmark_path() -> Path:
    return student_home() / "gpu-chat-benchmark.json"


def checkpoint_stamp(path: str) -> str:
    """Identify one checkpoint file: path, byte size and mtime in ms (the app uses the same form)."""
    try:
        st = os.stat(path)
        return f"{os.path.abspath(path)}|{st.st_size}|{int(round(st.st_mtime * 1000))}"
    except OSError:
        return os.path.abspath(path)


def read_chat_benchmark(
    gpu_name: str, device: str, gpu_python: str, threads: int, checkpoint: str,
) -> dict | None:
    """The saved chat speed check for this GPU, interpreter, thread count and checkpoint, or None."""
    try:
        cached = json.loads(chat_benchmark_path().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(cached, dict) or int(cached.get("version", 0)) != CHAT_CACHE_VERSION:
        return None
    if cached.get("gpu") != gpu_name or cached.get("device") != device or not isinstance(cached.get("use_gpu"), bool):
        return None
    if cached.get("gpu_python") != gpu_python or int(cached.get("threads") or 0) != int(threads):
        return None
    if cached.get("checkpoint") != checkpoint:
        return None
    return cached


def run_chat_benchmark(
    python: str, trainer_dir: str, checkpoint: str, device: str, threads: int,
    timeout: float = 120.0,
) -> dict:
    """Time short real Forge V1.0 generations of the checkpoint on one interpreter and device."""
    try:
        done = subprocess.run(
            [_resolve_exe(python), "-c", CHAT_BENCH, str(trainer_dir), str(checkpoint), device, str(int(threads))],
            capture_output=True, text=True, timeout=timeout, creationflags=_run_flags(),
            env={**os.environ, "PYTHONIOENCODING": "utf-8"},
        )
    except (OSError, subprocess.SubprocessError) as error:
        return {"ok": False, "error": " ".join(f"{type(error).__name__}: {error}".split())[:240]}
    lines = [line for line in (done.stdout or "").splitlines() if line.strip()]
    for line in reversed(lines):
        try:
            info = json.loads(line)
        except ValueError:
            continue
        if isinstance(info, dict):
            return info
    tail = (done.stderr or "").strip().splitlines()
    return {"ok": False, "error": (tail[-1] if tail else f"the chat speed check exited with {done.returncode}")[:240]}


def benchmark_chat_gpu(
    gpu_python: str, trainer_dir: str, checkpoint: str, threads: int = 10,
    cpu_python: str | None = None, use_cache: bool = True,
) -> dict:
    """Time a short chat generation on the CPU and on the GPU; cache whether the GPU wins.

    The GPU is chosen only when it is within SPEED_MARGIN of the CPU (or faster). The cache
    lives in the student folder and is keyed by the GPU, device, interpreter, thread count and
    checkpoint, so a new GPU driver Python, thread count or trained checkpoint checks again.
    """
    gpu = probe_python(gpu_python)
    if not gpu or not gpu["ready"]:
        return {"ok": False, "use_gpu": False, "cached": False, "error": "no GPU Python with CUDA or DirectML was found"}
    stamp = checkpoint_stamp(checkpoint)
    if use_cache:
        cached = read_chat_benchmark(gpu["gpu"], gpu["device"], gpu["python"], threads, stamp)
        if cached:
            return {**cached, "cached": True}
    cpu = run_chat_benchmark(cpu_python or sys.executable, trainer_dir, checkpoint, "cpu", threads)
    gpu_run = run_chat_benchmark(gpu["python"], trainer_dir, checkpoint, gpu["device"], threads)
    cpu_ok, gpu_ok = bool(cpu.get("ok")), bool(gpu_run.get("ok"))
    cpu_seconds = float(cpu["seconds"]) if cpu_ok and cpu.get("seconds") is not None else None
    gpu_seconds = float(gpu_run["seconds"]) if gpu_ok and gpu_run.get("seconds") is not None else None
    use_gpu = bool(cpu_seconds and gpu_seconds and gpu_seconds <= cpu_seconds * SPEED_MARGIN)
    result = {
        "ok": bool(cpu_ok and gpu_ok),
        "version": CHAT_CACHE_VERSION,
        "gpu": gpu["gpu"],
        "device": gpu["device"],
        "gpu_python": gpu["python"],
        "threads": int(threads),
        "checkpoint": stamp,
        "cpu_seconds": round(cpu_seconds, 3) if cpu_seconds is not None else None,
        "gpu_seconds": round(gpu_seconds, 3) if gpu_seconds is not None else None,
        "use_gpu": use_gpu,
        "cached": False,
        "error": "" if (cpu_ok and gpu_ok) else str(gpu_run.get("error") or cpu.get("error") or "the speed check failed"),
        "at": int(time.time()),
    }
    if cpu_ok:
        try:
            path = chat_benchmark_path()
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(json.dumps(result, indent=2), encoding="utf-8")
        except OSError:
            pass
    return result


def setup() -> int:
    """Report a GPU Python, or install torch-directml into the first Python with pip."""
    runtime = find_gpu_runtime()
    if runtime:
        print(json.dumps({"ok": True, "gpu": runtime, "installed": False}, indent=2), flush=True)
        return 0
    for python in candidate_pythons():
        try:
            pip = subprocess.run(
                [python, "-m", "pip", "--version"],
                capture_output=True, text=True, timeout=60, creationflags=_run_flags(),
            )
        except (OSError, subprocess.SubprocessError):
            continue
        if pip.returncode != 0:
            continue
        print(f"Installing torch-directml for {python} ...", flush=True)
        install = subprocess.call([python, "-m", "pip", "install", "--upgrade", "torch-directml"], creationflags=_run_flags())
        if install != 0:
            continue
        runtime = probe_python(python)
        if runtime and runtime["ready"]:
            print(json.dumps({"ok": True, "gpu": runtime, "installed": True}, indent=2), flush=True)
            return 0
    print(json.dumps({
        "ok": False,
        "gpu": None,
        "message": "No Python with CUDA or DirectML was found. Install Python 3.12 from python.org, then run: python trainer/gpu_runtime.py --setup",
    }, indent=2), flush=True)
    return 1


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="print the GPU Python found for training")
    parser.add_argument("--benchmark", action="store_true", help="time one real training step on the CPU and the GPU and save the faster choice")
    parser.add_argument("--benchmark-chat", action="store_true", help="time short real Forge V1.0 chat generations on the CPU and the GPU and save whether the GPU is faster")
    parser.add_argument("--threads", type=int, default=10, help="with --benchmark-chat: CPU threads used for the CPU run")
    parser.add_argument("--checkpoint", default=str(Path(__file__).resolve().parent / "forge-student.pt"), help="checkpoint whose model --benchmark or --benchmark-chat times")
    parser.add_argument("--no-cache", action="store_true", help="with --benchmark or --benchmark-chat: ignore the saved speed check and measure again")
    parser.add_argument("--setup", action="store_true", help="find a GPU Python, or install torch-directml when a Python with pip exists")
    parser.add_argument("--python", default="", help="probe only this interpreter")
    args = parser.parse_args()
    if args.setup:
        return setup()
    if args.benchmark_chat:
        runtime = probe_python(args.python) if args.python else find_gpu_runtime()
        if not runtime or not runtime["ready"]:
            print(json.dumps({"ok": False, "use_gpu": False, "error": "no GPU Python with CUDA or DirectML was found"}, indent=2), flush=True)
            return 1
        result = benchmark_chat_gpu(
            runtime["python"], str(Path(__file__).resolve().parent), args.checkpoint,
            threads=args.threads, cpu_python=sys.executable, use_cache=not args.no_cache,
        )
        print(json.dumps(result, indent=2), flush=True)
        return 0 if result.get("ok") else 1
    if args.benchmark:
        runtime = probe_python(args.python) if args.python else find_gpu_runtime()
        if not runtime or not runtime["ready"]:
            print(json.dumps({"ok": False, "use_gpu": False, "error": "no GPU Python with CUDA or DirectML was found"}, indent=2), flush=True)
            return 1
        result = benchmark_gpu(
            runtime["python"], str(Path(__file__).resolve().parent), args.checkpoint,
            cpu_python=sys.executable, use_cache=not args.no_cache,
        )
        print(json.dumps(result, indent=2), flush=True)
        return 0 if result.get("ok") else 1
    if args.python:
        info = probe_python(args.python)
        print(json.dumps({"ok": bool(info), "probe": info}, indent=2), flush=True)
        return 0 if info else 1
    runtime = find_gpu_runtime()
    print(json.dumps({"ok": runtime is not None, "gpu": runtime}, indent=2), flush=True)
    return 0 if runtime else 1


if __name__ == "__main__":
    raise SystemExit(main())
