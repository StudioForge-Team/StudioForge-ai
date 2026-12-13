import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { FORGE_TRANSPORT } from "./forgeChat";

/**
 * Forge AI's local chat engine.
 *
 * The app ships the runner and the small code model in the user's local app-data folder.
 * Nothing is sent off this PC. The runner exposes an OpenAI-compatible endpoint, so the
 * normal Forge chat path can read it without a second chat implementation.
 */
const LOCAL_ENGINE_DIR = path.join(
  process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"),
  "StudioForge",
  "local-engine",
);
const SERVER_PATH = path.join(LOCAL_ENGINE_DIR, "llama", "llama-server.exe");
const MODEL_PATH = path.join(LOCAL_ENGINE_DIR, "qwen2.5-coder-1.5b-instruct-q4_k_m.gguf");
const MODEL_ALIAS = FORGE_TRANSPORT.model;
const PORT = 11435;

let starting: Promise<void> | null = null;
let server: ChildProcess | null = null;
let ownsServer = false;

async function healthy(): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${PORT}/health`, {
      signal: AbortSignal.timeout(1_500),
    });
    return res.ok;
  } catch {
    return false;
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Start the local engine once, then reuse it for every Forge turn. */
export async function ensureLocalForgeEngine(): Promise<void> {
  if (await healthy()) return;
  if (starting) return starting;
  starting = (async () => {
    if (!fs.existsSync(SERVER_PATH) || !fs.existsSync(MODEL_PATH)) {
      throw new Error(
        "Forge AI's local engine is missing. Reinstall the app or add the local engine files.",
      );
    }
    const child = spawn(
      SERVER_PATH,
      [
        "-m", MODEL_PATH,
        "--host", "127.0.0.1",
        "--port", String(PORT),
        "-c", "16384",
        "-t", "10",
        "--jinja",
        "--alias", MODEL_ALIAS,
      ],
      { cwd: LOCAL_ENGINE_DIR, windowsHide: true, stdio: "ignore" },
    );
    server = child;
    ownsServer = true;
    child.on("error", () => undefined);
    child.on("exit", () => {
      if (server === child) {
        server = null;
        ownsServer = false;
      }
    });
    child.unref();
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      if (await healthy()) return;
      await delay(400);
    }
    try { server?.kill(); } catch { /* already gone */ }
    server = null;
    ownsServer = false;
    throw new Error("Forge AI's local engine did not start. Try again, or reinstall the app.");
  })().finally(() => {
    starting = null;
  });
  return starting;
}

/** Stop only a server this app started. A reused server belongs to another run. */
export function stopLocalForgeEngine(): void {
  if (!ownsServer || !server) return;
  try {
    server.kill();
  } catch {
    // The server already exited.
  }
  server = null;
  ownsServer = false;
}
