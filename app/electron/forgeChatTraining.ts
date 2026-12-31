/**
 * Forge V1.0 local trainer.
 *
 * It turns finished chats into a small local lesson store. This is memory training, not
 * neural-weight training: every lesson stays on this PC. A separate teacher model refines each
 * redacted finished turn through a free online route (Best keyless AI) or the on-PC Qwen engine
 * (Local AI); the raw lesson is kept when the chosen teacher is unavailable. Forge V1.0 chat
 * replies come from StudioForge's own student model on this PC, and other models use free remote
 * routes. Built-in patterns and Roblox game files never enter this index or a prompt. Nothing in
 * this file uploads a file.
 */
import { BrowserWindow, ipcMain, shell } from "electron";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { forgeDir } from "./storagePaths";
import { FORGE_LESSON_MEMORY_CHARS } from "./forgeChatLimits";
import type { ForgeChatTrainingStatus, ForgeStudentModelStatus } from "./forgeTypes";
import { reviewRobloxCode } from "./robloxReview";
import {
  FOLLOW_UP_GENERIC_TERMS,
  buildForgeChatIndex,
  forgeChatKindCounts,
  isForgeChatFullGameQuery,
  redactForgeChatText,
  searchForgeChatIndex,
  tokenizeForgeChat,
  type ForgeChatIndex,
  type ForgeChatKind,
  type ForgeChatMatch,
  type ForgeChatRecord,
} from "./forgeChatCorpus";
import { FORGE_CHAT_CHECK_COUNT, forgeChatQuality } from "./forgeChatEval";
import {
  FORGE_CHAT_LESSON_ANSWER_CHARS,
  FORGE_CHAT_PLAN_CHARS,
  FORGE_CHAT_TEACHER_MODE_LABEL,
  cleanForgeChatPlan,
  fitForgeChatLessonText,
  defaultForgeChatTeacherModel,
  trimForgeChatLessonText,
  forgeChatMinAnswerChars,
  hasForgeChatPlaceholderComment,
  inferForgeChatKind,
  isForgeChatPlaceholderText,
  isForgeChatSmallTalkQuestion,
  normalizeForgeChatTeacherMode,
  planForgeChatLesson,
  type ForgeChatTeacherInput,
  type ForgeChatTeacherMode,
  type ForgeChatTeacherResult,
} from "./forgeChatTeacher";
import {
  learnForgeChatMemoryFromTeacher,
  learnForgeChatMemoryFromTurns,
} from "./forgeChatMemory";
import { chatLessonQualityIssue } from "./forgeChatLessonQuality";
import { cancelForgeOwnModelTraining, forgeOwnModelJobStatus, readForgeOwnModelHistory, verifyForgeOwnModel } from "./forgeStudentTrainer";
import {
  detectLocalEngineGpu,
  localEngineGpuInfo,
  localForgeEngineAvailable,
  localForgeEngineDir,
  localForgeStudentAvailable,
  localForgeStudentCheckpoint,
  localForgeStudentDir,
  localTeacherEnginePlan,
  stopLocalTeacherEngine,
} from "./localForgeEngine";

const CHAT_TEACHER_DEBOUNCE_MS = 1_500;
const CHAT_TEACHER_RETRY_MS = 10 * 60_000;
const CHAT_TEACHER_LOCAL_RETRY_MS = 2 * 60_000;

export type ForgeChatTeacherContext = {
  mode: ForgeChatTeacherMode;
  modelName: string;
  signal?: AbortSignal;
};
export type ForgeChatTeacherRunner = (
  input: ForgeChatTeacherInput,
  context: ForgeChatTeacherContext,
) => Promise<ForgeChatTeacherResult>;

function chatDir(): string {
  return path.join(forgeDir(), "chat-training");
}
function corpusPath(): string {
  return path.join(chatDir(), "corpus.jsonl.gz");
}
function legacyCorpusPath(): string {
  return path.join(chatDir(), "corpus.jsonl");
}
function legacyIndexPath(): string {
  return path.join(chatDir(), "index.json");
}
function statusPath(): string {
  return path.join(chatDir(), "status.json");
}
function teacherSettingsPath(): string {
  return path.join(chatDir(), "teacher.json");
}

/** Total bytes of the compact chat-training folder, for the Trainer storage line. */
function chatStorageBytes(): number {
  try {
    const folder = chatDir();
    let total = 0;
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      try {
        total += fs.statSync(path.join(folder, entry.name)).size;
      } catch {
        // A file replaced during the read is counted on the next check.
      }
    }
    return total;
  } catch {
    return 0;
  }
}
/** Chat lessons come only from finished chats; built-in patterns never enter a prompt. */
const TEACHER_ONLY = true;

/** Called when new chat lessons arrive so automatic training can run at once. */
let chatUpdatedListener: (() => void) | null = null;
export function setForgeChatUpdatedListener(listener: (() => void) | null): void {
  chatUpdatedListener = listener;
}
function notifyForgeChatUpdated(): void {
  if (!chatTrainingEnabled) return;
  try {
    chatUpdatedListener?.();
  } catch {
    // A failed automatic pass nudge must not break chat learning.
  }
}

let chatTeacherRunner: ForgeChatTeacherRunner | null = null;
/** The route or model that refined the latest lesson; blank means use the selected mode's name. */
let chatTeacherModel = "";
let chatTeacherTimer: NodeJS.Timeout | null = null;
let chatTeacherRunning = false;
let chatTeacherRetryAt = 0;
let chatTeacherError = "";
let chatTeacherMode: ForgeChatTeacherMode | null = null;
let chatTeacherAbort: AbortController | null = null;
/** Built from the compact journals on demand; no derived index file is kept on disk. */
let cachedIndex: { stamp: string; index: ForgeChatIndex } | null = null;

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
}

/** The saved chat teacher source. Users without a saved file start on Local AI, so no chat text leaves the PC. */
export function getForgeChatTeacherMode(): ForgeChatTeacherMode {
  if (chatTeacherMode === null) {
    const saved = readJson<{ mode?: unknown }>(teacherSettingsPath());
    chatTeacherMode = normalizeForgeChatTeacherMode(saved?.mode);
  }
  return chatTeacherMode;
}

function persistChatTeacherMode(mode: ForgeChatTeacherMode): void {
  try {
    atomicWrite(teacherSettingsPath(), JSON.stringify({ mode }, null, 2));
  } catch {
    // A read-only chat folder must not stop the in-memory choice.
  }
}

function atomicWrite(file: string, content: string | Buffer): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.tmp-${process.pid}-${Date.now()}`;
  if (typeof content === "string") fs.writeFileSync(temporary, content, "utf8");
  else fs.writeFileSync(temporary, content);
  fs.renameSync(temporary, file);
}

function removeFileQuiet(file: string): void {
  try {
    fs.rmSync(file, { force: true });
  } catch {
    // A read-only or locked old file is retried on the next training pass.
  }
}

/** Write status.json, then store the real folder size including that written file. */
function saveStatus(next: ForgeChatTrainingStatus): ForgeChatTrainingStatus {
  atomicWrite(statusPath(), JSON.stringify(next));
  for (let pass = 0; pass < 4; pass += 1) {
    const bytes = chatStorageBytes();
    if (bytes === next.storageBytes) break;
    next.storageBytes = bytes;
    atomicWrite(statusPath(), JSON.stringify(next));
  }
  return next;
}


function isRecord(value: unknown): value is ForgeChatRecord {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  return typeof item.id === "string"
    && typeof item.kind === "string"
    && /^(coding|planning|speech|building)$/.test(item.kind)
    && typeof item.title === "string"
    && typeof item.text === "string"
    && typeof item.source === "string"
    && Array.isArray(item.tags)
    && item.tags.every((tag) => typeof tag === "string");
}

/** The same lesson from two copies should not fill two retrieval slots. */
function contentKey(record: Pick<ForgeChatRecord, "kind" | "text">): string {
  return `${record.kind}\n${record.text.toLowerCase().replace(/\s+/g, " ").trim()}`;
}

type CompactLessonRow = {
  /** id */ i: string;
  /** kind */ k: ForgeChatKind;
  /** question */ q: string;
  /** answer */ a: string;
  /** thinking plan the student writes before the answer */ th?: string;
  /** title, only when it differs from the default question title */ t?: string;
  /** extra tags beyond chat, learned and kind */ g?: string[];
  /** trainedBy */ b?: string;
  /** createdAt, for recency ranking */ at?: number;
};

function defaultLessonTitle(question: string): string {
  return question.replace(/\s+/g, " ").slice(0, 90);
}

/** Split a saved lesson back into the original redacted question and answer. */
function lessonParts(record: ForgeChatRecord): { user: string; assistant: string } | null {
  if (typeof record.question === "string" && typeof record.answer === "string"
    && record.question.trim() && record.answer.trim()) {
    return { user: record.question, assistant: record.answer };
  }
  // Older records had only the display text. New records keep the fields above so a question
  // that contains the display marker still reaches the teacher intact.
  const marker = "\n\nAnswer: ";
  const at = record.text.indexOf(marker);
  if (at <= 0) return null;
  const prefix = "Question: ";
  const user = record.text.startsWith(prefix) ? record.text.slice(prefix.length, at) : record.text.slice(0, at);
  const assistant = record.text.slice(at + marker.length);
  return user.trim() && assistant.trim() ? { user, assistant } : null;
}

function toCompactLesson(record: ForgeChatRecord): CompactLessonRow | null {
  const parts = lessonParts(record);
  const question = (parts ? parts.user : record.title || "Chat lesson").trim();
  const answer = (parts ? parts.assistant : record.text).trim();
  if (!question || !answer) return null;
  const row: CompactLessonRow = { i: record.id, k: record.kind, q: question, a: answer };
  const think = (record.think ?? "").replace(/\s+/g, " ").trim().slice(0, FORGE_CHAT_PLAN_CHARS);
  if (think) row.th = think;
  const title = record.title.replace(/\s+/g, " ").trim().slice(0, 90);
  if (title && title !== defaultLessonTitle(question)) row.t = title;
  const extra = [...new Set(record.tags.filter((tag) => tag !== "chat" && tag !== "learned" && tag !== record.kind))].slice(0, 8);
  if (extra.length) row.g = extra;
  if (record.trainedBy) row.b = record.trainedBy;
  if (typeof record.createdAt === "number" && Number.isFinite(record.createdAt)) row.at = record.createdAt;
  return row;
}

function fromCompactLesson(value: unknown): ForgeChatRecord | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  if (typeof row.i !== "string" || typeof row.k !== "string" || typeof row.q !== "string" || typeof row.a !== "string") {
    return null;
  }
  if (!/^(coding|planning|speech|building)$/.test(row.k)) return null;
  const rawKind = row.k as ForgeChatKind;
  const question = row.q.trim();
  const answer = row.a.trim();
  if (!question || !answer) return null;
  // Older refined lessons could mark a name or ability question as coding. Repair that on load.
  const kind: ForgeChatKind = isForgeChatSmallTalkQuestion(question) ? "speech" : rawKind;
  const think = typeof row.th === "string" && row.th.trim()
    ? cleanForgeChatPlan(row.th, kind, question, answer)
    : planForgeChatLesson(question, kind, answer);
  const title = typeof row.t === "string" && row.t.trim()
    ? row.t.trim().slice(0, 90)
    : defaultLessonTitle(question);
  const extra = Array.isArray(row.g) ? row.g.filter((tag): tag is string => typeof tag === "string") : [];
  const tags = [...new Set(["chat", "learned", kind, ...extra])].slice(0, 10);
  const trainedBy = typeof row.b === "string" && row.b.trim() ? row.b.trim() : undefined;
  const createdAt = typeof row.at === "number" && Number.isFinite(row.at) && row.at > 0 ? row.at : undefined;
  return {
    id: row.i,
    kind,
    title,
    text: `Question: ${question}\n\nAnswer: ${answer}`,
    source: "Chat lesson",
    tags,
    ...(trainedBy ? { trainedBy } : {}),
    ...(createdAt ? { createdAt } : {}),
    question,
    answer,
    think,
  };
}

function lessonRank(record: ForgeChatRecord): number {
  if (record.trainedBy === "skipped") return 1;
  return record.trainedBy ? 2 : 0;
}

/** One lesson per id and one per content. A refined lesson wins over its older raw copy. */
function balancedCodeFences(text: string): boolean {
  return ((text.match(/```/g) || []).length % 2) === 0;
}

/** Roblox names that do not exist; small models stored them as code. */
const INVALID_ROBLOX_API = /StarterPlayer\.StarterScript|\.ScriptContent|\.ExecutesInEditMode/;

/** Run the local code review on fenced Luau blocks; a broken lesson must not enter training. */
function lessonCodeIssue(text: string): string {
  const blocks = [...text.matchAll(/```(?:lua|luau)[ \t]*\r?\n([\s\S]*?)```/gi)];
  if (!blocks.length) return "";
  const namesServer = /\bServerScriptService\b/.test(text);
  const namesClient = /\bStarterPlayerScripts\b|\bLocalScript\b/.test(text);
  for (const match of blocks) {
    const code = match[1];
    const context = /\bLocalPlayer\b|\bPlayerGui\b/.test(code)
      ? "LocalScript"
      : namesClient && !namesServer
        ? "LocalScript"
        : "Script";
    try {
      const review = reviewRobloxCode(code, context, true);
      if (review.errors.length) return review.errors[0];
      const deadGuard = review.warnings.find((warning) => /sets .* = true and then calls/.test(warning));
      if (deadGuard) return deadGuard;
    } catch {
      // Keep the lesson when the local review cannot run.
    }
  }
  return "";
}

/** The old "not in my local reference" line is not a lesson. A bug stored it as a chat lesson before the small-talk fix. */
const OLD_FALLBACK_LESSON = /I am built for Roblox and Luau help, simple logic problems, and questions about our chat|I do not keep a local reference entry|I do not have a local lesson or Roblox\/Lua reference entry|My own model did not write a reply to|I am not sure about .+ from what I know offline|I do not have a reliable answer about|I do not have a reliable script for|I do not have a complete working script/i;

/** Drop lessons that hold prompt echo, a broken code block, a placeholder comment or a review error. */
function lessonIsUsable(record: ForgeChatRecord): boolean {
  const text = record.answer ?? record.text;
  if (OLD_FALLBACK_LESSON.test(text)) return false;
  if (isForgeChatPlaceholderText(record.title) || isForgeChatPlaceholderText(text)) return false;
  if (!balancedCodeFences(text) || INVALID_ROBLOX_API.test(text) || hasForgeChatPlaceholderComment(text)) return false;
  if (lessonCodeIssue(text)) return false;
  // A gap reply, a web answer for a greeting, or code for a word that is not a code request
  // is not knowledge. The same gate guards the own-model training file (forgeChatLessonQuality).
  if (chatLessonQualityIssue(record.question ?? "", text, record.kind)) return false;
  return true;
}

function uniqueLessons(records: ForgeChatRecord[]): ForgeChatRecord[] {
  const wins = (record: ForgeChatRecord, existing: ForgeChatRecord | undefined): boolean => {
    if (!existing) return true;
    const rank = lessonRank(record) - lessonRank(existing);
    if (rank !== 0) return rank > 0;
    return (record.createdAt ?? 0) >= (existing.createdAt ?? 0);
  };
  const byId = new Map<string, ForgeChatRecord>();
  for (const record of records) {
    if (record.source !== "Chat lesson" || !lessonIsUsable(record)) continue;
    if (wins(record, byId.get(record.id))) byId.set(record.id, record);
  }
  const byContent = new Map<string, ForgeChatRecord>();
  for (const record of byId.values()) {
    const key = contentKey(record);
    if (wins(record, byContent.get(key))) byContent.set(key, record);
  }
  return [...byContent.values()];
}

function parseCorpusLines(text: string): { records: ForgeChatRecord[]; badLines: number } {
  const records: ForgeChatRecord[] = [];
  let badLines = 0;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const value = JSON.parse(line) as unknown;
      // Built-in records are always taken from the current build. Only Chat lesson records
      // survive here; any other saved source is dropped.
      if (isRecord(value)) {
        if (value.source === "Chat lesson") {
          if (lessonIsUsable(value)) records.push(value);
          else badLines += 1;
        }
      } else {
        const compact = fromCompactLesson(value);
        if (compact && lessonIsUsable(compact)) records.push(compact);
        else badLines += 1;
      }
    } catch {
      // One damaged line must not throw away a whole training corpus, but keep a copy.
      badLines += 1;
    }
  }
  return { records: uniqueLessons(records), badLines };
}

/** Keep a recoverable copy of a damaged journal before the live path is rewritten. */
function preserveDamagedFile(file: string): boolean {
  try {
    if (!fs.existsSync(file)) return true;
    const bytes = fs.readFileSync(file);
    const folder = path.dirname(file);
    const prefix = `${path.basename(file)}.damaged-`;
    // One identical backup is enough; a read-only folder must not grow a new copy on each read.
    for (const name of fs.readdirSync(folder)) {
      if (!name.startsWith(prefix)) continue;
      try {
        if (fs.readFileSync(path.join(folder, name)).equals(bytes)) return true;
      } catch {
        // Check the next backup copy.
      }
    }
    let target = `${file}.damaged-${Date.now()}`;
    let suffix = 1;
    while (fs.existsSync(target)) target = `${file}.damaged-${Date.now()}-${suffix++}`;
    fs.writeFileSync(target, bytes);
    return true;
  } catch {
    return false;
  }
}

/** Compact gzip journal of chat lessons. No derived index file is kept on disk. */
function writeCorpus(records: ForgeChatRecord[]): void {
  const lessons = uniqueLessons(records);
  const rows = lessons.map(toCompactLesson).filter((row): row is CompactLessonRow => row !== null);
  if (!rows.length) {
    removeFileQuiet(corpusPath());
    removeFileQuiet(legacyCorpusPath());
    removeFileQuiet(legacyIndexPath());
    return;
  }
  const body = `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`;
  atomicWrite(corpusPath(), zlib.gzipSync(Buffer.from(body, "utf8"), { level: 9 }));
  // Remove the old plain journal and the duplicate JSON index after the compact copy is safe.
  removeFileQuiet(legacyCorpusPath());
  removeFileQuiet(legacyIndexPath());
}

/** The chat lesson journal holds Chat lesson records only. Built-ins never enter it. */
function readCorpus(): ForgeChatRecord[] {
  if (fs.existsSync(corpusPath())) {
    let text = "";
    let readable = false;
    try {
      text = zlib.gunzipSync(fs.readFileSync(corpusPath())).toString("utf8");
      readable = true;
    } catch {
      readable = false;
    }
    if (readable) {
      const parsed = parseCorpusLines(text);
      if (parsed.badLines > 0) {
        // Keep the original once, then rewrite the live journal without the bad rows so every
        // status poll does not create another backup or read the same bad rows again.
        preserveDamagedFile(corpusPath());
        try {
          writeCorpus(parsed.records);
        } catch {
          // A read-only folder keeps the parsed lessons in memory.
        }
      }
      removeFileQuiet(legacyCorpusPath());
      removeFileQuiet(legacyIndexPath());
      return parsed.records;
    }
    // A damaged gzip is copied aside before any migration removes it from the live path.
    if (!preserveDamagedFile(corpusPath())) return [];
    removeFileQuiet(corpusPath());
  }
  let legacyRecords: ForgeChatRecord[] = [];
  if (fs.existsSync(legacyCorpusPath())) {
    let raw = "";
    let readable = false;
    try {
      raw = fs.readFileSync(legacyCorpusPath(), "utf8");
      readable = true;
    } catch {
      readable = false;
    }
    if (readable) {
      const parsed = parseCorpusLines(raw);
      legacyRecords = parsed.records;
      if (parsed.badLines > 0 && !preserveDamagedFile(legacyCorpusPath())) {
        removeFileQuiet(legacyIndexPath());
        return legacyRecords;
      }
      try {
        writeCorpus(legacyRecords);
      } catch {
        // A read-only folder keeps the old journal readable for this pass.
      }
      return legacyRecords;
    }
    if (!preserveDamagedFile(legacyCorpusPath())) return [];
    removeFileQuiet(legacyCorpusPath());
  }
  removeFileQuiet(legacyIndexPath());
  return legacyRecords;
}

/** Retired game-training data in the chat folder. Forge chat learns from finished chats only. */
const RETIRED_GAME_TRAINING_FILE = /^(?:auto-import\.json|games\.jsonl)(?:\.|$)/;

/** Remove old uncopylocked-game journals and their manifest from the chat-training folder. */
function cleanupRetiredGameTraining(): void {
  try {
    const folder = chatDir();
    if (!fs.existsSync(folder)) return;
    for (const name of fs.readdirSync(folder)) {
      if (RETIRED_GAME_TRAINING_FILE.test(name)) removeFileQuiet(path.join(folder, name));
    }
  } catch {
    // A read-only folder is retried on the next status check.
  }
}

function trainingStatus(records = readCorpus(), message = ""): ForgeChatTrainingStatus {
  cleanupRetiredGameTraining();
  const saved = readJson<Partial<ForgeChatTrainingStatus>>(statusPath());
  const counts = forgeChatKindCounts(records);
  const chatRecords = records.filter((record) => record.source === "Chat lesson");
  const chatLessons = chatRecords.length;
  const examples = chatLessons;
  const teacherCurated = chatRecords.filter((record) => typeof record.trainedBy === "string" && record.trainedBy && record.trainedBy !== "skipped").length;
  const teacherPending = chatRecords.filter((record) => !record.trainedBy).length;
  // Only trust a saved card written for this corpus. A card from the old built-in pack or the
  // retired game journal is ignored and rebuilt on the next status check.
  const savedMatches = saved?.teacherOnly === true && saved.examples === examples && saved.chatLessons === chatLessons;
  const savedMessage = savedMatches && typeof saved?.message === "string" ? saved.message : "";
  const savedQuality = savedMatches && typeof saved?.quality === "number" && Number.isFinite(saved.quality) ? saved.quality : 0;
  const savedAt = savedMatches && typeof saved?.trainedAt === "string" ? Date.parse(saved.trainedAt) : NaN;
  const savedHistory = savedMatches && Array.isArray(saved?.smartsHistory)
    ? saved.smartsHistory
      .filter((point) => point && Number.isFinite(point.at) && Number.isFinite(point.smarts) && Number.isFinite(point.examples))
      .map((point) => ({ ...point, chatLessons: Number.isFinite(point.chatLessons) ? point.chatLessons : point.examples }))
      .filter((point) => point.examples > 0)
      .slice(-60)
    : [];
  const history = savedHistory.length
    ? savedHistory
    : savedQuality > 0 && Number.isFinite(savedAt) && examples > 0
      ? [{ at: savedAt, smarts: savedQuality, examples, chatLessons }]
      : [];
  const teacherMode = getForgeChatTeacherMode();
  const teacherLocalReady = localForgeEngineAvailable();
  const gpuInfo = localEngineGpuInfo();
  // Files can be added while the app is open; probe once when Local AI is selected so the CPU-only
  // note shows before the first lesson starts. Best keyless AI never starts or probes the engine.
  if (teacherMode === "local" && teacherLocalReady && !gpuInfo) void detectLocalEngineGpu();
  const activeLocalPlan = teacherMode === "local" ? localTeacherEnginePlan() : null;
  const retryPending = chatTeacherRetryAt > Date.now();
  const teacherLabel = teacherMode === "local" ? "Local AI" : "Free teacher route";
  const teacherStatus = chatTeacherRunning
    ? teacherMode === "local" ? "Local AI is refining lessons." : "Teacher is refining lessons."
    : !chatTrainingEnabled && teacherPending > 0
      ? "Chat teacher is paused while the Forge V1.0 target is off. Raw lessons are saved for Forge V1.0."
      : chatTeacherError && retryPending
        ? `${teacherLabel} unavailable: ${chatTeacherError}. Raw lessons are kept and a retry is scheduled.`
        : teacherMode === "local" && !teacherLocalReady
        ? "Local AI engine files are missing. Add llama-server.exe and the Qwen model in the local-engine folder, or switch to Best keyless AI."
        : retryPending
          ? `${teacherLabel} unavailable; raw lessons are kept and a retry is scheduled.`
          : teacherPending > 0 && chatTeacherRunner
            ? teacherMode === "local" ? "Waiting for local AI." : "Waiting for the teacher model."
            : "";
  return {
    folder: chatDir(),
    examples,
    chatLessons,
    teacherOnly: TEACHER_ONLY,
    teacherModel: chatTeacherModel || defaultForgeChatTeacherModel(teacherMode),
    teacherMode,
    teacherLocalReady,
    teacherLocalGpu: teacherLocalReady && gpuInfo ? gpuInfo.available : undefined,
    teacherLocalFolder: localForgeEngineDir(),
    teacherRunning: chatTeacherRunning,
    teacherEngine: activeLocalPlan
      ? `${activeLocalPlan.fallbackFromGpu ? "GPU fallback to CPU · " : ""}${activeLocalPlan.label}`
      : "",
    storageBytes: chatStorageBytes(),
    teacherCurated,
    teacherPending,
    teacherStatus,
    coding: counts.coding,
    planning: counts.planning,
    speech: counts.speech,
    building: counts.building,
    trainedAt: savedMatches && typeof saved?.trainedAt === "string" ? saved.trainedAt : "",
    quality: savedQuality,
    smartsHistory: history,
    previousQuality: savedMatches && typeof saved?.previousQuality === "number" && Number.isFinite(saved.previousQuality) ? saved.previousQuality : 0,
    checks: FORGE_CHAT_CHECK_COUNT,
    message: message || savedMessage,
  };
}

/** Rebuild the BM25 model and persist its counts. */
export function trainForgeChat(message = "", options: { quietDrop?: boolean } = {}): ForgeChatTrainingStatus {
  const records = readCorpus();
  // The chat lesson journal holds only Chat lesson rows, even after an upgrade from an old build.
  writeCorpus(records);
  const index = buildForgeChatIndex(records);
  const previousStatus = readJson<Partial<ForgeChatTrainingStatus>>(statusPath());
  const previousQuality = typeof previousStatus?.quality === "number" && Number.isFinite(previousStatus.quality) ? previousStatus.quality : 0;
  const quality = forgeChatQuality(index);
  cachedIndex = index.count > 0 ? { stamp: trainingStamp(), index } : null;
  const lessons = records.length;
  const defaultMessage = lessons > 0
    ? `Rebuilt the Forge V1.0 memory with ${lessons.toLocaleString()} chat lesson${lessons === 1 ? "" : "s"}.`
    : "Forge V1.0 learns from finished chats. No chat lessons yet.";
  const next = trainingStatus(records, message || defaultMessage);
  next.trainedAt = index.trainedAt;
  next.quality = quality;
  next.previousQuality = previousQuality;
  next.checks = FORGE_CHAT_CHECK_COUNT;
  const lastPoint = next.smartsHistory[next.smartsHistory.length - 1];
  if (!lastPoint || lastPoint.smarts !== quality || lastPoint.examples !== next.examples) {
    next.smartsHistory = [
      ...next.smartsHistory,
      { at: Date.now(), smarts: quality, examples: next.examples, chatLessons: next.chatLessons },
    ].slice(-60);
  }
  const drop = previousQuality > quality && !options.quietDrop
    ? ` Warning: the previous index scored ${previousQuality}%; review the new examples.`
    : "";
  const suffix = ` Reference coverage: ${quality}% over ${FORGE_CHAT_CHECK_COUNT} prompts.${drop}`;
  next.message = `${next.message.replace(/\s+$/, "")}${suffix}`;
  return saveStatus(next);
}

function chatHash(text: string): string {
  let value = 0x811C9DC5;
  for (const byte of Buffer.from(text, "utf8")) {
    value = ((value ^ byte) * 0x01000193) >>> 0;
  }
  return value.toString(16);
}

/**
 * One finished chat turn as a local lesson. Any model's answer can become a lesson; the caller
 * does not need to know which model wrote it. This is memory, not a neural-weight update: the
 * engine still writes the next reply, but it can now recall this turn. The raw lesson stays local;
 * a registered teacher model may refine its redacted text later.
 */
function lessonRecord(user: string, assistant: string): ForgeChatRecord | null {
  const question = redactForgeChatText(user.trim()).slice(0, 1_200);
  const answer = fitForgeChatLessonText(
    redactForgeChatText(assistant.trim()),
    FORGE_CHAT_LESSON_ANSWER_CHARS,
  );
  if (question.length < 1 || answer.length < forgeChatMinAnswerChars(question)) return null;
  // A refusal or a failed turn is not a lesson. A wrong answer in the corpus becomes a future
  // reference and makes the next reply worse, so keep only complete-looking answers.
  if (/^(I can't|I cannot|Sorry|I don't know|Unable to|The tool failed)/i.test(answer)) return null;
  if (/\b(the tool failed|no visible answer|not verified|could not complete)\b/i.test(answer)) return null;
  // A broken code block, placeholder comment, review error or known invalid Roblox API must not become a future reference.
  if (!balancedCodeFences(answer) || INVALID_ROBLOX_API.test(answer) || hasForgeChatPlaceholderComment(answer) || lessonCodeIssue(answer)) return null;
  const kind = inferForgeChatKind(question, answer, "planning");
  // Keep junk out of the lesson store and the own-model training file from the start.
  if (chatLessonQualityIssue(question, answer, kind)) return null;
  const id = `chat-${chatHash(`${question}\n${answer}`)}`;
  return {
    id,
    kind,
    title: question.replace(/\s+/g, " ").slice(0, 90),
    text: `Question: ${question}\n\nAnswer: ${answer}`,
    source: "Chat lesson",
    tags: ["chat", "learned", kind],
    question,
    answer,
    think: planForgeChatLesson(question, kind, answer),
    createdAt: Date.now(),
  };
}

function untrainedLesson(record: ForgeChatRecord): boolean {
  return record.source === "Chat lesson" && !record.trainedBy;
}

const SAFE_TEACHER_MEMBERS = new Set([
  "connect", "wait", "destroy", "clone", "findfirstchild", "waitforchild", "parent", "name", "value",
  "new", "getservice", "pcall", "task", "spawn", "tostring", "tonumber", "typeof", "ipairs", "pairs",
  "print", "warn", "gsub", "format", "match", "find", "sub", "len",
]);

function codeBlocksIn(text: string): string[] {
  return [...text.matchAll(/```[\s\S]*?```/g)]
    .map((match) => match[0].trim())
    .filter((block) => block.length >= 12);
}

function codeBody(block: string): string {
  return block.replace(/^```[^\n]*\n?/, "").replace(/```$/, "").replace(/\s+/g, " ").trim();
}

/** Member, service and class names that the teacher's code uses but the raw turn never had. */
function unverifiedTeacherApis(rawAssistant: string, teacherCode: string): string[] {
  const raw = rawAssistant.toLowerCase();
  const names = new Set<string>();
  for (const match of teacherCode.matchAll(/\.([A-Za-z_]\w*)/g)) names.add(match[1]);
  for (const match of teacherCode.matchAll(/Instance\.new\(\s*["']([A-Za-z_]\w*)["']/g)) names.add(match[1]);
  for (const match of teacherCode.matchAll(/GetService\(\s*["']([A-Za-z_]\w*)["']/g)) names.add(match[1]);
  return [...names].filter((name) => name.length >= 3
    && !SAFE_TEACHER_MEMBERS.has(name.toLowerCase())
    && !raw.includes(name.toLowerCase()));
}

/** Drop an unclosed code fence left by a teacher reply that was cut at the length limit. */
function dropUnclosedFence(text: string): string {
  const fences = [...text.matchAll(/```/g)];
  if (fences.length % 2 === 0) return text;
  const last = fences[fences.length - 1];
  return typeof last.index === "number" ? text.slice(0, last.index).trimEnd() : text;
}

/**
 * Keep every raw code block when a teacher drops one, shrinks it, or adds an unverified API.
 * Full-game turns often hold a server Script and a client LocalScript in the same answer, so the
 * old single-block guard is not enough: each block is matched in order and missing blocks are
 * appended before the answer is fitted to the lesson limit.
 */
function keepRawCodeBlock(answer: string, rawAssistant: string, options: { strict?: boolean } = {}): string {
  const rawBlocks = codeBlocksIn(rawAssistant);
  if (!rawBlocks.length) return dropUnclosedFence(answer);
  answer = dropUnclosedFence(answer);
  const rawLongest = rawBlocks.reduce((best, block) => (block.length > best.length ? block : best), "");
  const handled = new Set<number>();
  let blockIndex = 0;
  // A function replacer keeps `$` sequences in code literal instead of replace patterns.
  let result = answer.replace(/```[\s\S]*?```/g, (block) => {
    const trimmed = block.trim();
    if (trimmed.length < 12) return block;
    const at = blockIndex;
    blockIndex += 1;
    const expected = rawBlocks[at];
    if (expected && codeBody(trimmed) === codeBody(expected)) {
      handled.add(at);
      return block;
    }
    const tiny = rawLongest.length >= 80 && trimmed.length < rawLongest.length * 0.5;
    // A small local teacher (strict) always keeps the raw code. An online teacher may fix a
    // real mistake only when its code adds no API name that the raw turn did not have.
    const unverified = unverifiedTeacherApis(rawAssistant, trimmed).length > 0;
    if (options.strict === true || tiny || unverified) {
      if (expected) {
        handled.add(at);
        return expected;
      }
      return "";
    }
    if (expected) handled.add(at);
    return block;
  });
  // Append every raw block the teacher left out, in the order of the finished turn.
  const present = new Set(codeBlocksIn(result).map(codeBody));
  for (const [index, block] of rawBlocks.entries()) {
    if (handled.has(index) || present.has(codeBody(block))) continue;
    result = result.trim() ? `${result.trim()}\n\n${block}` : block;
    present.add(codeBody(block));
  }
  if (result.length <= FORGE_CHAT_LESSON_ANSWER_CHARS) return result;
  // Keep all complete code blocks and trim only prose when the blocks fit the lesson limit.
  const blocks = codeBlocksIn(result);
  const blocksText = blocks.join("\n\n");
  if (blocksText.length > 0 && blocksText.length + 2 <= FORGE_CHAT_LESSON_ANSWER_CHARS) {
    const prose = result.replace(/```[\s\S]*?```/g, " ").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
    const room = FORGE_CHAT_LESSON_ANSWER_CHARS - blocksText.length - 2;
    const shortProse = trimForgeChatLessonText(prose, Math.max(0, room));
    return shortProse ? `${shortProse}\n\n${blocksText}` : blocksText;
  }
  return trimForgeChatLessonText(result, FORGE_CHAT_LESSON_ANSWER_CHARS);
}

/**
 * Main registers the separate teacher model here. Tests and the CLI leave it unset, so they stay
 * offline and only rebuild the local index from raw finished-chat lessons.
 */
export function setForgeChatTeacherRunner(
  runner: ForgeChatTeacherRunner | null,
  modelName = "",
): void {
  chatTeacherAbort?.abort();
  chatTeacherAbort = null;
  chatTeacherRunner = runner;
  chatTeacherModel = typeof modelName === "string" ? modelName.trim() : "";
  chatTeacherRetryAt = 0;
  chatTeacherError = "";
  if (!runner) {
    if (chatTeacherTimer) {
      clearTimeout(chatTeacherTimer);
      chatTeacherTimer = null;
    }
    return;
  }
  scheduleChatTeacher(2_000);
}

/** Switch the chat teacher for this user and save the choice. Pending lessons use the new mode. */
/** Try waiting lessons now instead of waiting for the automatic retry timer. */
export function retryForgeChatTeacherNow(): ForgeChatTrainingStatus {
  if (chatTeacherTimer) {
    clearTimeout(chatTeacherTimer);
    chatTeacherTimer = null;
  }
  chatTeacherRetryAt = 0;
  chatTeacherError = "";
  if (chatTrainingEnabled && chatTeacherRunner && !chatTeacherRunning) scheduleChatTeacher(0);
  const text = !chatTrainingEnabled
    ? "The Forge V1.0 target is off. Turn it on to retry the Chat teacher."
    : chatTeacherRunning
      ? "The teacher is already refining lessons."
      : "Teacher retry started. Raw lessons stay local until a teacher refines them.";
  const status = trainingStatus(undefined, text);
  notifyForgeChat(status);
  return status;
}

/** Reveal the Local AI engine folder and create it when it does not exist yet. */
export async function openLocalEngineFolder(): Promise<{ ok: boolean; path: string; message?: string }> {
  const folder = localForgeEngineDir();
  try {
    // Create the exact layout the engine expects so the user only drops in the two files.
    fs.mkdirSync(path.join(folder, "llama"), { recursive: true });
  } catch (error) {
    return { ok: false, path: folder, message: error instanceof Error ? error.message : String(error) };
  }
  const error = await shell.openPath(folder);
  return { ok: !error, path: folder, message: error || undefined };
}

/** Which own-model checkpoint answers Forge V1.0 chat right now, and the live training job. */
export function forgeStudentModelStatus(): ForgeStudentModelStatus {
  const folder = localForgeStudentDir();
  const trained = fs.existsSync(path.join(folder, "forge-student.pt"));
  const checkpoint = localForgeStudentCheckpoint();
  let checkpointStamp = "";
  if (checkpoint) {
    try {
      const stat = fs.statSync(checkpoint);
      checkpointStamp = `${stat.size}|${Math.round(stat.mtimeMs)}`;
    } catch {
      // An unreadable checkpoint is reported as missing by the engine call.
    }
  }
  return {
    trained,
    checkpoint,
    checkpointStamp,
    folder,
    available: localForgeStudentAvailable(),
    job: forgeOwnModelJobStatus(),
    history: readForgeOwnModelHistory(folder),
  };
}

/** Reveal the own-model student folder and create it when it does not exist yet. */
export async function openStudentModelFolder(): Promise<{ ok: boolean; path: string; message?: string }> {
  const folder = localForgeStudentDir();
  try {
    fs.mkdirSync(folder, { recursive: true });
  } catch (error) {
    return { ok: false, path: folder, message: error instanceof Error ? error.message : String(error) };
  }
  const error = await shell.openPath(folder);
  return { ok: !error, path: folder, message: error || undefined };
}

let studentTrainerRunner: (() => { ok: boolean; message: string }) | null = null;

/** Wired by main.ts to the Trainer's own-model job, so this module needs no cycle with contribute.ts. */
export function setForgeStudentTrainerRunner(runner: (() => { ok: boolean; message: string }) | null): void {
  studentTrainerRunner = runner;
}

/**
 * "Train own model": run the in-app student training job on this PC. It builds a local lesson file
 * from the lesson bank and finished chat lessons, trains the student, runs the code, logic and
 * plain-answer check, and promotes the new checkpoint only when it passes. The next chat loads the
 * new checkpoint automatically because its file stamp changed.
 */
export function trainForgeStudentModel(): { ok: boolean; message: string } {
  if (process.platform !== "win32") {
    return { ok: false, message: "The own-model trainer runs on Windows only." };
  }
  if (!studentTrainerRunner) {
    return { ok: false, message: "The own-model trainer is not ready yet. Try again in a moment." };
  }
  return studentTrainerRunner();
}

export function setForgeChatTeacherMode(value: unknown): ForgeChatTrainingStatus {
  const mode = normalizeForgeChatTeacherMode(value);
  const previous = getForgeChatTeacherMode();
  chatTeacherMode = mode;
  persistChatTeacherMode(mode);
  if (previous !== mode) {
    chatTeacherAbort?.abort();
    chatTeacherAbort = null;
    chatTeacherModel = "";
    chatTeacherError = "";
    chatTeacherRetryAt = 0;
    if (chatTeacherTimer) {
      clearTimeout(chatTeacherTimer);
      chatTeacherTimer = null;
    }
    if (mode !== "local") stopLocalTeacherEngine();
    if (chatTrainingEnabled && chatTeacherRunner) scheduleChatTeacher(300);
  }
  const status = trainingStatus(undefined, previous === mode
    ? `Chat teacher is set to ${FORGE_CHAT_TEACHER_MODE_LABEL[mode]}.`
    : `Chat teacher switched to ${FORGE_CHAT_TEACHER_MODE_LABEL[mode]}.`);
  notifyForgeChat(status);
  return status;
}

function scheduleChatTeacher(delayMs = CHAT_TEACHER_DEBOUNCE_MS): void {
  if (!chatTrainingEnabled || !chatTeacherRunner || chatTeacherRunning) return;
  const now = Date.now();
  const wait = Math.max(0, delayMs, chatTeacherRetryAt - now);
  if (chatTeacherTimer) clearTimeout(chatTeacherTimer);
  chatTeacherTimer = setTimeout(() => {
    chatTeacherTimer = null;
    void runForgeChatTeacher().catch(() => undefined);
  }, wait);
  chatTeacherTimer.unref?.();
}

/**
 * Refine every raw chat lesson with the separate teacher model, one at a time. A new lesson is
 * saved locally before this pass, so a failed network call never loses it. The next pass or the
 * next app launch picks up any lesson that is still waiting.
 */
export async function runForgeChatTeacher(): Promise<number> {
  if (chatTeacherTimer) {
    clearTimeout(chatTeacherTimer);
    chatTeacherTimer = null;
  }
  const runner = chatTeacherRunner;
  if (!chatTrainingEnabled || !runner || chatTeacherRunning || Date.now() < chatTeacherRetryAt) return 0;
  chatTeacherRunning = true;
  let refined = 0;
  let changed = false;
  try {
    for (;;) {
      if (!chatTrainingEnabled || chatTeacherRunner !== runner) break;
      const mode = getForgeChatTeacherMode();
      const modelName = defaultForgeChatTeacherModel(mode);
      const records = readCorpus();
      const index = records.findIndex(untrainedLesson);
      if (index < 0) break;
      const record = records[index];
      const parts = lessonParts(record);
      if (!parts) {
        records[index] = { ...record, trainedBy: "skipped" };
        writeCorpus(records);
        changed = true;
        continue;
      }
      let result: ForgeChatTeacherResult;
      const controller = new AbortController();
      chatTeacherAbort = controller;
      try {
        result = await runner(
          { user: parts.user, assistant: parts.assistant, kindHint: record.kind },
          { mode, modelName, signal: controller.signal },
        );
      } catch (error) {
        if (chatTeacherAbort === controller) chatTeacherAbort = null;
        // A pass stopped by a target-off or mode switch is not a teacher outage.
        if (!chatTrainingEnabled || chatTeacherRunner !== runner || getForgeChatTeacherMode() !== mode) break;
        // Keep the raw lesson and try again later. Online routes wait longer than the local engine.
        const detail = error instanceof Error ? error.message : String(error);
        chatTeacherError = detail.replace(/\s+/g, " ").trim().slice(0, 180);
        chatTeacherRetryAt = Date.now() + (mode === "local" ? CHAT_TEACHER_LOCAL_RETRY_MS : CHAT_TEACHER_RETRY_MS);
        break;
      }
      if (chatTeacherAbort === controller) chatTeacherAbort = null;
      if (!chatTrainingEnabled || chatTeacherRunner !== runner) break;
      // A mode switch during a request stops this pass; the next pass uses the new teacher.
      if (getForgeChatTeacherMode() !== mode) break;
      const fresh = readCorpus();
      const at = fresh.findIndex((item) => item.id === record.id && !item.trainedBy);
      if (at < 0) continue;
      const current = fresh[at];
      if (!result.keep) {
        fresh[at] = { ...current, trainedBy: "skipped" };
        writeCorpus(fresh);
        changed = true;
        chatTeacherError = "";
        chatTeacherRetryAt = 0;
        const skipped = trainForgeChat(`Teacher ${result.model || modelName} skipped a chat lesson with no reusable answer.`);
        notifyForgeChat(skipped);
        continue;
      }
      let answer = fitForgeChatLessonText(
        redactForgeChatText(result.answer.trim()),
        FORGE_CHAT_LESSON_ANSWER_CHARS,
      );
      if (answer.length < forgeChatMinAnswerChars(parts.user) || isForgeChatPlaceholderText(answer)) {
        fresh[at] = { ...current, trainedBy: "skipped" };
        writeCorpus(fresh);
        changed = true;
        continue;
      }
      const usedModel = result.model || modelName;
      answer = keepRawCodeBlock(answer, parts.assistant, {
        strict: mode === "local" || /^Local\b/i.test(usedModel),
      });
      const title = isForgeChatPlaceholderText(result.title)
        ? current.title
        : redactForgeChatText(result.title).replace(/\s+/g, " ").trim().slice(0, 90) || current.title;
      const tags = [...new Set(["chat", "learned", result.kind, ...result.tags])].slice(0, 10);
      chatTeacherModel = usedModel;
      chatTeacherError = "";
      chatTeacherRetryAt = 0;
      const candidate: ForgeChatRecord = {
        ...current,
        kind: result.kind,
        title,
        text: `Question: ${parts.user}\n\nAnswer: ${answer}`,
        tags,
        trainedBy: usedModel,
        question: parts.user,
        answer,
        think: cleanForgeChatPlan(result.think, result.kind, parts.user, answer),
      };
      if (!lessonIsUsable(candidate)) {
        // Never lose the raw turn because a refined answer became invalid after trimming.
        fresh[at] = { ...current, trainedBy: "skipped" };
        writeCorpus(fresh);
        changed = true;
        continue;
      }
      fresh[at] = candidate;
      writeCorpus(fresh);
      changed = true;
      // The teacher can also name short facts the user stated in this turn; keep only facts
      // whose words come from the user's own message.
      if (Array.isArray(result.memory) && result.memory.length) {
        try { learnForgeChatMemoryFromTeacher(result.memory, parts.user); } catch { /* memory must not break the teacher */ }
      }
      const learned = trainForgeChat(
        `Teacher ${usedModel} refined a chat lesson. ${fresh.length.toLocaleString()} teacher lessons are now available.`,
      );
      notifyForgeChat(learned);
      refined += 1;
    }
  } finally {
    chatTeacherRunning = false;
  }
  if (chatTrainingEnabled && chatTeacherRunner === runner) {
    if (Date.now() < chatTeacherRetryAt) {
      scheduleChatTeacher(chatTeacherRetryAt - Date.now());
    } else if (readCorpus().some(untrainedLesson)) {
      scheduleChatTeacher(0);
    }
  }
  if (changed) notifyForgeChatUpdated();
  return refined;
}

/**
 * Learn a batch of finished chat turns in one pass. Every saved-chat turn is read once and the
 * small retrieval index is rebuilt once, not once per turn. There is no fixed lesson limit.
 */
export function rememberForgeChatTurns(
  turns: Array<{ user: string; assistant: string }>,
): ForgeChatTrainingStatus | null {
  // Raw lessons are always saved from finished chats, even when the Trainer's Forge V1.0 target
  // is off. That target only gates teacher refinement and automatic training passes.
  const records = readCorpus();
  const ids = new Set(records.map((record) => record.id));
  // Whitespace-only changes create a new hash but not a new lesson. Keep the teacher's memory
  // clean so a long-running teacher does not fill with near-duplicate turns.
  const contentKeys = new Set(records.map(contentKey));
  const newRecords: ForgeChatRecord[] = [];
  const memoryTurns: Array<{ user: string; assistant: string }> = [];
  let added = 0;
  for (const turn of turns) {
    if (!turn || typeof turn.user !== "string" || typeof turn.assistant !== "string") continue;
    memoryTurns.push({ user: turn.user, assistant: turn.assistant });
    const record = lessonRecord(turn.user, turn.assistant);
    if (!record) continue;
    const key = contentKey(record);
    if (ids.has(record.id) || contentKeys.has(key)) continue;
    ids.add(record.id);
    contentKeys.add(key);
    records.push(record);
    newRecords.push(record);
    added += 1;
  }
  // Chat memory learns from every finished turn, even a short turn or a duplicate lesson.
  if (memoryTurns.length) {
    try { learnForgeChatMemoryFromTurns(memoryTurns); } catch { /* memory must not break chat learning */ }
  }
  if (added === 0) return null;
  writeCorpus(records);
  const noun = added === 1 ? "turn" : "turns";
  scheduleChatLearn(`Learned ${added.toLocaleString()} chat ${noun}. ${records.filter((record) => record.source === "Chat lesson").length.toLocaleString()} teacher lessons are now available.`);
  if (chatTrainingEnabled) scheduleChatTeacher();
  notifyForgeChatUpdated();
  return trainingStatus(records, "Saving these chat lessons…");
}

/**
 * Learn one finished chat turn. The answer is always stored as a local example and the retrieval
 * index is rebuilt. The separate teacher model refines the lesson when the Forge V1.0 target is on.
 */
let chatLearnTimer: NodeJS.Timeout | null = null;
let chatLearnMessage = "";
let chatTrainingEnabled = true;

/** The Trainer's Forge V1.0 target gates teacher refinement and automatic training passes. */
export function setForgeChatTrainingEnabled(enabled: boolean): void {
  chatTrainingEnabled = enabled !== false;
  if (!chatTrainingEnabled) {
    // Keep any pending raw-lesson rebuild: finished chats are always learned and indexed.
    if (chatTeacherTimer) {
      clearTimeout(chatTeacherTimer);
      chatTeacherTimer = null;
    }
    chatTeacherAbort?.abort();
    chatTeacherAbort = null;
    chatTeacherRetryAt = 0;
    chatTeacherError = "";
    if (getForgeChatTeacherMode() === "local") stopLocalTeacherEngine();
    return;
  }
  scheduleChatTeacher(2_000);
}

/** Rebuild once after a quiet moment; a busy chat must not rebuild the index on every turn. */
function scheduleChatLearn(message: string): void {
  chatLearnMessage = message;
  if (chatLearnTimer) clearTimeout(chatLearnTimer);
  chatLearnTimer = setTimeout(() => {
    chatLearnTimer = null;
    try {
      const status = trainForgeChat(chatLearnMessage);
      notifyForgeChat(status);
    } catch {
      // A failed rebuild leaves the last good index in place.
    }
  }, 1_200);
  chatLearnTimer.unref?.();
}

export function rememberForgeChatTurn(user: string, assistant: string): ForgeChatTrainingStatus | null {
  return rememberForgeChatTurns([{ user, assistant }]);
}

/** Rebuild the local chat index only. It never starts 3D training or reads a new file. */
export function flushForgeChatLearning(): { ok: boolean; message: string; status: ForgeChatTrainingStatus } | null {
  if (!chatLearnTimer) return null;
  clearTimeout(chatLearnTimer);
  chatLearnTimer = null;
  try {
    const status = trainForgeChat(chatLearnMessage || "Finished learning this chat turn.");
    notifyForgeChat(status);
    return { ok: true, message: status.message, status };
  } catch {
    // Keep the last good index.
    return null;
  }
}

/** Kept for older callers; chat always uses teacher lessons only. */
export function setForgeChatTeacherOnly(_enabled: boolean): ForgeChatTrainingStatus {
  const status = trainingStatus();
  notifyForgeChat(status);
  return status;
}

/** Rebuild the local chat index only. It never starts 3D training or reads a new file. */
export function retrainForgeChat(): { ok: boolean; message: string; status: ForgeChatTrainingStatus } {
  const status = trainForgeChat();
  notifyForgeChat(status);
  return { ok: true, message: status.message, status };
}

/** Build the index in memory from the compact journals; disk keeps only the references. */
function fileStamp(file: string): string {
  try {
    const stat = fs.statSync(file);
    return `${stat.mtimeMs}:${stat.size}`;
  } catch {
    return "0:0";
  }
}

function trainingStamp(): string {
  return fileStamp(corpusPath());
}

function loadIndex(): ForgeChatIndex | null {
  try {
    let stamp = trainingStamp();
    if (cachedIndex && cachedIndex.stamp === stamp) return cachedIndex.index;
    // If the compact file does not exist yet, readCorpus migrates the legacy journal in place.
    const records = readCorpus();
    if (!records.length) {
      cachedIndex = null;
      return null;
    }
    const index = buildForgeChatIndex(records);
    stamp = trainingStamp();
    cachedIndex = { stamp, index };
    return index;
  } catch {
    return null;
  }
}

function cleanKnowledgeText(value: string): string {
  return value
    .replace(/\r\n?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * The block Forge V1.0 sees. It names the lesson and says to adapt the idea rather than copy
 * names, assets or code blindly.
 */
export function forgeChatKnowledgeBlock(query: string, maxChars = FORGE_LESSON_MEMORY_CHARS, context = ""): string {
  if (!query.trim()) return "";
  const index = loadIndex();
  if (!index || index.count === 0) return "";
  // The index holds only finished-chat lessons; built-in patterns are never stored, so every
  // match is a local reference. Recent turns help a short follow-up find the right lesson.
  const matches = searchForgeChatIndex(index, query, 12, context);
  if (!matches.length) return "";
  // Keep only lessons that really share words with the request. A single word matched through
  // a synonym (for example "speech" for "thanks", or "luau" in every voice lesson) used to
  // fill the prompt with lessons about something else, and Forge V1.0 answered from them.
  const speechAsk = isForgeChatSmallTalkQuestion(query);
  const queryTerms = [...new Set(tokenizeForgeChat(query))];
  if (!queryTerms.length) return "";
  const genericOnly = queryTerms.every((term) => FOLLOW_UP_GENERIC_TERMS.has(term));
  const contextTerms = genericOnly ? [...new Set(tokenizeForgeChat(context))].slice(-8) : [];
  const subjectTerms = contextTerms.length ? contextTerms : queryTerms.filter((term) => !FOLLOW_UP_GENERIC_TERMS.has(term));
  if (!subjectTerms.length) return "";
  const relevant = matches.filter((match) => {
    if (speechAsk) return match.kind === "speech";
    if (match.kind === "speech") return false;
    const title = new Set(tokenizeForgeChat(match.title));
    let direct = 0;
    let titleHits = 0;
    for (const term of subjectTerms) {
      if ((match.tf[term] ?? 0) > 0) direct += 1;
      if (title.has(term)) titleHits += 1;
    }
    if (subjectTerms.length === 1) {
      return titleHits >= 1 || (match.tf[subjectTerms[0]] ?? 0) >= 2;
    }
    return direct >= 2 || (direct >= 1 && titleHits >= 1);
  });
  if (!relevant.length) return "";
  // A weak second reference can make a model splice two unrelated code blocks
  // together. Keep only references close to the best match, and skip near-duplicate lessons so
  // five slots can show different useful sides of a broad request.
  const strongest = relevant[0].score;
  const close = relevant.filter((match) => match.score >= strongest * 0.55 && match.score > 0);
  const selected: ForgeChatMatch[] = [];
  const signatures: Array<Set<string>> = [];
  for (const match of close) {
    const terms = new Set(Object.keys(match.tf).filter((term) => term.length >= 3));
    if (signatures.some((signature) => {
      let shared = 0;
      for (const term of terms) if (signature.has(term)) shared += 1;
      return shared / Math.max(1, Math.min(signature.size, terms.size)) > 0.72;
    })) continue;
    selected.push(match);
    signatures.push(terms);
    if (selected.length >= 5) break;
  }
  if (!selected.length) return "";
  const guideLines = [
    "Pick only the references that answer this request. Adapt the idea; do not copy names, assets or code blindly.",
    "Coding is the main focus. For code: name the script type and location, keep game-changing state on the server, validate remote input, make rewards idempotent, keep DataStore calls in pcall, and give one test.",
    "For logic: keep one phase value, separate Countdown from Playing, reset state before the next round, guard every transition and handle players leaving.",
    "Only when the user asks for a plan or for steps: state the core loop, the server-owned state, the first milestone and what to verify.",
    "If the references do not cover a fact, say so. Never invent an API or a test result.",
  ];
  if (isForgeChatFullGameQuery(query)) {
    guideLines.splice(2, 0, "For a full game: start from the reference's core loop, keep server-owned state and saving, add the client HUD, and name every script the game needs.");
  }
  if (selected.some((match) => match.kind === "speech")) {
    guideLines.push("For voice lessons: match the user's language, tone and message length. Use short natural sentences and skip filler such as \"Certainly\" or \"Great question\".");
  }
  const guide = guideLines.join("\n");
  const header = [
    "## Forge V1.0 local lessons",
    "Forge V1.0 learned these patterns on this PC from finished chats.",
    guide,
  ].join("\n");
  const parts: string[] = [];
  let used = header.length;
  for (const match of selected) {
    const tag = match.kind === "coding" ? "Coding" : match.kind === "planning" ? "Planning" : match.kind === "speech" ? "Voice" : "Building";
    const title = `### ${tag}: ${match.title} (${match.source})`;
    const room = maxChars - used - title.length - 4;
    if (room < 200) continue;
    // A long full-game lesson still contributes its useful start; never cut through a code fence.
    const body = trimForgeChatLessonText(cleanKnowledgeText(match.text), room);
    if (body.length < 40) continue;
    const section = `${title}\n${body}`;
    parts.push(section);
    used += section.length + 2;
  }
  return parts.length ? `${header}\n\n${parts.join("\n\n")}` : "";
}

function notifyForgeChat(status: ForgeChatTrainingStatus): void {
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send("forge:chatChanged", status);
  }
}

export type ForgeChatTrainingLesson = {
  question: string;
  answer: string;
  kind: ForgeChatKind;
  think: string;
};

/**
 * The canonical chat lessons the own-model trainer builds from. It uses the same corpus read,
 * kind repair, quality gate and thinking-plan fallback as chat memory, so both views agree.
 */
export function readForgeChatLessonsForTraining(): ForgeChatTrainingLesson[] {
  const lessons: ForgeChatTrainingLesson[] = [];
  for (const record of readCorpus()) {
    if (record.source !== "Chat lesson") continue;
    const parts = lessonParts(record);
    const question = (parts?.user ?? record.question ?? "").trim();
    const answer = (parts?.assistant ?? record.answer ?? "").trim();
    if (!question || !answer) continue;
    const saved = (record.think ?? "").trim();
    const think = saved ? cleanForgeChatPlan(saved, record.kind, question, answer) : planForgeChatLesson(question, record.kind, answer);
    lessons.push({ question, answer, kind: record.kind, think });
  }
  return lessons;
}

/** True when at least one finished chat lesson is saved on this PC. */
export function forgeChatHasLessons(): boolean {
  try {
    return readCorpus().some((record) => record.source === "Chat lesson");
  } catch {
    return false;
  }
}

export function forgeChatTrainingStatus(): ForgeChatTrainingStatus {
  // If the local engine files arrive after a missing-files failure, do not make the user wait
  // for the retry timer. Try again as soon as the files are there.
  if (chatTrainingEnabled && getForgeChatTeacherMode() === "local" && localForgeEngineAvailable()
    && chatTeacherError && !chatTeacherRunning && /engine files are missing/i.test(chatTeacherError)) {
    chatTeacherRetryAt = 0;
    chatTeacherError = "";
    scheduleChatTeacher(400);
  }
  const status = trainingStatus();
  if (!chatTrainingEnabled) return status;
  const kickTeacher = (next: ForgeChatTrainingStatus): ForgeChatTrainingStatus => {
    if ((next.teacherPending ?? 0) > 0 && chatTeacherRunner) scheduleChatTeacher(400);
    return next;
  };
  // A saved card from the built-in era has no trainedAt for the teacher-only corpus. Rebuild once
  // so the card, index and the first chat use the same rules.
  if (status.trainedAt && status.checks === FORGE_CHAT_CHECK_COUNT) return kickTeacher(status);
  try {
    return kickTeacher(trainForgeChat("Updated the Forge V1.0 memory."));
  } catch {
    return kickTeacher(status);
  }
}

export function registerForgeChatIpc(): void {
  // Drop old uncopylocked-game journals at startup, before the Trainer first opens.
  cleanupRetiredGameTraining();
  ipcMain.handle("forge:chatStatus", () => forgeChatTrainingStatus());
  ipcMain.handle("forge:setChatTeacherOnly", (_event, enabled: unknown) => {
    if (typeof enabled !== "boolean") return forgeChatTrainingStatus();
    return setForgeChatTeacherOnly(enabled);
  });
  ipcMain.handle("forge:setChatTeacherMode", (_event, mode: unknown) => setForgeChatTeacherMode(mode));
  ipcMain.handle("forge:retryChatTeacher", () => retryForgeChatTeacherNow());
  ipcMain.handle("forge:openLocalEngineFolder", () => openLocalEngineFolder());
  ipcMain.handle("forge:ownModelStatus", () => forgeStudentModelStatus());
  ipcMain.handle("forge:openOwnModelFolder", () => openStudentModelFolder());
  ipcMain.handle("forge:trainOwnModel", () => trainForgeStudentModel());
  ipcMain.handle("forge:verifyOwnModel", () => verifyForgeOwnModel());
  ipcMain.handle("forge:cancelOwnModelTraining", () => {
    cancelForgeOwnModelTraining();
    return forgeStudentModelStatus();
  });
  // Legacy channel names stay registered so older renderers keep working.
  ipcMain.handle("forge:studentStatus", () => forgeStudentModelStatus());
  ipcMain.handle("forge:openStudentFolder", () => openStudentModelFolder());
  ipcMain.handle("forge:trainStudent", () => trainForgeStudentModel());
  ipcMain.handle("forge:retrainChat", () => retrainForgeChat());
  // One-time backfill for chats saved before automatic learning existed. The turn hash makes
  // this safe to call on every launch: a lesson already in the corpus is not added twice.
  ipcMain.handle("forge:learnChats", (_event, turns: unknown) => {
    if (!Array.isArray(turns)) return forgeChatTrainingStatus();
    const clean: Array<{ user: string; assistant: string }> = [];
    for (const turn of turns) {
      if (!turn || typeof turn !== "object") continue;
      const user = (turn as { user?: unknown }).user;
      const assistant = (turn as { assistant?: unknown }).assistant;
      if (typeof user !== "string" || typeof assistant !== "string") continue;
      clean.push({ user, assistant });
    }
    // A backfill that found only duplicates or invalid turns must not claim it learned a turn.
    return rememberForgeChatTurns(clean) ?? { ...forgeChatTrainingStatus(), message: "No new chat lessons." };
  });
}
