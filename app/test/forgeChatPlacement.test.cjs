const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const { FREE_DEFAULT } = require("../dist-electron/freeDefault.js");

test("Forge AI chat trains from finished chats only and has no Settings card", () => {
  const root = path.join(__dirname, "..");
  const settings = fs.readFileSync(path.join(root, "src", "SettingsPanel.tsx"), "utf8");
  const training = fs.readFileSync(path.join(root, "electron", "forgeChatTraining.ts"), "utf8");
  const corpus = fs.readFileSync(path.join(root, "electron", "forgeChatCorpus.ts"), "utf8");
  const main = fs.readFileSync(path.join(root, "electron", "main.ts"), "utf8");

  assert.doesNotMatch(settings, /ForgeChatCard|Forge AI chat/);
  assert.doesNotMatch(training, /startForgeChatAutoImport|importForgeChatFiles|autoImportForgeChatTraining|downloadsDir\(\)/);
  assert.doesNotMatch(corpus, /readForgeChatFile|cleanForgeChatSource/);
  assert.doesNotMatch(main, /startForgeChatAutoImport/);
});

test("Forge V1.0 is shown as the real local model with multi_edit and internet tools, not a student", () => {
  const root = path.join(__dirname, "..");
  const monitor = fs.readFileSync(path.join(root, "src", "TrainingMonitor.tsx"), "utf8");
  const preload = fs.readFileSync(path.join(root, "electron", "preload.ts"), "utf8");
  const training = fs.readFileSync(path.join(root, "electron", "forgeChatTraining.ts"), "utf8");
  const trainer = fs.readFileSync(path.join(root, "electron", "forgeStudentTrainer.ts"), "utf8");
  const engine = fs.readFileSync(path.join(root, "electron", "localForgeEngine.ts"), "utf8");
  const harness = fs.readFileSync(path.join(root, "src", "harness.tsx"), "utf8");
  const main = fs.readFileSync(path.join(root, "electron", "main.ts"), "utf8");
  const settings = fs.readFileSync(path.join(root, "src", "SettingsPanel.tsx"), "utf8");
  assert.match(monitor, /Forge V1\.0/);
  assert.match(monitor, /multi_edit/);
  assert.match(monitor, /web_search/);
  assert.match(monitor, /Train model/);
  assert.match(monitor, /Stop training/);
  assert.match(monitor, /Open model folder/);
  assert.match(monitor, /Verify model/);
  assert.match(monitor, /Actual AI check passed/);
  assert.match(monitor, /training progress/);
  assert.doesNotMatch(monitor, /student model|student folder|student draft/i);
  assert.doesNotMatch(settings, /student model/i);
  assert.match(preload, /ownModelStatus:/);
  assert.match(preload, /trainOwnModel:/);
  assert.match(preload, /cancelOwnModelTraining:/);
  assert.match(preload, /verifyOwnModel:/);
  assert.match(harness, /verifyOwnModel:/);
  assert.match(training, /forge:ownModelStatus/);
  assert.match(training, /forge:verifyOwnModel/);
  assert.match(training, /forge:cancelOwnModelTraining/);
  assert.match(trainer, /export function verifyForgeOwnModel/);
  assert.match(trainer, /--verify/);
  assert.match(trainer, /pytorch-transformer/);
  assert.match(engine, /match\.verified !== true/);
  assert.match(engine, /engine !== "pytorch-transformer"/);
  assert.match(monitor, /checkpointStamp/);
  assert.match(main, /WEB_SEARCH_TOOL_DEF/);
  assert.match(main, /name === "web_search"/);
});

test("the Trainer card shows the compact chat storage size and the harness mock includes it", () => {
  const root = path.join(__dirname, "..");
  const monitor = fs.readFileSync(path.join(root, "src", "TrainingMonitor.tsx"), "utf8");
  const harness = fs.readFileSync(path.join(root, "src", "harness.tsx"), "utf8");
  assert.match(monitor, /Compact local chat storage/);
  assert.match(monitor, /chat\?\.storageBytes/);
  assert.match(harness, /storageBytes:/);
});

test("the Trainer card has no uncopylocked games control and preload does not expose one", () => {
  const root = path.join(__dirname, "..");
  const monitor = fs.readFileSync(path.join(root, "src", "TrainingMonitor.tsx"), "utf8");
  const preload = fs.readFileSync(path.join(root, "electron", "preload.ts"), "utf8");
  const harness = fs.readFileSync(path.join(root, "src", "harness.tsx"), "utf8");
  assert.doesNotMatch(monitor, /Add uncopylocked games|uncopylocked|pickChat|gameReferences/);
  assert.doesNotMatch(preload, /forge:pickChat|pickChat:/);
  assert.doesNotMatch(harness, /pickChat:/);
});

test("the fresh-install model is Forge V1.0 on the local engine on this PC", () => {
  assert.equal(FREE_DEFAULT.providerId, "forge");
  assert.equal(FREE_DEFAULT.model, "forge-ai-v1.0");
  assert.equal(FREE_DEFAULT.modelName, "Forge V1.0");
  assert.equal(FREE_DEFAULT.baseUrl, "http://127.0.0.1:11435/v1");
  assert.equal(FREE_DEFAULT.modelContext, 16_384);
  assert.equal(FREE_DEFAULT.modelVision, false);
  assert.equal(FREE_DEFAULT.thinking, "max");
});

test("finished chats train speech and thinking even while Forge 3D training is on", () => {
  const root = path.join(__dirname, "..");
  const contribute = fs.readFileSync(path.join(root, "electron", "contribute.ts"), "utf8");
  const teacher = fs.readFileSync(path.join(root, "electron", "forgeChatTeacher.ts"), "utf8");
  const training = fs.readFileSync(path.join(root, "electron", "forgeChatTraining.ts"), "utf8");
  const trainer = fs.readFileSync(path.join(root, "electron", "forgeStudentTrainer.ts"), "utf8");
  const python = fs.readFileSync(path.join(root, "trainer", "forge_student.py"), "utf8");
  const monitor = fs.readFileSync(path.join(root, "src", "TrainingMonitor.tsx"), "utf8");
  assert.match(contribute, /nudgeForgeChatContribution[\s\S]*?chatTrainPending = true;/, "a new chat lesson marks own-model training pending");
  assert.match(contribute, /if \(targets\.chat && chatTrainPending && !focus\)/, "a pending chat pass runs before the next 3D pass");
  assert.match(contribute, /if \(!chatPass\.ok && targets\.chat\) chatTrainPending = true;/, "a failed chat pass stays pending for the next automatic pass");
  assert.match(contribute, /if \(!chatPass\.ok && settings\.enabled\) schedule\(30_000\);/, "chat-only failure keeps its retry timer");
  assert.match(contribute, /if \(chatPass\.stopped \|\| epoch !== runEpoch\) return;/, "a stopped chat-only pass does not schedule a retry");
  assert.doesNotMatch(contribute, /if \(seq !== stopSeq\) return/, "a normal chat pass is not mistaken for a stopped pass");
  assert.ok((contribute.match(/if \(seq === stopSeq\) return/g) ?? []).length >= 3, "only a matching stop sequence stops the chat pass and progress updates");
  assert.match(contribute, /forgeChatHasLessons\(\)/, "saved chat lessons catch up at launch without training the bank alone");
  assert.match(teacher, /The JSON object has seven keys/);
  assert.match(teacher, /export function planForgeChatLesson/);
  assert.match(teacher, /export function cleanForgeChatPlan/);
  assert.match(training, /think: planForgeChatLesson\(question, kind, answer\)/);
  assert.match(training, /think: cleanForgeChatPlan\(result\.think, result\.kind, parts\.user, answer\)/);
  assert.match(training, /export function forgeChatHasLessons/);
  assert.match(training, /export function readForgeChatLessonsForTraining/);
  assert.match(trainer, /export function buildForgeOwnModelLessonFile/);
  assert.match(trainer, /OWN_MODEL_CHAT_WEIGHT = 8/);
  assert.match(trainer, /OWN_MODEL_VOCAB_LIMIT = 2048/);
  assert.match(trainer, /"--vocab-limit", String\(OWN_MODEL_VOCAB_LIMIT\)/);
  assert.match(trainer, /\[checkScript, "--checkpoint", next, "--lessons", lessons\.file\]/, "the gate checks the chat lessons the pass trained on");
  assert.match(trainer, /const stage = kind === "coding" \? "roblox-chat" : kind;/);
  assert.match(trainer, /planForgeChatLesson\(lesson\.question, kind, lesson\.answer\)/);
  assert.match(trainer, /readForgeChatLessonsForTraining\(\)/);
  assert.doesNotMatch(trainer, /corpus\.jsonl\.gz/, "the trainer no longer owns a second corpus reader");
  assert.match(python, /CHAT_PROSE_STAGES = frozenset\(\{"roblox-chat", "speech", "planning", "building"\}\)/);
  assert.match(python, /def keeps_full_answer/);
  assert.match(python, /priorities: list\[float\] \| None = None/);
  assert.match(python, /priority_texts\.extend\(row_texts\)/, "new chat words join the word vocabulary before byte fallback");
  assert.match(python, /old_tok\[byte_ids\]\.mean\(dim=0\)/, "new word rows start near their byte-token mean instead of random noise");
  const gate = fs.readFileSync(path.join(root, "trainer", "check_student.py"), "utf8");
  assert.match(gate, /def plan_issue/);
  assert.match(gate, /training lessons have no speech lesson with a plan/);
  assert.match(gate, /speech lesson "\{user\[:40\]\}" contains code/);
  assert.match(gate, /resources", "forge-lessons\.json"/, "the gate falls back to the bundled speech lessons");
  assert.match(monitor, /Chat speech/);
  assert.match(monitor, /Thinking plans/);
});
