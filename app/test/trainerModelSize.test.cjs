"use strict";
/**
 * Model-size checks for the Forge V1.0 student trainer.
 *
 * train_student.py --model-size large must expose the option, start a fresh run with
 * the bigger shape (768 wide, 12 layers, 12 heads, hidden 2048), and keep the
 * standard fresh-run shape unchanged (512 wide, 8 layers, 8 heads, hidden 1280).
 * No training runs here: only --help, the captured fresh-run command and the
 * parameter counts of both shapes.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const appDir = path.join(__dirname, "..");
const trainerDir = path.join(appDir, "trainer");
const bundledRuntime = path.join(trainerDir, "runtime", process.platform === "win32" ? "python.exe" : "python");
const bundled = fs.existsSync(bundledRuntime) ? bundledRuntime : "";

function basePython() {
  if (bundled) return bundled;
  for (const name of ["python3", "python"]) {
    const probe = spawnSync(name, ["-c", "print(1)"], { encoding: "utf8" });
    if (probe.status === 0) return name;
  }
  return "";
}

function run(python, args, timeout = 120_000) {
  return spawnSync(python, args, {
    cwd: appDir,
    encoding: "utf8",
    timeout,
    env: { ...process.env, PYTHONIOENCODING: "utf-8" },
    maxBuffer: 16 * 1024 * 1024,
  });
}

const PROBE = `
import json, os, sys, tempfile, time
sys.path.insert(0, r"${trainerDir}")
try:
    import torch  # noqa: F401
except ImportError:
    print(json.dumps({"torch": False}))
    raise SystemExit(0)
import train_student as ts
import forge_student as fsmod
sizes = {}
for name, shape in ts.MODEL_SIZES.items():
    dim, layers, heads, hidden = shape
    cfg = fsmod.Config(vocab=1859, context=1536, dim=dim, layers=layers, heads=heads, hidden=hidden)
    sizes[name] = {"shape": list(shape), "params": sum(p.numel() for p in fsmod.Student(cfg).parameters())}
captured = []
ts.run = lambda cmd: captured.append([str(x) for x in cmd]) or 1
time.sleep = lambda _s: None
tmp = tempfile.mkdtemp(prefix="sf-model-size-")
fresh = {}
for size in ("standard", "large"):
    captured.clear()
    sys.argv = [
        "train_student.py", "--model-size", size, "--device", "cpu",
        "--target", "0", "--batch", "0", "--rounds", "1", "--steps", "1",
        "--lessons", os.path.join(tmp, "lessons.jsonl"), "--checkpoint", os.path.join(tmp, size + ".pt"),
    ]
    ts.main()
    cmd = next(c for c in captured if any(x.endswith("forge_student.py") for x in c))
    fresh[size] = cmd
out = {"torch": True, "sizes": sizes, "fresh": fresh}
print("PROBE_JSON:" + json.dumps(out))
`;

test("train_student.py --model-size lists standard and large and fresh runs use their shapes", (t) => {
  const python = basePython();
  if (!python) {
    t.skip("no Python interpreter available for the trainer model-size test");
    return;
  }
  const help = run(python, [path.join(trainerDir, "train_student.py"), "--help"], 60_000);
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /--model-size \{standard,large\}/, "--model-size must list standard and large");
  assert.match(help.stdout, /SF_MODEL_SIZE/, "the help must name the SF_MODEL_SIZE default");
  const probe = run(python, ["-c", PROBE], 180_000);
  assert.equal(probe.status, 0, probe.stderr);
  const line = String(probe.stdout || "").split(/\r?\n/).find((row) => row.startsWith("PROBE_JSON:"));
  assert.ok(line, `probe printed no result:\n${String(probe.stdout).slice(0, 800)}\n${String(probe.stderr).slice(0, 800)}`);
  const data = JSON.parse(line.slice("PROBE_JSON:".length));
  if (!data.torch) {
    t.skip("PyTorch is not installed in this Python, so model shapes were not built");
    return;
  }
  assert.deepEqual(data.sizes.standard.shape, [512, 8, 8, 1280], "the standard shape must not change");
  assert.deepEqual(data.sizes.large.shape, [768, 12, 12, 2048], "the large shape must be 768 wide, 12 layers, 12 heads, hidden 2048");
  assert.ok(data.sizes.standard.params > 20_000_000 && data.sizes.standard.params < 30_000_000, `standard must stay about 25M parameters (got ${data.sizes.standard.params})`);
  assert.ok(data.sizes.large.params > 80_000_000 && data.sizes.large.params < 95_000_000, `large must be about 86M parameters (got ${data.sizes.large.params})`);
  assert.ok(data.sizes.large.params > data.sizes.standard.params * 3, "large must have more than three times the parameters of standard");
  const flag = (cmd, name) => {
    const index = cmd.indexOf(name);
    return index >= 0 ? cmd[index + 1] : "";
  };
  const standard = data.fresh.standard;
  assert.equal(flag(standard, "--dim"), "512");
  assert.equal(flag(standard, "--layers"), "8");
  assert.equal(flag(standard, "--heads"), "8");
  assert.equal(flag(standard, "--hidden"), "1280");
  const large = data.fresh.large;
  assert.equal(flag(large, "--dim"), "768");
  assert.equal(flag(large, "--layers"), "12");
  assert.equal(flag(large, "--heads"), "12");
  assert.equal(flag(large, "--hidden"), "2048");
  assert.ok(large.includes("--reset"), "a fresh run must pass --reset");
  assert.ok(!large.includes("--resume"), "a fresh run must not resume an old checkpoint");
});
