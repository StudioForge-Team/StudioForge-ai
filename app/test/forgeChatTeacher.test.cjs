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
      think: row.th || "",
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
  assert.match(messages[0].content, /greetings, thanks, casual chat/i);
  assert.match(messages[0].content, /Focus on coding: code, APIs, fixes and game logic are the main lessons/);
  assert.match(messages[0].content, /Coding lessons have priority/);
  assert.match(messages[0].content, /For a coding lesson, name the exact script type and parent/);
  assert.match(messages[0].content, /keep server-owned state and remote validation/);
  assert.match(messages[0].content, /validate type, range and ownership/);
  assert.match(messages[0].content, /keep DataStore calls in pcall/);
  assert.match(messages[0].content, /For a logic lesson, keep the state phases, transition guards/);
  assert.match(messages[0].content, /Use one phase value \(Waiting, Countdown, Playing, Results\)/);
  assert.match(messages[0].content, /prevents a double reward or an early round end/);
  assert.match(messages[0].content, /never keep a flag that blocks the next-round call/);
  assert.match(messages[0].content, /For speech, keep the natural reply short and human/);
  assert.match(messages[0].content, /Never use filler/);
  assert.match(messages[0].content, /memory lists 0 to 3 short facts the user stated/);
  assert.match(messages[0].content, /The JSON object has seven keys/);
  assert.match(messages[0].content, /Write think as one short first-person plan that starts with "I will"/);
  assert.match(messages[0].content, /think \(one short first-person plan that starts with "I will"\)/);
  assert.match(messages[0].content, /memory \(an array of 0 to 3 short facts about the user/);
  assert.match(messages[1].content, /User question:/);
  assert.match(messages[1].content, /Assistant answer:/);
  assert.doesNotMatch(messages[1].content, /sk-secret-value-1234|sk-other-secret-5678/);
});

test("the chat teacher parser accepts fenced JSON and rejects unusable replies", () => {
  const raw = `\`\`\`json\n${JSON.stringify({
    keep: true,
    kind: "coding",
    title: "Server coin reward",
    think: "I will write a server Script, debounce the Touched event, and test one coin reward.",
    answer: "Use a server Script with a debounced Touched event. Give exactly one coin reward and test the touch once.",
    tags: ["Coins", "DataStore!", ""],
    memory: ["Your name is Alex.", "", 42, "x".repeat(300), "You like pizza.", "Your game is called Blox Hunt.", "Fourth fact."],
  })}\n\`\`\``;
  const parsed = teacher.parseForgeChatTeacherReply(raw, { title: "fallback", kind: "planning" });
  assert.equal(parsed.keep, true);
  assert.equal(parsed.kind, "coding");
  assert.equal(parsed.title, "Server coin reward");
  assert.equal(parsed.think, "I will write a server Script, debounce the Touched event, and test one coin reward.");
  assert.match(parsed.answer, /debounced Touched event/);
  assert.deepEqual(parsed.tags, ["coins", "datastore"]);
  assert.deepEqual(
    parsed.memory,
    ["Your name is Alex.", "You like pizza.", "Your game is called Blox Hunt."],
    "the teacher memory keeps up to three clean facts and drops empty, long and non-text items",
  );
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

test("the teacher thinking plan is cleaned, normalized and falls back when it echoes the prompt", () => {
  const base = {
    keep: true,
    kind: "coding",
    title: "Server coin reward",
    answer: "Use a server Script with a debounced Touched event. Give the player one coin reward and test the touch once.",
    tags: ["coins"],
  };
  const fallback = { title: "make a coin", kind: "coding", question: "make a coin" };
  const prefixed = teacher.parseForgeChatTeacherReply(JSON.stringify({
    ...base,
    think: "  Think: check the Touched event and debounce the reward on the server.  ",
  }), fallback);
  assert.equal(prefixed.think, "I will check the Touched event and debounce the reward on the server.");
  for (const bad of ["Return only one JSON object with field names.", "complete lesson under 2000 characters", "x".repeat(300)]) {
    const escaped = teacher.parseForgeChatTeacherReply(JSON.stringify({ ...base, think: bad }), fallback);
    assert.equal(escaped.think, teacher.planForgeChatLesson("make a coin", "coding", base.answer), "a prompt echo or long plan falls back to the local plan");
  }
  assert.match(teacher.planForgeChatLesson("hey", "speech"), /greet the user warmly/i);
  assert.match(teacher.planForgeChatLesson("thanks for the help", "speech"), /thank the user briefly/i);
  assert.match(teacher.planForgeChatLesson("who are you", "speech"), /introduce myself as Forge V1\.0/i);
  assert.match(teacher.planForgeChatLesson("plan a tycoon", "planning"), /earn and spend loop/i);
  assert.match(teacher.planForgeChatLesson("plan an obby", "planning"), /stage order/i);
  assert.match(teacher.planForgeChatLesson("lay out a lobby", "building", "Place the spawn near the center of the lobby."), /layout/i);
  assert.match(teacher.planForgeChatLesson("make a coin", "coding", "Use a server Script in ServerScriptService with a debounce."), /ServerScriptService.*debounce/i);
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
  const mislabeledCoding = teacher.parseForgeChatTeacherReply(JSON.stringify({
    keep: true,
    kind: "planning",
    title: "Round reset fix",
    answer: "Use one server Script with a phase value.\n```lua\nlocal phase = \"Waiting\"\nprint(phase)\n```\nRun one round and check the Output window.",
    tags: ["round", "logic"],
  }), { title: "fix my round", kind: "planning", question: "fix my round" });
  assert.equal(mislabeledCoding.kind, "coding", "a code-bearing answer always trains as coding");
  const planningMention = teacher.parseForgeChatTeacherReply(JSON.stringify({
    keep: true,
    kind: "planning",
    title: "Round arena plan",
    answer: "Start with one server Script in ServerScriptService, then add the HUD and test the loop with two players.",
    tags: ["plan", "arena"],
  }), { title: "plan my arena", kind: "planning", question: "plan my arena" });
  assert.equal(planningMention.kind, "planning", "a planning answer that only mentions Script stays planning");
  assert.equal(teacher.hasForgeChatPlaceholderComment("-- never forget TODO finish"), true, "a warning word does not excuse a real TODO");
  assert.equal(teacher.hasForgeChatPlaceholderComment("-- Do not leave TODO comments in code"), false, "a comment that warns against placeholders is allowed");
  assert.equal(teacher.isForgeChatSmallTalkQuestion("hello"), true);
  assert.equal(teacher.isForgeChatSmallTalkQuestion("hey, Forge"), true);
  assert.equal(teacher.isForgeChatSmallTalkQuestion("good morning"), true);
  assert.equal(teacher.isForgeChatSmallTalkQuestion("thanks, that fixed it"), true);
  assert.equal(teacher.isForgeChatSmallTalkQuestion("thanks so much for the help!"), true);
  assert.equal(teacher.isForgeChatSmallTalkQuestion("thanks, add a shop"), false, "a polite coding request is not small talk");
  assert.equal(teacher.isForgeChatSmallTalkQuestion("thank you, fix the health bar"), false, "a polite fix request is not small talk");
  assert.equal(teacher.isForgeChatSmallTalkQuestion("what can you do"), true);
  for (const casual of [
    "how you doin",
    "how you doin'?",
    "how's it going?",
    "how is it going",
    "how do you do?",
    "hey how you doin?",
    "yo how are you doing today?",
    "how's things?",
    "you good?",
    "hey what's up",
    "how is your day going?",
    "how's everything going?",
    "how are you holding up?",
    "how are you feeling?",
    "how have u been?",
    "you doing ok?",
    "you alright?",
    "u good?",
    "hey buddy how are you?",
    "hi everyone how are you?",
    "what up",
    "wassup",
    "what's new?",
    "what's good",
    "long time no see",
    "morning",
    "how are you doing buddy?",
    "hey how you doin buddy?",
    "how you doin friend?",
    "you feeling ok?",
    "how do you feel?",
    "how was your day?",
    "how's your day been?",
    "morning! how are you?",
    "how's tricks?",
    "what's happening?",
    "how's your day been going?",
    "how's it been going?",
    "how has it been going?",
    "how you been doing?",
    "how have you been doing?",
    "how're you?",
    "how're you doing?",
    "howya doin",
    "hru",
    "how is your day going so far?",
    "how have things been?",
    "how goes your day?",
    "how's everything with you?",
    "what are you up to?",
    "what's up with you?",
    "what's new with you?",
    "what's going on with you?",
    "hello how you doin? what can you do?",
  ]) {
    assert.equal(teacher.isForgeChatSmallTalkQuestion(casual), true, casual);
  }
  assert.equal(teacher.isForgeChatSmallTalkQuestion("how are you doing? add a shop"), false, "a task after a check-in is not small talk");
  assert.equal(teacher.isForgeChatSmallTalkQuestion("hello how you doin? make a coin pickup"), false, "a greeting and check-in before a task is not small talk");
  assert.equal(
    teacher.inferForgeChatKind("thanks, add a shop", "Use a server Script with a shop button and a price check."),
    "coding",
    "a polite coding request keeps its coding kind",
  );
  assert.equal(teacher.forgeChatMinAnswerChars("thanks, add a shop"), 40);
  assert.equal(teacher.isForgeChatSmallTalkQuestion("how do I save coins?"), false);
  assert.equal(teacher.isForgeChatSmallTalkQuestion("thanks, how do I save coins?"), false, "a real question after thanks is not small talk");
  assert.equal(teacher.isForgeChatSmallTalkQuestion("How do I save coins? Follow-up: thanks, that fixed it"), true, "a thanks follow-up is detected after its earlier subject");
  assert.equal(teacher.forgeChatMinAnswerChars("hey"), 12);
  assert.equal(teacher.forgeChatMinAnswerChars("How do I save coins? Follow-up: thanks, that fixed it"), 12);
  assert.equal(teacher.forgeChatMinAnswerChars("How do I save coins?"), 40);
  const greeting = teacher.parseForgeChatTeacherReply(JSON.stringify({
    keep: true,
    kind: "coding",
    title: "Greeting",
    answer: "Hey! What are we building today?",
    tags: ["greeting"],
  }), { title: "hey", kind: "planning", question: "hey" });
  assert.equal(greeting.keep, true);
  assert.equal(greeting.kind, "speech", "a greeting is always a speech lesson");
  assert.equal(greeting.answer, "Hey! What are we building today?");
  assert.match(greeting.think, /^I will greet the user warmly/i, "a speech lesson gets a fitting local thinking plan when the teacher omits think");
  const politeCode = teacher.parseForgeChatTeacherReply(JSON.stringify({
    keep: true,
    kind: "coding",
    title: "Shop button",
    answer: "Use a server Script with a shop button and a server price check.",
    tags: ["shop"],
  }), { title: "thanks, add a shop", kind: "coding", question: "thanks, add a shop" });
  assert.equal(politeCode.kind, "coding", "a polite coding request keeps its coding kind");
  assert.throws(
    () => teacher.parseForgeChatTeacherReply(JSON.stringify({
      keep: true,
      kind: "speech",
      title: "Greeting",
      answer: "hi",
    }), { title: "hey", kind: "speech", question: "hey" }),
    /usable answer/,
    "a tiny reply is still not a lesson",
  );

  assert.throws(
    () => teacher.parseForgeChatTeacherReply(JSON.stringify({
      keep: true,
      kind: "coding",
      title: "Round fix",
      answer: "Use this Script in ServerScriptService:\n```lua\nlocal phase = \"Waiting\"\n-- TODO finish the round loop\nprint(phase)\n```\nRun one round in Studio to check it.",
      tags: ["round"],
    }), { title: "fix my round", kind: "coding", question: "fix my round" }),
    /placeholder code/,
    "a teacher reply with a placeholder comment is rejected so the teacher can retry",
  );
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
  assert.equal(result.model, "Nemotron 3 Ultra 550B", "the busy first gateway falls back to the BlockRun route");
  assert.equal(result.kind, "planning");
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, "https://ai-gateway.kilo.ai/api/v1/chat/completions");
  assert.equal(calls[0].body.model, "nvidia/nemotron-3.5-super-vl:free");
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

test("Local AI teacher calls the on-PC engine with JSON output and no user key when no engine key exists", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-local-teacher-nokey-"));
  const oldLocalAppData = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = root;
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
  try {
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
    assert.equal(calls[0].init.headers.Authorization, undefined, "no engine key file means no Authorization header");
    assert.equal(calls[1].body.response_format, undefined, "an older local engine retries without JSON mode");
  } finally {
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("the local engine key is one random per-user key and the teacher request sends it", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-local-teacher-keyfile-"));
  const oldLocalAppData = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = root;
  try {
    const key = localEngine.localForgeEngineKey();
    assert.match(key, /^[a-f0-9]{64}$/, "the key is 32 random bytes in hex");
    assert.equal(localEngine.localForgeEngineKey(), key, "the same key is reused on later calls");
    assert.equal(localEngine.readLocalForgeEngineKey(), key);
    const keyFile = localEngine.localForgeEngineKeyPath();
    assert.equal(keyFile, path.join(root, "StudioForge", "local-engine.key"));
    assert.equal(fs.readFileSync(keyFile, "utf8").trim(), key);
    const calls = [];
    const fetchImpl = async (_url, init) => {
      calls.push({ headers: init.headers });
      return new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ keep: false }) } }],
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    };
    const result = await teacher.requestForgeChatLocalTeacherLesson(
      { user: "How do I make a coin?", assistant: "Use a server Script with a debounced Touched event that gives one coin." },
      { fetchImpl, timeoutMs: 500 },
    );
    assert.equal(result.keep, false);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].headers.Authorization, `Bearer ${key}`, "the local teacher request carries the engine key");

    // A deleted key file is never served from a stale cache, and the next launch makes a new key.
    fs.rmSync(keyFile);
    assert.equal(localEngine.readLocalForgeEngineKey(), "");
    const nextKey = localEngine.localForgeEngineKey();
    assert.match(nextKey, /^[a-f0-9]{64}$/);
    assert.notEqual(nextKey, key, "a deleted key file is replaced with a new key");
    assert.equal(fs.readFileSync(keyFile, "utf8").trim(), nextKey);
    assert.equal(localEngine.readLocalForgeEngineKey(), nextKey);
  } finally {
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("local engine probe accepts only a keyed engine and refuses a keyless one", async () => {
  const originalFetch = global.fetch;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-local-probe-"));
  const oldLocalAppData = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = root;
  const key = "a".repeat(64);
  const respond = (status, body) => new Response(body === undefined ? "" : JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
  try {
    global.fetch = async () => { throw new Error("connect ECONNREFUSED"); };
    assert.equal(await localEngine.probeLocalEngine(11435, key), "down", "nothing listening means down");

    const seen = [];
    global.fetch = async (url, init) => {
      seen.push({ url: String(url), auth: init?.headers?.Authorization });
      return respond(200, { data: [{ id: "forge-own-v1" }] });
    };
    assert.equal(await localEngine.probeLocalEngine(11435, key), "foreign", "a keyless engine (old build) is refused");
    assert.equal(seen.length, 1, "a keyless answer stops the probe; the key is never sent to it");
    assert.equal(seen[0].url, "http://127.0.0.1:11435/v1/models");
    assert.equal(seen[0].auth, undefined);

    global.fetch = async () => respond(401);
    assert.equal(await localEngine.probeLocalEngine(11436, key), "foreign", "a server that refuses this app's key is refused");

    seen.length = 0;
    global.fetch = async (url, init) => {
      seen.push({ auth: init?.headers?.Authorization });
      if (!init?.headers?.Authorization) return respond(401);
      const own = String(url).includes(":11435");
      return respond(200, {
        data: [own
          ? { id: "forge-own-v1", verified: true, engine: "pytorch-transformer" }
          : { id: "qwen2.5-coder-1.5b-instruct" }],
      });
    };
    assert.equal(await localEngine.probeLocalEngine(11435, key), "ours", "port 11435 is ours only with the own student model");
    assert.equal(await localEngine.probeLocalEngine(11436, key), "ours", "port 11436 is ours only with the Qwen teacher model");
    assert.equal(seen[0].auth, undefined, "the first probe carries no key");
    assert.equal(seen[1].auth, `Bearer ${key}`, "the second probe carries this user's key");

    global.fetch = async (_url, init) => init?.headers?.Authorization
      ? respond(200, { data: [{ id: "some-other-model" }] })
      : respond(401);
    assert.equal(await localEngine.probeLocalEngine(11435, key), "foreign", "a keyed engine with another model is not ours");
    assert.equal(await localEngine.probeLocalEngine(11436, key), "foreign", "the teacher port refuses an unknown model id");

    global.fetch = async (_url, init) => init?.headers?.Authorization
      ? respond(200, { data: [{ id: "qwen2.5-coder-1.5b-instruct" }] })
      : respond(401);
    assert.equal(await localEngine.probeLocalEngine(11435, key), "foreign", "Qwen on the chat port is not Forge V1.0's own model");

    global.fetch = async (_url, init) => init?.headers?.Authorization
      ? respond(200, { data: [{ id: "forge-own-v1" }] })
      : respond(401);
    assert.equal(await localEngine.probeLocalEngine(11435, key), "foreign", "an older own-model server without verification metadata is not reused");
    global.fetch = async (_url, init) => init?.headers?.Authorization
      ? respond(200, { data: [{ id: "forge-own-v1", verified: false, engine: "pytorch-transformer" }] })
      : respond(401);
    assert.equal(await localEngine.probeLocalEngine(11435, key), "foreign", "an unverified own-model server is not reused");
    global.fetch = async (_url, init) => init?.headers?.Authorization
      ? respond(200, { data: [{ id: "forge-own-v1", verified: true, engine: "other-engine" }] })
      : respond(401);
    assert.equal(await localEngine.probeLocalEngine(11435, key), "foreign", "an own-model server without the PyTorch engine is not reused");

    global.fetch = async () => respond(503);
    assert.equal(await localEngine.probeLocalEngine(11435, key), "down", "a loading server is not treated as foreign");
  } finally {
    global.fetch = originalFetch;
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("both local engines refuse a keyless listener on their port instead of reusing it", async () => {
  const { EventEmitter } = require("node:events");
  const originalFetch = global.fetch;
  const oldLocalAppData = process.env.LOCALAPPDATA;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-local-foreign-"));
  try {
    fakeEngineFiles(root);
    const calls = [];
    const childProcess = {
      execFile: (_file, args, _options, callback) => {
        if (args.includes("--list-devices")) callback(null, "Available devices:\r\n", "");
        else callback(new Error("unexpected execFile"), "", "");
      },
      spawn: (_command, args) => {
        calls.push(args);
        const child = new EventEmitter();
        child.pid = 0;
        child.unref = () => undefined;
        child.kill = () => { child.emit("exit", 0, null); };
        return child;
      },
    };
    global.fetch = async () => new Response(JSON.stringify({ data: [{ id: "qwen2.5-coder-1.5b-instruct" }] }), { status: 200 });
    const engine = loadLocalEngineWithMocks(root, childProcess);
    await assert.rejects(() => engine.ensureLocalForgeEngine(), /using port 11435 without this app's key/i);
    await assert.rejects(
      () => engine.ensureLocalTeacherEngine({ deviceMode: "cpu", share: 10 }),
      /using port 11436 without this app's key/i,
    );
    assert.equal(calls.length, 0, "no engine is started against a foreign listener");
  } finally {
    global.fetch = originalFetch;
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    delete require.cache[require.resolve("../dist-electron/localForgeEngine.js")];
    require("../dist-electron/localForgeEngine.js");
    fs.rmSync(root, { recursive: true, force: true });
  }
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
  assert.equal(off.args[off.args.indexOf("--port") + 1], "11436", "the teacher plan serves the teacher port");
});

test("Forge V1.0 chat plans the own student model on port 11435 with modern CPU threads and an explicit device", () => {
  const plan = localEngine.planStudentEngine({}, { cores: 20 });
  assert.match(plan.args[0], /forge_student_server\.py$/, "chat runs the own student server, not llama.cpp");
  assert.equal(plan.args[plan.args.indexOf("--port") + 1], "11435", "chat uses its own port, not the teacher port");
  assert.equal(plan.args[plan.args.indexOf("--threads") + 1], "18", "chat takes a 20-thread CPU minus two threads for the app and ignores the training budget share");
  assert.equal(plan.args[plan.args.indexOf("--device") + 1], "cpu", "the chat plan names its torch device");
  assert.equal(plan.device, "CPU");
  assert.equal(plan.gpuDevice, "");
  assert.match(plan.label, /^Own model · CPU · 18 threads/);
  assert.equal(Object.hasOwn(plan, "gpuLayers"), false, "the own student model does not use llama.cpp GPU layers");

  // Many-core CPUs: every thread up to 10 cores, then two fewer, capped at 32.
  assert.deepEqual(
    [4, 6, 10, 12, 16, 24, 32, 64].map((cores) => localEngine.studentThreads(cores)),
    [4, 6, 10, 10, 14, 22, 30, 32],
    "chat threads follow the CPU: a 12-thread CPU keeps the old 10, a 16-thread CPU gets 14, a 24-thread CPU 22 and a 64-thread CPU 32",
  );
  assert.equal(localEngine.planStudentEngine({}, { cores: 12 }).threads, 10, "a 12-thread CPU keeps the old 10-thread chat budget");
  assert.equal(localEngine.planStudentEngine({}, { cores: 64 }).threads, 32, "chat threads stay capped at 32");

  const gpuPlan = localEngine.planStudentEngine({}, { cores: 24, gpuDevice: "cuda" });
  assert.equal(gpuPlan.device, "GPU");
  assert.equal(gpuPlan.gpuDevice, "cuda");
  assert.equal(gpuPlan.args[gpuPlan.args.indexOf("--device") + 1], "cuda", "a GPU plan passes its torch device to the student server");
  assert.equal(gpuPlan.args[gpuPlan.args.indexOf("--threads") + 1], "22");
  assert.match(gpuPlan.label, /^Own model · GPU \(CUDA\) · 22 threads/);
  const dmlPlan = localEngine.planStudentEngine({}, { cores: 16, gpuDevice: "directml" });
  assert.equal(dmlPlan.device, "GPU");
  assert.equal(dmlPlan.args[dmlPlan.args.indexOf("--device") + 1], "directml");
  assert.match(dmlPlan.label, /^Own model · GPU \(DirectML\) · 14 threads/);
  assert.equal(localEngine.planStudentEngine({}, { cores: 16, gpuDevice: "bogus" }).device, "CPU", "an unknown device falls back to the CPU plan");

  const pinned = localEngine.planStudentEngine({ share: 80, cpuThreadsOverride: 4 }, { cores: 8 });
  assert.equal(pinned.threads, 4, "a pinned thread count is used, capped by the core count");
  assert.equal(pinned.args[pinned.args.indexOf("--threads") + 1], "4");

  const bigPin = localEngine.planStudentEngine({ cpuThreadsOverride: 64 }, { cores: 6 });
  assert.equal(bigPin.threads, 6, "a pinned count never exceeds the core count for chat");
  assert.equal(localEngine.planLocalEngine({}, { cores: 4, gpuAvailable: false }).args.at(-1), "qwen2.5-coder-1.5b-instruct", "Qwen is only the teacher plan now");
});

function loadLocalEngineWithMocks(root, childProcessMock) {
  process.env.LOCALAPPDATA = root;
  const load = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === "node:child_process") return childProcessMock;
    return load.call(this, request, parent, isMain);
  };
  // The chat GPU helper and GPU detection capture child_process too, so load fresh copies of
  // them: otherwise a cached module keeps the real execFile and probes this PC's Python.
  for (const name of ["localForgeEngine.js", "forgeChatDevice.js", "trainerGpu.js"]) {
    delete require.cache[require.resolve(`../dist-electron/${name}`)];
  }
  const file = require.resolve("../dist-electron/localForgeEngine.js");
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

/** Fake packaged trainer resources: own student server, runtime and seed checkpoint. */
function fakeStudentResources(root) {
  const resources = path.join(root, "resources");
  const trainer = path.join(resources, "trainer");
  fs.mkdirSync(path.join(trainer, "runtime"), { recursive: true });
  fs.writeFileSync(path.join(trainer, "forge_student_server.py"), "# student server\n");
  fs.writeFileSync(path.join(trainer, "gpu_runtime.py"), "# GPU speed check helper\n");
  fs.writeFileSync(path.join(trainer, "forge-student.pt"), "seed own-model weights");
  fs.writeFileSync(path.join(trainer, "runtime", "python.exe"), "");
  fs.writeFileSync(path.join(trainer, "runtime", "python"), "");
  return { resources, trainer, checkpoint: path.join(trainer, "forge-student.pt") };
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
      const envs = [];
      let cpuStarted = false;
      let gpuSucceeded = false;
      const childProcess = {
        execFile: (_file, args, _options, callback) => {
          if (args.includes("--list-devices")) callback(null, "Available devices:\r\n  CUDA0: Mock GPU\r\n", "");
          else callback(new Error("unexpected execFile"), "", "");
        },
        spawn: (_command, args, options) => {
          calls.push(args);
          envs.push(options?.env ?? {});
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
      global.fetch = async (url, init) => {
        const up = cpuStarted || gpuSucceeded;
        if (!up) throw new Error("connect ECONNREFUSED");
        if (!String(url).endsWith("/v1/models")) return new Response("", { status: 404 });
        const auth = init?.headers?.Authorization ?? "";
        if (!auth.startsWith("Bearer ")) return new Response("", { status: 401 });
        return new Response(JSON.stringify({ data: [{ id: "qwen2.5-coder-1.5b-instruct" }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      };
      return { childProcess, calls, envs };
    };

    const gpuRoot = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-local-gpu-ok-"));
    roots.push(gpuRoot);
    fakeEngineFiles(gpuRoot);
    const gpuMocks = makeMocks(false);
    const gpuEngine = loadLocalEngineWithMocks(gpuRoot, gpuMocks.childProcess);
    const gpuKeyFile = path.join(gpuRoot, "StudioForge", "local-engine.key");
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
    const gpuKey = fs.readFileSync(gpuKeyFile, "utf8").trim();
    assert.match(gpuKey, /^[a-f0-9]{64}$/);
    assert.equal(gpuMocks.envs[0].LLAMA_API_KEY, gpuKey, "the teacher engine gets the per-user key by environment");
    assert.equal(gpuMocks.calls[0].includes(gpuKey), false, "the key never enters the command line");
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

test("Forge V1.0 chat starts StudioForge's own student model on port 11435 with the per-user key on the CPU when no GPU runtime is found", async () => {
  const { EventEmitter } = require("node:events");
  const originalFetch = global.fetch;
  const oldLocalAppData = process.env.LOCALAPPDATA;
  const oldResources = process.env.SF_RESOURCES_PATH;
  const originalCpus = os.cpus;
  os.cpus = () => Array.from({ length: 16 }, () => ({
    model: "mock",
    speed: 1000,
    times: { user: 0, nice: 0, sys: 0, idle: 0, irq: 0 },
  }));
  const roots = [];
  try {
    const makeMocks = () => {
      const calls = [];
      const envs = [];
      const commands = [];
      let started = false;
      let execCalls = 0;
      const execCommands = [];
      const childProcess = {
        execFile: (command, args, options, callback) => {
          execCalls += 1;
          execCommands.push({ command, args: Array.isArray(args) ? args : [] });
          const done = typeof options === "function" ? options : callback;
          if (typeof done === "function") done(new Error("execFile is not available in this test"), "", "");
        },
        spawn: (command, args, options) => {
          commands.push(command);
          calls.push(args);
          envs.push(options?.env ?? {});
          const child = new EventEmitter();
          child.pid = 0;
          child.unref = () => undefined;
          child.kill = () => { child.emit("exit", 0, null); };
          setImmediate(() => { started = true; });
          return child;
        },
      };
      global.fetch = async (url, init) => {
        if (!started) throw new Error("connect ECONNREFUSED");
        if (!String(url).endsWith("/v1/models")) return new Response("", { status: 404 });
        const auth = init?.headers?.Authorization ?? "";
        if (!auth.startsWith("Bearer ")) return new Response("", { status: 401 });
        return new Response(JSON.stringify({ data: [{ id: "forge-own-v1", verified: true, engine: "pytorch-transformer" }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      };
      return { childProcess, calls, envs, commands, execCalls: () => execCalls, execCommands };
    };

    const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-forge-chat-own-"));
    roots.push(root);
    const fake = fakeStudentResources(root);
    process.env.SF_RESOURCES_PATH = fake.resources;
    const mocks = makeMocks();
    const engine = loadLocalEngineWithMocks(root, mocks.childProcess);
    await engine.ensureLocalForgeEngine();
    assert.equal(mocks.calls.length, 1);
    assert.equal(mocks.execCommands.filter((call) => call.args.includes("--benchmark-chat")).length, 0, "no GPU chat speed check runs when no GPU PyTorch runtime is found");
    assert.equal(mocks.execCommands.filter((call) => call.args.includes("--list-devices")).length, 0, "the own student model does not probe llama.cpp for GPU offload devices");
    const pythonName = process.platform === "win32" ? "python.exe" : "python";
    assert.equal(mocks.commands[0], path.join(fake.trainer, "runtime", pythonName), "chat runs the bundled Python runtime");
    const args = mocks.calls[0];
    assert.equal(args[0], path.join(fake.trainer, "forge_student_server.py"));
    assert.equal(args[args.indexOf("--checkpoint") + 1], fake.checkpoint, "no user checkpoint yet uses the bundled own-model seed");
    assert.equal(args[args.indexOf("--port") + 1], "11435", "chat uses its own port, not the teacher port");
    assert.equal(args[args.indexOf("--threads") + 1], "14", "the student server uses 14 of the 16 threads (two stay free for the app)");
    assert.equal(args[args.indexOf("--device") + 1], "cpu", "without a faster GPU the student server runs on the CPU");
    assert.equal(args.includes("-ngl"), false, "the own student model does not use llama.cpp GPU layers");
    const chatKey = fs.readFileSync(path.join(root, "StudioForge", "local-engine.key"), "utf8").trim();
    assert.match(chatKey, /^[a-f0-9]{64}$/);
    assert.equal(mocks.envs[0].STUDIOFORGE_ENGINE_KEY, chatKey, "the student server starts with the per-user key by environment");
    assert.equal(mocks.envs[0].LLAMA_API_KEY, undefined, "the chat port never gets the Qwen teacher engine environment");
    assert.equal(args.includes(chatKey), false, "the key itself never enters the command line");
    assert.equal(args.some((arg) => /^[a-f0-9]{64}$/.test(arg)), false);
    engine.stopLocalForgeEngine();

    // A checkpoint trained by the user is used before the bundled seed.
    const userDir = path.join(root, "StudioForge AI", "student");
    fs.mkdirSync(userDir, { recursive: true });
    const trained = path.join(userDir, "forge-student.pt");
    fs.writeFileSync(trained, "newer own-model weights");
    const trainedMocks = makeMocks();
    const trainedEngine = loadLocalEngineWithMocks(root, trainedMocks.childProcess);
    await trainedEngine.ensureLocalForgeEngine();
    assert.equal(trainedEngine.localForgeStudentCheckpoint(), trained);
    const trainedArgs = trainedMocks.calls[0];
    assert.equal(trainedArgs[trainedArgs.indexOf("--checkpoint") + 1], trained, "a user-trained checkpoint replaces the bundled seed");
    trainedEngine.stopLocalForgeEngine();
  } finally {
    os.cpus = originalCpus;
    global.fetch = originalFetch;
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    if (oldResources === undefined) delete process.env.SF_RESOURCES_PATH;
    else process.env.SF_RESOURCES_PATH = oldResources;
    delete require.cache[require.resolve("../dist-electron/localForgeEngine.js")];
    require("../dist-electron/localForgeEngine.js");
    for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Forge V1.0 chat runs on a GPU PyTorch when the speed check picks it, caches the choice and falls back to CPU on failure", async () => {
  const { EventEmitter } = require("node:events");
  const originalFetch = global.fetch;
  const oldLocalAppData = process.env.LOCALAPPDATA;
  const oldResources = process.env.SF_RESOURCES_PATH;
  const oldDeviceEnv = process.env.SF_STUDENT_DEVICE;
  const originalCpus = os.cpus;
  delete process.env.SF_STUDENT_DEVICE;
  os.cpus = () => Array.from({ length: 16 }, () => ({
    model: "mock",
    speed: 1000,
    times: { user: 0, nice: 0, sys: 0, idle: 0, irq: 0 },
  }));
  const gpu = {
    python: path.join(os.tmpdir(), "fake-gpu-python", "python.exe"),
    device: "cuda",
    gpuName: "NVIDIA GeForce RTX 5090",
    scipy: false,
  };
  const roots = [];
  const makeFetch = (state) => async (url, init) => {
    if (!state.started) throw new Error("connect ECONNREFUSED");
    if (!String(url).endsWith("/v1/models")) return new Response("", { status: 404 });
    const auth = init?.headers?.Authorization ?? "";
    if (!auth.startsWith("Bearer ")) return new Response("", { status: 401 });
    return new Response(JSON.stringify({ data: [{ id: "forge-own-v1", verified: true, engine: "pytorch-transformer" }] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  const makeMocks = (state, options = {}) => {
    const spawns = [];
    const execCalls = [];
    const kills = [];
    const childProcess = {
      execFile: (command, args, opts, callback) => {
        const done = typeof opts === "function" ? opts : callback;
        const list = Array.isArray(args) ? args : [];
        execCalls.push({ command, args: list });
        const child = {
          kill: () => {
            kills.push(command);
            if (state.heldBenchmarkDone) {
              const held = state.heldBenchmarkDone;
              state.heldBenchmarkDone = null;
              held(new Error("killed"), "", "");
            }
          },
        };
        if (typeof done !== "function") return child;
        if (list.includes("--benchmark-chat")) {
          if (state.holdBenchmark) {
            state.heldBenchmarkDone = done;
            return child;
          }
          const result = options.benchmark ?? { ok: true, use_gpu: true, device: gpu.device, gpu: gpu.gpuName, gpu_python: gpu.python };
          done(null, `${JSON.stringify(result)}\n`, "");
          return child;
        }
        done(new Error("execFile is not available in this test"), "", "");
        return child;
      },
      spawn: (command, args) => {
        const child = new EventEmitter();
        child.pid = 0;
        child.unref = () => undefined;
        spawns.push({ command, args: [...args] });
        if (options.failGpuStart && command === gpu.python) {
          setImmediate(() => child.emit("exit", 1, null));
        } else {
          setImmediate(() => { state.started = true; });
        }
        child.kill = () => {
          if (state.started) state.started = false;
          child.emit("exit", 0, null);
        };
        return child;
      },
    };
    return { childProcess, spawns, execCalls, kills };
  };
  const flag = (args, name) => args[args.indexOf(name) + 1];
  try {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-forge-chat-gpu-"));
    roots.push(root);
    const fake = fakeStudentResources(root);
    process.env.SF_RESOURCES_PATH = fake.resources;
    const pythonName = process.platform === "win32" ? "python.exe" : "python";
    const bundledPython = path.join(fake.trainer, "runtime", pythonName);

    // 1. A GPU that wins the chat speed check runs the student server under the GPU Python.
    const state = { started: false };
    global.fetch = makeFetch(state);
    let mocks = makeMocks(state);
    let engine = loadLocalEngineWithMocks(root, mocks.childProcess);
    await engine.ensureLocalForgeEngine({}, { gpu });
    assert.equal(mocks.spawns.length, 1);
    assert.equal(mocks.spawns[0].command, gpu.python, "the student server runs under the GPU Python");
    assert.equal(flag(mocks.spawns[0].args, "--device"), "cuda");
    assert.equal(flag(mocks.spawns[0].args, "--threads"), "14", "a 16-thread CPU gives chat 14 threads");
    const benchCall = mocks.execCalls.find((call) => call.args.includes("--benchmark-chat"));
    assert.ok(benchCall, "the first GPU chat start runs the one-time chat speed check");
    assert.equal(benchCall.command, bundledPython, "the bundled runtime runs the check and is the CPU side");
    assert.equal(flag(benchCall.args, "--python"), gpu.python);
    assert.equal(flag(benchCall.args, "--threads"), "14");
    assert.equal(flag(benchCall.args, "--checkpoint"), fake.checkpoint);
    engine.stopLocalForgeEngine();

    // 2. A saved speed check that picked the GPU starts on the GPU without checking again.
    const studentDir = path.join(root, "StudioForge AI", "student");
    fs.mkdirSync(studentDir, { recursive: true });
    const stat = fs.statSync(fake.checkpoint);
    const stamp = `${fake.checkpoint}|${stat.size}|${Math.round(stat.mtimeMs)}`;
    const benchmarkFile = path.join(studentDir, "gpu-chat-benchmark.json");
    fs.writeFileSync(benchmarkFile, JSON.stringify({
      ok: true, version: 1, gpu: gpu.gpuName, device: gpu.device, gpu_python: gpu.python, threads: 14, checkpoint: stamp,
      cpu_seconds: 0.4, gpu_seconds: 0.2, use_gpu: true,
    }), "utf8");
    const cachedState = { started: false };
    global.fetch = makeFetch(cachedState);
    mocks = makeMocks(cachedState, { benchmark: { ok: false, use_gpu: false } });
    engine = loadLocalEngineWithMocks(root, mocks.childProcess);
    await engine.ensureLocalForgeEngine({}, { gpu });
    assert.equal(mocks.execCalls.filter((call) => call.args.includes("--benchmark-chat")).length, 0, "the saved choice skips the speed check");
    assert.equal(mocks.spawns[0].command, gpu.python);
    assert.equal(flag(mocks.spawns[0].args, "--device"), "cuda");
    engine.stopLocalForgeEngine();

    // 3. A saved check that kept the CPU, and a fresh check where the GPU loses, both stay on the bundled runtime.
    fs.writeFileSync(benchmarkFile, JSON.stringify({
      ok: true, version: 1, gpu: gpu.gpuName, device: gpu.device, gpu_python: gpu.python, threads: 14, checkpoint: stamp,
      cpu_seconds: 0.3, gpu_seconds: 0.9, use_gpu: false,
    }), "utf8");
    const savedCpuState = { started: false };
    global.fetch = makeFetch(savedCpuState);
    mocks = makeMocks(savedCpuState);
    engine = loadLocalEngineWithMocks(root, mocks.childProcess);
    await engine.ensureLocalForgeEngine({}, { gpu });
    assert.equal(mocks.execCalls.filter((call) => call.args.includes("--benchmark-chat")).length, 0, "a saved CPU choice skips the speed check");
    assert.equal(mocks.spawns[0].command, bundledPython, "a saved CPU choice runs the bundled runtime");
    assert.equal(flag(mocks.spawns[0].args, "--device"), "cpu");
    engine.stopLocalForgeEngine();

    fs.rmSync(benchmarkFile, { force: true });
    const slowState = { started: false };
    global.fetch = makeFetch(slowState);
    mocks = makeMocks(slowState, { benchmark: { ok: true, use_gpu: false, cpu_seconds: 0.3, gpu_seconds: 0.9 } });
    engine = loadLocalEngineWithMocks(root, mocks.childProcess);
    await engine.ensureLocalForgeEngine({}, { gpu });
    assert.equal(mocks.spawns.length, 1);
    assert.equal(mocks.spawns[0].command, bundledPython, "a slower GPU stays unused");
    assert.equal(flag(mocks.spawns[0].args, "--device"), "cpu");
    engine.stopLocalForgeEngine();

    // 4. A failed GPU start retries once on the CPU and the session keeps the CPU.
    const fallbackRoot = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-forge-chat-gpu-fail-"));
    roots.push(fallbackRoot);
    const fallbackFake = fakeStudentResources(fallbackRoot);
    process.env.SF_RESOURCES_PATH = fallbackFake.resources;
    const fallbackPython = path.join(fallbackFake.trainer, "runtime", pythonName);
    const failState = { started: false };
    global.fetch = makeFetch(failState);
    mocks = makeMocks(failState, { failGpuStart: true });
    engine = loadLocalEngineWithMocks(fallbackRoot, mocks.childProcess);
    await engine.ensureLocalForgeEngine({}, { gpu });
    assert.equal(mocks.spawns.length, 2, "a failed GPU start retries once on the CPU");
    assert.equal(mocks.spawns[0].command, gpu.python);
    assert.equal(flag(mocks.spawns[0].args, "--device"), "cuda");
    assert.equal(mocks.spawns[1].command, fallbackPython, "the CPU retry runs the bundled runtime");
    assert.equal(flag(mocks.spawns[1].args, "--device"), "cpu");
    engine.stopLocalForgeEngine();
    await engine.ensureLocalForgeEngine({}, { gpu });
    assert.equal(mocks.spawns.length, 3);
    assert.equal(mocks.spawns[2].command, fallbackPython, "after a failed GPU start the session stays on the CPU without checking again");
    assert.equal(flag(mocks.spawns[2].args, "--device"), "cpu");
    engine.stopLocalForgeEngine();

    // 5. SF_STUDENT_DEVICE=cpu keeps the CPU, cuda forces the GPU without a check, and a stop during
    //    a GPU speed check kills the check without blocking the GPU for the session.
    const envRoot = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-forge-chat-gpu-env-"));
    roots.push(envRoot);
    const envFake = fakeStudentResources(envRoot);
    process.env.SF_RESOURCES_PATH = envFake.resources;
    const envPython = path.join(envFake.trainer, "runtime", pythonName);
    let envState = { started: false };
    global.fetch = makeFetch(envState);
    mocks = makeMocks(envState);
    engine = loadLocalEngineWithMocks(envRoot, mocks.childProcess);
    process.env.SF_STUDENT_DEVICE = "cuda";
    await engine.ensureLocalForgeEngine({}, { gpu });
    assert.equal(mocks.spawns[0].command, gpu.python, "SF_STUDENT_DEVICE=cuda forces the GPU Python");
    assert.equal(flag(mocks.spawns[0].args, "--device"), "cuda");
    assert.equal(mocks.execCalls.filter((call) => call.args.includes("--benchmark-chat")).length, 0, "a forced GPU skips the speed check");
    engine.stopLocalForgeEngine();

    envState = { started: false };
    global.fetch = makeFetch(envState);
    mocks = makeMocks(envState);
    engine = loadLocalEngineWithMocks(envRoot, mocks.childProcess);
    process.env.SF_STUDENT_DEVICE = "cpu";
    await engine.ensureLocalForgeEngine({}, { gpu });
    assert.equal(mocks.spawns[0].command, envPython, "SF_STUDENT_DEVICE=cpu uses the bundled runtime");
    assert.equal(flag(mocks.spawns[0].args, "--device"), "cpu");
    assert.equal(mocks.execCalls.length, 0, "SF_STUDENT_DEVICE=cpu never runs the speed check");
    engine.stopLocalForgeEngine();
    delete process.env.SF_STUDENT_DEVICE;

    envState = { started: false, holdBenchmark: true };
    global.fetch = makeFetch(envState);
    mocks = makeMocks(envState);
    engine = loadLocalEngineWithMocks(envRoot, mocks.childProcess);
    const pending = engine.ensureLocalForgeEngine({}, { gpu });
    for (let i = 0; i < 100 && !envState.heldBenchmarkDone; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.ok(envState.heldBenchmarkDone, "the chat speed check is running");
    engine.stopLocalForgeEngine();
    assert.equal(mocks.kills.length, 1, "stopping the engine kills a running chat speed check");
    await assert.rejects(() => pending, /local engine was stopped/i);
    assert.equal(mocks.spawns.length, 0, "a stopped start never spawns the student server");
    envState.holdBenchmark = false;
    await engine.ensureLocalForgeEngine({}, { gpu });
    assert.equal(mocks.spawns.length, 1);
    assert.equal(mocks.spawns[0].command, gpu.python, "a cancelled GPU start does not block the GPU for the session");
    assert.equal(flag(mocks.spawns[0].args, "--device"), "cuda");
    assert.equal(mocks.execCalls.filter((call) => call.args.includes("--benchmark-chat")).length, 2, "the next start runs the speed check again");
    engine.stopLocalForgeEngine();
  } finally {
    os.cpus = originalCpus;
    global.fetch = originalFetch;
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    if (oldResources === undefined) delete process.env.SF_RESOURCES_PATH;
    else process.env.SF_RESOURCES_PATH = oldResources;
    if (oldDeviceEnv === undefined) delete process.env.SF_STUDENT_DEVICE;
    else process.env.SF_STUDENT_DEVICE = oldDeviceEnv;
    delete require.cache[require.resolve("../dist-electron/localForgeEngine.js")];
    require("../dist-electron/localForgeEngine.js");
    for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a changed own-model checkpoint reloads the student server once for concurrent turns", async () => {
  const { EventEmitter } = require("node:events");
  const originalFetch = global.fetch;
  const oldLocalAppData = process.env.LOCALAPPDATA;
  const oldResources = process.env.SF_RESOURCES_PATH;
  const roots = [];
  try {
    const calls = [];
    let running = false;
    const childProcess = {
      execFile: () => { throw new Error("unexpected execFile"); },
      spawn: (_command, args) => {
        calls.push(args);
        const child = new EventEmitter();
        child.pid = 0;
        child.unref = () => undefined;
        running = true;
        child.kill = () => {
          if (!running) return;
          running = false;
          child.emit("exit", 0, null);
        };
        return child;
      },
    };
    global.fetch = async (url, init) => {
      if (!running) throw new Error("connect ECONNREFUSED");
      if (!String(url).endsWith("/v1/models")) return new Response("", { status: 404 });
      if (!init?.headers?.Authorization) return new Response("", { status: 401 });
      return new Response(JSON.stringify({ data: [{ id: "forge-own-v1", verified: true, engine: "pytorch-transformer" }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-own-reload-"));
    roots.push(root);
    const fake = fakeStudentResources(root);
    process.env.SF_RESOURCES_PATH = fake.resources;
    const engine = loadLocalEngineWithMocks(root, childProcess);
    await engine.ensureLocalForgeEngine();
    assert.equal(calls.length, 1, "the starter checkpoint starts one student server");
    const userDir = path.join(root, "StudioForge AI", "student");
    fs.mkdirSync(userDir, { recursive: true });
    const trained = path.join(userDir, "forge-student.pt");
    fs.writeFileSync(trained, "new weights from Train-Student.cmd");
    await Promise.all([engine.ensureLocalForgeEngine(), engine.ensureLocalForgeEngine()]);
    assert.equal(calls.length, 2, "concurrent turns after training start only one new server");
    assert.equal(calls[1][calls[1].indexOf("--checkpoint") + 1], trained, "the reloaded server loads the user-trained checkpoint");
    await engine.ensureLocalForgeEngine();
    assert.equal(calls.length, 2, "later turns reuse the reloaded server");
    engine.stopLocalForgeEngine();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(running, false, "stop kills the student server this app started");
  } finally {
    global.fetch = originalFetch;
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    if (oldResources === undefined) delete process.env.SF_RESOURCES_PATH;
    else process.env.SF_RESOURCES_PATH = oldResources;
    delete require.cache[require.resolve("../dist-electron/localForgeEngine.js")];
    require("../dist-electron/localForgeEngine.js");
    for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
  }
});

test("stopping the Forge chat engine during a pending start cancels it", async () => {
  const { EventEmitter } = require("node:events");
  const originalFetch = global.fetch;
  const oldLocalAppData = process.env.LOCALAPPDATA;
  const oldResources = process.env.SF_RESOURCES_PATH;
  const roots = [];
  try {
    const calls = [];
    const childProcess = {
      execFile: () => { throw new Error("unexpected execFile"); },
      spawn: (_command, args) => {
        calls.push(args);
        const child = new EventEmitter();
        child.pid = 0;
        child.unref = () => undefined;
        child.kill = () => { child.emit("exit", 0, null); };
        return child;
      },
    };
    global.fetch = async () => { throw new Error("connect ECONNREFUSED"); };
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-forge-chat-stop-"));
    roots.push(root);
    const fake = fakeStudentResources(root);
    process.env.SF_RESOURCES_PATH = fake.resources;
    const engine = loadLocalEngineWithMocks(root, childProcess);
    const pending = engine.ensureLocalForgeEngine();
    for (let i = 0; i < 100 && calls.length === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(calls.length, 1, "the own student server started once");
    engine.stopLocalForgeEngine();
    await assert.rejects(() => pending, /local engine was stopped/i);
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(calls.length, 1, "no second start happens after the stop");
  } finally {
    global.fetch = originalFetch;
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    if (oldResources === undefined) delete process.env.SF_RESOURCES_PATH;
    else process.env.SF_RESOURCES_PATH = oldResources;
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

test("Forge V1.0 chat reports a missing own-model checkpoint with the folder and training command", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-forge-chat-noengine-"));
  const oldLocalAppData = process.env.LOCALAPPDATA;
  const oldResources = process.env.SF_RESOURCES_PATH;
  process.env.LOCALAPPDATA = root;
  const fake = fakeStudentResources(root);
  fs.rmSync(fake.checkpoint);
  process.env.SF_RESOURCES_PATH = fake.resources;
  try {
    assert.equal(localEngine.localForgeEngineAvailable(), false);
    assert.equal(localEngine.localForgeStudentAvailable(), false);
    await assert.rejects(
      () => localEngine.ensureLocalForgeEngine(),
      (error) => {
        assert.match(error.message, /Forge V1\.0's own model is not trained yet/i);
        assert.match(error.message, /Train-Model\.cmd/);
        assert.match(error.message, /forge-student\.pt/);
        assert.ok(error.message.includes(path.join(root, "StudioForge AI", "student")), "the message names the student folder");
        assert.doesNotMatch(error.message, /llama-server|qwen2\.5/i, "a missing chat model never asks for Qwen");
        return true;
      },
    );
  } finally {
    localEngine.stopLocalForgeEngine();
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    if (oldResources === undefined) delete process.env.SF_RESOURCES_PATH;
    else process.env.SF_RESOURCES_PATH = oldResources;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("the own-model status reports the active checkpoint and the student folder can be opened", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-own-model-status-"));
  const oldLocalAppData = process.env.LOCALAPPDATA;
  const oldResources = process.env.SF_RESOURCES_PATH;
  try {
    const fake = fakeStudentResources(root);
    process.env.SF_RESOURCES_PATH = fake.resources;
    const trainer = await loadTrainer(root);
    let status = trainer.forgeStudentModelStatus();
    assert.equal(status.trained, false, "no user-trained checkpoint yet");
    assert.equal(status.checkpoint, fake.checkpoint, "the bundled starter own-model checkpoint is the fallback");
    assert.equal(status.folder, path.join(root, "StudioForge AI", "student"));
    assert.equal(status.available, true);
    const opened = await trainer.openStudentModelFolder();
    assert.equal(opened.ok, true);
    assert.equal(opened.path, status.folder);
    const userDir = path.join(root, "StudioForge AI", "student");
    fs.mkdirSync(userDir, { recursive: true });
    const trained = path.join(userDir, "forge-student.pt");
    fs.writeFileSync(trained, "trained own-model weights");
    status = trainer.forgeStudentModelStatus();
    assert.equal(status.trained, true, "a user-trained checkpoint is reported");
    assert.equal(status.checkpoint, trained, "the user-trained checkpoint replaces the starter");
    assert.match(status.checkpointStamp || "", /^\d+\|\d+$/, "the active checkpoint carries a size and time stamp");
    const firstStamp = status.checkpointStamp;
    fs.appendFileSync(trained, " plus more");
    assert.notEqual(trainer.forgeStudentModelStatus().checkpointStamp, firstStamp, "new weights get a new stamp so old verification clears");
  } finally {
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    if (oldResources === undefined) delete process.env.SF_RESOURCES_PATH;
    else process.env.SF_RESOURCES_PATH = oldResources;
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
        think: "I will write a server Script, debounce the Touched event, and test one coin reward.",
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
    assert.equal(lesson.think, "I will write a server Script, debounce the Touched event, and test one coin reward.");
    const storedRow = zlib.gunzipSync(fs.readFileSync(path.join(root, "StudioForge", "forge", "chat-training", "corpus.jsonl.gz"))).toString("utf8").trim().split(/\r?\n/).map((line) => JSON.parse(line))[0];
    assert.equal(storedRow.th, lesson.think, "the compact journal stores the thinking plan for the neural trainer");
    assert.deepEqual(lesson.tags.slice(0, 3), ["chat", "learned", "coding"]);
    const block = trainer.forgeChatKnowledgeBlock("server coin reward", 8_000);
    assert.match(block, /debounced Touched event/);
    assert.match(block, /Coding is the main focus/);
    assert.match(block, /For logic: keep one phase value/);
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
    trainer.setForgeChatTeacherMode("best");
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
      { i: "chat-fallback", k: "speech", q: "hello how you doin?", a: "I am built for Roblox and Luau help, simple logic problems, and questions about our chat, so I do not keep a local reference entry for 'how you doin'. Ask me to search the web for 'how you doin' and StudioForge Search will look it up with source links.", t: "Chat Greeting", g: ["greeting"], b: "Local Qwen2.5 Coder 1.5B" },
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
    const invalidRemoved = trainer.rememberForgeChatTurn(
      "fix my leaving player handler",
      "Use this code in a Script in ServerScriptService:\n```lua\nplayer.Removed:Connect(function() end)\nprint(\"ready\")\n```\nRun the game and test a player leaving.",
    );
    assert.equal(invalidRemoved, null, "a Player.Removed handler is not learned");
    const placeholderComment = trainer.rememberForgeChatTurn(
      "make a round script",
      "Use this code in a Script in ServerScriptService:\n```lua\nlocal roundEnded = false\n-- validation would go here\nprint(roundEnded)\n```\nRun one round in Studio.",
    );
    assert.equal(placeholderComment, null, "a placeholder comment is not learned");
    const deadGuard = trainer.rememberForgeChatTurn(
      "fix my round restart",
      "Use this code in a Script in ServerScriptService:\n```lua\nlocal roundEnded = false\nlocal function startNext()\n    if roundEnded then return end\n    print(\"next\")\nend\nfunction endRound()\n    roundEnded = true\n    startNext()\nend\nendRound()\n```\nRun the round twice in Studio.",
    );
    assert.equal(deadGuard, null, "a dead end-flag guard is not learned");
    assert.equal(readStoredLessons(root).length, 0);
    const explainedRemoved = trainer.rememberForgeChatTurn(
      "How do I clean up a leaving player?",
      "Use a server Script in ServerScriptService:\n```lua\nlocal Players = game:GetService(\"Players\")\nPlayers.PlayerRemoving:Connect(function(player)\n    print(player.Name .. \" left\")\nend)\n```\nDo not use player.Removed:Connect; use Players.PlayerRemoving instead. Test one player leaving.",
    );
    assert.ok(explainedRemoved, "an explanation that warns against .Removed is still learned");
    assert.equal(readStoredLessons(root).length, 1);
  } finally {
    try { require("../dist-electron/forgeChatTraining.js").setForgeChatTeacherRunner(null); } catch { /* not loaded */ }
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("the chat teacher starts on Local AI and users can switch to Best keyless AI and back", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-chat-teacher-mode-"));
  const oldLocalAppData = process.env.LOCALAPPDATA;
  try {
    const trainer = await loadTrainer(root);
    assert.equal(trainer.getForgeChatTeacherMode(), "local", "a fresh install keeps teacher refinement on this PC");
    assert.equal(trainer.forgeChatTrainingStatus().teacherMode, "local");
    assert.equal(trainer.forgeChatTrainingStatus().teacherModel, "Local Qwen2.5 Coder 1.5B");
    const settingsFile = path.join(root, "StudioForge", "forge", "chat-training", "teacher.json");
    assert.equal(fs.existsSync(settingsFile), false, "the default Local AI choice writes no settings file yet");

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
    let status = trainer.setForgeChatTeacherMode("best");
    assert.equal(status.teacherMode, "best");
    assert.equal(status.teacherModel, "Nemotron 3.5 Super VL");
    assert.equal(JSON.parse(fs.readFileSync(settingsFile, "utf8")).mode, "best");

    trainer.rememberForgeChatTurn(
      "How do I make a coin?",
      "Make a Part with a Touched event and give the player ten leaderstats coins. Debounce the touch on the server so one part pays once.",
    );
    trainer.flushForgeChatLearning();
    assert.equal(await trainer.runForgeChatTeacher(), 1);
    assert.equal(seenContext.mode, "best");
    assert.equal(seenContext.modelName, "Nemotron 3.5 Super VL");
    const lesson = readStoredLessons(root)[0];
    assert.equal(lesson.trainedBy, "Nemotron 3.5 Super VL");

    // A fresh module load keeps the user's choice.
    const reloaded = await loadTrainer(root);
    assert.equal(reloaded.getForgeChatTeacherMode(), "best");
    assert.equal(reloaded.forgeChatTrainingStatus().teacherModel, "Nemotron 3.5 Super VL");
    status = reloaded.setForgeChatTeacherMode("local");
    assert.equal(status.teacherMode, "local");
    assert.equal(status.teacherModel, "Local Qwen2.5 Coder 1.5B");
    assert.equal(status.teacherLocalReady, false);
    assert.match(status.teacherStatus, /Local AI engine files are missing/i);
    assert.equal(JSON.parse(fs.readFileSync(settingsFile, "utf8")).mode, "local");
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
    assert.equal(status.teacherModel, "Nemotron 3.5 Super VL");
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
    trainer.setForgeChatTeacherMode("best");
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
    assert.match(off.teacherStatus, /Chat teacher is paused while the Forge V1\.0 target is off/i);
    const refused = trainer.retryForgeChatTeacherNow();
    assert.match(refused.message, /Forge V1\.0 target is off/i, "Retry now does not claim a start while the Forge V1.0 target is off");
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
