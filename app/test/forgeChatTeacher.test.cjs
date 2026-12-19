const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const zlib = require("node:zlib");

const teacher = require("../dist-electron/forgeChatTeacher.js");
const localEngine = require("../dist-electron/localForgeEngine.js");

function readStoredLessons(root) {
  const file = path.join(root, "StudioForge", "forge", "chat-training", "corpus.jsonl.gz");
  if (!fs.existsSync(file)) return [];
  return zlib.gunzipSync(fs.readFileSync(file)).toString("utf8").trim().split(/\r?\n/).filter(Boolean).map((line) => {
    const row = JSON.parse(line);
    const kind = row.k;
    const question = row.q;
    const answer = row.a;
    const tags = [...new Set(["chat", "learned", kind, ...(Array.isArray(row.g) ? row.g : [])])].slice(0, 10);
    return {
      id: row.i,
      kind,
      title: row.t || question.replace(/\s+/g, " ").slice(0, 90),
      question,
      answer,
      text: `Question: ${question}\n\nAnswer: ${answer}`,
      source: "Chat lesson",
      tags,
      ...(row.b ? { trainedBy: row.b } : {}),
    };
  });
}

async function loadTrainer(root) {
  // Keep LOCALAPPDATA pointed at the test folder until the test restores it in its finally block.
  process.env.LOCALAPPDATA = root;
  const mock = {
    app: { getPath: (name) => name === "temp" ? os.tmpdir() : root, getAppPath: () => process.cwd() },
    BrowserWindow: { getAllWindows: () => [] },
    ipcMain: { handle: () => undefined },
    shell: { openPath: async () => "" },
  };
  const load = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === "electron") return mock;
    return load.call(this, request, parent, isMain);
  };
  const file = require.resolve("../dist-electron/forgeChatTraining.js");
  delete require.cache[file];
  try {
    return require(file);
  } finally {
    Module._load = load;
  }
}

test("the chat teacher prompt redacts secrets and asks for one JSON lesson", () => {
  const messages = teacher.buildForgeChatTeacherMessages({
    user: 'How do I save data with api_key = "sk-secret-value-1234"?',
    assistant: 'Use a server Script with DataStoreService. Never store api_key = "sk-other-secret-5678" in a LocalScript.',
  });
  assert.equal(messages[0].role, "system");
  assert.equal(messages[1].role, "user");
  assert.match(messages[0].content, /Return only one JSON object/);
  assert.match(messages[0].content, /Use only facts from the turn/);
  assert.match(messages[0].content, /full game/);
  assert.match(messages[0].content, /core loop/);
  assert.match(messages[1].content, /User question:/);
  assert.match(messages[1].content, /Assistant answer:/);
  assert.doesNotMatch(messages[1].content, /sk-secret-value-1234|sk-other-secret-5678/);
});

test("the chat teacher parser accepts fenced JSON and rejects unusable replies", () => {
  const raw = `\`\`\`json\n${JSON.stringify({
    keep: true,
    kind: "coding",
    title: "Server coin reward",
    answer: "Use a server Script with a debounced Touched event. Give exactly one coin reward and test the touch once.",
    tags: ["Coins", "DataStore!", ""],
  })}\n\`\`\``;
  const parsed = teacher.parseForgeChatTeacherReply(raw, { title: "fallback", kind: "planning" });
  assert.equal(parsed.keep, true);
  assert.equal(parsed.kind, "coding");
  assert.equal(parsed.title, "Server coin reward");
  assert.match(parsed.answer, /debounced Touched event/);
  assert.deepEqual(parsed.tags, ["coins", "datastore"]);
  assert.deepEqual(
    teacher.parseForgeChatTeacherReply('{"keep":false}', { title: "fallback", kind: "planning" }),
    { keep: false },
  );
  assert.throws(
    () => teacher.parseForgeChatTeacherReply("not json", { title: "fallback", kind: "planning" }),
    /valid JSON/,
  );
  assert.throws(
    () => teacher.parseForgeChatTeacherReply('{"keep":true,"answer":"short"}', { title: "fallback", kind: "planning" }),
    /usable answer/,
  );
});

test("the teacher parser rejects prompt echo and repairs title, tags and kind", () => {
  const fallback = { title: "who are you", kind: "planning", question: "who are you" };
  assert.throws(
    () => teacher.parseForgeChatTeacherReply(JSON.stringify({
      keep: true,
      kind: "coding",
      title: "search title under 90 characters",
      answer: "complete lesson under 2000 characters; keep code blocks",
      tags: ["up-to-6-short-search-tag"],
    }), fallback),
    /usable answer/,
  );
  const parsed = teacher.parseForgeChatTeacherReply(JSON.stringify({
    keep: true,
    kind: "coding",
    title: "search title under 90 characters",
    answer: "I am Forge V1.0, a local Roblox coding assistant that can help with scripts and game tasks.",
    tags: ["up-to-6-short-search-tag", "roblox"],
  }), fallback);
  assert.equal(parsed.keep, true);
  const salvaged = teacher.parseForgeChatTeacherReply(JSON.stringify({
    keep: false,
    kind: "coding",
    title: "Print script",
    answer: "Create a Script in ServerScriptService.\n```lua\nprint(\"Hello\")\n```\nRun the game and check the Output window.",
    tags: ["print"],
  }), { title: "make a print script", kind: "coding", question: "make a print script" });
  assert.equal(salvaged.keep, true, "a full lesson is kept even when the small model sets keep to false");
  assert.equal(salvaged.kind, "coding");
  assert.equal(parsed.title, "who are you", "a placeholder title falls back to the question");
  assert.equal(parsed.kind, "speech", "a name or ability question is speech, not coding");
  assert.deepEqual(parsed.tags, ["roblox"]);
  assert.equal(
    teacher.inferForgeChatKind("what do you have at your disposal", "I can generate assets and test ideas for your game."),
    "speech",
  );
  assert.equal(teacher.inferForgeChatKind("make a print script", "Use a server Script with print(\"Hello\")."), "coding");

  assert.throws(
    () => teacher.parseForgeChatTeacherReply(JSON.stringify({
      keep: true,
      kind: "coding",
      title: "Short title for the lesson",
      answer: "The lesson text, up to 2000 characters, written for the student to recall later.",
      tags: ["short lowercase search words"],
    }), { title: "who are you", kind: "speech", question: "who are you" }),
    /usable answer/,
    "field-description echo from the new prompt is rejected",
  );
  const fieldEchoTitle = teacher.parseForgeChatTeacherReply(JSON.stringify({
    keep: true,
    kind: "coding",
    title: "Short title for the lesson",
    answer: "Use a server Script with a debounced Touched event. Give the player one coin reward and test the touch once.",
    tags: ["short lowercase search words", "coins"],
  }), { title: "make a coin", kind: "coding", question: "make a coin" });
  assert.equal(fieldEchoTitle.title, "make a coin");
  assert.deepEqual(fieldEchoTitle.tags, ["coins"]);
  assert.throws(
    () => teacher.parseForgeChatTeacherReply(JSON.stringify({
      keep: true,
      kind: "coding",
      title: "Print script",
      answer: "Use a Script in ServerScriptService.\n```lua\nprint(\"Hello\")",
    }), { title: "make a print script", kind: "coding" }),
    /incomplete code block/,
  );
  assert.throws(
    () => teacher.parseForgeChatTeacherReply(JSON.stringify({
      keep: true,
      kind: "coding",
      title: "Print script",
      answer: "Create a Script in ServerScriptService and set the name of the script to",
    }), { title: "make a print script", kind: "coding" }),
    /middle of a sentence/,
  );
});

test("the chat teacher route falls back when the first free gateway is busy and sends no user key", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    if (calls.length === 1) return new Response("busy", { status: 429 });
    return new Response(JSON.stringify({
      choices: [{
        message: {
          content: JSON.stringify({
            keep: true,
            kind: "planning",
            title: "Reset the round",
            answer: "Track live players on the server. When one remains, show a short end screen and reset the round after five seconds.",
            tags: ["round"],
          }),
        },
      }],
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  const result = await teacher.requestForgeChatTeacherLesson({
    user: "How do I reset a round when one player is left?",
    assistant: "Use a server Script to count players and start a new round when one remains. This is the raw answer.",
    kindHint: "planning",
  }, { fetchImpl, timeoutMs: 1_000 });
  assert.equal(result.keep, true);
  assert.equal(result.model, "Nemotron 3 Ultra 550B");
  assert.equal(result.kind, "planning");
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, "https://ai-gateway.kilo.ai/api/v1/chat/completions");
  assert.equal(calls[0].body.model, "nvidia/nemotron-3-ultra-550b-a55b:free");
  assert.equal(calls[0].body.reasoning_effort, "none");
  assert.equal(calls[0].init.headers.Authorization, undefined);
  assert.equal(calls[1].url, "https://blockrun.ai/api/v1/chat/completions");
  assert.equal(calls[1].body.model, "nvidia/nemotron-3-ultra-550b");

  // The busy gateway stays on cooldown, so the next lesson starts on the route that worked.
  const next = await teacher.requestForgeChatTeacherLesson({
    user: "How do I save coins?",
    assistant: "Use a server Script with DataStoreService and pcall around UpdateAsync.",
  }, { fetchImpl, timeoutMs: 1_000 });
  assert.equal(next.keep, true);
  assert.equal(calls.length, 3);
  assert.equal(calls[2].url, "https://blockrun.ai/api/v1/chat/completions");
  assert.equal(calls[2].body.model, "nvidia/nemotron-3-ultra-550b");
});

test("the chat teacher throws after every free route fails", async () => {
  await assert.rejects(
    () => teacher.requestForgeChatTeacherLesson({
      user: "How do I make a coin?",
      assistant: "Use a server Script with a debounced Touched event so one coin reward is given per touch.",
    }, {
      routes: [teacher.FORGE_CHAT_TEACHER_ROUTES[0]],
      fetchImpl: async () => new Response("down", { status: 503 }),
      timeoutMs: 1_000,
    }),
    /HTTP 503/,
  );
});

test("cancelling a teacher request stops the old route without cooling it down", async () => {
  const controller = new AbortController();
  let calls = 0;
  let sawAbort = false;
  const fetchImpl = (_url, init) => {
    calls += 1;
    return new Promise((_resolve, reject) => {
      init.signal.addEventListener("abort", () => {
        sawAbort = true;
        reject(new Error("request aborted"));
      }, { once: true });
    });
  };
  const pending = teacher.requestForgeChatTeacherLesson({
    user: "How do I make a coin?",
    assistant: "Use a server Script with a debounced Touched event so one coin reward is given per touch.",
  }, { fetchImpl, timeoutMs: 5_000, signal: controller.signal });
  controller.abort();
  await assert.rejects(() => pending, /abort|cancel/i);
  assert.equal(sawAbort, true);
  assert.equal(calls, 1, "a cancelled request does not try the next free route");
});

test("Local AI teacher calls the on-PC engine with JSON output and no key", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    if (calls.length === 1) return new Response("bad request", { status: 400 });
    return new Response(JSON.stringify({
      choices: [{
        message: {
          content: JSON.stringify({
            keep: true,
            kind: "planning",
            title: "Reset the round",
            answer: "Track live players on the server. When one remains, show a short end screen and reset the round after five seconds.",
            tags: ["round"],
          }),
        },
      }],
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  const result = await teacher.requestForgeChatLocalTeacherLesson({
    user: "How do I reset a round when one player is left?",
    assistant: "Use a server Script to count players and start a new round when one remains. This is the raw answer.",
    kindHint: "planning",
  }, { fetchImpl, timeoutMs: 1_000 });
  assert.equal(result.keep, true);
  assert.equal(result.model, "Local Qwen2.5 Coder 1.5B");
  assert.equal(result.kind, "planning");
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, "http://127.0.0.1:11436/v1/chat/completions");
  assert.equal(calls[0].body.model, "qwen2.5-coder-1.5b-instruct");
  assert.equal(calls[0].body.response_format.type, "json_object");
  assert.equal(calls[0].body.max_tokens, 1_000);
  assert.equal(calls[0].init.headers.Authorization, undefined);
  assert.equal(calls[1].body.response_format, undefined, "an older local engine retries without JSON mode");
});

test("Local AI engine launch plan applies CPU threads and GPU memory layers", () => {
  const cpu = localEngine.planLocalEngine(
    { deviceMode: "auto", share: 50, cpuThreadsOverride: 0, gpuMemoryShare: 80 },
    { cores: 8, gpuAvailable: false, purpose: "teacher" },
  );
  assert.equal(cpu.threads, 4);
  assert.equal(cpu.gpuLayers, 0);
  assert.equal(cpu.device, "CPU");
  assert.equal(cpu.machineShare, 50);
  assert.equal(cpu.args[cpu.args.indexOf("--port") + 1], "11436");
  assert.equal(cpu.args[cpu.args.indexOf("-t") + 1], "4");
  assert.equal(cpu.args[cpu.args.indexOf("-tb") + 1], "4");
  assert.equal(cpu.args[cpu.args.indexOf("-ngl") + 1], "0");
  assert.equal(cpu.args[cpu.args.indexOf("-c") + 1], "8192");

  const gpu = localEngine.planLocalEngine(
    { deviceMode: "gpu", share: 50, cpuThreadsOverride: 2, gpuMemoryShare: 50 },
    { cores: 8, gpuAvailable: true, purpose: "teacher" },
  );
  assert.equal(gpu.threads, 2, "a pinned thread count lower than the budget lowers the thread count");
  assert.equal(gpu.gpuLayers, 14, "50% GPU memory puts half of the 28 model layers on the GPU");
  assert.equal(gpu.device, "GPU");
  assert.equal(gpu.args[gpu.args.indexOf("-ngl") + 1], "14");

  const capped = localEngine.planLocalEngine(
    { deviceMode: "cpu", share: 10, cpuThreadsOverride: 4, gpuMemoryShare: 50 },
    { cores: 8, gpuAvailable: false, purpose: "teacher" },
  );
  assert.equal(capped.threads, 1, "the training budget caps a pinned CPU thread count");
  assert.equal(capped.machineShare, 12.5);

  const max = localEngine.planLocalEngine(
    { deviceMode: "auto", share: 10, gpuMemoryShare: 80 },
    { cores: 8, gpuAvailable: true, purpose: "teacher" },
  );
  assert.equal(max.gpuLayers, 22, "the 80% ceiling leaves headroom on the CPU");

  const off = localEngine.planLocalEngine(
    { deviceMode: "cpu", share: 80, cpuThreadsOverride: 4, gpuMemoryShare: 80 },
    { cores: 8, gpuAvailable: true, purpose: "teacher" },
  );
  assert.equal(off.threads, 4);
  assert.equal(off.gpuLayers, 0, "CPU only mode never offloads layers");

  const chat = localEngine.planLocalEngine(
    { deviceMode: "cpu", share: 10, cpuThreadsOverride: 0 },
    { cores: 8, gpuAvailable: true, purpose: "chat" },
  );
  assert.equal(chat.threads, 8);
  assert.equal(chat.gpuLayers, 0);
  assert.equal(chat.args[chat.args.indexOf("--port") + 1], "11435");
});

function loadLocalEngineWithMocks(root, childProcessMock) {
  process.env.LOCALAPPDATA = root;
  const load = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === "node:child_process") return childProcessMock;
    return load.call(this, request, parent, isMain);
  };
  const file = require.resolve("../dist-electron/localForgeEngine.js");
  delete require.cache[file];
  try {
    return require(file);
  } finally {
    Module._load = load;
  }
}

function fakeEngineFiles(root) {
  const engineDir = path.join(root, "StudioForge", "local-engine");
  fs.mkdirSync(path.join(engineDir, "llama"), { recursive: true });
  fs.writeFileSync(path.join(engineDir, "llama", "llama-server.exe"), "");
  fs.writeFileSync(path.join(engineDir, "qwen2.5-coder-1.5b-instruct-q4_k_m.gguf"), "");
}

test("Local AI launches with GPU layers and falls back to CPU when a GPU start fails", async () => {
  const { EventEmitter } = require("node:events");
  const originalFetch = global.fetch;
  const oldLocalAppData = process.env.LOCALAPPDATA;
  const originalCpus = os.cpus;
  // Pin the core count so the 50% thread budget is the same on a small CI runner.
  os.cpus = () => Array.from({ length: 8 }, () => ({
    model: "mock",
    speed: 1000,
    times: { user: 0, nice: 0, sys: 0, idle: 0, irq: 0 },
  }));
  const roots = [];
  try {
    const makeMocks = (failGpu) => {
      const calls = [];
      let cpuStarted = false;
      let gpuSucceeded = false;
      const childProcess = {
        execFile: (_file, args, _options, callback) => {
          if (args.includes("--list-devices")) callback(null, "Available devices:\r\n  CUDA0: Mock GPU\r\n", "");
          else callback(new Error("unexpected execFile"), "", "");
        },
        spawn: (_command, args) => {
          calls.push(args);
          const child = new EventEmitter();
          child.pid = 0;
          child.unref = () => undefined;
          child.kill = () => { child.emit("exit", 0, null); };
          const ngl = Number(args[args.indexOf("-ngl") + 1]);
          setImmediate(() => {
            if (ngl > 0) {
              if (failGpu) child.emit("exit", 1, null);
              else gpuSucceeded = true;
            } else {
              cpuStarted = true;
            }
          });
          return child;
        },
      };
      global.fetch = async () => ({ ok: cpuStarted || gpuSucceeded });
      return { childProcess, calls };
    };

    const gpuRoot = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-local-gpu-ok-"));
    roots.push(gpuRoot);
    fakeEngineFiles(gpuRoot);
    const gpuMocks = makeMocks(false);
    const gpuEngine = loadLocalEngineWithMocks(gpuRoot, gpuMocks.childProcess);
    const gpuPlan = await gpuEngine.ensureLocalTeacherEngine({
      deviceMode: "gpu",
      share: 50,
      cpuThreadsOverride: 2,
      gpuMemoryShare: 50,
    });
    assert.equal(gpuPlan.device, "GPU");
    assert.equal(gpuPlan.threads, 2);
    assert.equal(gpuPlan.gpuLayers, 14);
    assert.equal(gpuPlan.fallbackFromGpu, undefined);
    assert.equal(gpuMocks.calls.length, 1);
    assert.equal(gpuMocks.calls[0][gpuMocks.calls[0].indexOf("-ngl") + 1], "14");
    assert.equal(gpuMocks.calls[0][gpuMocks.calls[0].indexOf("-t") + 1], "2");
    assert.match(gpuEngine.localTeacherEnginePlan().label, /14 of 28 layers on GPU/);
    gpuEngine.stopLocalTeacherEngine();

    const fallbackRoot = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-local-gpu-fail-"));
    roots.push(fallbackRoot);
    fakeEngineFiles(fallbackRoot);
    const fallbackMocks = makeMocks(true);
    const fallbackEngine = loadLocalEngineWithMocks(fallbackRoot, fallbackMocks.childProcess);
    const fallbackPlan = await fallbackEngine.ensureLocalTeacherEngine({
      deviceMode: "gpu",
      share: 50,
      cpuThreadsOverride: 2,
      gpuMemoryShare: 50,
    });
    assert.equal(fallbackPlan.fallbackFromGpu, true);
    assert.equal(fallbackPlan.device, "CPU");
    assert.equal(fallbackPlan.gpuLayers, 0);
    assert.equal(fallbackMocks.calls.length, 2, "a failed GPU start retries once on CPU");
    assert.equal(fallbackMocks.calls[0][fallbackMocks.calls[0].indexOf("-ngl") + 1], "14");
    assert.equal(fallbackMocks.calls[1][fallbackMocks.calls[1].indexOf("-ngl") + 1], "0");
    assert.match(fallbackEngine.localTeacherEnginePlan().label, /CPU only/);
    fallbackEngine.stopLocalTeacherEngine();
  } finally {
    os.cpus = originalCpus;
    global.fetch = originalFetch;
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    delete require.cache[require.resolve("../dist-electron/localForgeEngine.js")];
    require("../dist-electron/localForgeEngine.js");
    for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Forge chat engine uses the GPU when present and falls back to CPU when a GPU start fails", async () => {
  const { EventEmitter } = require("node:events");
  const originalFetch = global.fetch;
  const oldLocalAppData = process.env.LOCALAPPDATA;
  const roots = [];
  try {
    const makeMocks = (failGpu) => {
      const calls = [];
      let cpuStarted = false;
      let gpuSucceeded = false;
      const childProcess = {
        execFile: (_file, args, _options, callback) => {
          if (args.includes("--list-devices")) callback(null, "Available devices:\r\n  CUDA0: Mock GPU\r\n", "");
          else callback(new Error("unexpected execFile"), "", "");
        },
        spawn: (_command, args) => {
          calls.push(args);
          const child = new EventEmitter();
          child.pid = 0;
          child.unref = () => undefined;
          child.kill = () => { child.emit("exit", 0, null); };
          const ngl = Number(args[args.indexOf("-ngl") + 1]);
          setImmediate(() => {
            if (ngl > 0) {
              if (failGpu) child.emit("exit", 1, null);
              else gpuSucceeded = true;
            } else {
              cpuStarted = true;
            }
          });
          return child;
        },
      };
      global.fetch = async (url) => ({ ok: String(url).endsWith("/health") && (cpuStarted || gpuSucceeded) });
      return { childProcess, calls };
    };

    const gpuRoot = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-chat-gpu-ok-"));
    roots.push(gpuRoot);
    fakeEngineFiles(gpuRoot);
    const gpuMocks = makeMocks(false);
    const gpuEngine = loadLocalEngineWithMocks(gpuRoot, gpuMocks.childProcess);
    await gpuEngine.ensureLocalForgeEngine();
    assert.equal(gpuMocks.calls.length, 1);
    assert.equal(gpuMocks.calls[0][gpuMocks.calls[0].indexOf("-ngl") + 1], "22", "the chat engine offloads GPU layers");
    assert.equal(gpuMocks.calls[0][gpuMocks.calls[0].indexOf("--port") + 1], "11435");
    gpuEngine.stopLocalForgeEngine();

    const fallbackRoot = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-chat-gpu-fail-"));
    roots.push(fallbackRoot);
    fakeEngineFiles(fallbackRoot);
    const fallbackMocks = makeMocks(true);
    const fallbackEngine = loadLocalEngineWithMocks(fallbackRoot, fallbackMocks.childProcess);
    await fallbackEngine.ensureLocalForgeEngine();
    assert.equal(fallbackMocks.calls.length, 2, "a failed chat GPU start retries once on CPU");
    assert.equal(fallbackMocks.calls[0][fallbackMocks.calls[0].indexOf("-ngl") + 1], "22");
    assert.equal(fallbackMocks.calls[1][fallbackMocks.calls[1].indexOf("-ngl") + 1], "0");
    fallbackEngine.stopLocalForgeEngine();
  } finally {
    global.fetch = originalFetch;
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    delete require.cache[require.resolve("../dist-electron/localForgeEngine.js")];
    require("../dist-electron/localForgeEngine.js");
    for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Local AI retries once when the small model writes a broken lesson reply", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    const content = calls === 1
      ? "not json"
      : JSON.stringify({
        keep: true,
        kind: "planning",
        title: "Reset the round",
        answer: "Track live players on the server. When one remains, show a short end screen and reset the round after five seconds.",
        tags: ["round"],
      });
    return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  const result = await teacher.requestForgeChatLocalTeacherLesson({
    user: "How do I reset a round when one player is left?",
    assistant: "Use a server Script to count players and start a new round when one remains.",
    kindHint: "planning",
  }, { fetchImpl, timeoutMs: 1_000 });
  assert.equal(result.keep, true);
  assert.equal(result.model, "Local Qwen2.5 Coder 1.5B");
  assert.equal(calls, 2, "one broken local reply is retried once");

  let failures = 0;
  await assert.rejects(
    () => teacher.requestForgeChatLocalTeacherLesson({
      user: "How do I make a coin?",
      assistant: "Use a server Script with a debounced Touched event so one coin reward is given per touch.",
    }, {
      fetchImpl: async () => {
        failures += 1;
        return new Response("down", { status: 503 });
      },
      timeoutMs: 1_000,
    }),
    /HTTP 503/,
  );
  assert.equal(failures, 1, "a server error is not retried");
});

test("Local AI sends a corrective note on the second reply attempt", async () => {
  const seen = [];
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    seen.push(body.messages[1].content);
    const content = seen.length === 1
      ? "not json"
      : JSON.stringify({
        keep: true,
        kind: "planning",
        title: "Reset the round",
        answer: "Track live players on the server. When one remains, show a short end screen and reset the round after five seconds.",
        tags: ["round"],
      });
    return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  const result = await teacher.requestForgeChatLocalTeacherLesson({
    user: "How do I reset a round when one player is left?",
    assistant: "Use a server Script to count players and start a new round when one remains.",
    kindHint: "planning",
  }, { fetchImpl, timeoutMs: 1_000 });
  assert.equal(result.keep, true);
  assert.equal(seen.length, 2);
  assert.doesNotMatch(seen[0], /last reply was not usable/i);
  assert.match(seen[1], /last reply was not usable/i);
  assert.match(seen[1], /Do not copy or describe the JSON field names/i);
  assert.doesNotMatch(seen[1], /search title under|complete lesson under/i, "the retry note does not repeat the prompt echo");
});

test("Local AI reports missing engine files with a clear message", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-chat-teacher-noengine-"));
  const oldLocalAppData = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = root;
  try {
    assert.equal(localEngine.localForgeEngineAvailable(), false);
    await assert.rejects(
      () => localEngine.ensureLocalTeacherEngine({ deviceMode: "auto", share: 50 }),
      /Local AI engine files are missing/i,
    );
  } finally {
    localEngine.stopLocalTeacherEngine();
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("auto-training saves the raw chat, then lets the teacher refine it into a local lesson", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-chat-teacher-"));
  const oldLocalAppData = process.env.LOCALAPPDATA;
  try {
    const trainer = await loadTrainer(root);
    let seen = null;
    trainer.setForgeChatTeacherRunner(async (input) => {
      seen = input;
      return {
        keep: true,
        model: "Test Teacher",
        kind: "coding",
        title: "Server coin reward",
        answer: "Use a server Script with a debounced Touched event. Give the player one coin reward and test the touch once.",
        tags: ["coins", "debounce"],
      };
    }, "Test Teacher");
    const question = "How do I make a coin that gives ten coins?\n\nAnswer: show the server code";
    const learned = trainer.rememberForgeChatTurn(
      question,
      "Make a Part with a Touched event and give the player ten leaderstats coins. Debounce the touch on the server so one part pays once.",
    );
    assert.equal(learned.chatLessons, 1);
    assert.equal(learned.teacherModel, "Test Teacher");
    assert.equal(learned.teacherCurated, 0);
    assert.equal(learned.teacherPending, 1);
    trainer.flushForgeChatLearning();

    assert.equal(await trainer.runForgeChatTeacher(), 1);
    assert.ok(seen, "the teacher received the finished chat");
    assert.equal(seen.user, question, "a question with the display marker reaches the teacher intact");
    assert.equal(seen.kindHint, "coding", "a Part, Touched event and leaderstats turn is a coding lesson");
    const status = trainer.forgeChatTrainingStatus();
    assert.equal(status.teacherCurated, 1);
    assert.equal(status.teacherPending, 0);
    assert.equal(status.coding, 1);
    assert.equal(status.planning, 0);

    const lesson = readStoredLessons(root)[0];
    assert.equal(lesson.trainedBy, "Test Teacher");
    assert.equal(lesson.kind, "coding");
    assert.equal(lesson.title, "Server coin reward");
    assert.match(lesson.text, /debounced Touched event/);
    assert.equal(lesson.question, question);
    assert.match(lesson.answer, /debounced Touched event/);
    assert.deepEqual(lesson.tags.slice(0, 3), ["chat", "learned", "coding"]);
    const block = trainer.forgeChatKnowledgeBlock("server coin reward", 8_000);
    assert.match(block, /debounced Touched event/);
  } finally {
    try { require("../dist-electron/forgeChatTraining.js").setForgeChatTeacherRunner(null); } catch { /* not loaded */ }
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a code lesson keeps the raw code block when a small teacher only returns a summary", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-chat-teacher-code-"));
  const oldLocalAppData = process.env.LOCALAPPDATA;
  try {
    const trainer = await loadTrainer(root);
    trainer.setForgeChatTeacherRunner(async () => ({
      keep: true,
      model: "Local Test Teacher",
      kind: "coding",
      title: "Dash with cooldown",
      answer: "Use a LocalScript for input and a server Script for the dash state. Check the cooldown on the server before you move the player.",
      tags: ["dash", "cooldown"],
    }));
    trainer.rememberForgeChatTurn(
      "How do I make a dash with a cooldown?",
      "Put input in a LocalScript and dash state on the server.\n```lua\n-- StarterPlayerScripts/DashClient.lua\nlocal remote = game.ReplicatedStorage:WaitForChild(\"Dash\")\nremote:FireServer()\n```\nOn the server, check the cooldown before moving the player and set the cooldown time.",
    );
    trainer.flushForgeChatLearning();
    assert.equal(await trainer.runForgeChatTeacher(), 1);
    const lesson = readStoredLessons(root)[0];
    assert.match(lesson.answer, /LocalScript for input/);
    assert.match(lesson.answer, /```lua[\s\S]*DashClient\.lua[\s\S]*```/);
    assert.equal((lesson.answer.match(/```/g) || []).length, 2, "one code block is kept");
  } finally {
    try { require("../dist-electron/forgeChatTraining.js").setForgeChatTeacherRunner(null); } catch { /* not loaded */ }
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a small teacher rewrite with invented Roblox APIs keeps the raw code block", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-chat-teacher-fake-api-"));
  const oldLocalAppData = process.env.LOCALAPPDATA;
  try {
    const trainer = await loadTrainer(root);
    let model = "Local Qwen2.5 Coder 1.5B";
    trainer.setForgeChatTeacherRunner(async () => ({
      keep: true,
      model,
      kind: "coding",
      title: "Print script",
      answer: "Create a print script with one Script:\n```lua\nlocal myScript = Instance.new(\"Script\")\nmyScript.Parent = game.StarterPlayer.StarterScript\nmyScript.ScriptContent = [[print(\"Hello\")]]\n```\nPut this script in Studio and run it.",
      tags: ["print", "script"],
    }));
    const raw = "Make a Script that prints Hello.\n```lua\nprint(\"Hello\")\n```\nPut the Script in ServerScriptService.";
    const turn = () => trainer.rememberForgeChatTurn("make a print script", raw);
    turn();
    trainer.flushForgeChatLearning();
    assert.equal(await trainer.runForgeChatTeacher(), 1);
    let lesson = readStoredLessons(root)[0];
    assert.match(lesson.answer, /print\("Hello"\)/);
    assert.doesNotMatch(lesson.answer, /StarterScript|ScriptContent/, "the local teacher cannot invent Roblox properties");

    // An online teacher gets the same guard when it adds an API that the turn never had.
    model = "Test Teacher";
    trainer.rememberForgeChatTurn("make a print script again", raw);
    trainer.flushForgeChatLearning();
    assert.equal(await trainer.runForgeChatTeacher(), 1);
    const lessons = readStoredLessons(root);
    lesson = lessons.find((item) => item.question === "make a print script again");
    assert.ok(lesson);
    assert.match(lesson.answer, /print\("Hello"\)/);
    assert.doesNotMatch(lesson.answer, /StarterScript|ScriptContent/);
  } finally {
    try { require("../dist-electron/forgeChatTraining.js").setForgeChatTeacherRunner(null); } catch { /* not loaded */ }
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a long raw code block is still protected from a local teacher rewrite", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-chat-teacher-long-code-"));
  const oldLocalAppData = process.env.LOCALAPPDATA;
  try {
    const trainer = await loadTrainer(root);
    trainer.setForgeChatTeacherRunner(async () => ({
      keep: true,
      model: "Local Qwen2.5 Coder 1.5B",
      kind: "coding",
      title: "Long counter",
      answer: "Use a Script with a counter loop:\n```lua\nlocal x = part.InventedProp\nprint(x)\n```\nRun the script once.",
      tags: ["counter"],
    }));
    const body = ["local value = 0", ...Array.from({ length: 48 }, (_, index) => `value = value + ${index}`), "print(value)"].join("\n");
    trainer.rememberForgeChatTurn(
      "make a long counter script",
      `Make a Script in ServerScriptService.\n\`\`\`lua\n${body}\n\`\`\`\nRun it and read the Output window.`,
    );
    trainer.flushForgeChatLearning();
    assert.equal(await trainer.runForgeChatTeacher(), 1);
    const lesson = readStoredLessons(root)[0];
    assert.match(lesson.answer, /value = value \+ 47/);
    assert.doesNotMatch(lesson.answer, /InventedProp/);
    assert.equal((lesson.answer.match(/```/g) || []).length, 2);
  } finally {
    try { require("../dist-electron/forgeChatTraining.js").setForgeChatTeacherRunner(null); } catch { /* not loaded */ }
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a full-game chat lesson keeps every code block and more than 2000 characters", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-chat-teacher-fullgame-"));
  const oldLocalAppData = process.env.LOCALAPPDATA;
  try {
    const trainer = await loadTrainer(root);
    const serverBlock = [
      "-- Server Script in ServerScriptService",
      "local Players = game:GetService(\"Players\")",
      "local roundState = \"Waiting\"",
      ...Array.from({ length: 50 }, (_, index) => `local serverStep${index} = ${index} -- keeps the round loop readable`),
      "print(\"server-ready\")",
    ].join("\n");
    const clientBlock = [
      "-- LocalScript in StarterPlayer.StarterPlayerScripts",
      "local Players = game:GetService(\"Players\")",
      ...Array.from({ length: 30 }, (_, index) => `local clientStep${index} = ${index} -- draws one HUD value`),
      "print(\"client-ready\")",
    ].join("\n");
    const raw = `Keep the round loop on the server and draw the banner on the client.\n\n\`\`\`lua\n${serverBlock}\n\`\`\`\n\nThe LocalScript listens to RoundState and updates the HUD.\n\n\`\`\`lua\n${clientBlock}\n\`\`\`\n\nRun a two-player playtest and check the Output window.`;
    assert.ok(raw.length > 2500, "fixture is longer than the old 2000 character limit");
    trainer.setForgeChatTeacherRunner(async () => ({
      keep: true,
      model: "Local Qwen2.5 Coder 1.5B",
      kind: "coding",
      title: "Round arena server loop and client HUD",
      answer: "Use a server Script for the round state and a LocalScript for the HUD.\n```lua\nprint(\"summary\")\n```",
      tags: ["round", "arena", "hud"],
    }));
    trainer.rememberForgeChatTurn("Build a round arena with a server loop and client HUD", raw);
    trainer.flushForgeChatLearning();
    const pending = readStoredLessons(root)[0];
    assert.ok(pending.answer.length > 2000, "the raw finished chat is not cut at 2000 characters");
    assert.match(pending.answer, /clientStep29/);

    assert.equal(await trainer.runForgeChatTeacher(), 1);
    const lesson = readStoredLessons(root)[0];
    assert.match(lesson.answer, /-- Server Script in ServerScriptService/);
    assert.match(lesson.answer, /-- LocalScript in StarterPlayer.StarterPlayerScripts/);
    assert.match(lesson.answer, /serverStep49/);
    assert.match(lesson.answer, /clientStep29/);
    assert.equal((lesson.answer.match(/```/g) || []).length, 4, "both complete raw code blocks are kept");
    assert.ok(lesson.answer.length > 2000);
    assert.doesNotMatch(lesson.answer, /print\(\"summary\"\)/, "the invented teacher block is replaced by the raw server block");

    const block = trainer.forgeChatKnowledgeBlock("round arena server loop client HUD", 12_000);
    assert.match(block, /-- Server Script in ServerScriptService/);
    assert.match(block, /-- LocalScript in StarterPlayer.StarterPlayerScripts/);
    assert.ok(block.length > 2000);
    const trimmed = teacher.trimForgeChatLessonText("Keep this.\n```lua\n" + "print(1)\n".repeat(50) + "```", 80);
    assert.ok(trimmed.length <= 80);
    assert.equal((trimmed.match(/```/g) || []).length % 2, 0, "trimming never leaves an open code fence");
  } finally {
    try { require("../dist-electron/forgeChatTraining.js").setForgeChatTeacherRunner(null); } catch { /* not loaded */ }
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a full-game turn over 8000 characters keeps both code blocks that fit and natural prompt words stay", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-chat-teacher-over8k-"));
  const oldLocalAppData = process.env.LOCALAPPDATA;
  try {
    const trainer = await loadTrainer(root);
    const serverBlock = [
      "-- Server Script in ServerScriptService",
      "local Players = game:GetService(\"Players\")",
      ...Array.from({ length: 70 }, (_, index) => `local serverStep${index} = ${index} -- keeps the obby state readable on the server`),
      "print(\"server-ready\")",
    ].join("\n");
    const clientBlock = [
      "-- LocalScript in StarterPlayer.StarterPlayerScripts",
      "local Players = game:GetService(\"Players\")",
      ...Array.from({ length: 25 }, (_, index) => `local clientStep${index} = ${index} -- draws one HUD value`),
      "print(\"client-ready\")",
    ].join("\n");
    assert.ok(serverBlock.length + clientBlock.length < 7_800, "the two scripts fit inside the 8000 character limit");
    const prose = "Keep the obby loop complete: the server owns Stage, Wins, checkpoints and saving, and the client HUD only reads leaderstats. ".repeat(20);
    const raw = `${prose}\n\n\`\`\`lua\n${serverBlock}\n\`\`\`\n\nThe LocalScript listens for leaderstats changes.\n\n\`\`\`lua\n${clientBlock}\n\`\`\`\n\nRun a playtest.`;
    assert.ok(raw.length > 8_000, "fixture is longer than the lesson limit");
    trainer.rememberForgeChatTurn("Build a complete game server and client HUD for an obby", raw);
    trainer.rememberForgeChatTurn(
      "Can I keep code blocks short and still answer up to 8000 characters?",
      "Yes. Keep each code block complete and short, explain the script location, and check the Output window after one playtest.",
    );
    trainer.flushForgeChatLearning();
    const lessons = readStoredLessons(root);
    const obby = lessons.find((lesson) => lesson.question.includes("complete game server"));
    assert.ok(obby, "the long full-game turn is stored");
    assert.ok(obby.answer.length <= 8_000, "the stored lesson stays within the 8000 character limit");
    assert.match(obby.answer, /serverStep69/);
    assert.match(obby.answer, /clientStep24/);
    assert.equal((obby.answer.match(/```/g) || []).length, 4, "both complete code blocks are kept");
    const status = trainer.forgeChatTrainingStatus();
    assert.equal(status.examples, 2, "natural words such as 'keep code blocks' must not drop a lesson");
  } finally {
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a refined answer cut at the length limit keeps the raw lesson and its code", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-chat-teacher-long-answer-"));
  const oldLocalAppData = process.env.LOCALAPPDATA;
  try {
    const trainer = await loadTrainer(root);
    trainer.setForgeChatTeacherRunner(async () => ({
      keep: true,
      model: "Local Qwen2.5 Coder 1.5B",
      kind: "coding",
      title: "Print script",
      answer: `${"Use a server Script to save coins. ".repeat(60).slice(0, 1_990)}\n\`\`\`lua\nlocal x = part.InventedProp\nprint(x)\n\`\`\`\nDone.`,
      tags: ["print"],
    }));
    trainer.rememberForgeChatTurn(
      "make a print script",
      "Make a Script in ServerScriptService.\n```lua\nprint(\"Hello\")\n```\nRun it once.",
    );
    trainer.flushForgeChatLearning();
    assert.equal(await trainer.runForgeChatTeacher(), 1);
    const lessons = readStoredLessons(root);
    assert.equal(lessons.length, 1, "the lesson is not lost after trimming");
    assert.match(lessons[0].answer, /print\("Hello"\)/);
    assert.doesNotMatch(lessons[0].answer, /InventedProp/);
    assert.equal((lessons[0].answer.match(/```/g) || []).length, 2);
  } finally {
    try { require("../dist-electron/forgeChatTraining.js").setForgeChatTeacherRunner(null); } catch { /* not loaded */ }
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("an invalid refined answer falls back to the raw lesson instead of dropping it", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-chat-teacher-invalid-refine-"));
  const oldLocalAppData = process.env.LOCALAPPDATA;
  try {
    const trainer = await loadTrainer(root);
    trainer.setForgeChatTeacherRunner(async () => ({
      keep: true,
      model: "Test Teacher",
      kind: "coding",
      title: "Print script",
      answer: "Create a script with game.StarterPlayer.StarterScript and set ScriptContent for the print call so it can run.",
      tags: ["print"],
    }));
    const raw = "Make a Script in ServerScriptService and call print(\"Hello\") once. Run the game to see the result.";
    trainer.rememberForgeChatTurn("make a print script", raw);
    trainer.flushForgeChatLearning();
    assert.equal(await trainer.runForgeChatTeacher(), 0, "the invalid refined answer is not counted as refined");
    const status = trainer.forgeChatTrainingStatus();
    assert.equal(status.examples, 1, "the raw lesson is still in the corpus");
    assert.equal(status.teacherCurated, 0);
    const lesson = readStoredLessons(root)[0];
    assert.equal(lesson.trainedBy, "skipped");
    assert.match(lesson.answer, /call print\(\"Hello\"\) once/, "the raw answer is kept");
    assert.doesNotMatch(lesson.text, /StarterScript|ScriptContent/);
  } finally {
    try { require("../dist-electron/forgeChatTraining.js").setForgeChatTeacherRunner(null); } catch { /* not loaded */ }
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("an online teacher can still fix a small mistake in a short code block", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-chat-teacher-fix-"));
  const oldLocalAppData = process.env.LOCALAPPDATA;
  try {
    const trainer = await loadTrainer(root);
    trainer.setForgeChatTeacherRunner(async () => ({
      keep: true,
      model: "Test Teacher",
      kind: "coding",
      title: "Print script",
      answer: "Create a Script in ServerScriptService with a fixed print call:\n```lua\nprint(\"Hello\")\n```\nRun the script once to see the output.",
      tags: ["print"],
    }));
    trainer.rememberForgeChatTurn(
      "make a print script",
      "Make a Script that prints Hello.\n```lua\nprint(\"Helo\")\n```\nPut the Script in ServerScriptService.",
    );
    trainer.flushForgeChatLearning();
    assert.equal(await trainer.runForgeChatTeacher(), 1);
    const lesson = readStoredLessons(root)[0];
    assert.match(lesson.answer, /print\("Hello"\)/, "a verified fix is kept when no new API is added");
    assert.doesNotMatch(lesson.answer, /print\("Helo"\)/);
  } finally {
    try { require("../dist-electron/forgeChatTraining.js").setForgeChatTeacherRunner(null); } catch { /* not loaded */ }
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("old placeholder lessons are dropped and a damaged copy is preserved on load", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-chat-teacher-placeholder-"));
  const oldLocalAppData = process.env.LOCALAPPDATA;
  try {
    const folder = path.join(root, "StudioForge", "forge", "chat-training");
    fs.mkdirSync(folder, { recursive: true });
    const corpus = path.join(folder, "corpus.jsonl.gz");
    const rows = [
      { i: "chat-bad", k: "coding", q: "who are you", a: "complete lesson under 2000 characters; keep code blocks", t: "search title under 90 characters", g: ["up-to-6-short-search-tag"], b: "Local Qwen2.5 Coder 1.5B" },
      { i: "chat-fake-api", k: "coding", q: "make a print script", a: "Create a print script:\n```lua\nlocal myScript = Instance.new(\"Script\")\nmyScript.ScriptContent = [[print(\"Hello\")]]\n```", b: "Local Qwen2.5 Coder 1.5B" },
      { i: "chat-good", k: "coding", q: "make a print script", a: "Use a Script in ServerScriptService with print(\"Hello\").", b: "Test Teacher" },
    ];
    fs.writeFileSync(corpus, zlib.gzipSync(Buffer.from(`${rows.map((row) => JSON.stringify(row)).join("\n")}\n`, "utf8")));
    const trainer = await loadTrainer(root);
    let status = trainer.forgeChatTrainingStatus();
    assert.equal(status.examples, 1, "the placeholder and invalid-API lessons are not indexed");
    trainer.forgeChatTrainingStatus();
    trainer.forgeChatTrainingStatus();
    const lessons = readStoredLessons(root);
    assert.equal(lessons.length, 1);
    assert.equal(lessons[0].question, "make a print script");
    const backups = fs.readdirSync(folder).filter((name) => name.startsWith("corpus.jsonl.gz.damaged-"));
    assert.equal(backups.length, 1, "repeated status reads do not create more backups");
    status = trainer.forgeChatTrainingStatus();
    assert.equal(status.examples, 1);
  } finally {
    try { require("../dist-electron/forgeChatTraining.js").setForgeChatTeacherRunner(null); } catch { /* not loaded */ }
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a tiny teacher code block is replaced with the complete raw code block", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-chat-teacher-stub-"));
  const oldLocalAppData = process.env.LOCALAPPDATA;
  try {
    const trainer = await loadTrainer(root);
    trainer.setForgeChatTeacherRunner(async () => ({
      keep: true,
      model: "Local Test Teacher",
      kind: "coding",
      title: "Dash with cooldown",
      answer: "Use a LocalScript for input and a server Script for the dash state. Check the cooldown on the server before you move the player.\n```lua\nprint(\"dash\")\n```",
      tags: ["dash", "cooldown"],
    }));
    const rawCode = "```lua\nlocal label = \"$& and $` done\"\n-- StarterPlayerScripts/DashClient.lua\nlocal remote = game.ReplicatedStorage:WaitForChild(\"Dash\")\nlocal cooldown = false\nUserInputService.InputBegan:Connect(function(input)\n if input.KeyCode == Enum.KeyCode.Q and not cooldown then\n  cooldown = true\n  remote:FireServer()\n  task.wait(2)\n  cooldown = false\n end\nend)\n```";
    trainer.rememberForgeChatTurn(
      "How do I make a dash with a cooldown?",
      `Put input in a LocalScript and dash state on the server.\n${rawCode}\nOn the server, check the cooldown before moving the player.`,
    );
    trainer.flushForgeChatLearning();
    assert.equal(await trainer.runForgeChatTeacher(), 1);
    const lesson = readStoredLessons(root)[0];
    assert.match(lesson.answer, /DashClient\.lua/);
    assert.ok(lesson.answer.includes('local label = "$& and $` done"'), "dollar replacement patterns stay literal in raw code");
    assert.doesNotMatch(lesson.answer, /print\("dash"\)/);
    assert.equal((lesson.answer.match(/```/g) || []).length, 2, "one complete code block is kept");
  } finally {
    try { require("../dist-electron/forgeChatTraining.js").setForgeChatTeacherRunner(null); } catch { /* not loaded */ }
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("turning the Forge chat target off pauses the teacher and keeps raw lessons pending", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-chat-teacher-target-"));
  const oldLocalAppData = process.env.LOCALAPPDATA;
  try {
    const trainer = await loadTrainer(root);
    trainer.setForgeChatTeacherRunner(async () => ({
      keep: true,
      model: "Test Teacher",
      kind: "planning",
      title: "Server coin reward",
      answer: "Use a server Script with a debounced Touched event. Give the player one coin reward and test the touch once.",
      tags: ["coins"],
    }), "Test Teacher");
    trainer.rememberForgeChatTurn(
      "How do I make a coin?",
      "Make a Part with a Touched event and give the player ten leaderstats coins. Debounce the touch on the server so one part pays once.",
    );
    trainer.flushForgeChatLearning();
    trainer.setForgeChatTrainingEnabled(false);
    assert.equal(await trainer.runForgeChatTeacher(), 0, "the target gate pauses the teacher pass");
    let status = trainer.forgeChatTrainingStatus();
    assert.equal(status.teacherPending, 1);
    trainer.setForgeChatTrainingEnabled(true);
    assert.equal(await trainer.runForgeChatTeacher(), 1);
    status = trainer.forgeChatTrainingStatus();
    assert.equal(status.teacherPending, 0);
    assert.equal(status.teacherCurated, 1);
  } finally {
    try { require("../dist-electron/forgeChatTraining.js").setForgeChatTeacherRunner(null); } catch { /* not loaded */ }
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a new chat lesson wakes automatic training and flushes its pending rebuild once", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-chat-nudge-"));
  const oldLocalAppData = process.env.LOCALAPPDATA;
  try {
    const trainer = await loadTrainer(root);
    let updates = 0;
    trainer.setForgeChatUpdatedListener(() => { updates += 1; });
    trainer.rememberForgeChatTurn(
      "How do I make a coin?",
      "Make a Part with a Touched event and give the player one leaderstats coin. Debounce the touch on the server.",
    );
    assert.equal(updates, 1, "new chat lessons notify the automatic trainer immediately");
    const flushed = trainer.flushForgeChatLearning();
    assert.ok(flushed && flushed.ok, "the pending debounced rebuild flushes on demand");
    assert.match(flushed.message, /Learned 1 chat turn/);
    assert.equal(trainer.flushForgeChatLearning(), null, "a flushed rebuild is not trained twice");
    trainer.setForgeChatUpdatedListener(null);
  } finally {
    try { require("../dist-electron/forgeChatTraining.js").setForgeChatTeacherRunner(null); } catch { /* not loaded */ }
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a finished chat with an invalid Roblox API or broken code fence is not saved", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-chat-bad-raw-"));
  const oldLocalAppData = process.env.LOCALAPPDATA;
  try {
    const trainer = await loadTrainer(root);
    const invalidApi = trainer.rememberForgeChatTurn(
      "make a print script",
      "Create a Script in ServerScriptService and set myScript.ScriptContent to print Hello for the player.",
    );
    assert.equal(invalidApi, null, "a known invalid Roblox API is not learned");
    const brokenFence = trainer.rememberForgeChatTurn(
      "make a print script",
      "Use this code in a Script:\n```lua\nprint(\"Hello\")\nRun the script in Studio and check the Output window.",
    );
    assert.equal(brokenFence, null, "an unclosed code fence is not learned");
    assert.equal(readStoredLessons(root).length, 0);
  } finally {
    try { require("../dist-electron/forgeChatTraining.js").setForgeChatTeacherRunner(null); } catch { /* not loaded */ }
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("users can switch the chat teacher from Best keyless AI to Local AI and back", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-chat-teacher-mode-"));
  const oldLocalAppData = process.env.LOCALAPPDATA;
  try {
    const trainer = await loadTrainer(root);
    assert.equal(trainer.getForgeChatTeacherMode(), "best");
    assert.equal(trainer.forgeChatTrainingStatus().teacherMode, "best");
    assert.equal(trainer.forgeChatTrainingStatus().teacherModel, "Nemotron 3 Ultra 550B");

    let seenContext = null;
    trainer.setForgeChatTeacherRunner(async (_input, context) => {
      seenContext = context;
      return {
        keep: true,
        model: context.modelName,
        kind: "planning",
        title: "Server coin reward",
        answer: "Use a server Script with a debounced Touched event. Give the player one coin reward and test the touch once.",
        tags: ["coins"],
      };
    });
    let status = trainer.setForgeChatTeacherMode("local");
    assert.equal(status.teacherMode, "local");
    assert.equal(status.teacherModel, "Local Qwen2.5 Coder 1.5B");
    assert.equal(status.teacherLocalReady, false);
    assert.match(status.teacherStatus, /Local AI engine files are missing/i);
    const settingsFile = path.join(root, "StudioForge", "forge", "chat-training", "teacher.json");
    assert.equal(JSON.parse(fs.readFileSync(settingsFile, "utf8")).mode, "local");

    trainer.rememberForgeChatTurn(
      "How do I make a coin?",
      "Make a Part with a Touched event and give the player ten leaderstats coins. Debounce the touch on the server so one part pays once.",
    );
    trainer.flushForgeChatLearning();
    assert.equal(await trainer.runForgeChatTeacher(), 1);
    assert.equal(seenContext.mode, "local");
    assert.equal(seenContext.modelName, "Local Qwen2.5 Coder 1.5B");
    const lesson = readStoredLessons(root)[0];
    assert.equal(lesson.trainedBy, "Local Qwen2.5 Coder 1.5B");

    // A fresh module load keeps the user's choice.
    const reloaded = await loadTrainer(root);
    assert.equal(reloaded.getForgeChatTeacherMode(), "local");
    assert.equal(reloaded.forgeChatTrainingStatus().teacherModel, "Local Qwen2.5 Coder 1.5B");
    status = reloaded.setForgeChatTeacherMode("best");
    assert.equal(status.teacherMode, "best");
    assert.equal(status.teacherModel, "Nemotron 3 Ultra 550B");
    assert.equal(JSON.parse(fs.readFileSync(settingsFile, "utf8")).mode, "best");
  } finally {
    try { require("../dist-electron/forgeChatTraining.js").setForgeChatTeacherRunner(null); } catch { /* not loaded */ }
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a Local AI outage keeps the raw lesson and shows the reason", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-chat-teacher-local-fail-"));
  const oldLocalAppData = process.env.LOCALAPPDATA;
  try {
    const trainer = await loadTrainer(root);
    trainer.setForgeChatTeacherRunner(async () => {
      throw new Error("Local AI engine files are missing.");
    });
    trainer.setForgeChatTeacherMode("local");
    trainer.rememberForgeChatTurn(
      "How do I make a coin?",
      "Make a Part with a Touched event and give the player ten leaderstats coins. Debounce the touch on the server so one part pays once.",
    );
    trainer.flushForgeChatLearning();
    assert.equal(await trainer.runForgeChatTeacher(), 0);
    const status = trainer.forgeChatTrainingStatus();
    assert.equal(status.teacherPending, 1);
    assert.equal(status.teacherCurated, 0);
    assert.match(status.teacherStatus, /Local AI unavailable: Local AI engine files are missing/i);
  } finally {
    try { require("../dist-electron/forgeChatTraining.js").setForgeChatTeacherRunner(null); } catch { /* not loaded */ }
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("switching the teacher during a failed request does not lock out the new mode", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-chat-teacher-switch-"));
  const oldLocalAppData = process.env.LOCALAPPDATA;
  try {
    const trainer = await loadTrainer(root);
    let releaseRun;
    const firstStarted = new Promise((resolve) => { releaseRun = resolve; });
    let calls = 0;
    trainer.setForgeChatTeacherRunner(async (_input, context) => {
      calls += 1;
      if (context.mode === "local") {
        releaseRun();
        await new Promise((resolve) => setTimeout(resolve, 30));
        throw new Error("local engine stopped");
      }
      return {
        keep: true,
        model: context.modelName,
        kind: "planning",
        title: "Best teacher refined",
        answer: "Use a server Script with a debounced Touched event. Give the player one coin reward and test the touch once.",
        tags: ["coins"],
      };
    });
    trainer.setForgeChatTeacherMode("local");
    trainer.rememberForgeChatTurn(
      "How do I make a coin?",
      "Make a Part with a Touched event and give the player ten leaderstats coins. Debounce the touch on the server so one part pays once.",
    );
    trainer.flushForgeChatLearning();
    const pass = trainer.runForgeChatTeacher();
    await firstStarted;
    trainer.setForgeChatTeacherMode("best");
    await pass;
    assert.equal(await trainer.runForgeChatTeacher(), 1, "the new mode is not locked out by the old failure");
    const status = trainer.forgeChatTrainingStatus();
    assert.equal(status.teacherPending, 0, "the next pass runs immediately with the new teacher");
    assert.equal(status.teacherCurated, 1);
    assert.equal(status.teacherModel, "Nemotron 3 Ultra 550B");
    assert.equal(status.teacherStatus, "");
    assert.ok(calls >= 2);
  } finally {
    try { require("../dist-electron/forgeChatTraining.js").setForgeChatTeacherRunner(null); } catch { /* not loaded */ }
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Retry now runs a waiting lesson without the retry timer, and the local folder can be opened", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-chat-teacher-retry-"));
  const oldLocalAppData = process.env.LOCALAPPDATA;
  try {
    const trainer = await loadTrainer(root);
    let fail = true;
    trainer.setForgeChatTeacherRunner(async (_input, context) => {
      if (fail) throw new Error("offline test");
      return {
        keep: true,
        model: context.modelName,
        kind: "planning",
        title: "Server coin reward",
        answer: "Use a server Script with a debounced Touched event. Give the player one coin reward and test the touch once.",
        tags: ["coins"],
      };
    });
    trainer.rememberForgeChatTurn(
      "How do I make a coin?",
      "Make a Part with a Touched event and give the player ten leaderstats coins. Debounce the touch on the server so one part pays once.",
    );
    trainer.flushForgeChatLearning();
    assert.equal(await trainer.runForgeChatTeacher(), 0);
    let status = trainer.forgeChatTrainingStatus();
    assert.equal(status.teacherPending, 1);
    assert.equal(status.teacherRunning, false);
    assert.match(status.teacherStatus, /unavailable/i);
    assert.equal(status.teacherLocalFolder, path.join(root, "StudioForge", "local-engine"));

    fail = false;
    const retried = trainer.retryForgeChatTeacherNow();
    assert.equal(retried.teacherPending, 1);
    assert.doesNotMatch(retried.teacherStatus, /unavailable/i, "Retry now clears the outage wait");
    assert.equal(await trainer.runForgeChatTeacher(), 1);
    status = trainer.forgeChatTrainingStatus();
    assert.equal(status.teacherCurated, 1);
    assert.equal(status.teacherPending, 0);
    assert.equal(status.teacherStatus, "");

    const opened = await trainer.openLocalEngineFolder();
    assert.equal(opened.ok, true);
    assert.equal(opened.path, path.join(root, "StudioForge", "local-engine"));
    assert.equal(fs.existsSync(opened.path), true, "opening creates the folder when it is missing");
    assert.equal(fs.existsSync(path.join(opened.path, "llama")), true, "opening creates the llama subfolder");

    trainer.rememberForgeChatTurn(
      "How do I add a sprint bar?",
      "Use a server Script with a stamina value and a client bar. The bar drains while the player runs and refills when the player stops.",
    );
    trainer.flushForgeChatLearning();
    trainer.setForgeChatTrainingEnabled(false);
    const off = trainer.forgeChatTrainingStatus();
    assert.equal(off.teacherPending, 1);
    assert.match(off.teacherStatus, /Forge chat training is off/i);
    const refused = trainer.retryForgeChatTeacherNow();
    assert.match(refused.message, /Chat training is off/i, "Retry now does not claim a start while chat training is off");
    assert.equal(await trainer.runForgeChatTeacher(), 0);
  } finally {
    try { require("../dist-electron/forgeChatTraining.js").setForgeChatTeacherRunner(null); } catch { /* not loaded */ }
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("adding local engine files clears a missing-files wait and retries the lesson", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-chat-teacher-files-"));
  const oldLocalAppData = process.env.LOCALAPPDATA;
  try {
    const trainer = await loadTrainer(root);
    trainer.setForgeChatTeacherMode("local");
    let failMissing = true;
    trainer.setForgeChatTeacherRunner(async (_input, context) => {
      if (failMissing) throw new Error("Local AI engine files are missing.");
      return {
        keep: true,
        model: context.modelName,
        kind: "planning",
        title: "Server coin reward",
        answer: "Use a server Script with a debounced Touched event. Give the player one coin reward and test the touch once.",
        tags: ["coins"],
      };
    });
    trainer.rememberForgeChatTurn(
      "How do I make a coin?",
      "Make a Part with a Touched event and give the player ten leaderstats coins. Debounce the touch on the server so one part pays once.",
    );
    trainer.flushForgeChatLearning();
    assert.equal(await trainer.runForgeChatTeacher(), 0);
    let status = trainer.forgeChatTrainingStatus();
    assert.match(status.teacherStatus, /unavailable/i);
    assert.equal(status.teacherLocalReady, false);

    const engineDir = path.join(root, "StudioForge", "local-engine");
    fs.mkdirSync(path.join(engineDir, "llama"), { recursive: true });
    fs.writeFileSync(path.join(engineDir, "llama", "llama-server.exe"), "");
    fs.writeFileSync(path.join(engineDir, "qwen2.5-coder-1.5b-instruct-q4_k_m.gguf"), "");
    failMissing = false;
    const recovered = trainer.forgeChatTrainingStatus();
    assert.equal(recovered.teacherLocalReady, true);
    assert.equal(recovered.teacherStatus, "Waiting for local AI.");
    assert.equal(await trainer.runForgeChatTeacher(), 1);
    status = trainer.forgeChatTrainingStatus();
    assert.equal(status.teacherCurated, 1);
    assert.equal(status.teacherPending, 0);
  } finally {
    try { require("../dist-electron/forgeChatTraining.js").setForgeChatTeacherRunner(null); } catch { /* not loaded */ }
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a skipped lesson and a teacher outage both keep the raw local lesson", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-chat-teacher-fallback-"));
  const oldLocalAppData = process.env.LOCALAPPDATA;
  try {
    const trainer = await loadTrainer(root);
    trainer.setForgeChatTeacherRunner(async () => ({ keep: false, model: "Test Teacher" }), "Test Teacher");
    const first = trainer.rememberForgeChatTurn(
      "How do I make a coin?",
      "Make a Part with a Touched event and give the player ten leaderstats coins. Debounce the touch on the server so one part pays once.",
    );
    assert.equal(first.teacherPending, 1);
    trainer.flushForgeChatLearning();
    assert.equal(await trainer.runForgeChatTeacher(), 0);
    let status = trainer.forgeChatTrainingStatus();
    assert.equal(status.teacherPending, 0);
    assert.equal(status.teacherCurated, 0);
    let lessons = readStoredLessons(root);
    assert.equal(lessons.length, 1);
    assert.equal(lessons[0].trainedBy, "skipped");
    assert.match(lessons[0].text, /leaderstats coins/);

    trainer.setForgeChatTeacherRunner(async () => { throw new Error("offline"); }, "Test Teacher");
    const second = trainer.rememberForgeChatTurn(
      "How do I add a sprint bar?",
      "Use a server Script with a stamina value and a client bar. The bar drains while the player runs and refills when the player stops.",
    );
    assert.equal(second.teacherPending, 1);
    trainer.flushForgeChatLearning();
    assert.equal(await trainer.runForgeChatTeacher(), 0);
    status = trainer.forgeChatTrainingStatus();
    assert.equal(status.teacherPending, 1);
    assert.equal(status.teacherCurated, 0);
    assert.match(status.teacherStatus, /unavailable|retry/i);
    lessons = readStoredLessons(root);
    assert.equal(lessons.length, 2);
    const waiting = lessons.find((lesson) => /stamina value/.test(lesson.text));
    assert.ok(waiting, "the raw second lesson is kept while the teacher is offline");
    assert.equal(waiting.trainedBy, undefined);
  } finally {
    try { require("../dist-electron/forgeChatTraining.js").setForgeChatTeacherRunner(null); } catch { /* not loaded */ }
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
