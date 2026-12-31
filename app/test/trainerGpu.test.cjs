"use strict";
/**
 * GPU training checks for the Forge V1.0 student trainer.
 *
 * The bundled runtime is CPU-only. These tests prove the CPU path stays the same, that
 * gpu_runtime.py finds a separate CUDA or DirectML Python on this PC, that a DirectML
 * run trains and saves a checkpoint the bundled runtime can load, and that splitting a
 * batch into micro-batches keeps the loss and gradients of one full batch.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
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

function run(python, args, timeout = 240_000, extraEnv = {}) {
  return spawnSync(python, args, {
    cwd: appDir,
    encoding: "utf8",
    timeout,
    env: { ...process.env, ...extraEnv, PYTHONIOENCODING: "utf-8" },
    maxBuffer: 32 * 1024 * 1024,
  });
}

function skipIfNoPython(t) {
  const python = basePython();
  if (!python) {
    t.skip("no Python interpreter available for the trainer GPU tests");
    return "";
  }
  return python;
}

function lastObject(stdout) {
  const lines = String(stdout || "").replace(/\r\n/g, "\n").split("\n");
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    if (lines[index].trim() !== "{") continue;
    try {
      const value = JSON.parse(lines.slice(index).join("\n"));
      if (value && typeof value === "object" && !Array.isArray(value)) return value;
    } catch {
      // Keep looking for the start of the final result object.
    }
  }
  return null;
}

let cachedGpu;
function gpuRuntime(python) {
  if (cachedGpu !== undefined) return cachedGpu;
  const check = run(python, [path.join(trainerDir, "gpu_runtime.py"), "--check"], 90_000);
  let parsed = null;
  try {
    parsed = JSON.parse(String(check.stdout || "").trim());
  } catch {
    parsed = null;
  }
  cachedGpu = parsed && parsed.ok === true && parsed.gpu && parsed.gpu.ready === true ? parsed.gpu : null;
  return cachedGpu;
}

function tinyLessons(dir) {
  const file = path.join(dir, "tiny-lessons.jsonl");
  const rows = [
    {
      stage: "values",
      think: "I will print hello with a string.",
      messages: [
        { role: "user", content: "Write a Lua line that prints hello" },
        { role: "assistant", content: "```lua\nprint(\"hello\")\n```" },
      ],
    },
    {
      stage: "logic",
      think: "I will subtract 2 from 6.",
      messages: [
        { role: "user", content: "A player has 2 coins and needs 6. How many more coins?" },
        { role: "assistant", content: "They need 4 more coins." },
      ],
    },
  ];
  fs.writeFileSync(file, `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`, "utf8");
  return file;
}

test("gpu_runtime.py rejects the CPU-only bundled runtime and finds the GPU Python on this PC", (t) => {
  const python = skipIfNoPython(t);
  if (!python) return;
  const cpuOnly = run(python, [path.join(trainerDir, "gpu_runtime.py"), "--check", "--python", python], 90_000);
  assert.equal(cpuOnly.status, 0, cpuOnly.stderr);
  const cpuParsed = JSON.parse(String(cpuOnly.stdout).trim());
  assert.equal(cpuParsed.ok, true);
  if (bundled) {
    assert.equal(cpuParsed.probe.device, "cpu");
    assert.equal(cpuParsed.probe.ready, false, "the bundled runtime must stay CPU-only");
  }

  const found = run(python, [path.join(trainerDir, "gpu_runtime.py"), "--check"], 120_000);
  let parsed = null;
  try {
    parsed = JSON.parse(String(found.stdout || "").trim());
  } catch {
    parsed = null;
  }
  assert.ok(parsed && typeof parsed === "object", "gpu_runtime.py --check must print a JSON object");
  if (parsed.ok) {
    assert.equal(parsed.gpu.ready, true);
    assert.ok(["cuda", "directml"].includes(parsed.gpu.device), `unexpected GPU device ${parsed.gpu.device}`);
    assert.ok(parsed.gpu.gpu.length > 0, "the GPU name must be reported");
    assert.ok(parsed.gpu.torch.length > 0, "the torch version must be reported");
    assert.ok(fs.existsSync(parsed.gpu.python), `GPU Python must exist: ${parsed.gpu.python}`);
  } else {
    assert.equal(found.status, 1, "no GPU Python returns exit code 1");
  }
});

test("forge_student.py trains on the CPU and reports its device for cpu and auto", (t) => {
  const python = skipIfNoPython(t);
  if (!python) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sf-trainer-gpu-cpu-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const lessons = tinyLessons(dir);
  for (const device of ["cpu", "auto"]) {
    const checkpoint = path.join(dir, `tiny-${device}.pt`);
    const runResult = run(python, [
      path.join(trainerDir, "forge_student.py"),
      "--byte-tokens", "--lessons", lessons, "--checkpoint", checkpoint,
      "--steps", "2", "--batch", "2", "--context", "64", "--dim", "32", "--layers", "1",
      "--heads", "4", "--hidden", "64", "--device", device, "--holdout-every", "0",
      "--eval-every", "1", "--log-every", "1", "--save-every", "0", "--seed", "3",
    ]);
    assert.equal(runResult.status, 0, runResult.stderr);
    const result = lastObject(runResult.stdout);
    assert.ok(result, "the trainer must print its result JSON");
    if (device === "auto" && !bundled) continue;
    assert.equal(result.device, "cpu", `bundled runtime auto must resolve to the CPU (${device})`);
    assert.equal(result.device_name, "CPU");
    assert.equal(result.steps, 2);
    assert.ok(Number.isFinite(result.final_loss), "final loss must be a number");
    assert.ok(fs.existsSync(checkpoint), "the checkpoint must be written");
  }
});

test("forge_student.py trains on the GPU and saves a CPU checkpoint the bundled runtime loads", (t) => {
  const python = skipIfNoPython(t);
  if (!python) return;
  const gpu = gpuRuntime(python);
  if (!gpu) {
    t.skip("no Python with CUDA or torch-directml was found on this PC");
    return;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sf-trainer-gpu-dev-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const lessons = tinyLessons(dir);
  const checkpoint = path.join(dir, "tiny-gpu.pt");
  const runResult = run(gpu.python, [
    path.join(trainerDir, "forge_student.py"),
    "--byte-tokens", "--lessons", lessons, "--checkpoint", checkpoint,
    "--steps", "3", "--batch", "2", "--context", "64", "--dim", "32", "--layers", "1",
    "--heads", "4", "--hidden", "64", "--device", gpu.device, "--holdout-every", "0",
    "--eval-every", "1", "--log-every", "1", "--save-every", "0", "--seed", "3",
    "--prompt", "print hello", "--max-new", "8",
  ]);
  assert.equal(runResult.status, 0, `${runResult.stdout}\n${runResult.stderr}`);
  const result = lastObject(runResult.stdout);
  assert.ok(result, "the trainer must print its result JSON");
  assert.equal(result.device, gpu.device, "the result must name the GPU device");
  assert.ok(String(result.device_name || "").length > 0, "the result must name the GPU");
  assert.equal(result.steps, 3);
  assert.ok(Number.isFinite(result.final_loss), "the GPU loss must be a number");
  assert.equal(typeof result.sample, "string", "prompt generation after GPU training must work");
  assert.ok(fs.existsSync(checkpoint), "the GPU run must write its checkpoint");

  const loader = [
    "import json, sys, torch",
    "payload = torch.load(sys.argv[1], map_location='cpu', weights_only=True)",
    "devices = sorted({tensor.device.type for tensor in payload['state'].values()})",
    "print(json.dumps({'ok': True, 'devices': devices, 'tensors': len(payload['state']), 'dim': payload['config']['dim']}))",
  ].join("\n");
  const loaded = run(python, ["-c", loader, checkpoint]);
  assert.equal(loaded.status, 0, loaded.stderr);
  const info = JSON.parse(String(loaded.stdout).trim().split(/\r?\n/).pop());
  assert.deepEqual(info.devices, ["cpu"], "GPU-trained checkpoints must store CPU tensors");
  assert.equal(info.dim, 32);
});

test("backward_batch keeps the loss and gradients of one full batch when it splits", (t) => {
  const python = skipIfNoPython(t);
  if (!python) return;
  const script = [
    "import json, sys, torch",
    "sys.path.insert(0, sys.argv[1])",
    "import forge_student as fs",
    "torch.manual_seed(0)",
    "cfg = fs.Config(context=32, dim=32, layers=2, heads=4, hidden=64, dropout=0.0, plan_stage=True)",
    "model = fs.Student(cfg)",
    "ids = torch.randint(0, cfg.vocab, (4, 24), dtype=torch.long)",
    "labels = ids.clone()",
    "labels[:, :10] = -100",
    "labels[2, :] = -100",
    "opt = torch.optim.AdamW(model.parameters(), lr=1e-3)",
    "full = fs.backward_batch(model, ids, labels, torch.device('cpu'), 4, opt)",
    "full_grads = [p.grad.detach().clone() for p in model.parameters() if p.grad is not None]",
    "split = fs.backward_batch(model, ids, labels, torch.device('cpu'), 1, opt)",
    "split_grads = [p.grad.detach().clone() for p in model.parameters() if p.grad is not None]",
    "diff = max(float((a - b).abs().max()) for a, b in zip(full_grads, split_grads))",
    "resolved = fs.resolve_device('cpu')['kind']",
    "rejected = False",
    "try:",
    "    fs.resolve_device('bogus')",
    "except ValueError:",
    "    rejected = True",
    "widths = [fs.micro_batch_for_width(8, w, 'directml') for w in (1536, 1024, 768, 512, 300)]",
    "full_cuda = fs.micro_batch_for_width(8, 1536, 'cuda')",
    "zero = fs.backward_batch(model, ids, torch.full_like(labels, -100), torch.device('cpu'), 2, opt)",
    "out = {",
    "    'ok': bool(abs(full - split) < 1e-4 and diff < 1e-4 and len(full_grads) == len(split_grads) and resolved == 'cpu' and rejected and widths == [1, 2, 4, 8, 8] and full_cuda == 8 and zero == 0.0),",
    "    'loss_diff': abs(full - split), 'grad_diff': diff, 'grads': len(full_grads), 'resolved': resolved, 'rejected': rejected,",
    "    'widths': widths, 'full_cuda': full_cuda, 'zero': zero,",
    "}",
    "print(json.dumps(out))",
  ].join("\n");
  const scriptFile = path.join(os.tmpdir(), `sf-backward-batch-${process.pid}.py`);
  fs.writeFileSync(scriptFile, script, "utf8");
  t.after(() => fs.rmSync(scriptFile, { force: true }));
  const result = run(python, [scriptFile, trainerDir], 120_000);
  assert.equal(result.status, 0, result.stderr);
  const parsed = JSON.parse(String(result.stdout).trim().split(/\r?\n/).pop());
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
});

test("the Electron own-model trainer wires GPU detection, speed check, --device and the CPU fallback", () => {
  const trainer = fs.readFileSync(path.join(appDir, "electron", "forgeStudentTrainer.ts"), "utf8");
  const detector = fs.readFileSync(path.join(appDir, "electron", "trainerGpu.ts"), "utf8");
  assert.match(trainer, /import \{ detectGpuRuntime \} from "\.\/trainerGpu"/);
  assert.match(trainer, /OWN_MODEL_GPU_MINUTES = 6/);
  assert.match(trainer, /process\.env\.SF_STUDENT_DEVICE/);
  assert.match(trainer, /"--benchmark", "--python", gpuPython/);
  assert.match(trainer, /gpu-benchmark\.json/);
  assert.match(trainer, /bench\.use_gpu !== true/, "a GPU that lost the speed check must not be used");
  assert.match(trainer, /"--device", attempt\.device/);
  assert.match(trainer, /"--max-minutes", String\(attempt\.maxMinutes\)/);
  assert.match(trainer, /attempts\.push\(\{ python, device: "cpu", label: "CPU"/);
  assert.match(trainer, /finalStep >= steps/, "a GPU pass that hits its time limit must not count as complete");
  assert.match(trainer, /retrying on \$\{fallback\.label\}/);
  assert.match(detector, /Programs", "Python"/, "the app also checks a per-user Python install that is not on PATH");
  assert.match(detector, /Python3/);
});

test("gpu_runtime.py --benchmark times the CPU and the GPU once and caches the faster choice", (t) => {
  const python = skipIfNoPython(t);
  if (!python) return;
  const gpu = gpuRuntime(python);
  if (!gpu) {
    t.skip("no Python with CUDA or torch-directml was found on this PC");
    return;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sf-trainer-gpu-bench-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { LOCALAPPDATA: dir, APPDATA: dir };
  const cache = path.join(dir, "StudioForge AI", "student", "gpu-benchmark.json");
  const first = run(python, [
    path.join(trainerDir, "gpu_runtime.py"), "--benchmark", "--no-cache",
    "--python", gpu.python, "--checkpoint", path.join(trainerDir, "forge-student.pt"),
  ], 300_000, env);
  assert.equal(first.status, 0, `${first.stdout}\n${first.stderr}`);
  const measured = JSON.parse(String(first.stdout).trim());
  assert.equal(measured.ok, true);
  assert.equal(measured.device, gpu.device);
  assert.ok(measured.cpu_seconds > 0 && measured.gpu_seconds > 0, "both devices must be timed");
  assert.equal(typeof measured.use_gpu, "boolean");
  assert.equal(measured.cached, false);
  assert.ok(fs.existsSync(cache), "the speed check must be saved in the student folder");
  const second = run(python, [
    path.join(trainerDir, "gpu_runtime.py"), "--benchmark",
    "--python", gpu.python, "--checkpoint", path.join(trainerDir, "forge-student.pt"),
  ], 120_000, env);
  assert.equal(second.status, 0, second.stderr);
  const reused = JSON.parse(String(second.stdout).trim());
  assert.equal(reused.cached, true, "a saved speed check must be reused");
  assert.equal(reused.use_gpu, measured.use_gpu);
});

test("gpu_runtime.py --benchmark-chat times short chat generations on the CPU and the GPU and caches the choice", (t) => {
  const python = skipIfNoPython(t);
  if (!python) return;
  const gpu = gpuRuntime(python);
  if (!gpu) {
    t.skip("no Python with CUDA or torch-directml was found on this PC");
    return;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sf-trainer-gpu-chat-bench-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { LOCALAPPDATA: dir, APPDATA: dir };
  const cache = path.join(dir, "StudioForge AI", "student", "gpu-chat-benchmark.json");
  const checkpoint = path.join(trainerDir, "forge-student.pt");
  const help = run(python, [path.join(trainerDir, "gpu_runtime.py"), "--help"], 60_000);
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /--benchmark-chat/);
  const first = run(python, [
    path.join(trainerDir, "gpu_runtime.py"), "--benchmark-chat", "--no-cache", "--threads", "6",
    "--python", gpu.python, "--checkpoint", checkpoint,
  ], 300_000, env);
  assert.equal(first.status, 0, `${first.stdout}\n${first.stderr}`);
  const measured = JSON.parse(String(first.stdout).trim());
  assert.equal(measured.ok, true);
  assert.equal(measured.device, gpu.device);
  assert.equal(measured.gpu, gpu.gpu);
  assert.equal(measured.threads, 6);
  assert.ok(measured.cpu_seconds > 0 && measured.gpu_seconds > 0, "both the CPU and the GPU generation must be timed");
  assert.equal(typeof measured.use_gpu, "boolean");
  assert.equal(measured.cached, false);
  assert.match(measured.checkpoint, /forge-student\.pt\|\d+\|\d+$/, "the chat speed check is tied to this checkpoint");
  assert.ok(fs.existsSync(cache), "the chat speed check must be saved in the student folder");
  const tsStat = fs.statSync(checkpoint);
  assert.equal(`${checkpoint}|${tsStat.size}|${Math.round(tsStat.mtimeMs)}`, measured.checkpoint, "the electron and Python checkpoint stamps must agree");
  const chatDevice = require("../dist-electron/forgeChatDevice.js");
  const studentDir = path.join(dir, "StudioForge AI", "student");
  const saved = chatDevice.readChatGpuBenchmark(studentDir, { python: gpu.python, device: gpu.device, gpuName: gpu.gpu }, 6, measured.checkpoint);
  assert.ok(saved, "the electron reader accepts the chat speed check the Python helper wrote");
  assert.equal(saved.use_gpu, measured.use_gpu);
  assert.equal(chatDevice.readChatGpuBenchmark(studentDir, { python: gpu.python, device: gpu.device, gpuName: gpu.gpu }, 4, measured.checkpoint), null, "another thread count rejects the saved chat speed check");
  assert.equal(chatDevice.readChatGpuBenchmark(studentDir, { python: gpu.python, device: gpu.device, gpuName: gpu.gpu }, 6, `${measured.checkpoint}x`), null, "another checkpoint stamp rejects the saved chat speed check");
  assert.equal(fs.existsSync(path.join(dir, "StudioForge AI", "student", "gpu-benchmark.json")), false, "the chat check never overwrites the training speed check");
  const second = run(python, [
    path.join(trainerDir, "gpu_runtime.py"), "--benchmark-chat", "--threads", "6",
    "--python", gpu.python, "--checkpoint", checkpoint,
  ], 120_000, env);
  assert.equal(second.status, 0, second.stderr);
  const reused = JSON.parse(String(second.stdout).trim());
  assert.equal(reused.cached, true, "a saved chat speed check must be reused");
  assert.equal(reused.use_gpu, measured.use_gpu);
  const otherThreads = run(python, [
    path.join(trainerDir, "gpu_runtime.py"), "--benchmark-chat", "--threads", "4",
    "--python", gpu.python, "--checkpoint", checkpoint,
  ], 300_000, env);
  assert.equal(otherThreads.status, 0, `${otherThreads.stdout}\n${otherThreads.stderr}`);
  const rechecked = JSON.parse(String(otherThreads.stdout).trim());
  assert.equal(rechecked.cached, false, "a different thread count runs the chat check again");
  assert.equal(rechecked.threads, 4);
});

test("the Forge V1.0 server moves the model to a GPU on request and falls back to the CPU when a draft fails", (t) => {
  const python = skipIfNoPython(t);
  if (!python) return;
  const gpu = gpuRuntime(python);
  const runner = gpu ? gpu.python : python;
  const script = [
    "import json, sys, torch",
    "trainer_dir = sys.argv[1]",
    "sys.path.insert(0, trainer_dir)",
    "import forge_student as fs",
    "import forge_student_server as srv",
    "cfg = fs.Config(context=64, dim=32, layers=1, heads=4, hidden=64, plan_stage=True)",
    "torch.manual_seed(0)",
    "srv._model = fs.Student(cfg)",
    "srv._config = cfg",
    "srv._model_info.clear()",
    "out = {}",
    "srv._use_device('cpu')",
    "out['cpu'] = bool(srv._device_kind == 'cpu' and srv._device_name == 'CPU' and srv._model_info.get('device') == 'cpu')",
    "srv._use_device('xpu')",
    "out['missing_stays_cpu'] = bool(srv._device_kind == 'cpu')",
    "chosen = fs.resolve_device('auto')",
    "if chosen['kind'] != 'cpu':",
    "    srv._use_device(chosen['kind'])",
    "    moved = bool(srv._device_kind == chosen['kind'] and srv._model_info.get('device') == chosen['kind'])",
    "    think, reply = srv._model.generate_thought('how do I make a part disappear', max_new=6, temperature=0.3, repetition_penalty=1.05)",
    "    srv._use_device(chosen['kind'])",
    "    original = srv._model.generate_thought",
    "    calls = {'n': 0}",
    "    def flaky(*args, **kwargs):",
    "        calls['n'] += 1",
    "        if calls['n'] == 1 and srv._device_kind != 'cpu':",
    "            raise RuntimeError('simulated GPU failure')",
    "        return original(*args, **kwargs)",
    "    srv._model.generate_thought = flaky",
    "    _plan, draft = srv._student_plan_draft('how do I make a part disappear', 6, 0.3, 1.05)",
    "    out['gpu'] = {'kind': chosen['kind'], 'name': chosen['name'], 'moved': moved, 'generated': bool(isinstance(think, str) and isinstance(reply, str)), 'fallback_cpu': bool(srv._device_kind == 'cpu' and srv._model_info.get('device') == 'cpu'), 'retried': bool(calls['n'] == 2), 'draft': bool(isinstance(draft, str))}",
    "else:",
    "    out['gpu'] = None",
    "out['fingerprint'] = len(fs.weights_fingerprint(srv._model)) == 64",
    "print(json.dumps(out))",
  ].join("\n");
  const scriptFile = path.join(os.tmpdir(), `sf-server-device-${process.pid}.py`);
  fs.writeFileSync(scriptFile, script, "utf8");
  t.after(() => fs.rmSync(scriptFile, { force: true }));
  const result = run(runner, [scriptFile, trainerDir], 180_000);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  const parsed = JSON.parse(String(result.stdout).trim().split(/\r?\n/).pop());
  assert.equal(parsed.cpu, true, "the server defaults to the CPU");
  assert.equal(parsed.missing_stays_cpu, true, "a device this PC does not have keeps the CPU instead of failing");
  assert.equal(parsed.fingerprint, true, "the weights fingerprint still reads CPU tensors after a device move");
  if (gpu) {
    assert.ok(parsed.gpu, "a GPU Python must resolve a GPU device");
    assert.equal(parsed.gpu.kind, gpu.device);
    assert.equal(parsed.gpu.moved, true, "the student moves onto the GPU device");
    assert.equal(parsed.gpu.generated, true, "the student generates a draft on the GPU");
    assert.equal(parsed.gpu.fallback_cpu, true, "a failed GPU draft moves the model back to the CPU");
    assert.equal(parsed.gpu.retried, true, "a failed GPU draft is retried once on the CPU");
    assert.equal(parsed.gpu.draft, true, "the CPU retry still writes a draft");
  } else {
    assert.equal(parsed.gpu, null);
  }
});

test("train_student.py exposes --device and restarts itself with the GPU Python", (t) => {
  const python = skipIfNoPython(t);
  if (!python) return;
  const help = run(python, [path.join(trainerDir, "train_student.py"), "--help"], 60_000);
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /--device \{auto,cpu,cuda,directml,xpu,mps\}/);
  const gpu = gpuRuntime(python);
  if (!gpu) {
    t.skip("no Python with CUDA or torch-directml was found on this PC");
    return;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sf-trainer-gpu-reexec-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // An explicit GPU device skips the speed check and must restart under the GPU Python.
  const forced = run(python, [
    path.join(trainerDir, "train_student.py"),
    "--target", "0", "--batch", "0", "--rounds", "1", "--steps", "1", "--threads", "2",
    "--device", gpu.device, "--lessons", path.join(dir, "missing-lessons.jsonl"),
    "--checkpoint", path.join(dir, "reexec.pt"),
  ], 120_000);
  const output = String(forced.stdout || "");
  const marker = output.split(/\r?\n/).find((line) => line.includes("\"gpu_runtime\""));
  assert.ok(marker, `train_student.py must report the GPU runtime it found:\n${output.slice(0, 800)}`);
  const info = JSON.parse(marker).gpu_runtime;
  assert.equal(info.device, gpu.device);
  assert.equal(info.gpu, gpu.gpu);
  if (path.resolve(gpu.python).toLowerCase() !== path.resolve(python).toLowerCase()) {
    assert.equal(info.restart, true, "the bundled CPU runtime must restart with the GPU Python");
    const commandLine = output.split(/\r?\n/).find((line) => line.startsWith("$ ") && line.includes("forge_student.py")) || "";
    assert.match(commandLine, new RegExp(`--device ${gpu.device}`), "the restarted trainer must pass --device to forge_student.py");
    assert.ok(
      commandLine.toLowerCase().includes(path.basename(gpu.python).toLowerCase()),
      `the restarted trainer must run under the GPU Python: ${commandLine}`,
    );
  }
  // Auto mode reads the saved speed check; when the GPU lost it, the run stays on the CPU.
  const home = path.join(dir, "StudioForge AI", "student");
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, "gpu-benchmark.json"), JSON.stringify({
    version: 1, gpu: gpu.gpu, device: gpu.device, use_gpu: false,
    cpu_seconds: 1, gpu_seconds: 9,
  }), "utf8");
  const auto = run(python, [
    path.join(trainerDir, "train_student.py"),
    "--target", "0", "--batch", "0", "--rounds", "1", "--steps", "1", "--threads", "2",
    "--device", "auto", "--lessons", path.join(dir, "missing-lessons.jsonl"),
    "--checkpoint", path.join(dir, "reexec-auto.pt"),
  ], 120_000, { LOCALAPPDATA: dir, APPDATA: dir });
  const autoOutput = String(auto.stdout || "");
  assert.doesNotMatch(autoOutput, /"restart": true/, "auto must not restart on the GPU when the speed check says the CPU is faster");
  const checkLine = autoOutput.split(/\r?\n/).find((line) => line.includes("\"gpu_speed_check\""));
  assert.ok(checkLine, `auto mode must report the speed check it used:\n${autoOutput.slice(0, 800)}`);
  const speed = JSON.parse(checkLine).gpu_speed_check;
  assert.equal(speed.cached, true, "auto mode must reuse the saved speed check");
  assert.equal(speed.use_gpu, false);
  const autoCommand = autoOutput.split(/\r?\n/).find((line) => line.startsWith("$ ") && line.includes("forge_student.py")) || "";
  assert.match(autoCommand, /--device auto/, "the CPU run keeps --device auto for forge_student.py");
});
