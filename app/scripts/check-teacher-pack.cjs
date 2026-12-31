#!/usr/bin/env node
/** Fail a package when the AI teacher or zero-base student did not reach the installer. */
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const resources = path.join(root, "release", "win-unpacked", "resources");
const teacher = path.join(resources, "trainer", "forge_teacher.py");
const student = path.join(resources, "trainer", "forge_student.py");
const studentServer = path.join(resources, "trainer", "forge_student_server.py");
const studentCheckpoint = path.join(resources, "trainer", "forge-student.pt");
const reasoner = path.join(resources, "trainer", "forge_reasoner.py");
const reasonerPatterns = path.join(resources, "trainer", "forge_patterns.py");
const reasonerTools = path.join(resources, "trainer", "forge_tools.py");
const reasonerLessons = path.join(resources, "trainer", "forge-lessons.json");
const reasonerDocs = path.join(resources, "trainer", "forge-search-index.json");
const reasonerRobloxApi = path.join(resources, "trainer", "forge-roblox-api.json.gz");
const reasonerRobloxDatatypes = path.join(resources, "trainer", "forge-roblox-datatypes.json.gz");
const reasonerWordbook = path.join(resources, "trainer", "forge-wordbook.json.gz");
const reasonerWordbookLicense = path.join(resources, "trainer", "forge-wordbook.LICENSE.txt");
const reasonerWorldKnowledge = path.join(resources, "trainer", "forge-world-knowledge.json.gz");
const reasonerWorldFacts = path.join(resources, "trainer", "forge-world-facts.json.gz");
const reasonerWorldLicense = path.join(resources, "trainer", "forge-world-knowledge.LICENSE.txt");
const bulkTeacher = path.join(resources, "trainer", "bulk_teacher.py");
const trainStudent = path.join(resources, "trainer", "train_student.py");
const checkStudent = path.join(resources, "trainer", "check_student.py");
const gpuRuntime = path.join(resources, "trainer", "gpu_runtime.py");
const dynamoStub = path.join(resources, "trainer", "runtime", "Lib", "site-packages", "torch", "_dynamo", "__init__.py");
const lessonsFile = path.join(resources, "trainer", "lessons.jsonl");
const asar = path.join(resources, "app.asar");
const installer = path.join(root, "release", "StudioForge.Installer.exe");

function text(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

function size(file) {
  try {
    return fs.statSync(file).size;
  } catch {
    return 0;
  }
}

function lessonFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === "runtime" || entry.name === "__pycache__") return [];
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return lessonFiles(full);
    return /lesson.*\.jsonl$/i.test(entry.name) ? [full] : [];
  });
}

const teacherText = text(teacher);
const studentText = text(student);
const studentServerText = text(studentServer);
const reasonerText = text(reasoner);
const patternsText = text(reasonerPatterns);
const toolsText = text(reasonerTools);
const bulkText = text(bulkTeacher);
const trainText = text(trainStudent);
const checkText = text(checkStudent);
const gpuRuntimeText = text(gpuRuntime);
const asarText = fs.existsSync(asar) ? fs.readFileSync(asar).toString("latin1") : "";
let asarTool = null;
try {
  asarTool = require("@electron/asar");
} catch {
  // The keyless file check fails below when the asar listing is unavailable.
}
let asarFiles = [];
if (asarTool && fs.existsSync(asar)) {
  try {
    asarFiles = asarTool.listPackage(asar).map((entry) => entry.replace(/\\/g, "/"));
  } catch {
    asarFiles = [];
  }
}
const asarHasFile = (pattern) => asarFiles.some((entry) => pattern.test(entry));
const lessonRows = text(lessonsFile).split(/\r?\n/).filter((line) => line.trim());
const packagedLessonFiles = lessonFiles(path.join(resources, "trainer"));
const stageNames = [
  "values", "decisions", "loops", "functions", "tables", "text-and-math",
  "errors-and-nil", "multiple-returns", "scopes", "closures", "iterators",
  "metatables", "string-patterns", "lua-programs",
  "roblox-basics", "roblox-events", "roblox-saving", "roblox-gui",
  "roblox-remotes", "roblox-logic", "roblox-performance", "roblox-economy",
  "logic-reasoning", "plain-answers", "roblox-rules", "speech", "word-meaning",
  "full-game-obby", "full-game-tycoon", "full-game-simulator", "full-game-arena",
];
let lessonBank = null;
try {
  lessonBank = JSON.parse(text(reasonerLessons));
} catch {
  lessonBank = null;
}
const bankStages = new Set(Array.isArray(lessonBank?.lessons)
  ? lessonBank.lessons.map((lesson) => String(lesson?.stage || ""))
  : []);
const checks = {
  installer: size(installer) > 300_000_000,
  teacherBest: teacherText.includes("nvidia/nemotron-3.5-super-vl:free"),
  teacherLocal: teacherText.includes("qwen2.5-coder-1.5b-instruct"),
  studentRandom: studentText.includes('"initialization": "random"') && studentText.includes('"base_model": None'),
  studentReset: studentText.includes("--reset"),
  studentCurriculum: studentText.includes("--curriculum") && studentText.includes("--holdout-every"),
  studentGpuTraining:
    studentText.includes("def resolve_device") &&
    studentText.includes("def backward_batch") &&
    studentText.includes("torch_directml") &&
    studentText.includes("--device") &&
    trainText.includes("find_gpu_runtime") &&
    trainText.includes("--device") &&
    gpuRuntimeText.includes("torch_directml") &&
    gpuRuntimeText.includes("def find_gpu_runtime") &&
    asarText.includes("detectGpuRuntime") &&
    asarText.includes("--device"),
  prunedRuntimeDynamoStub:
    text(dynamoStub).includes("def disable(") &&
    text(dynamoStub).includes("def graph_break(") &&
    text(dynamoStub).includes("def is_compiling("),
  ownModelChat:
    studentServerText.includes('MODEL_ALIAS = "forge-own-v1"') &&
    studentServerText.includes("STUDIOFORGE_ENGINE_KEY") &&
    studentServerText.includes("hmac.compare_digest") &&
    studentServerText.includes("from forge_student import") &&
    studentServerText.includes("forge_student_server.py") &&
    size(studentCheckpoint) > 500_000,
  chatGpuInference:
    studentServerText.includes("def _use_device") &&
    studentServerText.includes("def _drop_to_cpu") &&
    studentServerText.includes('"--device"') &&
    gpuRuntimeText.includes("def benchmark_chat_gpu") &&
    gpuRuntimeText.includes("gpu-chat-benchmark.json") &&
    asarText.includes("--benchmark-chat") &&
    asarText.includes("gpu-chat-benchmark.json") &&
    asarText.includes("studentThreads"),
  ownModelReasoner:
    reasonerText.includes("def parse_state") &&
    reasonerText.includes("def parse_local_lessons") &&
    reasonerText.includes("def solve_logic_problem") &&
    reasonerText.includes("def compose_answer") &&
    reasonerText.includes("forge-lessons.json") &&
    reasonerText.includes("forge-search-index.json") &&
    reasonerText.includes("import forge_patterns") &&
    patternsText.includes("RECIPES") &&
    patternsText.includes("match_recipe") &&
    size(reasonerPatterns) > 20_000 &&
    studentServerText.includes("import forge_reasoner") &&
    studentServerText.includes("reasoner.parse_state") &&
    studentServerText.includes("reasoner.compose_answer") &&
    studentServerText.includes("generate_thought") &&
    size(reasonerLessons) > 100_000 &&
    size(reasonerDocs) > 500_000 &&
    reasonerText.includes("forge-roblox-api.json.gz") &&
    size(reasonerRobloxApi) > 20_000 &&
    reasonerText.includes("forge-roblox-datatypes.json.gz") &&
    size(reasonerRobloxDatatypes) > 10_000,
  ownModelWorldKnowledge:
    reasonerText.includes("forge-world-knowledge.json.gz") &&
    reasonerText.includes("forge-world-facts.json.gz") &&
    reasonerText.includes("def search_world_docs") &&
    reasonerText.includes("def _world_fact_answer") &&
    reasonerText.includes("def _math_lab_answer") &&
    size(reasonerWorldKnowledge) > 1_000_000 &&
    size(reasonerWorldFacts) > 15_000 &&
    size(reasonerWorldLicense) > 1_000,
  ownModelWordbook:
    reasonerText.includes("forge-wordbook.json") &&
    reasonerText.includes("def word_answer_for") &&
    teacherText.includes('"name": "word-meaning"') &&
    teacherText.includes("valid_word_lesson") &&
    size(reasonerWordbook) > 1_500_000 &&
    size(reasonerWordbookLicense) > 1_000 &&
    // The reasoner writes the handshake and the main process parses it; match both sides rather
    // than one exact regex shape, which changed when the query length limit was added.
    reasonerText.includes('Looking up "{word}" in StudioForge Search.') &&
    asarText.includes("forgeSearchHandshakeQuery") &&
    asarText.includes("in StudioForge Search"),
  ownModelChatMemory:
    reasonerText.includes("## Forge V1.0 chat memory") &&
    reasonerText.includes("def parse_chat_memory") &&
    reasonerText.includes("def _chat_memory_reply") &&
    !reasonerText.includes("I do not know the word") &&
    asarText.includes("Forge V1.0 chat memory") &&
    asarText.includes("handleForgeChatMemoryCommand") &&
    asarText.includes("rememberForgeChatFacts") &&
    asarText.includes("rememberForgeChatWordAnswer") &&
    asarText.includes("rememberForgeChatTurn)(memoryQuestion, memoryCommand.reply)"),
  ownModelVerifiedAi:
    studentText.includes("def verify_model") &&
    studentText.includes("def weights_fingerprint") &&
    studentText.includes('AI_ENGINE = "pytorch-transformer"') &&
    studentText.includes("FORGE_V1_MIN_PARAMS = 20_000_000") &&
    studentText.includes("--verify") &&
    studentServerText.includes("verify_model(_model, _config)") &&
    studentServerText.includes("_model_info") &&
    studentServerText.includes('"verified": True') &&
    checkText.includes("verify_model(model, cfg)") &&
    asarText.includes("forge:verifyOwnModel") &&
    asarText.includes("verifyForgeOwnModel") &&
    asarText.includes("pytorch-transformer") &&
    asarText.includes("verified !== true") &&
    asarText.includes("checkpointStamp") &&
    asarText.includes("Verify model") &&
    asarText.includes("Actual AI check passed"),
  ownModelTools:
    studentServerText.includes("import forge_tools") &&
    studentServerText.includes("forge_tools.plan_tool_call") &&
    studentServerText.includes("forge_tools.summarize_tool_results") &&
    studentServerText.includes('"finish_reason": "tool_calls"') &&
    toolsText.includes("def plan_tool_call") &&
    toolsText.includes("def summarize_tool_results") &&
    toolsText.includes("def studio_build_plan") &&
    toolsText.includes("_RECIPE_BUILD") &&
    toolsText.includes("generate_3d_model") &&
    toolsText.includes("insert_3d_model") &&
    toolsText.includes("_plan_multi_edit") &&
    toolsText.includes("_plan_web_search") &&
    asarText.includes("WEB_SEARCH_TOOL_DEF") &&
    asarText.includes("cancelOwnModelTraining") &&
    asarText.includes("forge:ownModelStatus") &&
    asarText.includes("Train model") &&
    asarText.includes("Open model folder") &&
    size(reasonerTools) > 20_000 &&
    asarText.includes("local 3D models, images and sounds"),
  ownModelPlans:
    studentText.includes("plan_stage") &&
    studentText.includes("generate_thought") &&
    studentServerText.includes("generate_thought") &&
    studentServerText.includes("reasoning_content") &&
    checkText.includes("no thinking step before the answer") &&
    bulkText.includes("PLAN_SYSTEM") &&
    bulkText.includes("def make_plan") &&
    bulkText.includes('"think": think') &&
    checkText.includes("cfg.plan_stage") &&
    trainText.includes('"--prompt-dropout", "0.15"'),
  onlyOwnModelTrained:
    studentText.includes('"target_model": "forge-own-v1"') &&
    studentText.includes("--save-every") &&
    studentText.includes("save_checkpoint") &&
    trainText.includes('TARGET_MODEL = "forge-own-v1"') &&
    trainText.includes('"trains_only": TARGET_MODEL') &&
    trainText.includes('"--save-every", "500"') &&
    checkText.includes("WORDING_PROBES") &&
    size(studentCheckpoint) > 5_000_000 &&
    asarText.includes("Training updates only Forge V1.0. Qwen is a frozen teacher and is not trained."),
  aiCourseStages: stageNames.every((name) => teacherText.includes(`"name": "${name}"`)),
  aiFullGames:
    teacherText.includes("ROBLOX_SYSTEM") &&
    teacherText.includes('"full_game": True') &&
    teacherText.includes("full game needs two code blocks") &&
    teacherText.includes("def stage_need") &&
    trainText.includes("from forge_teacher import PLANNED as COURSE_LESSONS") &&
    studentText.includes("from forge_teacher import STAGES") &&
    studentText.includes("is_roblox_stage"),
  aiGateChecksRoblox:
    checkText.includes('"case": "roblox"') &&
    checkText.includes("roblox-basics") &&
    checkText.includes("window_cap") &&
    bulkText.includes("stage_need(stage, counts)"),
  aiPerformanceEconomy:
    teacherText.includes('"name": "roblox-performance"') &&
    teacherText.includes('"name": "roblox-economy"') &&
    teacherText.includes("performance lesson needs a yield or event-driven work") &&
    teacherText.includes("economy lesson needs a server-side price or cost check") &&
    teacherText.includes("so the physics engine can sleep") &&
    trainText.includes("performance and sleep") &&
    bankStages.has("roblox-performance") &&
    bankStages.has("roblox-economy") &&
    Array.isArray(lessonBank?.lessons) && lessonBank.lessons.length > 452,
  robloxRules:
    teacherText.includes('"name": "roblox-rules"') &&
    teacherText.includes("Never write the phrases 'as an AI'") &&
    bankStages.has("roblox-rules") &&
    reasonerText.includes('lesson.stage == "roblox-rules"') &&
    asarText.includes("Never lecture, shame or repeat the warning"),
  everydayLessons:
    teacherText.includes('"name": "logic-reasoning"') &&
    teacherText.includes('"name": "plain-answers"') &&
    teacherText.includes("valid_plain_lesson") &&
    teacherText.includes("plain lesson must not contain a code block") &&
    teacherText.includes("PLAIN_SYSTEM") &&
    checkText.includes("LOGIC =") &&
    checkText.includes("PROSE =") &&
    checkText.includes("everyday_probes") &&
    checkText.includes('"case": label') &&
    bulkText.includes("PLAN_SYSTEM_PLAIN") &&
    bulkText.includes("stage_kind(stage)") &&
    size(studentCheckpoint) > 5_000_000,
  webSearch:
    asarText.includes("StudioForge Search") &&
    asarText.includes("deepSearchQueries") &&
    asarText.includes("StudioForge Search Index") &&
    asarText.includes("forge-search-index.json") &&
    asarText.includes("searchWeb") &&
    asarText.includes("wantsWebSearch") &&
    asarText.includes("formatWebAnswer") &&
    studentServerText.includes("search the web") &&
    checkText.includes("--everyday-probes"),
  aiMakesLessons:
    trainText.includes("bulk_teacher.py") &&
    trainText.includes("add_lessons") &&
    trainText.includes("AI teacher") &&
    trainText.includes('"--target", type=int, default=COURSE_LESSONS') &&
    trainText.includes("def student_home") &&
    trainText.includes("LOCALAPPDATA") &&
    bulkText.includes("def make_topics") &&
    bulkText.includes("def make_lesson") &&
    bulkText.includes("added >= target"),
  fastTrainer:
    studentText.includes('"--steps", type=int, default=1400') &&
    studentText.includes('"--batch", type=int, default=4') &&
    studentText.includes('"--dim", type=int, default=128') &&
    studentText.includes("class Tokenizer") &&
    studentText.includes("def batch_indices"),
  noBuiltInLessons: lessonRows.length === 0 && packagedLessonFiles.length === 0,
  chatTeacherOnly: asarText.includes("setChatTeacherOnly") && asarText.includes("teacherOnly"),
  chatForgeLocal:
    asarText.includes("LOCAL_FORGE_CHAT_PORT") &&
    asarText.includes("LOCAL_FORGE_STUDENT_ALIAS") &&
    asarText.includes("forge_student_server.py") &&
    asarText.includes("STUDIOFORGE_ENGINE_KEY") &&
    asarText.includes("ensureLocalForgeEngine") &&
    asarText.includes("requireChatBaseUrl") &&
    asarText.includes("LLAMA_API_KEY") &&
    asarText.includes("local-engine.key") &&
    asarText.includes("/v1/models") &&
    asarText.includes("ENGINE_FOREIGN") &&
    asarText.includes("StudioForge own model") &&
    asarText.includes("Forge V1.0 now runs only on StudioForge's own model trained on this PC"),
  ipcGuard:
    asarText.includes("Blocked an app action from an untrusted page.") &&
    asarText.includes("isTrustedIpcSender") &&
    asarText.includes("RENDERER_INDEX") &&
    asarText.includes("installIpcSenderGuard"),
  chatTeacherModel:
    asarText.includes("nvidia/nemotron-3.5-super-vl:free") &&
    asarText.includes("setForgeChatTeacherRunner") &&
    asarText.includes("requestForgeChatTeacherLesson"),
  chatVoice:
    asarText.includes("How to talk:") &&
    asarText.includes("Voice examples") &&
    asarText.includes("For speech, keep the natural reply short and human") &&
    asarText.includes("Coding standards:") &&
    asarText.includes("give working code, not only steps") &&
    asarText.includes("one server owner") &&
    asarText.includes("The code check found an issue") &&
    asarText.includes("shouldRepairChatReply") &&
    asarText.includes("canLearnChatReply"),
  gameLogic:
    asarText.includes("Logic rules:") &&
    asarText.includes("Countdown starts Playing; it does not end the round") &&
    asarText.includes("Never set an end flag true") &&
    asarText.includes("Game logic that survives real play") &&
    asarText.includes("One server ModuleScript owns shared state and helpers") &&
    asarText.includes("deadGuardFindings") &&
    asarText.includes("have no Removed event"),
  codingTraining:
    teacherText.includes("roblox-remotes") &&
    teacherText.includes("roblox-logic") &&
    teacherText.includes("Coding is the main subject") &&
    teacherText.includes("Required standards:") &&
    teacherText.includes("placeholder comment in lesson") &&
    teacherText.includes("logic lesson needs a win condition") &&
    teacherText.includes("logic lesson needs a reset before the next round") &&
    teacherText.includes("saving needs pcall") &&
    teacherText.includes("dead end-flag guard") &&
    asarText.includes("Focus on coding: code, APIs, fixes and game logic are the main lessons") &&
    asarText.includes("Use one phase value (Waiting, Countdown, Playing, Results)") &&
    asarText.includes("For logic: keep one phase value") &&
    asarText.includes("hasForgeChatPlaceholderComment") &&
    asarText.includes("logicBonus"),
  chatTeacherSwitch:
    asarText.includes("setChatTeacherMode") &&
    asarText.includes("Local Qwen2.5 Coder 1.5B") &&
    asarText.includes("ensureLocalTeacherEngine") &&
    asarText.includes("FORGE_CHAT_LOCAL_TEACHER_ROUTE"),
  chatTeacherRecovery:
    asarText.includes("retryChatTeacher") &&
    asarText.includes("openLocalEngineFolder") &&
    asarText.includes("Teacher retry started") &&
    asarText.includes("Open local-engine folder"),
  chatTeacherCompact:
    asarText.includes("corpus.jsonl.gz") &&
    asarText.includes("Compact local chat storage") &&
    asarText.includes("keepRawCodeBlock"),
  noOwnerKeys: asarFiles.length > 0 && !asarHasFile(/(?:^|\/)freeKeys\.local(?:\.|$)/i),
  noAuthMailer: asarFiles.length > 0 && !asarHasFile(/(?:^|\/)auth-mailer(?:\.|$)/i),
  noRobloxRecipes:
    asarFiles.length > 0 &&
    !asarHasFile(/(?:^|\/)(?:robloxRecipes|recipeHelpers)\.(?:js|js\.map|d\.ts)$/i) &&
    !asarHasFile(/robloxSampleGames/i) &&
    !asarText.includes("Copyable Roblox recipes") &&
    !asarText.includes("robloxTurnGuidance") &&
    !asarText.includes("selectRobloxRecipes") &&
    !asarText.includes("recipeSources") &&
    !asarText.includes("restoreRecipeHelpers"),
};
const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name);
if (failed.length) {
  console.error(`check-teacher-pack: missing ${failed.join(", ")}`);
  process.exit(1);
}
console.log(JSON.stringify({
  ok: true,
  installerBytes: size(installer),
  teacherBytes: size(teacher),
  studentBytes: size(student),
  lessons: lessonRows.length,
  packagedLessonFiles: packagedLessonFiles.map((file) => path.relative(resources, file)),
  checks,
}, null, 2));
