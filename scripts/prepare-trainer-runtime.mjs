/**
 * Build the portable trainer runtime that ships beside the trainer scripts.
 *
 * The app must train on a PC that has never installed Python. This copies the interpreter
 * that built the current environment plus the small import surface PyTorch needs, and trims
 * headers, static libraries, tests and caches that are only useful to developers.
 *
 *   node scripts/prepare-trainer-runtime.mjs
 *
 * Output: trainer/runtime/python.exe and trainer/runtime/Lib/site-packages/*
 * It is intentionally not a virtualenv: the folder is relocatable and is copied verbatim into
 * the installed resources directory.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

if (process.platform !== "win32") {
  console.error("prepare-trainer-runtime: the portable Python + PyTorch runtime is Windows-only. Run this on Windows.");
  process.exit(1);
}

const root = path.resolve(import.meta.dirname, "..");
const output = path.join(root, "trainer", "runtime");
const python = process.env.SF_TRAINER_PYTHON || "python";
const probe = `
import importlib.util, json, sys, sysconfig
names = ["torch", "torchgen", "numpy", "filelock", "typing_extensions", "sympy", "networkx", "jinja2", "fsspec", "mpmath", "markupsafe", "setuptools"]
packages = {}
for name in names:
    spec = importlib.util.find_spec(name)
    if spec is None:
        continue
    if spec.submodule_search_locations:
        packages[name] = list(spec.submodule_search_locations)[0]
    elif spec.origin:
        packages[name] = spec.origin
print(json.dumps({
    "executable": sys.executable,
    "prefix": sys.prefix,
    "stdlib": sysconfig.get_path("stdlib"),
    "platformStdlib": sysconfig.get_path("platstdlib"),
    "packages": packages,
}))
`;

let info;
try {
  info = JSON.parse(execFileSync(python, ["-c", probe], { encoding: "utf8" }));
} catch (error) {
  console.error("trainer runtime: no working Python with torch/numpy was found.", error.message);
  process.exit(1);
}
const missing = ["torch", "numpy"].filter((name) => !info.packages[name]);
if (missing.length) {
  console.error(`trainer runtime: missing Python package${missing.length === 1 ? "" : "s"}: ${missing.join(", ")}`);
  process.exit(1);
}

const core = path.dirname(info.executable);
if (!fs.existsSync(path.join(core, "python.exe"))) {
  console.error(`trainer runtime: ${info.executable} is not a Windows Python installation.`);
  process.exit(1);
}

const log = (...parts) => console.log("trainer runtime:", ...parts);
fs.rmSync(output, { recursive: true, force: true });
fs.mkdirSync(path.join(output, "Lib", "site-packages"), { recursive: true });

/** Copy while leaving developer-only payloads behind. */
function copy(source, destination, options = {}) {
  if (!fs.existsSync(source)) return;
  const stat = fs.statSync(source);
  if (stat.isDirectory()) {
    fs.mkdirSync(destination, { recursive: true });
    for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
      if (options.skipDirs?.includes(entry.name)) continue;
      copy(path.join(source, entry.name), path.join(destination, entry.name), options);
    }
    return;
  }
  if (options.skipFiles?.some((rule) => rule.test(source))) return;
  fs.copyFileSync(source, destination);
}

const packageRoot = path.dirname(path.dirname(info.packages.torch));
log(`using ${info.executable}`);
log(`packages from ${packageRoot}`);

// Interpreter, DLLs and the standard library. Doc/, include/, libs/, tcl/ and Scripts/ are not
// needed by the trainer.
for (const entry of fs.readdirSync(core, { withFileTypes: true })) {
  if (["Lib", "DLLs", "Doc", "include", "libs", "tcl", "share", "Scripts", "__install__.json"].includes(entry.name)) continue;
  copy(path.join(core, entry.name), path.join(output, entry.name));
}
copy(path.join(core, "DLLs"), path.join(output, "DLLs"), {
  skipDirs: ["__pycache__", "test", "tests"],
  skipFiles: [/\.(?:lib|exp|pdb)$/i],
});
const stdlib = fs.existsSync(info.stdlib) ? info.stdlib : path.join(core, "Lib");
copy(stdlib, path.join(output, "Lib"), {
  skipDirs: ["site-packages", "test", "tests", "idlelib", "tkinter", "turtledemo", "ensurepip", "venv", "__pycache__"],
  skipFiles: [/\.(?:pyc|pyo)$/i],
});

const sitePackages = path.join(output, "Lib", "site-packages");
const copied = new Set();
function copyPackage(name) {
  if (copied.has(name) || !info.packages[name]) return;
  copied.add(name);
  const source = info.packages[name];
  const base = path.basename(source);
  const destination = path.join(sitePackages, base);
  if (name === "torch") {
    // torch/lib keeps every runtime DLL; the headers, static libs and test suite do not ship.
    copy(source, destination, {
      skipDirs: ["__pycache__", "include", "test", "tests", "share", "bin"],
      skipFiles: [/\.(?:lib|exp|pdb|pyi|h|hpp|a)$/i],
    });
    // torch imports torch.testing._internal.logging_tensor at startup; keep the testing package.
    return;
  }
  copy(source, destination, {
    skipDirs: ["__pycache__", "tests", "test", "docs", "doc"],
    skipFiles: [/\.(?:pyc|pyo|pyi|h|hpp|a)$/i],
  });
}

for (const name of ["torch", "torchgen", "numpy", "filelock", "typing_extensions", "sympy", "networkx", "jinja2", "fsspec", "mpmath", "markupsafe", "setuptools"]) {
  copyPackage(name);
}

// numpy's bundled OpenBLAS lives next to the numpy package, which can be in a different
// site-packages directory from torch (on this machine it is in the Python install).
const numpyParent = path.dirname(info.packages.numpy);
for (const name of fs.readdirSync(numpyParent)) {
  if (/^numpy\.libs$/i.test(name)) copy(path.join(numpyParent, name), path.join(sitePackages, name));
}
// Torch's package metadata is used by torch.__version__ and by a few version checks.
for (const name of fs.readdirSync(packageRoot)) {
  if (/^torch-.*\.dist-info$/i.test(name)) copy(path.join(packageRoot, name), path.join(sitePackages, name), { skipFiles: [/RECORD$/] });
}

// PyTorch and NumPy runtime DLLs expect the Microsoft C++ runtime. Windows 10 ships the
// Universal CRT but not necessarily msvcp140, so carry the redistributable beside Python.
const windows = process.env.WINDIR || "C:\\Windows";
for (const dll of ["msvcp140.dll", "msvcp140_1.dll", "msvcp140_2.dll", "concrt140.dll", "vcomp140.dll"]) {
  const source = path.join(windows, "System32", dll);
  if (fs.existsSync(source)) fs.copyFileSync(source, path.join(output, dll));
}

fs.writeFileSync(
  path.join(output, "README.txt"),
  `StudioForge AI portable trainer runtime\n\nPython ${execFileSync(path.join(output, "python.exe"), ["-c", "import sys; print(sys.version.split()[0])"], { encoding: "utf8" }).trim()} with PyTorch CPU and NumPy.\nCopied from ${info.executable}. Do not edit this folder; rebuild it with scripts/prepare-trainer-runtime.mjs.\n`,
);

const runtimePython = path.join(output, "python.exe");
log("testing the copied interpreter…");
execFileSync(runtimePython, ["-c", "import numpy, torch; print('imports', numpy.__version__, torch.__version__)"], {
  cwd: output,
  stdio: "inherit",
  env: { ...process.env, PYTHONNOUSERSITE: "1", PYTHONUTF8: "1" },
});

log("testing the trainer pipeline…");
const verify = path.join(root, ".verify-trainer-runtime");
fs.rmSync(verify, { recursive: true, force: true });
fs.mkdirSync(verify, { recursive: true });
try {
  execFileSync(runtimePython, [
    path.join(root, "trainer", "train_anywhere.py"),
    "--self-test",
    "--steps", "2",
    "--batch", "2",
    "--amp", "off",
    "--loader-workers", "0",
    "--hidden", "16",
    "--embed", "8",
    "--cache", path.join(verify, "cache.npz"),
    "--out", path.join(verify, "model.json"),
  ], {
    cwd: output,
    stdio: "inherit",
    env: { ...process.env, PYTHONNOUSERSITE: "1", PYTHONUTF8: "1", OMP_NUM_THREADS: "2", MKL_NUM_THREADS: "2" },
  });
  const model = path.join(verify, "model.json");
  if (!fs.existsSync(model) || fs.statSync(model).size < 1024) throw new Error("self-test did not write a model");
  log(`self-test model ${(fs.statSync(model).size / 1024).toFixed(0)} KB`);
} finally {
  fs.rmSync(verify, { recursive: true, force: true });
}

let total = 0;
(function measure(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) measure(file);
    else total += fs.statSync(file).size;
  }
})(output);
log(`ready: ${(total / 1e6).toFixed(0)} MB at ${output}`);
