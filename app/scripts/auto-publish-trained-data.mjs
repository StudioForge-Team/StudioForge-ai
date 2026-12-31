#!/usr/bin/env node
/**
 * Automatic maintainer publisher.
 *
 * The public trained-data repository can only be written by a machine that has GitHub credentials.
 * This watcher runs on that machine, notices each new local model export, and asks the verified
 * publisher to update the rolling live release. Installs without credentials never invoke it.
 *
 * It intentionally does not ask the user anything: the credential is the opt-in, and the publisher
 * still rejects identical, worse, or falsely newer models.
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPTS = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(SCRIPTS, "..");
const PUBLISHER = path.join(SCRIPTS, "publish-trained-data.mjs");
const APPLICATION_SUPPORT = process.platform === "darwin"
  ? path.join(os.homedir(), "Library", "Application Support")
  : "";
const LOCAL = process.env.LOCALAPPDATA || APPLICATION_SUPPORT || path.join(os.homedir(), "AppData", "Local");
const ROAMING = process.env.APPDATA || APPLICATION_SUPPORT || path.join(os.homedir(), "AppData", "Roaming");
const STATE = path.join(LOCAL, "StudioForge");
const LOG = path.join(STATE, "auto-publish.log");
const LOCK = process.platform === "win32"
  ? "\\\\.\\pipe\\studioforge-ai-publisher-v1"
  : { host: "127.0.0.1", port: 47_823 };

// Only real local training outputs. Do not watch the installed model: that copy also changes when
// the app imports a file from another PC or downloads the public model, and those must not be
// silently republished as this machine's training.
const MODEL_FILES = [
  path.join(LOCAL, "StudioForge", "contribute", "own-model.json"),
  path.join(LOCAL, "StudioForge", "trainer", "own-model.json"),
];
const POLL_MS = 5_000;
const SETTLE_MS = 20_000;
// A failed publish is usually a short network or GitHub hiccup. Start the retry after 30 s and
// back off to the old five-minute wait instead of leaving a new model unpublished for minutes.
const RETRY_BASE_MS = 30_000;
const RETRY_MAX_MS = 5 * 60_000;
const MAX_LOG_BYTES = 2 * 1024 * 1024;

let timer = null;
let retryTimer = null;
let running = false;
let pending = false;
let lastSignature = "";
let started = false;
let failures = 0;

const PUBLISHER_MODULES = [
  path.join(ROOT, "dist-electron", "modelFile.js"),
  path.join(ROOT, "dist-electron", "trainedDataManifest.js"),
];

/** A fresh trainer checkout may not have the compiled main-process modules yet. */
function ensurePublisherModules() {
  if (PUBLISHER_MODULES.every((file) => fs.existsSync(file))) return true;
  log("compiled publisher modules are missing; running npm run build:electron once");
  const npmCli = path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
  const options = { cwd: ROOT, windowsHide: true, encoding: "utf8", timeout: 180_000 };
  const built = fs.existsSync(npmCli)
    ? spawnSync(process.execPath, [npmCli, "run", "build:electron"], options)
    : spawnSync(process.platform === "win32" ? "npm.cmd" : "npm", ["run", "build:electron"], {
      ...options,
      shell: process.platform === "win32",
    });
  if (built.stdout) log(String(built.stdout).trim().slice(-2_000));
  if (built.stderr) log(String(built.stderr).trim().slice(-2_000));
  if (built.status !== 0 || !PUBLISHER_MODULES.every((file) => fs.existsSync(file))) {
    log("publisher modules are still missing; run npm install and npm run build:electron in the app folder");
    return false;
  }
  log("publisher modules are ready");
  return true;
}

function log(line) {
  const text = `${new Date().toISOString()} ${line}\n`;
  try {
    fs.mkdirSync(STATE, { recursive: true });
    if (fs.existsSync(LOG) && fs.statSync(LOG).size > MAX_LOG_BYTES) fs.writeFileSync(LOG, "");
    fs.appendFileSync(LOG, text);
  } catch {
    // Logging is diagnostic only; a read-only LocalAppData must not stop publishing.
  }
}

function currentSignature() {
  const parts = [];
  for (const file of MODEL_FILES) {
    try {
      const stat = fs.statSync(file);
      parts.push(`${file}|${stat.mtimeMs}|${stat.size}`);
    } catch {
      // Not every training path exists on every install.
    }
  }
  return parts.join("\n");
}

function schedule(delay) {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    void runPublisher();
  }, Math.max(1_000, delay));
}

function retryDelay() {
  return Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.min(5, Math.max(0, failures - 1)));
}

function scheduleRetry() {
  if (retryTimer) clearTimeout(retryTimer);
  const delay = retryDelay();
  log(`next publish attempt in ${Math.round(delay / 1000)} s`);
  retryTimer = setTimeout(() => {
    retryTimer = null;
    void runPublisher();
  }, delay);
}

function newestTrainingModel() {
  return MODEL_FILES
    .flatMap((file) => {
      try {
        return [{ file, mtime: fs.statSync(file).mtimeMs }];
      } catch {
        return [];
      }
    })
    .sort((a, b) => b.mtime - a.mtime)[0]?.file ?? "";
}

function runPublisher() {
  if (running) {
    pending = true;
    return;
  }
  if (!ensurePublisherModules()) {
    failures += 1;
    log("publisher check failed: main-process build missing");
    scheduleRetry();
    return;
  }
  running = true;
  pending = false;
  const model = newestTrainingModel();
  log(`checking ${MODEL_FILES.filter((file) => fs.existsSync(file)).length} training file(s)${model ? `; newest is ${model}` : ""}`);
  const args = [PUBLISHER, "--release", "--write"];
  if (model) args.push("--model", model);
  const child = spawn(process.execPath, args, {
    cwd: ROOT,
    windowsHide: true,
    env: { ...process.env, STUDIOFORGE_AUTO_PUBLISH: "1" },
  });
  let stderr = "";
  child.stdout.on("data", (chunk) => {
    try {
      fs.appendFileSync(LOG, chunk);
    } catch {
      // The child still exits with its own status if the log cannot be written.
    }
  });
  child.stderr.on("data", (chunk) => {
    stderr = `${stderr}${chunk.toString()}`.slice(-8_000);
    try {
      fs.appendFileSync(LOG, chunk);
    } catch {
      // Same as above.
    }
  });
  child.on("error", (error) => {
    running = false;
    failures += 1;
    log(`publisher could not start: ${error.message}`);
    scheduleRetry();
  });
  child.on("exit", (code) => {
    running = false;
    if (code === 0) {
      failures = 0;
      log("publisher check finished");
      if (pending || currentSignature() !== lastSignature) {
        lastSignature = currentSignature();
        schedule(5_000);
      }
      return;
    }
    failures += 1;
    const detail = stderr.trim().split(/\r?\n/).slice(-1)[0] || `exit ${code ?? "?"}`;
    log(`publisher check failed: ${detail}`);
    scheduleRetry();
  });
}

function poll() {
  if (!started) return;
  const signature = currentSignature();
  if (signature && signature !== lastSignature) {
    lastSignature = signature;
    schedule(SETTLE_MS);
  }
}

function stop() {
  if (timer) clearTimeout(timer);
  if (retryTimer) clearTimeout(retryTimer);
  timer = null;
  retryTimer = null;
}

const lockServer = net.createServer((socket) => socket.end("busy\n"));
lockServer.on("error", (error) => {
  if (error.code === "EADDRINUSE" || error.code === "EACCES") {
    log("another auto-publisher is already running; this instance exits");
    process.exit(0);
  }
  log(`publisher lock failed: ${error.message}`);
  process.exit(1);
});
lockServer.listen(LOCK, () => {
  started = true;
  log(`auto-publisher started; watching ${MODEL_FILES.join(", ")}`);
  lastSignature = currentSignature();
  // Run once on startup so a model exported while the watcher was not running is not stranded.
  schedule(5_000);
  setInterval(poll, POLL_MS);
});

process.on("SIGINT", () => { stop(); lockServer.close(); process.exit(0); });
process.on("SIGTERM", () => { stop(); lockServer.close(); process.exit(0); });
