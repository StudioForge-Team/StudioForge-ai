// Forge V1.0 trained in everything: the teacher course and the bundled lesson bank cover
// Forge's own tools in chat, Roblox Studio building without code, game design, the wider
// coding world and everyday school knowledge. The lesson file the app trainer builds for
// the own model must carry every new lesson whole, and the reasoner must reach them.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..");
const TRAINER = path.join(ROOT, "trainer");
const BANK = path.join(ROOT, "resources", "forge-lessons.json");
const NEW_STAGES = {
  "app-tools": 18,
  "roblox-building": 17,
  "game-design": 16,
  "code-world": 20,
  "everyday-knowledge": 21,
};
const NEW_COUNT = Object.values(NEW_STAGES).reduce((sum, count) => sum + count, 0);

function pythonPath() {
  const candidate = path.join(TRAINER, "runtime", "python.exe");
  if (process.platform === "win32" && fs.existsSync(candidate)) return candidate;
  for (const name of ["python3", "python"]) {
    const probe = spawnSync(name, ["-c", "print(1)"], { encoding: "utf8" });
    if (probe.status === 0) return name;
  }
  return "";
}

function runPython(script, input) {
  const result = spawnSync(pythonPath(), ["-c", script], {
    cwd: TRAINER,
    input: JSON.stringify(input),
    encoding: "utf8",
    env: { ...process.env, PYTHONIOENCODING: "utf-8" },
    maxBuffer: 16 * 1024 * 1024,
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return JSON.parse(result.stdout.trim().split(/\r?\n/).pop());
}

const COURSE_SCRIPT = `
import json, sys
sys.path.insert(0, '.')
import forge_teacher as ft
payload = json.load(sys.stdin)
stages = {s['name']: s for s in ft.STAGES}
bank = json.load(open(payload['bank'], encoding='utf-8'))['lessons']
out = {'planned': ft.PLANNED, 'logic': stages['logic-reasoning']['lessons'], 'kinds': {}, 'ok': {}, 'code_rejected': {}, 'topic': {}, 'lesson': {}}
for name in payload['names']:
    stage = stages[name]
    out['kinds'][name] = ft.stage_kind(stage)
    row = next(l for l in bank if l['stage'] == name)
    out['ok'][name] = list(ft.valid_lesson(row['user'], row['answer'], stage))
    out['code_rejected'][name] = list(ft.valid_lesson(row['user'], row['answer'] + chr(10) + chr(96) * 3 + 'lua' + chr(10) + 'print(1)' + chr(10) + chr(96) * 3, stage))
    out['topic'][name] = ft.topic_prompt(stage, [])
    out['lesson'][name] = ft.lesson_prompt(row['user'], stage)
print(json.dumps(out))
`;

test("the teacher course adds five plain-language stages that cover everything outside Luau scripts", (t) => {
  if (!pythonPath()) return t.skip("no Python interpreter available");
  const names = Object.keys(NEW_STAGES);
  const out = runPython(COURSE_SCRIPT, { names, bank: BANK });
  assert.ok(out.planned >= 274, `the first course pass grew to cover everything (${out.planned})`);
  assert.equal(out.logic, 12, "logic-reasoning widened to percentages, averages and time");
  for (const name of names) {
    assert.equal(out.kinds[name], "prose", `${name} is a plain-language stage`);
    assert.deepEqual(out.ok[name], [true, ""], `${name} accepts its bank lesson`);
    assert.equal(out.code_rejected[name][0], false, `${name} rejects code`);
    assert.equal(out.code_rejected[name][1], "plain lesson must not contain a code block");
    assert.match(out.topic[name], /not a coding stage/, `${name} asks for non-code questions`);
    assert.match(out.lesson[name], /plain language/, `${name} asks for a plain-language answer`);
    assert.doesNotMatch(out.lesson[name], /```lua/, `${name} never asks for a code block`);
  }
});

const BANK_SCRIPT = `
import json, sys
sys.path.insert(0, '.')
import forge_teacher as ft
payload = json.load(sys.stdin)
stages = {s['name']: s for s in ft.STAGES}
rows = [l for l in payload['lessons'] if l['stage'] in payload['names']]
bad = []
for row in rows:
    ok, why = ft.valid_lesson(row['user'], row['answer'], stages[row['stage']])
    if not ok:
        bad.append([row['stage'], row['user'], why])
    if chr(96) in row['answer'] or row.get('reviewOk') is not True:
        bad.append([row['stage'], row['user'], 'format'])
    if len(str(row.get('think') or '')) < 20:
        bad.append([row['stage'], row['user'], 'think'])
questions = [row['user'].strip().lower() for row in rows]
print(json.dumps({'count': len(rows), 'bad': bad, 'dups': sorted({q for q in questions if questions.count(q) > 1})}))
`;

test("the bundled lesson bank carries the everything pack and every new lesson passes its stage check", (t) => {
  if (!pythonPath()) return t.skip("no Python interpreter available");
  const bank = JSON.parse(fs.readFileSync(BANK, "utf8"));
  assert.match(bank.builtFrom, /everything pack/);
  assert.ok(bank.lessons.length >= 974, `the bank grew to cover everything (${bank.lessons.length})`);
  for (const [stage, count] of Object.entries(NEW_STAGES)) {
    const rows = bank.lessons.filter((lesson) => lesson.stage === stage);
    assert.ok(rows.length >= count, `${stage} has at least its full pack (${rows.length})`);
  }
  const out = runPython(BANK_SCRIPT, { names: Object.keys(NEW_STAGES), lessons: bank.lessons });
  assert.ok(out.count >= NEW_COUNT, `the everything stages carry at least the pack (${out.count})`);
  assert.deepEqual(out.bad, []);
  assert.deepEqual(out.dups, []);
});

test("the own-model lesson file the app trainer builds carries every new lesson whole", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sf-everything-"));
  const oldLocalAppData = process.env.LOCALAPPDATA;
  const oldResources = process.env.SF_RESOURCES_PATH;
  process.env.LOCALAPPDATA = root;
  delete process.env.SF_RESOURCES_PATH;
  const mock = {
    app: { getPath: () => root, getAppPath: () => ROOT },
    BrowserWindow: { getAllWindows: () => [] },
    ipcMain: { handle: () => undefined },
  };
  const load = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === "electron") return mock;
    return load.call(this, request, parent, isMain);
  };
  try {
    const file = require.resolve("../dist-electron/forgeStudentTrainer.js");
    delete require.cache[file];
    const trainer = require(file);
    const built = trainer.buildForgeOwnModelLessonFile(path.join(root, "StudioForge AI", "student"));
    assert.ok(built.bankLessons >= 972, `every unique bank lesson joins the training file (${built.bankLessons})`);
    const rows = fs.readFileSync(built.file, "utf8").trim().split(/\r?\n/).map((line) => JSON.parse(line));
    const bank = JSON.parse(fs.readFileSync(BANK, "utf8")).lessons;
    for (const [stage, count] of Object.entries(NEW_STAGES)) {
      const trained = rows.filter((row) => row.stage === stage);
      assert.ok(trained.length >= count, `${stage} lessons reach the own-model trainer`);
      const source = bank.find((lesson) => lesson.stage === stage && lesson.user === trained[0].messages[0].content);
      assert.ok(source, `${stage} lesson matches the bank question`);
      assert.equal(trained[0].messages[1].content, source.answer, `${stage} keeps its whole plain answer`);
      assert.equal(trained[0].think, source.think, `${stage} keeps its plan`);
      assert.equal(trained[0].weight, undefined, `${stage} bank lesson keeps the normal sampling weight`);
    }
  } finally {
    Module._load = load;
    try { delete require.cache[require.resolve("../dist-electron/forgeStudentTrainer.js")]; } catch { /* not loaded */ }
    if (oldLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocalAppData;
    if (oldResources === undefined) delete process.env.SF_RESOURCES_PATH;
    else process.env.SF_RESOURCES_PATH = oldResources;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

const REACH_SCRIPT = `
import json, sys
sys.path.insert(0, '.')
import forge_reasoner as fr
payload = json.load(sys.stdin)
kb = fr.knowledge_base()
out = {}
for stage, question in payload['asks']:
    hit = fr._best_plain_hit(kb, question, [])
    lesson = hit['lesson'] if hit else None
    out[question] = {'stage': lesson.stage if lesson else None, 'user': lesson.user if lesson else None}
print(json.dumps(out))
`;

test("new everything asks reach their new lessons in the reasoner knowledge base", (t) => {
  if (!pythonPath()) return t.skip("no Python interpreter available");
  const asks = [
    ["app-tools", "how do I make a complete game with forge v1.0"],
    ["app-tools", "can forge v1.0 search the web for roblox help"],
    ["app-tools", "how do I edit a 3d model I already saved"],
    ["roblox-building", "how do I anchor a part in roblox studio"],
    ["roblox-building", "how do I change the time of day in roblox studio"],
    ["roblox-building", "what is the difference between a model and a folder in roblox studio"],
    ["game-design", "what is a core loop in a game"],
    ["game-design", "how do I balance upgrades in a tycoon or simulator"],
    ["game-design", "what should I measure when testing my game"],
    ["code-world", "what is python used for"],
    ["code-world", "what is json"],
    ["code-world", "what is the difference between front-end and back-end"],
    ["code-world", "how do I read an error message in code"],
    ["everyday-knowledge", "how do I add fractions with different denominators"],
    ["everyday-knowledge", "what is a noun"],
    ["everyday-knowledge", "who built the pyramids"],
    ["everyday-knowledge", "what is the solar system"],
  ];
  const out = runPython(REACH_SCRIPT, { asks });
  for (const [stage, question] of asks) {
    assert.equal(out[question].stage, stage, `${question} answers from a ${stage} lesson (${out[question].user})`);
  }
});

const REPLY_SCRIPT = `
import json, sys
sys.path.insert(0, '.')
import forge_reasoner as fr
payload = json.load(sys.stdin)
failures = []
used_questions = []
for stage, question, answer in payload['rows']:
    state = fr.parse_state_from_prompt(question)
    prepared = fr.prepare(state)
    thinking, reply = fr.compose_answer(state, prepared)
    low = reply.lower()
    if chr(96) * 3 in reply:
        failures.append([question, 'code block for a plain lesson'])
    elif 'do not have a reliable script' in low or 'i am not sure about' in low or 'own model did not write' in low:
        failures.append([question, 'gap line: ' + reply[:70]])
    elif 'rbxassetid://0000000000' in reply:
        failures.append([question, 'placeholder asset id'])
    elif len(reply.strip()) < 40 or not thinking.strip():
        failures.append([question, 'empty reply or plan'])
    elif answer.split('.')[0].strip().lower()[:28] in low:
        used_questions.append(question)
print(json.dumps({'failures': failures, 'used': used_questions, 'total': len(payload['rows'])}))
`;

test("every everything ask gets a real plain reply from the reasoner, never a gap line or a Lua script", (t) => {
  if (!pythonPath()) return t.skip("no Python interpreter available");
  const bank = JSON.parse(fs.readFileSync(BANK, "utf8"));
  const rows = bank.lessons
    .filter((lesson) => Object.hasOwn(NEW_STAGES, lesson.stage))
    .map((lesson) => [lesson.stage, lesson.user, lesson.answer]);
  const out = runPython(REPLY_SCRIPT, { rows });
  assert.equal(out.total, rows.length);
  assert.deepEqual(out.failures, [], "every new lesson ask gets a plain local reply");
  const share = out.used.length / out.total;
  assert.ok(share >= 0.7, `most new asks use their new bank lesson word for word (${out.used.length} of ${out.total})`);
  for (const question of [
    "How do I anchor a part in Roblox Studio?",
    "How do I add sound to a part in Roblox Studio without code?",
    "How do I change the time of day in Roblox Studio?",
    "How do I price items in a game's shop?",
    "How do I read an error message in code?",
    "How do I find the average of a list of numbers?",
    "What does compiled mean?",
  ]) {
    assert.ok(out.used.includes(question), `the stored prose lesson answers: ${question}`);
  }
});
