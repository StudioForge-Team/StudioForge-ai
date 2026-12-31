import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { trainerEnv } from "./trainerRuntime";

/**
 * GPU training is optional and must never make the app depend on a machine-wide install.
 * The portable runtime is CPU-only, so look for a separate Python that already carries a
 * CUDA torch build or torch-directml (AMD/Intel on Windows). If one is found, the trainer
 * uses it; otherwise the packaged CPU runtime remains the reliable default.
 */
export type GpuRuntime = {
  python: string;
  device: "cuda" | "directml";
  gpuName: string;
  /** Required for corpus preparation, but not for training an existing cache. */
  scipy: boolean;
};

const PROBE = `
import json, sys
out = {"python": sys.executable, "cuda": False, "directml": False, "gpu": "", "ready": False}
try:
    import numpy
    import torch
    out["numpy"] = True
    out["torch"] = torch.__version__
    try:
        import scipy
        out["scipy"] = True
    except Exception:
        out["scipy"] = False
    if torch.cuda.is_available() and torch.cuda.device_count() > 0:
        out["cuda"] = True
        out["gpu"] = torch.cuda.get_device_name(0)
    else:
        try:
            import torch_directml
            if torch_directml.device_count() > 0:
                out["directml"] = True
                name = torch_directml.device_name(0)
                out["gpu"] = str(name or "").replace("\\x00", "").strip() or "DirectML GPU"
        except Exception:
            pass
    out["ready"] = bool(out["cuda"] or out["directml"])
except Exception as error:
    out["error"] = str(error)
print(json.dumps(out))
`;

let cached: Promise<GpuRuntime | null> | null = null;

function probe(python: string): Promise<GpuRuntime | null> {
  return new Promise((resolve) => {
    execFile(
      python,
      ["-c", PROBE],
      { timeout: 20_000, windowsHide: true, maxBuffer: 1024 * 1024, env: trainerEnv({}, { portable: false }) },
      (error, stdout) => {
        if (error || !stdout) {
          resolve(null);
          return;
        }
        try {
          const info = JSON.parse(String(stdout).trim()) as {
            python?: string;
            cuda?: boolean;
            directml?: boolean;
            gpu?: string;
            ready?: boolean;
            numpy?: boolean;
            scipy?: boolean;
          };
          if (!info.ready || !info.numpy) {
            resolve(null);
            return;
          }
          resolve({
            python: info.python || python,
            device: info.cuda ? "cuda" : "directml",
            gpuName: (info.gpu || (info.cuda ? "CUDA GPU" : "DirectML GPU")).trim(),
            scipy: info.scipy === true,
          });
        } catch {
          resolve(null);
        }
      },
    );
  });
}

function candidates(): string[] {
  const configured = process.env.SF_GPU_PYTHON?.trim();
  const names = process.platform === "win32" ? ["python", "python3"] : ["python3", "python"];
  const values: Array<string | null | undefined> = [configured, ...names];
  if (process.platform === "win32") {
    // Match trainer/gpu_runtime.py: a per-user Python install works even when it is not on PATH.
    const local = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    try {
      const base = path.join(local, "Programs", "Python");
      const folders = fs.readdirSync(base).filter((name) => /^Python3/i.test(name)).sort().reverse();
      for (const folder of folders) {
        const exe = path.join(base, folder, "python.exe");
        if (fs.existsSync(exe)) values.push(exe);
      }
    } catch {
      // No per-user Python folder on this PC.
    }
  }
  // The bundled runtime is CPU-only by design, so it is not probed here: that saves a multi-second
  // torch import on a clean PC with no other Python.
  const present = values.filter((value): value is string => typeof value === "string" && value.length > 0);
  const seen = new Set<string>();
  return present.filter((value) => {
    const key = path.resolve(value).toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Cached for the app session: probing each pass would make the first step feel slower. */
export function detectGpuRuntime(): Promise<GpuRuntime | null> {
  if (!cached) {
    cached = (async () => {
      for (const candidate of candidates()) {
        const runtime = await probe(candidate);
        if (runtime) return runtime;
      }
      return null;
    })().catch(() => null);
  }
  return cached;
}
