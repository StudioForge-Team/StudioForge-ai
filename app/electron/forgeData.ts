/**
 * Forge 3D data bridge.
 *
 * A place or toolbox model is parsed locally with rbx-dom, grouped into buildable
 * assemblies, and converted by the Python trainer into the same scene-pack format as
 * the rest of the 3D library. The normal training-data watcher merges the pack and the
 * normal training loop learns it. No file leaves this PC.
 *
 * Forge 3D is the app's own spatial model, not Qwen or another downloaded chat model.
 */
import { app, BrowserWindow, dialog, ipcMain, shell } from "electron";
import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { bundledTrainerPath } from "./bundledAssets";
import { collectRbxFiles, MAX_FORGE_FILES, parseRbxFile, type ForgeExtract } from "./forgeParse";
import { unpackForgePack } from "./forgePack";
import { forgeLifecycle, type ForgeResult, type ForgeStatus } from "./forgeTypes";
import { FORGE_3D_NAME } from "./modelBrand";
import { importModelFileAsync, listModels, modelStatus, removeInstalledModel, selectModel } from "./modelStore";
import { forgeDir, trainingDataDir } from "./storagePaths";
import { triggerTrainingImport, trainingDataStatus, type TrainingDataStatus } from "./trainingData";
import { trainerEnv, trainerPython } from "./trainerRuntime";

type ForgeState = {
  installed?: boolean;
  enabled?: boolean;
  files?: number;
  scenes?: number;
  lastImportAt?: string;
  lastSource?: string;
  message?: string;
};

function statePath(): string {
  return path.join(forgeDir(), "state.json");
}

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
}

function readState(): ForgeState {
  const state = readJson<ForgeState>(statePath()) ?? {};
  // An older state file can use the previous display names. Show the one product name without
  // rewriting user data on a read; the next action persists it.
  if (typeof state.message === "string") {
    state.message = state.message
      .replace(/Mr\. Forge/g, FORGE_3D_NAME)
      .replace(/\bForge AI(?: v1\.0)?\b/g, FORGE_3D_NAME)
      .replace(/\b(?:Scene library|High-detail|Compact|StudioForge) model\b/g, FORGE_3D_NAME);
  }
  return state;
}

function writeState(next: ForgeState): void {
  fs.mkdirSync(forgeDir(), { recursive: true });
  const file = statePath();
  const temporary = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(temporary, JSON.stringify(next, null, 2), "utf8");
  fs.renameSync(temporary, file);
}

function number(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function pythonOutput(stdout: string): Record<string, unknown> {
  for (const line of stdout.trim().split(/\r?\n/).reverse()) {
    try {
      const value = JSON.parse(line) as Record<string, unknown>;
      if (typeof value === "object" && value) return value;
    } catch {
      // Keep looking for the builder's final JSON summary.
    }
  }
  return {};
}

function runBuilder(extract: ForgeExtract): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const root = forgeDir();
    fs.mkdirSync(path.join(root, "extracts"), { recursive: true });
    const stamp = `${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
    const extractPath = path.join(root, "extracts", `${stamp}.json`);
    const output = path.join(trainingDataDir(), `forge-${stamp}.npz`);
    fs.writeFileSync(extractPath, JSON.stringify(extract), "utf8");
    // Packaged builds keep the builder in resources/trainer. A development run uses
    // the checkout's trainer folder because build/bundle/trainer only holds model data.
    const script = [
      bundledTrainerPath("forge_ai.py"),
      path.join(app.getAppPath(), "trainer", "forge_ai.py"),
    ].find((candidate) => fs.existsSync(candidate));
    if (!script) {
      reject(new Error("the Forge data builder is missing from this build"));
      return;
    }
    execFile(
      trainerPython(),
      [script, "--extract", extractPath, "--out", output, "--grid", "32"],
      {
        cwd: app.isPackaged ? app.getPath("home") : app.getAppPath(),
        env: trainerEnv(),
        windowsHide: true,
        timeout: 10 * 60_000,
        maxBuffer: 16 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        try { fs.rmSync(extractPath, { force: true }); } catch { /* temporary file */ }
        const summary = pythonOutput(stdout);
        if (error) {
          const detail = typeof summary.error === "string"
            ? summary.error
            : (stderr.trim().split(/\r?\n/).at(-1) || error.message);
          try { fs.rmSync(output, { force: true }); } catch { /* partial */ }
          reject(new Error(detail));
          return;
        }
        resolve(summary);
      },
    );
  });
}

export function forgeStatus(): ForgeStatus {
  const state = readState();
  const model = modelStatus();
  const list = listModels();
  const activeEntry = list.models.find((entry) => entry.active);
  const training = trainingDataStatus();
  // The model store owns the live checkpoint. A later model choice can leave Forge installed
  // but inactive; this payload reports that, instead of calling any installed model "Forge".
  const lifecycle = forgeLifecycle(state, model, activeEntry?.id ?? "");
  return {
    supported: process.platform === "win32" && process.arch === "x64",
    installed: lifecycle.installed,
    enabled: lifecycle.enabled,
    active: lifecycle.active,
    folder: forgeDir(),
    modelId: activeEntry?.id ?? model.selectionId,
    modelName: activeEntry?.name || model.name || FORGE_3D_NAME,
    modelSteps: activeEntry?.steps ?? model.steps,
    modelScenes: activeEntry?.scenes ?? model.scenes,
    imageIou: activeEntry?.imageIou ?? (typeof model.imageIou === "number" ? model.imageIou : null),
    textIou: activeEntry?.textIou ?? (typeof model.textIou === "number" ? model.textIou : null),
    corpusScenes: training.scenes,
    files: Math.max(0, Math.round(number(state.files))),
    scenes: Math.max(0, Math.round(number(state.scenes))),
    lastImportAt: typeof state.lastImportAt === "string" ? state.lastImportAt : "",
    lastSource: typeof state.lastSource === "string" ? state.lastSource : "",
    message: typeof state.message === "string" ? state.message : "",
  };
}

function notifyForge(): void {
  const status = forgeStatus();
  const model = modelStatus();
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send("forge:changed", status);
    win.webContents.send("model:changed", model);
  }
}

async function installForge(window: BrowserWindow | null, file?: string): Promise<ForgeResult> {
  const options: Electron.OpenDialogOptions = {
    title: "Install a Forge 3D checkpoint",
    defaultPath: app.getPath("downloads"),
    properties: ["openFile"],
    filters: [{ name: "StudioForge checkpoint", extensions: ["json"] }],
  };
  let selected = file?.trim() ?? "";
  if (!selected) {
    const picked = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
    if (picked.canceled || !picked.filePaths.length) {
      return { ok: false, canceled: true, message: "No checkpoint selected.", status: forgeStatus() };
    }
    selected = picked.filePaths[0];
  }
  try {
    await importModelFileAsync(selected);
    const state = readState();
    writeState({ ...state, installed: true, enabled: true, message: "Forge 3D installed and enabled." });
    notifyForge();
    return { ok: true, message: forgeStatus().message, status: forgeStatus() };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, message: `That checkpoint could not be installed: ${message}`, status: forgeStatus() };
  }
}

function enableForge(): ForgeResult {
  const state = readState();
  if (state.installed !== true || !modelStatus().hasInstalledCopy) {
    return { ok: false, message: "Install a Forge 3D checkpoint first.", status: forgeStatus() };
  }
  try {
    selectModel("installed");
    writeState({ ...state, enabled: true, message: "Forge 3D is enabled and active." });
    notifyForge();
    return { ok: true, message: "Forge 3D is enabled. Builds use the installed checkpoint on this PC.", status: forgeStatus() };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error), status: forgeStatus() };
  }
}

function disableForge(): ForgeResult {
  const state = readState();
  if (state.installed !== true) {
    return { ok: false, message: "Forge 3D is not installed.", status: forgeStatus() };
  }
  try {
    selectModel("bundled");
    writeState({ ...state, enabled: false, message: "Forge 3D is installed but disabled. The bundled Forge 3D model is active." });
    notifyForge();
    return { ok: true, message: "Forge 3D is disabled. The bundled Forge 3D model is active.", status: forgeStatus() };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error), status: forgeStatus() };
  }
}

function removeForge(): ForgeResult {
  const state = readState();
  if (state.installed !== true) {
    return { ok: false, message: "Forge 3D is not installed.", status: forgeStatus() };
  }
  removeInstalledModel();
  writeState({ ...state, installed: false, enabled: false, message: "Forge 3D was removed. The bundled Forge 3D model is active." });
  notifyForge();
  return { ok: true, message: "Forge 3D was removed. The bundled Forge 3D model is active.", status: forgeStatus() };
}

export async function importForgeFiles(targets: string[]): Promise<{ ok: boolean; message: string; status: ForgeStatus }> {
  const failures: string[] = [];
  const packs = targets.filter((target) => path.extname(target).toLowerCase() === ".sfpack");
  const direct = targets.filter((target) => !packs.includes(target));
  const unpackRoot = path.join(forgeDir(), "unpacked", `${Date.now()}-${crypto.randomBytes(3).toString("hex")}`);
  const unpacked: string[] = [];
  let imported = 0;
  let scenes = 0;
  let scripts = 0;
  let truncatedScenes = 0;
  let lastSource = "";
  let truncated = false;
  let files: string[] = [];
  try {
    for (const [index, pack] of packs.entries()) {
      try {
        const destination = path.join(unpackRoot, `${index}`);
        await unpackForgePack(pack, destination);
        unpacked.push(destination);
      } catch (error) {
        failures.push(`${path.basename(pack)}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    const discovered = collectRbxFiles([...direct, ...unpacked], MAX_FORGE_FILES + 1);
    truncated = discovered.length > MAX_FORGE_FILES;
    files = discovered.slice(0, MAX_FORGE_FILES);
    if (!files.length) {
      return {
        ok: false,
        message: `No Roblox place or model files were found. Use .rbxl, .rbxlx, .rbxm, .rbxmx or a .sfpack game pack.${failures.length ? ` ${failures.slice(0, 3).join(" | ")}` : ""}`,
        status: forgeStatus(),
      };
    }
  for (const file of files) {
    try {
      const extract = parseRbxFile(file);
      const result = await runBuilder(extract);
      if (result.ok !== true) throw new Error(String(result.error || "the builder did not return a pack"));
      imported += 1;
      scenes += Math.max(0, Math.round(number(result.scenes)));
      scripts += extract.scripts;
      truncatedScenes += extract.truncatedScenes;
      lastSource = extract.source;
    } catch (error) {
      failures.push(`${path.basename(file)}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (!imported) {
    const state = readState();
    state.message = `No Roblox scenes were built for Forge 3D. ${failures.slice(0, 3).join(" | ")}`;
    writeState(state);
    return { ok: false, message: state.message, status: forgeStatus() };
  }
  // These files train Forge 3D only. Forge chat learns from finished chats in Trainer.
  // The normal watcher merges the new packs into the corpus and the normal training
  // loop learns them. A manual "check now" makes the card update immediately and lets
  // us report rejected packs instead of claiming every built scene was learned.
  let merged: TrainingDataStatus | null = null;
  try { merged = await triggerTrainingImport(); } catch { /* the automatic watcher retries */ }
  const rejected = merged?.lastImport?.rejected ?? 0;
  const mergeNote = merged
    ? ` Corpus now has ${number(merged.scenes).toLocaleString()} scenes.${rejected ? ` The quality check refused ${rejected}.` : ""}`
    : " The automatic watcher will merge the new scenes.";
  const capNote = truncated ? ` Only the first ${MAX_FORGE_FILES.toLocaleString()} files were read.` : "";
  const sceneCapNote = truncatedScenes ? ` ${truncatedScenes} extra assemblies were over the per-file scene cap.` : "";
  const skipNote = failures.length ? ` ${failures.length} file(s) skipped.` : "";
  const previous = readState();
  writeState({
    ...previous,
    files: number(previous.files) + imported,
    scenes: number(previous.scenes) + scenes,
    lastImportAt: new Date().toISOString(),
    lastSource,
    message: `${imported} file${imported === 1 ? "" : "s"} added · ${scenes} Roblox scene${scenes === 1 ? "" : "s"} built for Forge 3D · ${scripts} scripts found.${mergeNote}${capNote}${sceneCapNote}${skipNote}`,
  });
  return { ok: true, message: forgeStatus().message, status: forgeStatus() };
  } finally {
    try { fs.rmSync(unpackRoot, { recursive: true, force: true }); } catch { /* temporary unpack */ }
  }
}

async function pickForgeFiles(): Promise<{ ok: boolean; message: string; status: ForgeStatus; canceled?: boolean }> {
  const result = await dialog.showOpenDialog({
    title: "Add Roblox games, toolbox models or a game pack to Forge 3D",
    properties: ["openFile", "openDirectory", "multiSelections"],
    filters: [{ name: "Roblox places, models and game packs", extensions: ["rbxl", "rbxlx", "rbxm", "rbxmx", "sfpack"] }],
  });
  if (result.canceled || !result.filePaths.length) {
    return { ok: false, canceled: true, message: "No files selected.", status: forgeStatus() };
  }
  return importForgeFiles(result.filePaths);
}

export function registerForgeIpc(): void {
  ipcMain.handle("forge:status", () => forgeStatus());
  ipcMain.handle("forge:pick", () => pickForgeFiles());
  ipcMain.handle("forge:reveal", async () => {
    fs.mkdirSync(forgeDir(), { recursive: true });
    const error = await shell.openPath(forgeDir());
    return { ok: !error, message: error || undefined };
  });
  ipcMain.handle("forge:install", (event, file: unknown) =>
    installForge(BrowserWindow.fromWebContents(event.sender), typeof file === "string" ? file : undefined),
  );
  ipcMain.handle("forge:use", () => enableForge());
  ipcMain.handle("forge:disable", () => disableForge());
  ipcMain.handle("forge:remove", () => removeForge());
}
