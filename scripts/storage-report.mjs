#!/usr/bin/env node
/**
 * Storage report and safe cleanup.
 *
 * Not every byte in user data is equal:
 *   - Chromium GPU/shader caches and the training dataset cache are regenerable, so removing them
 *     costs nothing but time.
 *   - Downloaded ONNX models (local-3d) are the single largest item and are *not* touched without
 *     --models: they are a download the user may still rely on, so deleting them is their call.
 *   - Stale model backups are reported by age and only removed with --backups.
 *
 *   node scripts/storage-report.mjs                       # report only
 *   node scripts/storage-report.mjs --clean               # remove regenerable caches
 *   node scripts/storage-report.mjs --models --confirm-models   # remove downloaded models
 *   node scripts/storage-report.mjs --backups             # remove stale own-model backups
 *
 * Deleting the downloaded models needs --confirm-models as well. The models are the largest item
 * in user data (gigabytes) and re-downloading them costs bandwidth, so a bare --models refuses
 * before any unlink and says why, even when there is nothing to delete.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const args = new Set(process.argv.slice(2));
const appData = process.env.APPDATA
  ?? (process.platform === "darwin"
    ? path.join(os.homedir(), "Library", "Application Support")
    : path.join(os.homedir(), "AppData", "Roaming"));
const userData = process.env.SF_USER_DATA ?? path.join(appData, "StudioForge AI");

const MB = (bytes) => `${(bytes / 1024 ** 2).toFixed(1)} MB`;

function size(target) {
  let total = 0;
  const stack = [target];
  while (stack.length) {
    const current = stack.pop();
    let stat;
    try { stat = fs.lstatSync(current); } catch { continue; }
    if (stat.isDirectory()) {
      for (const entry of fs.readdirSync(current)) stack.push(path.join(current, entry));
    } else {
      total += stat.size;
    }
  }
  return total;
}

function remove(target) {
  const freed = size(target);
  fs.rmSync(target, { recursive: true, force: true });
  return freed;
}

// Gate destructive model removal before anything is touched: no partial deletes, no surprises.
if (args.has("--models") && !args.has("--confirm-models")) {
  console.error(`refusing to delete downloaded models: --models requires --confirm-models.
Nothing was removed. Re-run as: node scripts/storage-report.mjs --models --confirm-models
(target: ${path.join(userData, "addons/local-3d/models")})`);
  process.exit(2);
}

const groups = [
  { title: "Regenerable caches", safe: true, paths: ["GrShaderCache", "ShaderCache", "GPUCache", "DawnWebGPUCache", "Code Cache", "training-cache"] },
  { title: "Downloaded local-3d models", safe: false, flag: "--models", paths: ["addons/local-3d/models"] },
];

let total = 0;
for (const group of groups) {
  const entries = group.paths
    .map((relative) => ({ relative, absolute: path.join(userData, relative) }))
    .filter((entry) => fs.existsSync(entry.absolute))
    .map((entry) => ({ ...entry, bytes: size(entry.absolute) }));
  const bytes = entries.reduce((sum, entry) => sum + entry.bytes, 0);
  total += bytes;
  console.log(`\n${group.title}: ${MB(bytes)}`);
  for (const entry of entries) console.log(`  ${MB(entry.bytes).padStart(10)}  ${entry.relative}`);
  const shouldRemove = group.safe
    ? args.has("--clean")
    : group.flag === "--models" && args.has("--confirm-models");
  if (shouldRemove) {
    for (const entry of entries) remove(entry.absolute);
    console.log(`  removed ${MB(bytes)}`);
  }
}

// Model backups: a migration snapshot that is only useful while it is recent.
const backups = fs.existsSync(path.join(userData, "own-model"))
  ? fs.readdirSync(path.join(userData, "own-model")).filter((name) => /before|backup|old/i.test(name))
  : [];
if (backups.length) {
  console.log("\nStale model backups:");
  for (const name of backups) {
    const file = path.join(userData, "own-model", name);
    const bytes = size(file);
    const days = (Date.now() - fs.statSync(file).mtimeMs) / 86_400_000;
    total += bytes;
    console.log(`  ${MB(bytes).padStart(10)}  ${name} (${days.toFixed(0)} days old)`);
    if (args.has("--backups")) {
      remove(file);
      console.log(`  removed ${MB(bytes)}`);
    }
  }
}

console.log(`\nuser data: ${userData}`);
console.log(`reclaimable now: ${MB(total)}${args.has("--clean") ? " (safe caches cleared)" : " — run with --clean to remove the safe caches"}`);
