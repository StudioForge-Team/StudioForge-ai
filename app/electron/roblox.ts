import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/** Studio ships its MCP server inside the app bundle on macOS; there is no .bat wrapper. */
const MAC_STUDIO_MCP = "/Applications/RobloxStudio.app/Contents/MacOS/StudioMCP";

export type StudioInstance = { id: string; name: string; placeId?: string };

/** Captures the exact window and bridge connection a turn started with. */
export type StudioTarget = { id: string; name: string; connection: number; selection: number };

/** How the bridge is launched. Overridable so tests can run a fake MCP server. */
export type LaunchConfig = { command: string; args: string[]; cwd?: string };

/** The MCP launch command is a direct executable on macOS and a .bat through cmd.exe on Windows. */
export function studioLaunch(platform: NodeJS.Platform, launcher: string | null): LaunchConfig {
  if (platform === "darwin") return { command: launcher ?? MAC_STUDIO_MCP, args: [] };
  // Roblox's mcp.bat resolves files relative to its own folder and its path can contain
  // spaces. Run the batch file there by name instead of passing an absolute path through
  // cmd.exe, which would split the path at the first space.
  if (!launcher) return { command: "cmd.exe", args: ["/c", "mcp.bat"], cwd: robloxDir() };
  return { command: "cmd.exe", args: ["/c", path.basename(launcher)], cwd: path.dirname(launcher) };
}

/** Step in the pairing flow, so the panel can show a checklist instead of a bare spinner. */
export type StudioStage = "check" | "bridge" | "verify" | "retry";

/** Why pairing stopped. The panel picks its next action from this, not from prose. */
export type PairingCode =
  | "platform"
  | "not-installed"
  | "no-launcher"
  | "studio-closed"
  | "mcp-disabled"
  | "bridge"
  | "verify"
  | "dropped"
  | "reconnect";

export type PairingState =
  | { status: "idle" }
  | { status: "connecting"; step: string; stage?: StudioStage; attempt?: number }
  | { status: "connected"; instances: StudioInstance[]; activeId: string | null; checkedAt: number }
  | { status: "error"; message: string; hint: string; step: string; code?: PairingCode };

export type DiagnosticStep = { name: string; ok: boolean; detail: string };

/** A Studio MCP tool as the server describes it. */
export type StudioTool = {
  name: string;
  description?: string;
  inputSchema: { type?: string; properties?: Record<string, unknown>; required?: string[] };
};

export type RefreshResult = { ok: boolean; message: string };

/** Windows Roblox install root. macOS keeps Studio in /Applications, not Documents. */
function robloxDir(): string {
  const base = process.env.LOCALAPPDATA ?? path.join(process.env.USERPROFILE ?? "", "AppData", "Local");
  return path.join(base, "Roblox");
}

/** The two locations Roblox's macOS MCP documentation names. */
function macStudioApps(): string[] {
  return [
    "/Applications/RobloxStudio.app",
    path.join(os.homedir(), "Applications", "RobloxStudio.app"),
  ];
}

/** Every place Studio may put its MCP launcher: the Roblox folder and each installed version. */
export function launcherCandidates(): string[] {
  if (process.platform === "darwin") {
    return macStudioApps().map((app) => path.join(app, "Contents", "MacOS", "StudioMCP"));
  }
  const root = robloxDir();
  const candidates = [path.join(root, "mcp.bat")];
  try {
    for (const version of fs.readdirSync(path.join(root, "Versions"))) candidates.push(path.join(root, "Versions", version, "mcp.bat"));
  } catch {
    /* no Versions folder */
  }
  return candidates;
}

/** Official launcher installed by Roblox Studio (documented at create.roblox.com/docs/studio/mcp). */
export function launcherPath(): string {
  return findLauncher() ?? (process.platform === "darwin" ? MAC_STUDIO_MCP : path.join(robloxDir(), "mcp.bat"));
}

export function findLauncher(): string | null {
  return launcherCandidates().find((candidate) => fs.existsSync(candidate)) ?? null;
}

export function studioInstalled(): boolean {
  if (process.platform === "darwin") {
    return macStudioApps().some((app) => fs.existsSync(app)) || findLauncher() !== null;
  }
  const root = robloxDir();
  return fs.existsSync(path.join(root, "RobloxStudioBeta.exe")) || fs.existsSync(path.join(root, "Versions"));
}

/** Where the installed Studio app or install root lives, for the diagnostic report. */
export function studioInstallDetail(): string {
  if (process.platform === "darwin") {
    return macStudioApps().find((app) => fs.existsSync(app)) ?? "Not found. Install Studio from create.roblox.com.";
  }
  return robloxDir();
}

/** The Studio binary, newest installed version first. */
export function studioExe(): string | null {
  if (process.platform === "darwin") {
    const app = macStudioApps().find((candidate) => fs.existsSync(candidate));
    const exe = app ? path.join(app, "Contents", "MacOS", "RobloxStudio") : "";
    return fs.existsSync(exe) ? exe : null;
  }
  const root = robloxDir();
  const direct = path.join(root, "RobloxStudioBeta.exe");
  if (fs.existsSync(direct)) return direct;
  try {
    const found = fs
      .readdirSync(path.join(root, "Versions"))
      .map((version) => path.join(root, "Versions", version, "RobloxStudioBeta.exe"))
      .filter((exe) => fs.existsSync(exe))
      .map((exe) => ({ exe, mtime: fs.statSync(exe).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime);
    return found[0]?.exe ?? null;
  } catch {
    return null;
  }
}

/**
 * The bridge launch named by SF_MCP_COMMAND / SF_MCP_ARGS. The app and the checked-in harness
 * both use this, so a fake MCP server is reached by the same code path as a real one.
 */
export function studioLaunchFromEnv(env: NodeJS.ProcessEnv = process.env): LaunchConfig | undefined {
  const command = (env.SF_MCP_COMMAND ?? "").trim();
  if (!command) return undefined;
  return { command, args: (env.SF_MCP_ARGS ?? "").split(" ").filter(Boolean) };
}

/**
 * Opens Roblox Studio for the user. Studio's own launcher wins when present; the
 * roblox-studio: protocol is the fallback when the install lives elsewhere.
 */
export function openStudio(): { ok: boolean; message: string } {
  if (process.platform === "darwin") {
    if (!studioInstalled()) {
      return { ok: false, message: "Roblox Studio was not found. Install Studio from create.roblox.com, then try again." };
    }
    try {
      const app = macStudioApps().find((candidate) => fs.existsSync(candidate));
      spawn("open", app ? [app] : ["-a", "RobloxStudio"], { detached: true, stdio: "ignore" }).unref();
      return { ok: true, message: "Opening Roblox Studio…" };
    } catch (err) {
      return { ok: false, message: errMsg(err) };
    }
  }
  if (process.platform !== "win32") return { ok: false, message: "Opening Studio is supported on Windows and macOS." };
  const exe = studioExe();
  try {
    if (exe) {
      spawn(exe, [], { detached: true, stdio: "ignore", windowsHide: false }).unref();
      return { ok: true, message: "Opening Roblox Studio…" };
    }
    spawn("cmd.exe", ["/c", "start", "", "roblox-studio:"], { detached: true, stdio: "ignore", windowsHide: true }).unref();
    return { ok: true, message: "Asked Windows to open Roblox Studio." };
  } catch (err) {
    return { ok: false, message: errMsg(err) };
  }
}

/**
 * Is a Studio window open right now? Used to explain failures, never to block pairing.
 *
 * This used to run tasklist/pgrep synchronously with a four-second timeout, which froze every
 * window message while Windows took its time answering. It is a diagnostic, so it is async now.
 */
export async function studioRunning(): Promise<boolean> {
  if (process.platform === "darwin") {
    try {
      await execFileAsync("pgrep", ["-f", "RobloxStudio.app/Contents/MacOS/RobloxStudio"], { encoding: "utf8", timeout: 4000 });
      return true;
    } catch {
      return false;
    }
  }
  if (process.platform !== "win32") return false;
  try {
    const { stdout } = await execFileAsync("tasklist", ["/FI", "IMAGENAME eq RobloxStudioBeta.exe", "/NH"], {
      encoding: "utf8",
      timeout: 4000,
      windowsHide: true,
    });
    return /RobloxStudioBeta\.exe/i.test(String(stdout));
  } catch {
    return false;
  }
}

function toolText(result: unknown): string {
  const response = result as { content?: Array<{ type: string; text?: string }>; structuredContent?: unknown };
  const content = response.content ?? [];
  const text = content.filter((c) => c.type === "text").map((c) => c.text ?? "").join("\n");
  if (text.trim() || response.structuredContent === undefined) return text;
  return typeof response.structuredContent === "string" ? response.structuredContent : JSON.stringify(response.structuredContent);
}

const WRITE_TOOL_NAMES = new Set(["multi_edit", "execute_luau", "insert_asset", "generate_mesh"]);

/** Some Studio tools report failures as ordinary text instead of setting MCP's isError flag. */
function toolFailure(result: unknown, name: string, text: string): string | null {
  const response = result as { isError?: boolean; structuredContent?: unknown };
  if (response.isError) return text || `${name} failed`;
  if (!WRITE_TOOL_NAMES.has(name)) return null;

  const structured = response.structuredContent;
  if (structured && typeof structured === "object" && !Array.isArray(structured)) {
    const value = structured as Record<string, unknown>;
    if (value.success === false || value.ok === false || value.isError === true || value.error) {
      const detail = value.error ?? value.message ?? value.detail;
      return typeof detail === "string" ? detail : JSON.stringify(value);
    }
    if ((name === "execute_luau" || name === "insert_asset" || name === "generate_mesh") && value.success !== true && value.ok !== true) {
      return `The ${name} response did not confirm success: ${JSON.stringify(value)}`;
    }
  }

  if (!text.trim() && response.structuredContent === undefined) {
    return `${name} returned no confirmation. It may not have run; inspect the place before saying the change was made.`;
  }
  if ((name === "execute_luau" || name === "insert_asset" || name === "generate_mesh") && response.structuredContent !== undefined && structured === undefined) {
    return `The ${name} response did not include a success flag; inspect the place before saying the change was made.`;
  }
  const failureLine = /(?:^|[:\s])(?:error\b|failed\b|failure\b|could not\b|unable to\b|script not found\b|tool execution failed\b|no (?:instances?|objects?|scripts?|assets?)\b.*\b(?:found|exist|match|available))/i;
  const reportedFailure = text.split(/\r?\n/).map((line) => line.trim()).find((line) => failureLine.test(line));
  return reportedFailure ?? null;
}

/** screen_capture answers with image blocks; the chat needs them as data URLs it can show and send. */
export function imageDataUrls(result: unknown): string[] {
  const content = (result as { content?: Array<{ type: string; data?: unknown; mimeType?: unknown }> }).content ?? [];
  return content
    .filter((c) => c.type === "image" && typeof c.data === "string" && c.data.length > 0)
    .map((c) => `data:${typeof c.mimeType === "string" ? c.mimeType : "image/png"};base64,${c.data as string}`);
}

/** Parses list_roblox_studios output, keeping the place id that disambiguates identical window names. */
export function parseStudioList(text: string): StudioInstance[] {
  try {
    const parsed = JSON.parse(text || "{}") as unknown;
    const entries = Array.isArray(parsed)
      ? parsed
      : ((parsed as { studios?: unknown }).studios as unknown[] | undefined) ?? [];
    return entries
      .map((raw, index): StudioInstance | null => {
        if (!raw || typeof raw !== "object") return null;
        const s = raw as Record<string, unknown>;
        const id = s.id ?? s.studio_id ?? s.studioId;
        if (id === undefined || id === null || id === "") return null;
        const placeRaw = s.placeId ?? s.place_id ?? s.placeID;
        let placeId = placeRaw === undefined || placeRaw === null || placeRaw === "" ? undefined : String(placeRaw);
        let name = String(s.name ?? s.placeName ?? "").trim();
        // Some Studio builds put the place id inside the display name; split it out so the
        // chooser shows the game's name and the panel can still recognize a published place.
        const annotated = name.match(/^(.*?)\s*\(place\s*id:\s*(\d+)\)\s*$/i);
        if (annotated) {
          name = annotated[1].trim();
          placeId = placeId ?? annotated[2];
        }
        name = name || (placeId ? `Place ${placeId}` : `Studio window ${index + 1}`);
        return { id: String(id), name, placeId };
      })
      .filter((s): s is StudioInstance => s !== null);
  } catch {
    return [];
  }
}

export class RobloxBridge {
  private client: Client | null = null;
  private connection = 0;
  /** Advances on every actual selection change, even when the user switches back. */
  private selection = 0;
  private readonly launch?: LaunchConfig;
  constructor(launch?: LaunchConfig) {
    this.launch = launch;
  }
  private transport: StdioClientTransport | null = null;
  private state: PairingState = { status: "idle" };
  private listeners = new Set<(s: PairingState) => void>();
  private retryTimer: NodeJS.Timeout | null = null;
  private retries = 0;
  private wantConnected = false;
  /** Remembered separately from the state so a reconnect keeps the chosen Studio window. */
  private activeId: string | null = null;
  /** Cached per connection: the Studio tool list does not change while the bridge is up. */
  private tools: StudioTool[] | null = null;

  getState(): PairingState {
    return this.state;
  }

  captureTarget(): StudioTarget | null {
    const state = this.state;
    if (!this.client || state.status !== "connected" || !state.activeId) return null;
    const active = state.instances.find((item) => item.id === state.activeId);
    return active ? { id: active.id, name: active.name, connection: this.connection, selection: this.selection } : null;
  }

  assertTarget(target: StudioTarget): void {
    // A reconnect that still reports the same window is the same place, and a call that may have
    // applied is already covered by the write-recovery guard. Switching windows is not that: the
    // selection counter advances on a user switch even when they switch back.
    if (!this.client || this.state.status !== "connected") {
      throw new Error("Studio is not connected.");
    }
    if (this.selection !== target.selection || this.state.activeId !== target.id ||
        !this.state.instances.some((item) => item.id === target.id)) {
      throw new Error(`The selected window changed while working on ${target.name}. The task was stopped to protect your place; check the selected window and retry.`);
    }
  }

  onChange(fn: (s: PairingState) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private set(s: PairingState) {
    // Refresh can change selection too (e.g. the selected window disappeared).
    if (this.state.status === "connected" && s.status === "connected" && this.state.activeId !== s.activeId) this.selection++;
    this.state = s;
    for (const fn of this.listeners) fn(s);
  }

  /** Step-by-step pairing: detect launcher, start bridge, verify with a read-only call. */
  async connect(): Promise<PairingState> {
    this.wantConnected = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    await this.disconnectTransport();
    this.set({ status: "connecting", step: "Checking Roblox Studio installation", stage: "check" });

    if (process.platform !== "win32" && process.platform !== "darwin" && !this.launch) {
      return this.fail("platform", "Platform", "StudioForge AI pairs with Roblox Studio on Windows and macOS.", "Run the app on Windows or macOS to use the Studio connection.");
    }
    if (!this.launch && !studioInstalled()) {
      return this.fail("not-installed", "Install", "Roblox Studio was not found on this computer.", "Install Roblox Studio from create.roblox.com, open a place, then press Retry.");
    }
    const launcher = this.launch ? null : findLauncher();
    if (!this.launch && !launcher) {
      return this.fail(
        "no-launcher",
        "Launcher",
        `Studio's MCP launcher (${process.platform === "darwin" ? "StudioMCP" : "mcp.bat"}) is missing.`,
        "Update Roblox Studio to the latest version — the launcher ships with it. Then press Retry.",
      );
    }

    const running = await studioRunning();
    this.set({ status: "connecting", step: "Starting the Studio MCP bridge", stage: "bridge" });
    const launch = this.launch ?? studioLaunch(process.platform, launcher);
    try {
      this.transport = new StdioClientTransport({ ...launch, stderr: "pipe" });
      this.client = new Client({ name: "studioforge-ai", version: "0.1.0" });
      this.connection++;
      this.transport.onclose = () => void this.onDisconnected();
      await this.client.connect(this.transport);
    } catch (err) {
      await this.disconnectTransport();
      const hint = running
        ? "In Studio, open Assistant ⟩ Manage MCP Servers and turn on \"Enable Studio as MCP server\", then press Retry."
        : "Roblox Studio does not appear to be running. Open your place, turn on Assistant ⟩ Manage MCP Servers ⟩ \"Enable Studio as MCP server\", then press Retry.";
      return this.fail(running ? "mcp-disabled" : "studio-closed", "Bridge", errMsg(err), hint);
    }

    this.set({ status: "connecting", step: "Verifying with a read-only request", stage: "verify" });
    try {
      const instances = await this.listInstances();
      if (instances.length === 0) {
        await this.disconnectTransport();
        const stillRunning = await studioRunning();
        return this.fail(
          stillRunning ? "mcp-disabled" : "studio-closed",
          "Studio",
          "The bridge is running, but no Studio window answered.",
          stillRunning
            ? "In Studio, open Assistant ⟩ Manage MCP Servers and turn on \"Enable Studio as MCP server\", then press Retry."
            : "Roblox Studio is not running. Open your place, enable the MCP server in Assistant ⟩ Manage MCP Servers, then press Retry.",
        );
      }
      this.retries = 0;
      this.tools = null;
      if (!this.activeId || !instances.some((i) => i.id === this.activeId)) this.activeId = instances[0].id;
      const next: PairingState = { status: "connected", instances, activeId: this.activeId, checkedAt: Date.now() };
      this.set(next);
      return next;
    } catch (err) {
      await this.disconnectTransport();
      return this.fail("verify", "Verify", errMsg(err), "The bridge started but did not answer. Restart Studio and press Retry.");
    }
  }

  /** Every tool Studio exposes. Fetched once per connection and shared with the chat loop. */
  async listTools(): Promise<StudioTool[]> {
    if (!this.client) throw new Error("Not connected to the Studio bridge.");
    if (this.tools) return this.tools;
    const { tools } = await this.client.listTools();
    this.tools = tools as StudioTool[];
    return this.tools;
  }

  async listInstances(): Promise<StudioInstance[]> {
    if (!this.client) throw new Error("Not connected to the Studio bridge.");
    const res = await this.client.callTool({ name: "list_roblox_studios", arguments: {} });
    return parseStudioList(toolText(res));
  }

  setActive(id: string) {
    if (this.state.status === "connected" && this.state.instances.some((i) => i.id === id)) {
      this.activeId = id;
      this.set({ ...this.state, activeId: id });
    }
  }

  /** Re-read the Studio window list without dropping the bridge or killing a running turn. */
  async refresh(): Promise<RefreshResult> {
    if (!this.client || this.state.status !== "connected") return { ok: false, message: "Studio is not connected." };
    // Studio runs one MCP call at a time, so the panel's periodic check can land while a long
    // tool call is still running and time out. "Could not check" is not "the window changed":
    // leave the session alone and let the next check answer. A crash here used to end the turn
    // with a window-changed error while the place was still open.
    let instances: StudioInstance[] = [];
    let answered = false;
    let lastError: unknown = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        instances = await this.listInstances();
        answered = true;
        if (instances.length > 0 && (!this.activeId || instances.some((item) => item.id === this.activeId))) break;
      } catch (err) {
        lastError = err;
      }
      if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 250));
    }
    if (!answered) {
      return { ok: false, message: lastError ? errMsg(lastError) : "Studio did not answer the connection check." };
    }
    if (instances.length === 0) {
      if (await studioRunning()) {
        // Studio answered but reported no place, which happens mid-reload; do not drop the
        // session, because that is what aborted a turn in progress.
        return { ok: false, message: "Studio reported no open place." };
      }
      this.fail(
        "studio-closed",
        "Studio",
        "Studio stopped reporting an open place.",
        "The place may have been closed. Reopen it in Studio, then press Retry.",
      );
      return { ok: false, message: "No Studio window is connected." };
    }
    // Only a list that still lacks the window after both attempts is a real disappearance.
    if (!this.activeId || !instances.some((i) => i.id === this.activeId)) this.activeId = instances[0].id;
    this.set({ status: "connected", instances, activeId: this.activeId, checkedAt: Date.now() });
    return { ok: true, message: `${instances.length} Studio window${instances.length === 1 ? "" : "s"} connected.` };
  }

  /** Read-only diagnostic report, safe to run at any time. */
  async diagnose(): Promise<DiagnosticStep[]> {
    const steps: DiagnosticStep[] = [];
    steps.push({ name: "Platform", ok: process.platform === "win32" || process.platform === "darwin", detail: `${process.platform} ${process.arch}` });
    const installed = studioInstalled();
    steps.push({ name: "Roblox Studio installed", ok: installed, detail: installed ? studioInstallDetail() : "Not found. Install Studio from create.roblox.com." });
    const running = await studioRunning();
    steps.push({ name: "Studio open", ok: running, detail: running ? "Studio is running" : "Studio is not running" });
    const launcher = findLauncher();
    steps.push({
      name: `MCP launcher (${process.platform === "darwin" ? "StudioMCP" : "mcp.bat"})`,
      ok: !!launcher,
      detail: launcher ?? `Not found. Looked in ${launcherCandidates().length} location(s).`,
    });
    steps.push({ name: "Bridge running", ok: this.client !== null, detail: this.client ? "Connected to the Studio bridge" : "Not started" });
    steps.push({
      name: "MCP server enabled",
      ok: this.client !== null && this.state.status === "connected",
      detail: this.client === null ? "Unknown until the bridge connects" : this.state.status === "connected" ? "Studio answered a read-only request" : "The bridge is running but Studio has not answered yet",
    });
    if (this.client) {
      try {
        const list = await this.listInstances();
        steps.push({
          name: "Studio instances",
          ok: list.length > 0,
          detail: list.length
            ? list.map((i) => `${i.name}${i.placeId ? ` (place ${i.placeId})` : " (local place)"}`).join(", ")
            : "None open",
        });
        const active = list.find((i) => i.id === this.activeId) ?? list[0];
        steps.push({
          name: "Selected window",
          ok: !!active,
          detail: active ? `${active.name}${active.placeId ? ` · place ${active.placeId}` : " · local place"}` : "None selected",
        });
      } catch (err) {
        steps.push({ name: "Studio instances", ok: false, detail: errMsg(err) });
      }
    }
    return steps;
  }

  async disconnect() {
    this.wantConnected = false;
    this.retries = 0;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    await this.disconnectTransport();
    this.set({ status: "idle" });
  }

  private async disconnectTransport() {
    try {
      await this.client?.close();
    } catch {
      /* already closed */
    }
    this.client = null;
    this.transport = null;
    this.tools = null;
  }

  private async onDisconnected(): Promise<void> {
    this.client = null;
    this.transport = null;
    if (!this.wantConnected) return;
    if (this.retries >= 5) {
      const running = await studioRunning();
      this.set({
        status: "error",
        step: "Reconnect",
        message: "Lost the connection to Studio repeatedly.",
        hint: running
          ? "Studio is open but stopped answering. Restart Studio, turn the MCP server back on, then press Retry."
          : "Studio appears to be closed. Open your place and press Retry.",
        code: "reconnect",
      });
      return;
    }
    this.retries += 1;
    const delay = Math.min(2000 * 2 ** (this.retries - 1), 30000);
    this.set({
      status: "connecting",
      step: `Connection lost, reconnecting (attempt ${this.retries})`,
      stage: "retry",
      attempt: this.retries,
    });
    this.retryTimer = setTimeout(() => void this.connect(), delay);
  }

  /** Call any Studio MCP tool, targeting the active instance. Returns text and any images it produced. */
  async callStudioToolRich(name: string, args: Record<string, unknown>, signal?: AbortSignal, target?: StudioTarget): Promise<{ text: string; images: string[] }> {
    if (target) this.assertTarget(target);
    if (!this.client || this.state.status !== "connected") throw new Error("Studio is not connected.");
    if (!this.state.activeId) throw new Error("No Studio instance selected.");
    const res = await this.client.callTool({ name, arguments: { ...args, studio_id: target?.id ?? this.state.activeId } }, undefined, { signal });
    if (target) this.assertTarget(target);
    const text = toolText(res);
    const failure = toolFailure(res, name, text);
    if (failure) throw new Error(failure);
    return { text, images: imageDataUrls(res) };
  }

  /** The text-only form, for every caller that cannot show an image. */
  async callStudioTool(name: string, args: Record<string, unknown>, signal?: AbortSignal, target?: StudioTarget): Promise<string> {
    return (await this.callStudioToolRich(name, args, signal, target)).text;
  }

  private fail(code: PairingCode, step: string, message: string, hint: string): PairingState {
    const s: PairingState = { status: "error", step, message, hint, code };
    this.set(s);
    return s;
  }
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
