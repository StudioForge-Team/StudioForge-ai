#!/usr/bin/env node
/**
 * Publish a locally trained StudioForge model to the public trained-data feed.
 *
 * Two modes:
 *  - default: commit own-model.json + manifest.json to main (versioned history).
 *  - --release: replace the assets on the live GitHub Release. This is the mode the automatic
 *    publisher uses, because a training pass every few minutes must not grow Git history by
 *    hundreds of megabytes a day.
 *
 * Both modes validate the weights, strip prompt/path/timestamp metadata, and require the candidate
 * to be newer or measurably better. Every mode is a dry run unless --write is passed.
 */
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

export const TRAINED_DATA_REPOSITORY = "StudioForge-Team/studioforge-trained-data";
export const TRAINED_DATA_BRANCH = "main";
export const PUBLISHED_FILE_NAMES = ["own-model.json", "text-model.json", "own-field.bin"];

const RAW_BASE = `https://raw.githubusercontent.com/${TRAINED_DATA_REPOSITORY}/${TRAINED_DATA_BRANCH}/data`;
const API_BASE = "https://api.github.com";
const MAX_FILE_BYTES = 200 * 1024 * 1024;
const NETWORK_TIMEOUT_MS = 120_000;
const UPLOAD_TIMEOUT_MS = 5 * 60_000;
const PUBLISH_LOCK_BRANCH = "studioforge-publish-lock";
const PUBLISH_LOCK_TTL_MS = 15 * 60_000;
const PUBLISH_LOCK_WAIT_MS = 3 * 60_000;
const PUBLISH_LOCK_POLL_MS = 4_000;
const APPLICATION_SUPPORT = process.platform === "darwin"
  ? path.join(os.homedir(), "Library", "Application Support")
  : "";
const LOCAL_APP_DATA = process.env.LOCALAPPDATA || APPLICATION_SUPPORT || path.join(os.homedir(), "AppData", "Local");
const ROAMING_APP_DATA = process.env.APPDATA || APPLICATION_SUPPORT || path.join(os.homedir(), "AppData", "Roaming");
const SAFE_META_NUMBERS = [
  "steps",
  "loss",
  "scenes",
  "valLoss",
  "bestStep",
  "imageIou",
  "textIou",
  "unetImageIou",
  "modelRevision",
];
const SAFE_META_TEXT = ["styles", "image", "texture", "ensemble", "frame"];
const SAFE_BOOLEANS = ["texturePrior", "textVolume", "textCoarse", "textFeat"];
const SAFE_TOP_LEVEL_NUMBERS = ["grid", "colourGrid", "hidden", "embed", "subwords", "weightCount", "coarseScale"];
const GITHUB_ATTEMPTS = 3;
const RETRY_BASE_MS = 1_500;
const MAX_RETRY_DELAY_MS = 30_000;
/** A new model uploads under this name first, so clients never see a missing own-model.json. */
const STAGING_MODEL_NAME = "own-model.json.staging";

/** GitHub and network failures that are safe to retry with the same request. */
export function retryableStatus(status) {
  return status === 408 || status === 425 || status === 429 || status === 500
    || status === 502 || status === 503 || status === 504;
}

/**
 * Wait before retry `attempt` (1-based). A numeric Retry-After (seconds) or HTTP date is honored,
 * capped so one rate-limit reply cannot stall the publisher for minutes.
 */
export function retryDelayMs(attempt, retryAfter = "", now = Date.now()) {
  const count = Math.max(1, Math.floor(Number(attempt) || 1));
  const base = RETRY_BASE_MS * 2 ** Math.min(6, count - 1);
  let asked = 0;
  if (typeof retryAfter === "number" && Number.isFinite(retryAfter)) {
    asked = retryAfter * 1_000;
  } else if (typeof retryAfter === "string" && retryAfter.trim()) {
    const seconds = Number(retryAfter.trim());
    if (Number.isFinite(seconds)) {
      asked = seconds * 1_000;
    } else {
      const at = Date.parse(retryAfter);
      if (Number.isFinite(at)) asked = at - now;
    }
  }
  return Math.min(MAX_RETRY_DELAY_MS, Math.max(base, Math.max(0, asked)));
}

class HttpError extends Error {
  constructor(message, status = 0, retryAfter = "") {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

function isRetryableError(error) {
  if (error instanceof HttpError) return error.status === 0 || retryableStatus(error.status);
  // Fetch network errors and timeouts have no HTTP status.
  return true;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function sha256(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

export function weightsDigest(model) {
  return crypto.createHash("sha256").update(String(model?.weights ?? "")).digest("hex");
}

function finiteNumber(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function shortText(value) {
  return typeof value === "string" && value.length <= 200 ? value : undefined;
}

/**
 * Publish only the fields the model needs to run and the aggregate metrics the dashboard shows.
 * A local training file can contain the prompt someone used, a path or a timestamp; none of that
 * belongs in a public payload.
 */
export function sanitizeModelForPublish(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("The local model is not an object.");
  const model = raw;
  const out = { trained: true };
  const version = finiteNumber(model.version);
  out.version = version ?? 1;
  if (typeof model.arch === "string" && model.arch.length <= 40) out.arch = model.arch;

  for (const key of SAFE_TOP_LEVEL_NUMBERS) {
    const value = finiteNumber(model[key]);
    if (value !== undefined) out[key] = value;
  }
  // These flags change the spatial layout or texture path, so dropping them would make a
  // version-7/8 checkpoint fail validation after upload.
  for (const key of SAFE_BOOLEANS) {
    if (typeof model[key] === "boolean") out[key] = model[key];
  }
  if (Array.isArray(model.vocab)) out.vocab = model.vocab;
  if (typeof model.weights === "string") out.weights = model.weights;
  if (Array.isArray(model.heads)) {
    out.heads = model.heads.map((head) => ({
      style: head?.style,
      grid: head?.grid,
      colourGrid: head?.colourGrid,
    }));
  }
  if (model.image && typeof model.image === "object") {
    out.image = {
      size: model.image.size,
      ...(model.image.channels === undefined ? {} : { channels: model.image.channels }),
    };
  }
  if (model.texture && typeof model.texture === "object") {
    out.texture = { width: model.texture.width, height: model.texture.height };
  }

  const meta = {};
  for (const key of SAFE_META_NUMBERS) {
    const value = finiteNumber(model.meta?.[key]);
    if (value !== undefined) meta[key] = value;
  }
  for (const key of SAFE_META_TEXT) {
    const value = shortText(model.meta?.[key]);
    if (value !== undefined) meta[key] = value;
  }
  if (typeof model.meta?.ema === "boolean") meta.ema = model.meta.ema;
  meta.source = "community contribution";
  out.meta = meta;
  return out;
}

/** Versions are UTC dates with a same-day counter: 2026.11.22.1, then .2. */
export function nextPublishedVersion(previous, now = new Date()) {
  const date = [
    now.getUTCFullYear(),
    String(now.getUTCMonth() + 1).padStart(2, "0"),
    String(now.getUTCDate()).padStart(2, "0"),
  ].join(".");
  const match = /^(\d{4})\.(\d{2})\.(\d{2})\.(\d+)$/.exec(String(previous ?? ""));
  if (match && `${match[1]}.${match[2]}.${match[3]}` === date) {
    return `${date}.${Number(match[4]) + 1}`;
  }
  return `${date}.1`;
}

function validationAllows(current, candidate) {
  const currentRevision = finiteNumber(current?.meta?.modelRevision) ?? 0;
  const candidateRevision = finiteNumber(candidate?.meta?.modelRevision) ?? 0;
  if (candidateRevision > currentRevision) return true;
  const currentLoss = finiteNumber(current?.meta?.valLoss);
  const candidateLoss = finiteNumber(candidate?.meta?.valLoss);
  if (currentLoss === undefined || candidateLoss === undefined) return true;
  return candidateLoss <= currentLoss + 0.002;
}

export function decidePublication(remote, candidate) {
  if (!remote || !candidate) return { allowed: false, reason: "Both a current and a candidate model are required." };
  if (weightsDigest(remote) === weightsDigest(candidate)) {
    return { allowed: false, reason: "These weights are already published." };
  }

  const remoteArch = remote.arch ?? "mlp";
  const candidateArch = candidate.arch ?? "mlp";
  const remoteSteps = finiteNumber(remote.meta?.steps) ?? 0;
  const candidateSteps = finiteNumber(candidate.meta?.steps) ?? 0;
  const remoteScore = finiteNumber(remote.meta?.imageIou);
  const candidateScore = finiteNumber(candidate.meta?.imageIou);
  const remoteText = finiteNumber(remote.meta?.textIou);
  const candidateText = finiteNumber(candidate.meta?.textIou);
  const remoteRevision = finiteNumber(remote.meta?.modelRevision) ?? 0;
  const candidateRevision = finiteNumber(candidate.meta?.modelRevision) ?? 0;

  if (!validationAllows(remote, candidate)) {
    return { allowed: false, reason: "The candidate's held-out validation loss is worse than the published model's." };
  }

  if (remoteArch !== candidateArch) {
    if (candidateScore === undefined || remoteScore === undefined || candidateScore < remoteScore + 0.005) {
      return {
        allowed: false,
        reason: "A different architecture must beat the published held-out image IoU by at least 0.005.",
      };
    }
    return {
      allowed: true,
      reason: `new architecture with image IoU ${candidateScore.toFixed(4)} vs ${remoteScore.toFixed(4)}`,
    };
  }

  const moreSteps = candidateSteps >= remoteSteps + 500;
  const betterScore = candidateScore !== undefined && remoteScore !== undefined
    && candidateScore >= remoteScore + 0.002;
  const betterText = candidateText !== undefined && remoteText !== undefined
    && candidateText >= remoteText + 0.005
    && (candidateScore === undefined || remoteScore === undefined || candidateScore >= remoteScore - 0.002);
  const newerRevision = candidateRevision > remoteRevision
    && Number(remote.grid) === Number(candidate.grid);
  if (!moreSteps && !betterScore && !betterText && !newerRevision) {
    return {
      allowed: false,
      reason: `needs +500 steps, +0.002 image IoU, +0.005 text IoU, or a newer model revision; candidate has ${candidateSteps.toLocaleString()} steps, image IoU ${candidateScore === undefined ? "no score" : candidateScore.toFixed(4)}, text IoU ${candidateText === undefined ? "no score" : candidateText.toFixed(4)}, revision ${candidateRevision}.`,
    };
  }
  if (candidateScore !== undefined && remoteScore !== undefined && candidateScore < remoteScore - 0.002) {
    return { allowed: false, reason: "The candidate's held-out image IoU is worse than the published model's." };
  }
  if (candidateText !== undefined && remoteText !== undefined && candidateText < remoteText - 0.003) {
    return { allowed: false, reason: "The candidate's held-out text IoU is worse than the published model's." };
  }
  const progress = candidateSteps - remoteSteps;
  return {
    allowed: true,
    reason: `${progress >= 0 ? "+" : ""}${progress.toLocaleString()} steps, revision ${candidateRevision}${newerRevision ? ` (was ${remoteRevision})` : ""}, text IoU ${candidateText === undefined ? "unrecorded" : candidateText.toFixed(4)}, image IoU ${candidateScore === undefined ? "unrecorded" : candidateScore.toFixed(4)}`,
  };
}

/** Replace only own-model.json; the public text model and silhouette field stay untouched. */
export function buildPublishedManifest(previous, ownModel, version, publishedAt) {
  const files = new Map((previous?.files ?? []).map((file) => [file.name, { ...file }]));
  for (const name of PUBLISHED_FILE_NAMES) {
    if (!files.has(name)) throw new Error(`The current public manifest is missing ${name}.`);
  }
  files.set("own-model.json", {
    name: "own-model.json",
    sha256: ownModel.sha256,
    size: ownModel.size,
  });
  return {
    version,
    publishedAt,
    files: PUBLISHED_FILE_NAMES.map((name) => files.get(name)),
  };
}

function modelCandidates() {
  return [
    path.join(LOCAL_APP_DATA, "StudioForge", "contribute", "own-model.json"),
    path.join(LOCAL_APP_DATA, "StudioForge", "trainer", "own-model.json"),
    path.join(ROAMING_APP_DATA, "StudioForge AI", "own-model", "model.json"),
  ];
}

function chooseModel(explicitPath) {
  if (explicitPath) {
    const resolved = path.resolve(explicitPath);
    if (!fs.existsSync(resolved)) throw new Error(`Model file not found: ${resolved}`);
    return resolved;
  }
  const found = modelCandidates()
    .filter((file) => fs.existsSync(file))
    .map((file) => ({ file, mtime: fs.statSync(file).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
  if (!found.length) {
    throw new Error("No local model found. Pass --model <path> to choose one.");
  }
  return found[0].file;
}

function parseArgs(argv) {
  const args = { write: false, release: false, model: "", help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--write") args.write = true;
    else if (arg === "--release") args.release = true;
    else if (arg === "--model") {
      const value = argv[index + 1];
      if (!value) throw new Error("--model needs a file path.");
      args.model = value;
      index += 1;
    } else if (arg === "--help" || arg === "-h") args.help = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return args;
}

function usage() {
  return [
    "Publish a locally trained StudioForge model to other users.",
    "",
    "  npm run publish:model -- [--model <path>] [--release] [--write]",
    "",
    "Without --write it downloads the current public manifest and prints the decision only.",
    "With --release it replaces the assets on the live GitHub Release instead of committing a new",
    "model to main. The automatic publisher uses this mode so every training pass can be published",
    "without growing repository history.",
    "",
    "With --write it needs a GitHub token with Contents: read and write on",
    `${TRAINED_DATA_REPOSITORY}. Set STUDIOFORGE_PUBLISH_TOKEN or GITHUB_TOKEN,`,
    "or sign in to github.com with git's credential helper.",
    "",
    "The publisher verifies the model, strips prompt/path/timestamp metadata, and checks that the",
    "candidate is newer or measurably better. End-user training has no upload path.",
  ].join("\n");
}

async function fetchBuffer(url, headers = {}, timeout = NETWORK_TIMEOUT_MS) {
  const response = await fetch(url, {
    cache: "no-store",
    redirect: "follow",
    signal: AbortSignal.timeout(timeout),
    headers,
  });
  if (!response.ok) throw new Error(`${response.status} ${response.statusText} from ${url}`);
  const length = Number(response.headers.get("content-length") ?? "");
  if (Number.isFinite(length) && length > MAX_FILE_BYTES) throw new Error(`File is larger than the allowed limit: ${url}`);
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length > MAX_FILE_BYTES) throw new Error(`File is larger than the allowed limit: ${url}`);
  return buffer;
}

function authorisationToken({ required = true } = {}) {
  const direct = process.env.STUDIOFORGE_PUBLISH_TOKEN?.trim()
    || process.env.GITHUB_TOKEN?.trim()
    || process.env.GH_TOKEN?.trim();
  if (direct) return direct;
  try {
    const credential = execFileSync("git", ["credential", "fill"], {
      input: "protocol=https\nhost=github.com\n\n",
      encoding: "utf8",
      stdio: ["pipe", "pipe", "ignore"],
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
    const password = credential.split(/\r?\n/).find((line) => line.startsWith("password="));
    if (password && password.length > "password=".length) return password.slice("password=".length);
  } catch {
    // Fall through to the actionable error below.
  }
  if (!required) return "";
  throw new Error(
    "No GitHub token found. Set STUDIOFORGE_PUBLISH_TOKEN or GITHUB_TOKEN to a token with "
    + `Contents: read and write on ${TRAINED_DATA_REPOSITORY}, or sign in with git credential for github.com.`,
  );
}

function githubErrorDetail(text) {
  try {
    const parsed = JSON.parse(text);
    return typeof parsed?.message === "string" ? parsed.message : text.slice(0, 300);
  } catch {
    return text.slice(0, 300);
  }
}

async function github(pathname, token, init = {}) {
  const method = String(init.method ?? "GET").toUpperCase();
  // Reads are safe to repeat. Writes stay single-shot so a retry cannot create a second commit.
  const attempts = method === "GET" ? GITHUB_ATTEMPTS : 1;
  const headers = {
    Accept: "application/vnd.github+json",
    "Content-Type": "application/json",
    "User-Agent": "studioforge-trained-data-publisher",
    "X-GitHub-Api-Version": "2022-11-28",
    ...(init.headers ?? {}),
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  for (let attempt = 1; ; attempt += 1) {
    let response;
    try {
      response = await fetch(`${API_BASE}${pathname}`, {
        ...init,
        signal: AbortSignal.timeout(NETWORK_TIMEOUT_MS),
        headers,
      });
    } catch (error) {
      if (attempt < attempts) {
        await sleep(retryDelayMs(attempt));
        continue;
      }
      throw error;
    }
    const text = await response.text();
    if (response.ok) return text ? JSON.parse(text) : null;
    const message = `GitHub ${method} ${pathname} failed (${response.status}): ${githubErrorDetail(text)}`;
    const retryAfter = response.headers.get("retry-after") ?? "";
    if (attempt < attempts && retryableStatus(response.status)) {
      await sleep(retryDelayMs(attempt, retryAfter));
      continue;
    }
    throw new HttpError(message, response.status, retryAfter);
  }
}

async function fetchReleaseAsset(asset, token) {
  const headers = {
    Accept: "application/octet-stream",
    "User-Agent": "studioforge-trained-data-publisher",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
  try {
    return await fetchBuffer(asset.url, headers);
  } catch {
    return fetchBuffer(asset.browser_download_url);
  }
}

function verifyFileBytes(buffer, expected, name) {
  if (buffer.length !== expected.size || sha256(buffer) !== expected.sha256) {
    throw new Error(`The public ${name} does not match its manifest; refusing to build on it.`);
  }
}

async function loadRawState(parseManifest, parseModel, validateModel) {
  const manifestBuffer = await fetchBuffer(`${RAW_BASE}/manifest.json?cache=${Date.now()}`);
  const manifest = parseManifest(JSON.parse(manifestBuffer.toString("utf8")));
  const entry = manifest.files.find((file) => file.name === "own-model.json");
  const modelBuffer = await fetchBuffer(`${RAW_BASE}/own-model.json?cache=${Date.now()}`);
  verifyFileBytes(modelBuffer, entry, "own-model.json");
  return {
    source: "main",
    manifest,
    manifestBuffer,
    modelBuffer,
    model: validateModel(parseModel(modelBuffer.toString("utf8"))),
  };
}

async function latestRelease(token) {
  const release = await github(`/repos/${TRAINED_DATA_REPOSITORY}/releases/latest`, token);
  if (!release?.id) throw new Error("GitHub did not return the latest trained-data release.");
  return release;
}

async function lockRef(token) {
  try {
    return await github(`/repos/${TRAINED_DATA_REPOSITORY}/git/ref/heads/${PUBLISH_LOCK_BRANCH}`, token);
  } catch (error) {
    if (/\b404\b/.test(error instanceof Error ? error.message : String(error))) return null;
    throw error;
  }
}

async function publishLockAgeMs(lock, token) {
  const sha = lock?.object?.sha;
  if (typeof sha !== "string" || !sha) return 0;
  const commit = await github(`/repos/${TRAINED_DATA_REPOSITORY}/git/commits/${sha}`, token);
  const created = Date.parse(commit?.committer?.date ?? commit?.author?.date ?? "");
  return Number.isFinite(created) ? Math.max(0, Date.now() - created) : 0;
}

async function createPublishLock(token) {
  const repoPath = `/repos/${TRAINED_DATA_REPOSITORY}`;
  const head = await github(`${repoPath}/git/ref/heads/${TRAINED_DATA_BRANCH}`, token);
  const headSha = head?.object?.sha;
  if (typeof headSha !== "string") throw new Error("GitHub did not return the main commit for the publish lock.");
  const headCommit = await github(`${repoPath}/git/commits/${headSha}`, token);
  const tree = headCommit?.tree?.sha;
  if (typeof tree !== "string") throw new Error("GitHub did not return the main tree for the publish lock.");
  // A ref points at a commit, not a timestamp. Use a fresh commit object so a crashed publisher's
  // lock can be aged out without mistaking an old main commit for an old lock.
  const marker = await github(`${repoPath}/git/commits`, token, {
    method: "POST",
    body: JSON.stringify({
      message: `StudioForge publish lock ${new Date().toISOString()} ${crypto.randomBytes(4).toString("hex")}`,
      tree,
      parents: [headSha],
    }),
  });
  const sha = marker?.sha;
  if (typeof sha !== "string") throw new Error("GitHub did not create the publish lock marker.");
  await github(`${repoPath}/git/refs`, token, {
    method: "POST",
    body: JSON.stringify({ ref: `refs/heads/${PUBLISH_LOCK_BRANCH}`, sha }),
  });
  return sha;
}

async function deletePublishLock(token) {
  try {
    await github(`/repos/${TRAINED_DATA_REPOSITORY}/git/refs/heads/${PUBLISH_LOCK_BRANCH}`, token, { method: "DELETE" });
  } catch (error) {
    if (/\b404\b/.test(error instanceof Error ? error.message : String(error))) return;
    throw error;
  }
}

/**
 * One live release has one set of fixed asset names, so two publishers must never replace them at
 * the same time. A repo-side ref gives every training PC a shared lock, and the publisher reads the
 * live release again after acquiring it so the second trainer compares against the first's result.
 */
async function acquirePublishLock(token) {
  const deadline = Date.now() + PUBLISH_LOCK_WAIT_MS;
  let waited = false;
  for (;;) {
    const existing = await lockRef(token);
    if (existing) {
      const age = await publishLockAgeMs(existing, token);
      if (age > PUBLISH_LOCK_TTL_MS) {
        await deletePublishLock(token);
        continue;
      }
      if (Date.now() >= deadline) {
        throw new Error("Another trainer is still publishing; timed out waiting for the live-release lock.");
      }
      if (!waited) console.log("Another trainer is publishing; waiting for the live-release lock.\n");
      waited = true;
      await sleep(PUBLISH_LOCK_POLL_MS);
      continue;
    }
    try {
      return await createPublishLock(token);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/already exists|\b422\b/i.test(message)) {
        if (Date.now() >= deadline) {
          throw new Error("Another trainer is still publishing; timed out waiting for the live-release lock.");
        }
        if (!waited) console.log("Another trainer is publishing; waiting for the live-release lock.\n");
        waited = true;
        await sleep(PUBLISH_LOCK_POLL_MS);
        continue;
      }
      throw error;
    }
  }
}

async function loadReleaseState(release, token, parseManifest, parseModel, validateModel) {
  const assets = new Map((release.assets ?? []).map((asset) => [asset.name, asset]));
  const manifestAsset = assets.get("manifest.json");
  if (!manifestAsset) return null;
  const manifestBuffer = await fetchReleaseAsset(manifestAsset, token);
  const manifest = parseManifest(JSON.parse(manifestBuffer.toString("utf8")));
  const entry = manifest.files.find((file) => file.name === "own-model.json");
  const modelAsset = assets.get("own-model.json");
  if (!modelAsset) {
    return { source: `release ${release.tag_name}`, manifest, manifestBuffer, modelBuffer: null, model: null, assets };
  }
  const modelBuffer = await fetchReleaseAsset(modelAsset, token);
  verifyFileBytes(modelBuffer, entry, "own-model.json");
  return {
    source: `release ${release.tag_name}`,
    manifest,
    manifestBuffer,
    modelBuffer,
    model: validateModel(parseModel(modelBuffer.toString("utf8"))),
    assets,
  };
}

function assetMatches(asset, entry) {
  if (!asset || asset.size !== entry.size) return false;
  const digest = typeof asset.digest === "string" ? asset.digest.replace(/^sha256:/, "") : "";
  if (digest && digest !== entry.sha256) return false;
  return true;
}

function localPublishedFile(name) {
  if (name === "text-model.json") return path.join(ROAMING_APP_DATA, "StudioForge AI", "trained-data", "text-model.json");
  if (name === "own-field.bin") return path.join(ROAMING_APP_DATA, "StudioForge AI", "own-field.bin");
  return "";
}

async function loadPublishedFile(name, entry) {
  const local = localPublishedFile(name);
  if (local && fs.existsSync(local)) {
    const buffer = fs.readFileSync(local);
    if (buffer.length === entry.size && sha256(buffer) === entry.sha256) return buffer;
  }
  const buffer = await fetchBuffer(`${RAW_BASE}/${encodeURIComponent(name)}?cache=${Date.now()}`);
  verifyFileBytes(buffer, entry, name);
  return buffer;
}

async function uploadAsset(release, token, name, buffer, contentType) {
  const base = String(release.upload_url ?? "").replace(/\{.*$/, "");
  if (!base) throw new Error("The live release has no asset upload URL.");
  const response = await fetch(`${base}?name=${encodeURIComponent(name)}`, {
    method: "POST",
    signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "Content-Type": contentType,
      "Content-Length": String(buffer.length),
      "User-Agent": "studioforge-trained-data-publisher",
      "X-GitHub-Api-Version": "2022-11-28",
    },
    body: buffer,
  });
  const text = await response.text();
  if (!response.ok) {
    throw new HttpError(
      `Uploading ${name} failed (${response.status}): ${githubErrorDetail(text)}`,
      response.status,
      response.headers.get("retry-after") ?? "",
    );
  }
  return text ? JSON.parse(text) : null;
}

/** True when an uploaded asset already holds these exact bytes (digest or size when no digest). */
function assetHasBytes(asset, buffer) {
  if (!asset || Number(asset.size) !== buffer.length) return false;
  const digest = typeof asset.digest === "string" ? asset.digest.replace(/^sha256:/, "") : "";
  return !digest || digest === sha256(buffer);
}

/**
 * Upload with retries. A timed-out upload can still land on GitHub, so before a retry the asset
 * list is read again: matching bytes are reused, and a partial upload with the same name is removed.
 */
async function uploadAssetWithRetry(release, token, name, buffer, contentType) {
  let lastError = null;
  let current = release;
  for (let attempt = 1; attempt <= GITHUB_ATTEMPTS; attempt += 1) {
    if (attempt > 1) {
      current = await latestRelease(token).catch(() => current);
      const existing = (current.assets ?? []).find((asset) => asset.name === name);
      if (existing) {
        if (assetHasBytes(existing, buffer)) return existing;
        await deleteAsset(existing, token).catch(() => undefined);
      }
    }
    try {
      const uploaded = await uploadAsset(current, token, name, buffer, contentType);
      if (uploaded) return uploaded;
      lastError = new Error(`Uploading ${name} returned no asset.`);
    } catch (error) {
      lastError = error;
      if (!isRetryableError(error)) throw error;
    }
    if (attempt < GITHUB_ATTEMPTS) {
      await sleep(retryDelayMs(attempt, lastError instanceof HttpError ? lastError.retryAfter : ""));
    }
  }
  throw lastError;
}

async function renameAsset(asset, name, token) {
  const renamed = await github(`/repos/${TRAINED_DATA_REPOSITORY}/releases/assets/${asset.id}`, token, {
    method: "PATCH",
    body: JSON.stringify({ name }),
  });
  return renamed && typeof renamed.id === "number" ? renamed : { ...asset, name };
}

/**
 * Replace a large shared file through a staging name so its live name is never missing. If the
 * rename fails, the previous bytes are uploaded back before the error is returned.
 */
async function replaceSharedAsset({ release, token, assets, name, buffer }) {
  const stagingName = `${name}.staging`;
  const stale = assets.get(stagingName);
  if (stale) {
    await deleteAsset(stale, token);
    assets.delete(stagingName);
  }
  const staging = await uploadAssetWithRetry(release, token, stagingName, buffer, "application/octet-stream");
  if (!assetHasBytes(staging, buffer)) {
    await deleteAsset(staging, token).catch(() => undefined);
    throw new Error(`Uploading ${name} did not verify on GitHub; the previous file was kept.`);
  }
  const existing = assets.get(name);
  let previousBytes = null;
  if (existing) {
    try {
      previousBytes = await fetchReleaseAsset(existing, token);
    } catch {
      previousBytes = null;
    }
    await deleteAsset(existing, token);
    assets.delete(name);
  }
  try {
    const renamed = await renameAsset(staging, name, token);
    assets.set(name, renamed);
    return renamed;
  } catch (error) {
    if (previousBytes) {
      try {
        const restored = await uploadAssetWithRetry(release, token, name, previousBytes, "application/octet-stream");
        assets.set(name, restored);
      } catch {
        // The next publisher run reseeds a missing shared file from the manifest.
      }
    }
    await deleteAsset(staging, token).catch(() => undefined);
    throw error;
  }
}

async function deleteAsset(asset, token) {
  if (!asset?.id) return;
  await github(`/repos/${TRAINED_DATA_REPOSITORY}/releases/assets/${asset.id}`, token, { method: "DELETE" });
}

export async function publishReleaseAssets({
  release,
  token,
  state,
  manifest,
  manifestBuffer,
  modelBuffer,
  parseManifest,
  parseModel,
  validateModel,
}) {
  const assets = new Map((release.assets ?? []).map((asset) => [asset.name, asset]));
  const entries = new Map(manifest.files.map((file) => [file.name, file]));

  // Keep the two large shared files untouched when they already match the manifest.
  for (const name of ["text-model.json", "own-field.bin"]) {
    const entry = entries.get(name);
    if (assetMatches(assets.get(name), entry)) continue;
    const buffer = await loadPublishedFile(name, entry);
    await replaceSharedAsset({ release, token, assets, name, buffer });
  }

  let oldModelRemoved = false;
  let oldManifestRemoved = false;

  // Put the previous verified release back after a failed swap. The old manifest and model are
  // kept in memory, so a failed upload or rename does not leave other installs on a missing file.
  const rollback = async () => {
    const problems = [];
    try {
      const freshRelease = await latestRelease(token);
      const fresh = new Map((freshRelease.assets ?? []).map((asset) => [asset.name, asset]));
      const staging = fresh.get(STAGING_MODEL_NAME);
      if (staging) {
        await deleteAsset(staging, token);
        fresh.delete(STAGING_MODEL_NAME);
      }
      if (oldModelRemoved) {
        const current = fresh.get("own-model.json");
        if (current) {
          await deleteAsset(current, token);
          fresh.delete("own-model.json");
        }
        if (state.modelBuffer) {
          try {
            const restored = await uploadAssetWithRetry(freshRelease, token, "own-model.json", state.modelBuffer, "application/octet-stream");
            if (restored) fresh.set("own-model.json", restored);
          } catch (error) {
            problems.push(`model: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
      }
      if (oldManifestRemoved) {
        const current = fresh.get("manifest.json");
        if (current) {
          await deleteAsset(current, token);
          fresh.delete("manifest.json");
        }
        if (state.manifestBuffer) {
          try {
            const restored = await uploadAssetWithRetry(freshRelease, token, "manifest.json", state.manifestBuffer, "application/json");
            if (restored) fresh.set("manifest.json", restored);
          } catch (error) {
            problems.push(`manifest: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
      }
    } catch (error) {
      problems.push(error instanceof Error ? error.message : String(error));
    }
    return problems;
  };

  try {
    // Upload the new model under a staging name first, so the live own-model.json stays in place
    // until a complete copy exists on GitHub. Delete-then-upload left a window where every client
    // got a 404 for the model.
    const staleStaging = assets.get(STAGING_MODEL_NAME);
    if (staleStaging) {
      await deleteAsset(staleStaging, token);
      assets.delete(STAGING_MODEL_NAME);
    }
    const staging = await uploadAssetWithRetry(release, token, STAGING_MODEL_NAME, modelBuffer, "application/octet-stream");
    if (!assetHasBytes(staging, modelBuffer)) {
      await deleteAsset(staging, token).catch(() => undefined);
      throw new Error("The uploaded model did not verify on GitHub; the live release was not changed.");
    }
    if (assets.has("own-model.json")) {
      await deleteAsset(assets.get("own-model.json"), token);
      assets.delete("own-model.json");
    }
    oldModelRemoved = true;
    const renamed = await renameAsset(staging, "own-model.json", token);
    assets.set("own-model.json", renamed);

    // The manifest goes last. While the old manifest is live, a client that fetches the new model
    // fails its checksum and keeps its installed copy; it never jumps to an older raw manifest.
    if (assets.has("manifest.json")) {
      await deleteAsset(assets.get("manifest.json"), token);
      assets.delete("manifest.json");
    }
    oldManifestRemoved = true;
    const uploadedManifest = await uploadAssetWithRetry(release, token, "manifest.json", manifestBuffer, "application/json");
    assets.set("manifest.json", uploadedManifest);

    const verifiedRelease = await latestRelease(token);
    const verifiedAssets = new Map((verifiedRelease.assets ?? []).map((asset) => [asset.name, asset]));
    const verifiedManifestAsset = verifiedAssets.get("manifest.json");
    const verifiedModelAsset = verifiedAssets.get("own-model.json");
    if (!verifiedManifestAsset || !verifiedModelAsset) throw new Error("The release is missing its manifest or model after upload.");
    const verifiedManifest = parseManifest(JSON.parse((await fetchReleaseAsset(verifiedManifestAsset, token)).toString("utf8")));
    const entry = verifiedManifest.files.find((file) => file.name === "own-model.json");
    const verifiedModel = await fetchReleaseAsset(verifiedModelAsset, token);
    verifyFileBytes(verifiedModel, entry, "own-model.json");
    validateModel(parseModel(verifiedModel.toString("utf8")));
    if (verifiedManifest.version !== manifest.version || sha256(verifiedModel) !== sha256(modelBuffer)) {
      throw new Error("The live release did not verify after upload; inspect it before retrying.");
    }
    return { release: verifiedRelease, manifest: verifiedManifest };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    const problems = await rollback();
    if (problems.length) {
      throw new Error(`${detail} The live release could not be fully restored (${problems.join("; ")}); inspect it before retrying.`);
    }
    if (!oldModelRemoved && !oldManifestRemoved) {
      throw new Error(`${detail} The live release was not changed.`);
    }
    throw new Error(`${detail} The previous live release was restored.`);
  }
}

function describe(model) {
  const steps = Number(model?.meta?.steps);
  const iou = Number(model?.meta?.imageIou);
  const loss = Number(model?.meta?.valLoss);
  return [
    `${Number.isFinite(steps) ? steps.toLocaleString() : "?"} steps`,
    `image IoU ${Number.isFinite(iou) ? iou.toFixed(4) : "unrecorded"}`,
    `val loss ${Number.isFinite(loss) ? loss.toFixed(4) : "unrecorded"}`,
  ].join(" · ");
}

async function publishAtomically({ token, manifestBuffer, modelBuffer, version }) {
  const repoPath = `/repos/${TRAINED_DATA_REPOSITORY}`;
  const head = await github(`${repoPath}/git/ref/heads/${TRAINED_DATA_BRANCH}`, token);
  const headSha = head?.object?.sha;
  if (typeof headSha !== "string") throw new Error("GitHub did not return the current main commit.");
  const headCommit = await github(`${repoPath}/git/commits/${headSha}`, token);
  const treeSha = headCommit?.tree?.sha;
  if (typeof treeSha !== "string") throw new Error("GitHub did not return the current main tree.");

  const [modelBlob, manifestBlob] = await Promise.all([
    github(`${repoPath}/git/blobs`, token, {
      method: "POST",
      body: JSON.stringify({ content: modelBuffer.toString("base64"), encoding: "base64" }),
    }),
    github(`${repoPath}/git/blobs`, token, {
      method: "POST",
      body: JSON.stringify({ content: manifestBuffer.toString("base64"), encoding: "base64" }),
    }),
  ]);
  if (typeof modelBlob?.sha !== "string" || typeof manifestBlob?.sha !== "string") {
    throw new Error("GitHub did not return blob IDs.");
  }

  const tree = await github(`${repoPath}/git/trees`, token, {
    method: "POST",
    body: JSON.stringify({
      base_tree: treeSha,
      tree: [
        { path: "data/own-model.json", mode: "100644", type: "blob", sha: modelBlob.sha },
        { path: "data/manifest.json", mode: "100644", type: "blob", sha: manifestBlob.sha },
      ],
    }),
  });
  const commit = await github(`${repoPath}/git/commits`, token, {
    method: "POST",
    body: JSON.stringify({
      message: `Publish trained model ${version}`,
      tree: tree?.sha,
      parents: [headSha],
    }),
  });
  if (typeof commit?.sha !== "string") throw new Error("GitHub did not create the publish commit.");
  await github(`${repoPath}/git/refs/heads/${TRAINED_DATA_BRANCH}`, token, {
    method: "PATCH",
    body: JSON.stringify({ sha: commit.sha, force: false }),
  });

  const check = await github(`${repoPath}/contents/data/manifest.json?ref=${encodeURIComponent(commit.sha)}`, token);
  const published = Buffer.from(String(check?.content ?? ""), "base64").toString("utf8");
  const parsed = JSON.parse(published);
  const ownModel = parsed?.files?.find?.((file) => file?.name === "own-model.json");
  if (parsed?.version !== version || ownModel?.sha256 !== sha256(modelBuffer) || ownModel?.size !== modelBuffer.length) {
    throw new Error(`Commit ${commit.sha} was created but its manifest did not verify; inspect the repository before retrying.`);
  }
  return commit.sha;
}

async function rawPublish({ args, localBytes, localModel, modules }) {
  const manifestUrl = `${RAW_BASE}/manifest.json?cache=${Date.now()}`;
  const remoteManifestText = (await fetchBuffer(manifestUrl)).toString("utf8");
  const { parseTrainedDataManifest, parseModelFile, validateModel } = modules;
  const remoteManifest = parseTrainedDataManifest(JSON.parse(remoteManifestText));
  const remoteEntry = remoteManifest.files.find((file) => file.name === "own-model.json");
  const remoteBytes = await fetchBuffer(`${RAW_BASE}/own-model.json?cache=${Date.now()}`);
  verifyFileBytes(remoteBytes, remoteEntry, "own-model.json");
  const remoteModel = validateModel(parseModelFile(remoteBytes.toString("utf8")));
  const decision = decidePublication(remoteModel, localModel);
  const version = nextPublishedVersion(remoteManifest.version);
  const nextManifest = buildPublishedManifest(
    remoteManifest,
    { sha256: sha256(localBytes), size: localBytes.length },
    version,
    new Date().toISOString(),
  );
  const nextManifestBytes = Buffer.from(`${JSON.stringify(nextManifest, null, 2)}\n`, "utf8");
  parseTrainedDataManifest(JSON.parse(nextManifestBytes.toString("utf8")));

  console.log("StudioForge trained-data publisher\n");
  console.log(`Repository  ${TRAINED_DATA_REPOSITORY}`);
  console.log(`Mode        ${args.write ? "PUBLISH TO MAIN" : "dry run (main)"}`);
  console.log(`Candidate   ${describe(localModel)}`);
  console.log(`Published   ${describe(remoteModel)}`);
  console.log(`Manifest    ${remoteManifest.version} -> ${version}`);
  console.log(`Metadata    ${JSON.stringify(localModel.meta)}`);
  console.log(`Decision    ${decision.allowed ? "publish" : "refuse"} — ${decision.reason}`);

  if (!decision.allowed) {
    if (args.write) throw new Error(decision.reason);
    console.log("\nNo changes written.");
    return;
  }
  if (!args.write) {
    console.log("\nNo changes written. Re-run with --write to publish.");
    return;
  }

  const token = authorisationToken();
  const commit = await publishAtomically({
    token,
    manifestBuffer: nextManifestBytes,
    modelBuffer: localBytes,
    version,
  });
  console.log(`\nPublished ${version} in commit ${commit}.`);
  console.log("Other installs pick it up from the public manifest on their next automatic check.");
}

async function releasePublish({ args, localBytes, localModel, modules }) {
  const token = args.write ? authorisationToken() : authorisationToken({ required: false });
  let locked = false;
  if (args.write) {
    await acquirePublishLock(token);
    locked = true;
    console.log("Publish lock acquired.\n");
  }
  try {
    await releasePublishLocked({ args, localBytes, localModel, modules, token });
  } finally {
    if (locked) {
      try {
        await deletePublishLock(token);
        console.log("Publish lock released.");
      } catch (error) {
        // The lock expires after fifteen minutes even if GitHub refuses the delete.
        console.log(`Could not release the publish lock: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
}

async function releasePublishLocked({ args, localBytes, localModel, modules, token }) {
  const { parseTrainedDataManifest, parseModelFile, validateModel } = modules;
  const release = await latestRelease(token);
  let state = await loadReleaseState(release, token, parseTrainedDataManifest, parseModelFile, validateModel);
  let seed = !state;
  if (!state) {
    state = await loadRawState(parseTrainedDataManifest, parseModelFile, validateModel);
    seed = true;
  } else if (!state.model) {
    // A previous update removed the old model and failed before the new one landed. Use the raw
    // main model as the comparison base and reseed all assets.
    state = await loadRawState(parseTrainedDataManifest, parseModelFile, validateModel);
    seed = true;
  } else if (!state.assets.has("text-model.json") || !state.assets.has("own-field.bin")) {
    // Repair a release whose fixed text/silhouette assets were removed, without changing the
    // model version.
    seed = true;
  }

  const decision = decidePublication(state.model, localModel);
  const version = decision.allowed ? nextPublishedVersion(state.manifest.version) : state.manifest.version;
  const chosen = decision.allowed
    ? { buffer: localBytes, model: localModel }
    : { buffer: state.modelBuffer, model: state.model };
  const nextManifest = buildPublishedManifest(
    state.manifest,
    { sha256: sha256(chosen.buffer), size: chosen.buffer.length },
    version,
    decision.allowed ? new Date().toISOString() : state.manifest.publishedAt,
  );
  const nextManifestBuffer = Buffer.from(`${JSON.stringify(nextManifest, null, 2)}\n`, "utf8");
  parseTrainedDataManifest(JSON.parse(nextManifestBuffer.toString("utf8")));

  console.log("StudioForge trained-data publisher\n");
  console.log(`Repository  ${TRAINED_DATA_REPOSITORY}`);
  console.log(`Mode        ${args.write ? "PUBLISH LIVE RELEASE" : "dry run (live release)"}`);
  console.log(`Release     ${release.tag_name}`);
  console.log(`Candidate   ${describe(localModel)}`);
  console.log(`Published   ${describe(state.model)}`);
  console.log(`Manifest    ${state.manifest.version} -> ${version}${seed ? " (seed release assets)" : ""}`);
  console.log(`Metadata    ${JSON.stringify(localModel.meta)}`);
  console.log(`Decision    ${decision.allowed ? "publish" : "refuse"} — ${decision.reason}`);

  if (!decision.allowed && !seed) {
    console.log("\nNo changes written.");
    return;
  }
  if (!args.write) {
    console.log("\nNo changes written. Re-run with --write to update the live release.");
    return;
  }

  const result = await publishReleaseAssets({
    release,
    token,
    state,
    manifest: nextManifest,
    manifestBuffer: nextManifestBuffer,
    modelBuffer: chosen.buffer,
    parseManifest: parseTrainedDataManifest,
    parseModel: parseModelFile,
    validateModel,
  });
  console.log(`\nLive release now serves ${result.manifest.version}.`);
  console.log("Other installs pick it up on their next automatic check (or next launch).");
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(usage());
    return;
  }

  const require = createRequire(import.meta.url);
  const modelFile = require("../dist-electron/modelFile.js");
  const manifestFile = require("../dist-electron/trainedDataManifest.js");
  const modules = {
    parseModelFile: modelFile.parseModelFile,
    validateModel: modelFile.validateModel,
    parseTrainedDataManifest: manifestFile.parseTrainedDataManifest,
  };

  const modelPath = chooseModel(args.model);
  const rawLocal = fs.readFileSync(modelPath, "utf8");
  const localModel = modules.validateModel(modules.parseModelFile(rawLocal));
  const sanitized = sanitizeModelForPublish(localModel);
  const localText = JSON.stringify(sanitized);
  const localBytes = Buffer.from(localText, "utf8");
  // Validate the exact bytes that would be published, not just the in-memory object.
  const publishedModel = modules.validateModel(modules.parseModelFile(localText));
  if (localBytes.length > MAX_FILE_BYTES) throw new Error("The sanitized model is larger than the public limit.");

  if (args.release) {
    await releasePublish({ args, localBytes, localModel: publishedModel, modules });
  } else {
    await rawPublish({ args, localBytes, localModel: publishedModel, modules });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(`\nPublish failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
