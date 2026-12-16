/**
 * Forge V1.0 local trainer.
 *
 * It turns finished chats and the build's built-in examples into a small local retrieval model.
 * Forge V1.0 receives the best-matching examples on a chat turn. This is memory training, not
 * neural-weight training: the local engine writes the reply, and every lesson stays on this PC.
 * Game files belong to Forge 3D and never enter this index. Nothing in this file uploads a file.
 */
import { app, BrowserWindow, dialog, ipcMain } from "electron";
import fs from "node:fs";
import path from "node:path";
import { downloadsDir, forgeDir } from "./storagePaths";
import type { ForgeChatTrainingStatus } from "./forgeTypes";
import { collectRbxFiles } from "./forgeParse";
import { unpackForgePack } from "./forgePack";
import {
  buildForgeChatIndex,
  forgeChatKindCounts,
  forgeChatSeedRecords,
  readForgeChatFile,
  redactForgeChatText,
  searchForgeChatIndex,
  type ForgeChatIndex,
  type ForgeChatRecord,
} from "./forgeChatCorpus";
import { FORGE_CHAT_CHECK_COUNT, forgeChatQuality } from "./forgeChatEval";

const TRAIN_FILES_LIMIT = 2_000;
const KNOWLEDGE_CHARS = 9_600;

function chatDir(): string {
  return path.join(forgeDir(), "chat-training");
}
function corpusPath(): string {
  return path.join(chatDir(), "corpus.jsonl");
}
function indexPath(): string {
  return path.join(chatDir(), "index.json");
}
function statusPath(): string {
  return path.join(chatDir(), "status.json");
}
function settingsPath(): string {
  return path.join(chatDir(), "settings.json");
}

type ChatSettings = { teacherOnly?: boolean };

function savedTeacherOnly(): boolean | null {
  const saved = readJson<ChatSettings>(settingsPath());
  return typeof saved?.teacherOnly === "boolean" ? saved.teacherOnly : null;
}

/** With no saved choice, built-ins are starter examples only: the first chat lesson takes over. */
function teacherOnlyFor(chatLessons: number): boolean {
  return savedTeacherOnly() ?? chatLessons > 0;
}

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
}

function atomicWrite(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(temporary, content, "utf8");
  fs.renameSync(temporary, file);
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

/** The same lesson from two copies of a game should not fill two retrieval slots. */
function contentKey(record: Pick<ForgeChatRecord, "kind" | "text">): string {
  return `${record.kind}\n${record.text.toLowerCase().replace(/\s+/g, " ").trim()}`;
}

/** The built-in examples stay in the corpus, so a user gets value before adding a game. */
function readCorpus(): ForgeChatRecord[] {
  const records = new Map<string, ForgeChatRecord>();
  try {
    const lines = fs.readFileSync(corpusPath(), "utf8").split(/\r?\n/);
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const value = JSON.parse(line) as unknown;
        // Built-in records are always taken from the current build. Keeping an older seed in
        // the corpus would let a superseded example compete with its replacement. Only chat
        // lessons survive here; game records saved by older builds are dropped.
        if (isRecord(value) && value.source === "Chat lesson") records.set(value.id, value);
      } catch {
        // One damaged line must not throw away a whole training corpus.
      }
    }
  } catch {
    // No corpus yet.
  }
  for (const seed of forgeChatSeedRecords()) {
    if (!records.has(seed.id)) records.set(seed.id, seed);
  }
  // Teacher lessons are append-only. Keep every finished-chat lesson; there is no fixed cap.
  return [...records.values()];
}

function writeCorpus(records: ForgeChatRecord[]): void {
  // The corpus is the teacher's journal. Built-in records are loaded from the current build on
  // every read, so they are never written here. Only lessons learned from real chats grow it.
  const lessons = records.filter((record) => record.source === "Chat lesson");
  atomicWrite(corpusPath(), `${lessons.map((record) => JSON.stringify(record)).join("\n")}\n`);
}

/** Add new lessons without reading or rewriting the lessons already on disk. */
function appendCorpus(records: ForgeChatRecord[]): void {
  const lessons = records.filter((record) => record.source === "Chat lesson");
  if (!lessons.length) return;
  const file = corpusPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let prefix = "";
  try {
    const size = fs.statSync(file).size;
    if (size > 0) {
      const fd = fs.openSync(file, "r");
      const last = Buffer.alloc(1);
      try {
        fs.readSync(fd, last, 0, 1, size - 1);
      } finally {
        fs.closeSync(fd);
      }
      if (last[0] !== 0x0a) prefix = "\n";
    }
  } catch {
    // A new journal has no last byte to inspect.
  }
  fs.appendFileSync(file, `${prefix}${lessons.map((record) => JSON.stringify(record)).join("\n")}\n`, "utf8");
}

function trainingStatus(records = readCorpus(), message = ""): ForgeChatTrainingStatus {
  const saved = readJson<Partial<ForgeChatTrainingStatus>>(statusPath());
  const counts = forgeChatKindCounts(records);
  const savedMessage = typeof saved?.message === "string" ? saved.message : "";
  const sources = new Set(
    records
      .filter((record) => record.source !== "Forge AI built-in" && record.source !== "Chat lesson")
      .map((record) => record.source),
  );
  const savedQuality = typeof saved?.quality === "number" && Number.isFinite(saved.quality) ? saved.quality : 0;
  const savedAt = typeof saved?.trainedAt === "string" ? Date.parse(saved.trainedAt) : NaN;
  const chatLessons = records.filter((record) => record.source === "Chat lesson").length;
  const teacherOnly = teacherOnlyFor(chatLessons);
  const savedHistory = Array.isArray(saved?.smartsHistory)
    ? saved.smartsHistory
      .filter((point) => point && Number.isFinite(point.at) && Number.isFinite(point.smarts) && Number.isFinite(point.examples))
      .map((point) => ({ ...point, chatLessons: Number.isFinite(point.chatLessons) ? point.chatLessons : 0 }))
      .slice(-60)
    : [];
  const history = savedHistory.length
    ? savedHistory
    : savedQuality > 0 && Number.isFinite(savedAt)
      ? [{ at: savedAt, smarts: savedQuality, examples: records.length, chatLessons: 0 }]
      : [];
  const staleGameMessage = sources.size === 0 && /\bfrom \d[\d,]* (?:local|Roblox) files?\b/i.test(savedMessage);
  return {
    folder: chatDir(),
    examples: teacherOnly ? chatLessons : records.length,
    chatLessons,
    teacherOnly,
    coding: counts.coding,
    planning: counts.planning,
    speech: counts.speech,
    building: counts.building,
    files: sources.size,
    selectedFiles: sources.size > 0 && typeof saved?.selectedFiles === "number" && Number.isFinite(saved.selectedFiles) ? saved.selectedFiles : 0,
    contributedFiles: sources.size > 0 && typeof saved?.contributedFiles === "number" && Number.isFinite(saved.contributedFiles) ? saved.contributedFiles : 0,
    trainedAt: typeof saved?.trainedAt === "string" ? saved.trainedAt : "",
    lastSource: sources.size > 0 && typeof saved?.lastSource === "string" ? saved.lastSource : "",
    quality: typeof saved?.quality === "number" && Number.isFinite(saved.quality) ? saved.quality : 0,
    smartsHistory: history,
    previousQuality: typeof saved?.previousQuality === "number" && Number.isFinite(saved.previousQuality) ? saved.previousQuality : 0,
    checks: FORGE_CHAT_CHECK_COUNT,
    message: message || (staleGameMessage ? "" : savedMessage),
  };
}

/** Rebuild the BM25 model and persist its counts. */
export function trainForgeChat(message = ""): ForgeChatTrainingStatus {
  const records = readCorpus();
  // Rewrite the corpus so game records saved by older builds are removed for good.
  writeCorpus(records);
  const index = buildForgeChatIndex(records);
  const previousStatus = readJson<Partial<ForgeChatTrainingStatus>>(statusPath());
  const previousQuality = typeof previousStatus?.quality === "number" && Number.isFinite(previousStatus.quality) ? previousStatus.quality : 0;
  const quality = forgeChatQuality(index);
  atomicWrite(indexPath(), JSON.stringify(index));
  const next = trainingStatus(
    records,
    message || `Rebuilt the Forge V1.0 memory with ${records.length.toLocaleString()} examples; no game files are added.`,
  );
  next.trainedAt = index.trainedAt;
  next.quality = quality;
  next.previousQuality = previousQuality;
  next.checks = FORGE_CHAT_CHECK_COUNT;
  const lastPoint = next.smartsHistory[next.smartsHistory.length - 1];
  if (!lastPoint || lastPoint.smarts !== quality || lastPoint.examples !== records.length) {
    next.smartsHistory = [
      ...next.smartsHistory,
      { at: Date.now(), smarts: quality, examples: records.length, chatLessons: next.chatLessons },
    ].slice(-60);
  }
  const drop = previousQuality > quality
    ? ` Warning: the previous index scored ${previousQuality}%; review the new examples.`
    : "";
  const suffix = ` Reference coverage: ${quality}% over ${FORGE_CHAT_CHECK_COUNT} prompts.${drop}`;
  next.message = `${next.message.replace(/\s+$/, "")}${suffix}`;
  atomicWrite(statusPath(), JSON.stringify(next, null, 2));
  return next;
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
 * engine still writes the next reply, but it can now recall this turn. Nothing leaves the PC.
 */
function lessonRecord(user: string, assistant: string): ForgeChatRecord | null {
  const question = redactForgeChatText(user.trim()).slice(0, 1_200);
  const answer = redactForgeChatText(assistant.trim()).slice(0, 2_000);
  if (question.length < 1 || answer.length < 40) return null;
  // A refusal or a failed turn is not a lesson. A wrong answer in the corpus becomes a future
  // reference and makes the next reply worse, so keep only complete-looking answers.
  if (/^(I can't|I cannot|Sorry|I don't know|Unable to|The tool failed)/i.test(answer)) return null;
  if (/\b(the tool failed|no visible answer|not verified|could not complete)\b/i.test(answer)) return null;
  const id = `chat-${chatHash(`${question}\n${answer}`)}`;
  const kind = /```|\b(local|function|print|Instance|Luau|script)\b/i.test(answer) ? "coding" : "planning";
  return {
    id,
    kind,
    title: question.replace(/\s+/g, " ").slice(0, 90),
    text: `Question: ${question}\n\nAnswer: ${answer}`,
    source: "Chat lesson",
    tags: ["chat", "learned", kind],
  };
}

/**
 * Learn a batch of finished chat turns in one pass. Every saved-chat turn is read once and the
 * small retrieval index is rebuilt once, not once per turn. There is no fixed lesson limit.
 */
export function rememberForgeChatTurns(
  turns: Array<{ user: string; assistant: string }>,
): ForgeChatTrainingStatus | null {
  const records = readCorpus();
  const ids = new Set(records.map((record) => record.id));
  // Whitespace-only changes create a new hash but not a new lesson. Keep the teacher's memory
  // clean so a long-running teacher does not fill with near-duplicate turns.
  const contentKeys = new Set(records.map(contentKey));
  const newRecords: ForgeChatRecord[] = [];
  let added = 0;
  for (const turn of turns) {
    if (!turn || typeof turn.user !== "string" || typeof turn.assistant !== "string") continue;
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
  if (added === 0) return null;
  appendCorpus(newRecords);
  const noun = added === 1 ? "turn" : "turns";
  scheduleChatLearn(`Learned ${added.toLocaleString()} chat ${noun}. ${records.filter((record) => record.source === "Chat lesson").length.toLocaleString()} teacher lessons are now available.`);
  return trainingStatus(records, "Saving these chat lessons…");
}

/**
 * Learn one finished chat turn. The answer is stored as a local example, then the small
 * retrieval index is rebuilt. Nothing leaves the PC.
 */
let chatLearnTimer: NodeJS.Timeout | null = null;
let chatLearnMessage = "";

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
export function flushForgeChatLearning(): void {
  if (!chatLearnTimer) return;
  clearTimeout(chatLearnTimer);
  chatLearnTimer = null;
  try {
    const status = trainForgeChat(chatLearnMessage || "Finished learning this chat turn.");
    notifyForgeChat(status);
  } catch {
    // Keep the last good index.
  }
}

/** Choose whether chat references may come from built-in patterns. */
export function setForgeChatTeacherOnly(enabled: boolean): ForgeChatTrainingStatus {
  atomicWrite(settingsPath(), JSON.stringify({ teacherOnly: enabled }, null, 2));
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

/** Read or build the index once; a changed corpus is picked up by the mtime. */
let cachedIndex: { mtime: number; index: ForgeChatIndex } | null = null;
function loadIndex(): ForgeChatIndex | null {
  try {
    const stat = fs.statSync(indexPath());
    if (cachedIndex && cachedIndex.mtime === stat.mtimeMs) return cachedIndex.index;
    const parsed = JSON.parse(fs.readFileSync(indexPath(), "utf8")) as ForgeChatIndex;
    if (parsed?.version === 3 && Array.isArray(parsed.documents)) {
      const corpusStat = fs.statSync(corpusPath());
      // A quick quit can save a lesson after the 1.2s rebuild. Do not trust an older index;
      // fall through and rebuild it instead of returning an empty result.
      if (corpusStat.mtimeMs <= stat.mtimeMs) {
        cachedIndex = { mtime: stat.mtimeMs, index: parsed };
        return parsed;
      }
    }
  } catch {
    // First run, an old schema, or a training pass is replacing the index.
  }
  try {
    const records = readCorpus();
    if (!records.length) return null;
    const index = buildForgeChatIndex(records);
    atomicWrite(indexPath(), JSON.stringify(index));
    // A new schema or seed pack can make the old status say 38 examples while the index has
    // 100. Rebuild the saved status once so the Trainer card matches the index it is using.
    try {
      trainForgeChat(`Rebuilt the chat memory with ${records.length.toLocaleString()} examples after an index update.`);
    } catch {
      // The index is still usable; the next explicit retrain can update the card.
    }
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
 * The block Forge V1.0 sees. It names the lesson and says to adapt the idea, so a game's names,
 * assets and exact code are not copied into another user's game.
 */
export function forgeChatKnowledgeBlock(query: string, maxChars = KNOWLEDGE_CHARS): string {
  if (!query.trim()) return "";
  const index = loadIndex();
  if (!index || index.count === 0) return "";
  const matches = searchForgeChatIndex(index, query, 12);
  if (!matches.length) return "";
  const chatLessons = index.documents.filter((document) => document.source === "Chat lesson").length;
  const teacherOnly = teacherOnlyFor(chatLessons);
  // A weak second reference can make a small local model splice two unrelated code blocks
  // together. Keep only references close to the best match; a broad request still has several
  // close candidates, while a specific request gets one clear answer.
  const strongest = matches[0].score;
  const relevant = matches.filter((match) => match.score >= strongest * 0.55);
  // The teacher's own lessons come first. Once teacher lessons exist, built-ins are off by
  // default. A saved choice can turn the fallback back on.
  const selected: typeof matches = [];
  const add = (match: (typeof matches)[number]) => {
    if (selected.length >= 6 || selected.some((picked) => picked.id === match.id)) return;
    selected.push(match);
  };
  const localSources = new Set<string>();
  for (const match of relevant) {
    if (match.source === "Forge AI built-in") continue;
    // Every chat turn shares the source "Chat lesson", so use the record id there; otherwise only
    // one learned turn could ever reach the prompt.
    const key = match.source === "Chat lesson" ? `chat:${match.id}` : match.source;
    if (localSources.has(key)) continue;
    localSources.add(key);
    add(match);
    if (localSources.size >= 4) break;
  }
  const builtIn = teacherOnly ? [] : relevant.filter((match) => match.source === "Forge AI built-in");
  for (const match of builtIn) {
    if (selected.length >= 4) break;
    if (!selected.some((picked) => picked.kind === match.kind)) add(match);
  }
  for (const match of builtIn) {
    if (selected.length >= 4) break;
    add(match);
  }
  const hasLocal = index.documents.some((document) => document.source !== "Forge AI built-in");
  const guide = [
    "Pick only the references that answer this request. Adapt the idea; do not copy names, assets or code blindly.",
    "For code: name the script type and location, keep game-changing state on the server, validate remote input, and give one test.",
    "For a plan: state the core loop, the server-owned state, the first milestone and what to verify.",
    "If the references do not cover a fact, say so. Never invent an API or a test result.",
  ].join("\n");
  const header = hasLocal
    ? [
        "## Forge V1.0 local lessons",
        "Forge V1.0 learned these patterns on this PC from finished chats.",
        guide,
      ].join("\n")
    : [
        "## Forge V1.0 built-in patterns",
        "No game files are added to Forge V1.0. These are built-in Roblox patterns from this build.",
        guide,
      ].join("\n");
  const parts: string[] = [];
  let used = header.length;
  for (const match of selected) {
    const tag = match.kind === "coding" ? "Coding" : match.kind === "planning" ? "Planning" : match.kind === "speech" ? "Voice" : "Building";
    const section = `### ${tag}: ${match.title} (${match.source})\n${cleanKnowledgeText(match.text)}`;
    if (used + section.length > maxChars) continue;
    parts.push(section);
    used += section.length + 2;
  }
  return parts.length ? `${header}\n\n${parts.join("\n\n")}` : "";
}

export type ForgeChatIngestResult = {
  ok: boolean;
  canceled?: boolean;
  message: string;
  status: ForgeChatTrainingStatus;
};

/**
 * Game files belong to Forge 3D. Forge V1.0 learns from finished chats only, so this entry
 * point refuses a file even when an older caller still offers one.
 */
export function importForgeChatFiles(_targets: string[]): Promise<ForgeChatIngestResult> {
  return Promise.resolve({
    ok: false,
    message: "Forge V1.0 learns from finished chats only. It does not read game files; add games to Forge 3D instead.",
    status: trainingStatus(),
  });
}

async function ingestForgeChatFiles(targets: string[]): Promise<ForgeChatIngestResult> {
  const packs = targets.filter((target) => path.extname(target).toLowerCase() === ".sfpack");
  const direct = targets.filter((target) => !packs.includes(target));
  const unpackRoot = path.join(app.getPath("temp"), `studioforge-chat-${process.pid}-${Date.now()}`);
  const unpacked: string[] = [];
  let files: string[] = [];
  try {
    for (const [index, pack] of packs.entries()) {
      try {
        const destination = path.join(unpackRoot, `${index}`);
        await unpackForgePack(pack, destination);
        unpacked.push(destination);
      } catch (error) {
        // A bad pack is reported below; the other files still train.
      }
    }
    const discovered = collectRbxFiles([...direct, ...unpacked], TRAIN_FILES_LIMIT + 1);
    const truncated = discovered.length > TRAIN_FILES_LIMIT;
    files = discovered.slice(0, TRAIN_FILES_LIMIT);
    if (!files.length) {
      return {
        ok: false,
        message: "No Roblox place or Toolbox model files were found. Use .rbxl, .rbxlx, .rbxm or .rbxmx.",
        status: trainingStatus(),
      };
    }
    const existing = new Map(readCorpus().map((record) => [record.id, record]));
    let seenContent = new Set([...existing.values()].map(contentKey));
    let added = 0;
    let learnedFiles = 0;
    let contributingFiles = 0;
    let lastSource = "";
    const failures: string[] = [];
    for (const [index, file] of files.entries()) {
      try {
        const learned = readForgeChatFile(file);
        learnedFiles += 1;
        // A re-read replaces that source instead of leaving old truncated records in the corpus.
        for (const [id, record] of existing) {
          if (record.source === learned.source) existing.delete(id);
        }
        seenContent = new Set([...existing.values()].map(contentKey));
        if (learned.records.length) {
          contributingFiles += 1;
          lastSource = learned.source;
        }
        for (const record of learned.records) {
          const key = contentKey(record);
          if (existing.has(record.id) || seenContent.has(key)) continue;
          seenContent.add(key);
          existing.set(record.id, record);
          added += 1;
        }
      } catch (error) {
        failures.push(`${path.basename(file)}: ${error instanceof Error ? error.message : String(error)}`);
      }
      // A large game pack must not freeze the window while the local index is built.
      if (index > 0 && index % 40 === 0) await new Promise<void>((resolve) => setImmediate(resolve));
    }
    if (learnedFiles === 0) {
      return {
        ok: false,
        message: `No files could be read. ${failures.slice(0, 3).join(" | ")}`.trim(),
        status: trainingStatus([...existing.values()], "No new examples were learned."),
      };
    }
    const records = [...existing.values()];
    writeCorpus(records);
    const status = trainForgeChat(
      added
        ? `Read ${learnedFiles.toLocaleString()} Roblox file${learnedFiles === 1 ? "" : "s"}; ${contributingFiles.toLocaleString()} gave examples. Learned ${added.toLocaleString()} new example${added === 1 ? "" : "s"}.`
        : `Read ${learnedFiles.toLocaleString()} Roblox file${learnedFiles === 1 ? "" : "s"}; ${contributingFiles.toLocaleString()} gave examples. No new examples: these files are already in Forge AI's local training.`,
    );
    const next = { ...status, lastSource, selectedFiles: files.length, contributedFiles: contributingFiles };
    atomicWrite(statusPath(), JSON.stringify(next, null, 2));
    notifyForgeChat(next);
    const skip = failures.length ? ` ${failures.length} file${failures.length === 1 ? "" : "s"} skipped.` : "";
    const cap = truncated ? ` Only the first ${TRAIN_FILES_LIMIT.toLocaleString()} files were read.` : "";
    return {
      ok: true,
      message: `${next.message} ${next.examples.toLocaleString()} examples now available.${skip}${cap}`,
      status: next,
    };
  } finally {
    try { fs.rmSync(unpackRoot, { recursive: true, force: true }); } catch { /* temporary unpack */ }
  }
}

function notifyForgeChat(status: ForgeChatTrainingStatus): void {
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send("forge:chatChanged", status);
  }
}

async function pickForgeChatFiles(): Promise<ForgeChatIngestResult> {
  const result = await dialog.showOpenDialog({
    title: "Forge V1.0 learns from finished chats only",
    properties: ["openFile", "openDirectory", "multiSelections"],
    filters: [{ name: "Roblox places, Toolbox models and game packs", extensions: ["rbxl", "rbxlx", "rbxm", "rbxmx", "sfpack"] }],
  });
  if (result.canceled || !result.filePaths.length) {
    return { ok: false, canceled: true, message: "No files selected.", status: trainingStatus() };
  }
  return importForgeChatFiles(result.filePaths);
}

export function forgeChatTrainingStatus(): ForgeChatTrainingStatus {
  const status = trainingStatus();
  // An upgrade can change the seed pack and the check count while the saved card still shows
  // the previous build. Rebuild once so the card, index and the first chat use one version.
  if (status.quality > 0 && status.checks === FORGE_CHAT_CHECK_COUNT) return status;
  try {
    return trainForgeChat("Updated the chat memory to the current built-in pattern pack.");
  } catch {
    return status;
  }
}

/**
 * Automatic chat training. A Roblox place or model saved to Downloads is learned without the
 * Settings card, the file picker, or a Train button. The scan stays local and only reads
 * .rbxl/.rbxlx/.rbxm/.rbxmx/.sfpack files at the top level of Downloads.
 */
const AUTO_FILE_LIMIT = 20;
const AUTO_SCAN_MS = 10 * 60_000;
/** Bump when the parser learns more from the same file, so old files are re-read once. */
const AUTO_IMPORT_VERSION = 2;
const ROBLOX_EXTENSIONS = new Set([".rbxl", ".rbxlx", ".rbxm", ".rbxmx", ".sfpack"]);
let autoTimerStarted = false;
let autoImportRunning = false;
let autoProcessed: Map<string, string> | null = null;

function autoManifestPath(): string {
  return path.join(chatDir(), "auto-import.json");
}

/** A durable file signature stops a restart from re-reading the same Downloads files. */
function processedFiles(): Map<string, string> {
  if (autoProcessed) return autoProcessed;
  const saved = readJson<{ version?: number; files?: Record<string, string> }>(autoManifestPath());
  autoProcessed = new Map(
    saved?.version === AUTO_IMPORT_VERSION ? Object.entries(saved.files ?? {}) : [],
  );
  return autoProcessed;
}

function saveProcessed(): void {
  if (!autoProcessed) return;
  atomicWrite(autoManifestPath(), JSON.stringify({
    version: AUTO_IMPORT_VERSION,
    files: Object.fromEntries(autoProcessed),
  }, null, 2));
}

function autoSources(): string[] {
  const dir = downloadsDir();
  let names: string[] = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .filter((name) => ROBLOX_EXTENSIONS.has(path.extname(name).toLowerCase()))
    .map((name) => path.join(dir, name));
}

/** Every supported top-level Downloads file, newest first. The import loop applies its batch cap. */
export function listForgeChatAutoFiles(targets: string[] = autoSources()): string[] {
  return targets
    .map((file) => {
      try {
        const stat = fs.statSync(file);
        return stat.isFile() && ROBLOX_EXTENSIONS.has(path.extname(file).toLowerCase())
          ? { file, at: stat.mtimeMs }
          : null;
      } catch {
        return null;
      }
    })
    .filter((entry): entry is { file: string; at: number } => entry !== null)
    .sort((a, b) => b.at - a.at)
    .map((entry) => entry.file);
}

function autoSignature(file: string): string {
  try {
    const stat = fs.statSync(file);
    return `${stat.size}:${stat.mtimeMs}`;
  } catch {
    return "";
  }
}

/** Learn new Downloads files once. A failed read is retried only if the file changes. */
export async function autoImportForgeChatTraining(
  targets?: string[],
): Promise<ForgeChatIngestResult | null> {
  if (autoImportRunning) return null;
  const processed = processedFiles();
  const fresh = listForgeChatAutoFiles(targets)
    .map((file) => ({ file, signature: autoSignature(file) }))
    .filter(({ file, signature }) => signature && processed.get(file) !== signature)
    .slice(0, AUTO_FILE_LIMIT);
  if (!fresh.length) return null;
  autoImportRunning = true;
  try {
    return await importForgeChatFiles(fresh.map((entry) => entry.file));
  } catch {
    return null;
  } finally {
    for (const { file, signature } of fresh) processed.set(file, signature);
    saveProcessed();
    autoImportRunning = false;
  }
}

/** Start the local Downloads watcher after the first window exists. */
export function startForgeChatAutoImport(): void {
  if (autoTimerStarted) return;
  autoTimerStarted = true;
  const run = () => { void autoImportForgeChatTraining(); };
  const first = setTimeout(run, 4_000);
  const timer = setInterval(run, AUTO_SCAN_MS);
  first.unref?.();
  timer.unref?.();
}

export function registerForgeChatIpc(): void {
  ipcMain.handle("forge:chatStatus", () => forgeChatTrainingStatus());
  ipcMain.handle("forge:setChatTeacherOnly", (_event, enabled: unknown) => {
    if (typeof enabled !== "boolean") return forgeChatTrainingStatus();
    return setForgeChatTeacherOnly(enabled);
  });
  ipcMain.handle("forge:pickChat", () => pickForgeChatFiles());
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
