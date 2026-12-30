import { spawn, type ChildProcess } from "node:child_process";

const LATEST_PROTOCOL_VERSION = "2025-11-25";
const SUPPORTED_PROTOCOL_VERSIONS = [LATEST_PROTOCOL_VERSION, "2025-06-18", "2025-03-26", "2024-11-05", "2024-10-07"];
const DEFAULT_REQUEST_TIMEOUT_MSEC = 60000;
const DEFAULT_MAX_BUFFER_SIZE = 10 * 1024 * 1024;
const CONNECTION_CLOSED = -32000;
const REQUEST_TIMEOUT = -32001;
const METHOD_NOT_FOUND = -32601;
const INTERNAL_ERROR = -32603;

/** The small set of environment variables the Studio launcher needs, kept free of secrets. */
const DEFAULT_INHERITED_ENV_VARS = process.platform === "win32"
  ? [
      "APPDATA",
      "HOMEDRIVE",
      "HOMEPATH",
      "LOCALAPPDATA",
      "PATH",
      "PROCESSOR_ARCHITECTURE",
      "SYSTEMDRIVE",
      "SYSTEMROOT",
      "TEMP",
      "USERNAME",
      "USERPROFILE",
      "PROGRAMFILES",
    ]
  : ["HOME", "LOGNAME", "PATH", "SHELL", "TERM", "USER"];

function defaultChildEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of DEFAULT_INHERITED_ENV_VARS) {
    const value = process.env[key];
    if (value === undefined || value.startsWith("()")) continue;
    env[key] = value;
  }
  return env;
}

function unrefDelay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref();
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export class McpError extends Error {
  constructor(readonly code: number, message: string) {
    super(`MCP error ${code}: ${message}`);
    this.name = "McpError";
  }
}

export type McpTransportOptions = {
  command: string;
  args?: string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  requestTimeoutMs?: number;
};

export type McpRequestOptions = {
  signal?: AbortSignal;
  timeoutMs?: number;
};

export type McpToolInfo = {
  name: string;
  description?: string;
  inputSchema: { type?: string; properties?: Record<string, unknown>; required?: string[] };
  [key: string]: unknown;
};

export type McpToolResult = {
  content?: Array<{ type?: string; text?: string; data?: string; mimeType?: string; [key: string]: unknown }>;
  structuredContent?: unknown;
  isError?: boolean;
  [key: string]: unknown;
};

type PendingRequest = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
};

/**
 * Minimal stdio MCP client for the Studio bridge.
 *
 * It speaks newline-delimited JSON-RPC 2.0 and implements the handshake, tools/list and tools/call,
 * including cancellation and the default 60s request timeout. It keeps the Studio bridge free of a
 * third-party MCP protocol dependency.
 */
export class McpStdioClient {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  private child: ChildProcess | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingRequest>();
  private buffer: Buffer | null = null;
  private readonly requestTimeoutMs: number;

  constructor(private readonly options: McpTransportOptions) {
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MSEC;
  }

  async connect(): Promise<void> {
    if (this.child) throw new Error("MCP client already started.");
    const child = spawn(this.options.command, this.options.args ?? [], {
      cwd: this.options.cwd,
      env: { ...defaultChildEnv(), ...this.options.env },
      stdio: ["pipe", "pipe", "ignore"],
      shell: false,
      windowsHide: process.platform === "win32",
    });
    this.child = child;
    child.stdin?.on("error", (error) => this.onerror?.(error));
    child.stdout?.on("error", (error) => this.onerror?.(error));
    child.on("error", (error) => this.onerror?.(error));
    child.stdout?.on("data", (chunk: Buffer) => this.onData(chunk));
    child.on("close", () => this.onChildClose(child));

    try {
      await new Promise<void>((resolve, reject) => {
        const cleanup = () => {
          child.off("spawn", onSpawn);
          child.off("error", onError);
        };
        const onSpawn = () => {
          cleanup();
          resolve();
        };
        const onError = (error: Error) => {
          cleanup();
          reject(error);
        };
        child.once("spawn", onSpawn);
        child.once("error", onError);
      });
    } catch (error) {
      if (this.child === child) this.child = null;
      throw error;
    }

    try {
      // The Studio launcher answers initialize in well under a second. A long wait here only
      // hides a broken or busy launcher, so the handshake gets a shorter limit than tool calls.
      const result = await this.request(
        "initialize",
        {
          protocolVersion: LATEST_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: "studioforge-ai", version: "0.1.0" },
        },
        { timeoutMs: Math.min(this.requestTimeoutMs, 20_000) },
      );
      if (!isRecord(result) || typeof result.protocolVersion !== "string") {
        throw new Error(`Server sent invalid initialize result: ${JSON.stringify(result)}`);
      }
      if (!SUPPORTED_PROTOCOL_VERSIONS.includes(result.protocolVersion)) {
        throw new Error(`Server's protocol version is not supported: ${result.protocolVersion}`);
      }
      await this.notify("notifications/initialized");
    } catch (error) {
      await this.close().catch(() => {});
      throw error;
    }
  }

  async listTools(options?: McpRequestOptions): Promise<{ tools: McpToolInfo[] }> {
    const result = await this.request("tools/list", undefined, options);
    if (!isRecord(result) || !Array.isArray(result.tools)) {
      throw new Error("Server sent invalid tools/list result: missing tools array");
    }
    const tools: McpToolInfo[] = [];
    for (const raw of result.tools) {
      if (!isRecord(raw) || typeof raw.name !== "string" || !isRecord(raw.inputSchema)) {
        throw new Error("Server sent invalid tools/list result: a tool is missing name or inputSchema");
      }
      tools.push(raw as unknown as McpToolInfo);
    }
    return { tools };
  }

  async callTool(
    params: { name: string; arguments?: Record<string, unknown> },
    options?: McpRequestOptions,
  ): Promise<McpToolResult> {
    const request: Record<string, unknown> = { name: params.name };
    if (params.arguments !== undefined) request.arguments = params.arguments;
    const result = await this.request("tools/call", request, options);
    if (!isRecord(result) || !Array.isArray(result.content)) {
      throw new Error("Server sent invalid tools/call result: missing content");
    }
    return result as McpToolResult;
  }

  async close(): Promise<void> {
    const child = this.child;
    if (child) {
      this.child = null;
      const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
      try {
        child.stdin?.end();
      } catch {
        /* ignore */
      }
      await Promise.race([closed, unrefDelay(2000)]);
      if (child.exitCode === null) {
        try {
          child.kill("SIGTERM");
        } catch {
          /* ignore */
        }
        await Promise.race([closed, unrefDelay(2000)]);
      }
      if (child.exitCode === null) {
        try {
          child.kill("SIGKILL");
        } catch {
          /* ignore */
        }
      }
    }
    this.buffer = null;
    this.rejectAll(new McpError(CONNECTION_CLOSED, "Connection closed"));
  }

  private onChildClose(child: ChildProcess): void {
    if (this.child === child) this.child = null;
    this.buffer = null;
    try {
      this.onclose?.();
    } finally {
      this.rejectAll(new McpError(CONNECTION_CLOSED, "Connection closed"));
    }
  }

  private rejectAll(error: Error): void {
    const entries = [...this.pending.values()];
    this.pending.clear();
    for (const entry of entries) entry.reject(error);
  }

  private onData(chunk: Buffer): void {
    const next = this.buffer ? Buffer.concat([this.buffer, chunk]) : chunk;
    if (next.length > DEFAULT_MAX_BUFFER_SIZE) {
      this.buffer = null;
      this.onerror?.(new Error(`ReadBuffer exceeded maximum size of ${DEFAULT_MAX_BUFFER_SIZE} bytes`));
      void this.close().catch(() => {});
      return;
    }
    this.buffer = next;
    while (this.buffer) {
      const index = this.buffer.indexOf(0x0a);
      if (index === -1) break;
      const line = this.buffer.subarray(0, index).toString("utf8").replace(/\r$/, "");
      this.buffer = this.buffer.subarray(index + 1);
      if (this.buffer.length === 0) this.buffer = null;
      this.handleLine(line);
    }
  }

  private handleLine(line: string): void {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch (error) {
      this.onerror?.(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    this.handleMessage(message);
  }

  private handleMessage(message: unknown): void {
    if (!isRecord(message)) {
      this.onerror?.(new Error(`Unknown message type: ${JSON.stringify(message)}`));
      return;
    }
    const hasId = Object.prototype.hasOwnProperty.call(message, "id");
    if (typeof message.method === "string") {
      if (hasId) this.handleServerRequest(message);
      return;
    }
    if (!hasId || !("result" in message || "error" in message)) {
      this.onerror?.(new Error(`Unknown message type: ${JSON.stringify(message)}`));
      return;
    }
    const id = Number(message.id);
    const entry = this.pending.get(id);
    if (!entry) {
      this.onerror?.(new Error(`Received a response for an unknown message ID: ${JSON.stringify(message)}`));
      return;
    }
    if ("error" in message && message.error !== undefined) {
      const raw = message.error;
      if (!isRecord(raw)) {
        entry.reject(new McpError(INTERNAL_ERROR, "Internal error"));
        return;
      }
      const code = typeof raw.code === "number" ? raw.code : INTERNAL_ERROR;
      const text = typeof raw.message === "string" ? raw.message : "Internal error";
      entry.reject(new McpError(code, text));
      return;
    }
    entry.resolve(message.result);
  }

  private handleServerRequest(message: Record<string, unknown>): void {
    const id = message.id;
    const reply = message.method === "ping"
      ? { jsonrpc: "2.0", id, result: {} }
      : { jsonrpc: "2.0", id, error: { code: METHOD_NOT_FOUND, message: "Method not found" } };
    this.write(reply).catch((error) => {
      this.onerror?.(error instanceof Error ? error : new Error(String(error)));
    });
  }

  private notify(method: string, params?: unknown): Promise<void> {
    const message: Record<string, unknown> = { jsonrpc: "2.0", method };
    if (params !== undefined) message.params = params;
    return this.write(message);
  }

  private request(method: string, params: unknown, options?: McpRequestOptions): Promise<unknown> {
    return new Promise((resolve, reject) => {
      if (!this.child) {
        reject(new Error("Not connected"));
        return;
      }
      const signal = options?.signal;
      if (signal?.aborted) {
        reject(signal.reason ?? new Error("This operation was aborted"));
        return;
      }

      const id = this.nextId++;
      let settled = false;
      let timer: NodeJS.Timeout | null = null;
      const onAbort = () => cancel(signal?.reason);
      const cleanup = () => {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        signal?.removeEventListener("abort", onAbort);
      };
      const finish = (action: () => void) => {
        if (settled) return;
        settled = true;
        cleanup();
        this.pending.delete(id);
        action();
      };
      const cancel = (reason: unknown) => {
        if (settled) return;
        const error = reason instanceof McpError ? reason : new McpError(REQUEST_TIMEOUT, String(reason));
        this.notify("notifications/cancelled", { requestId: id, reason: String(reason) }).catch((err) => {
          const detail = err instanceof Error ? err.message : String(err);
          this.onerror?.(new Error(`Failed to send cancellation: ${detail}`));
        });
        finish(() => reject(error));
      };

      this.pending.set(id, {
        resolve: (value) => finish(() => resolve(value)),
        reject: (error) => finish(() => reject(error)),
      });
      signal?.addEventListener("abort", onAbort, { once: true });
      const timeout = options?.timeoutMs ?? this.requestTimeoutMs;
      if (timeout > 0) {
        timer = setTimeout(() => cancel(new McpError(REQUEST_TIMEOUT, "Request timed out")), timeout);
      }
      const message: Record<string, unknown> = { jsonrpc: "2.0", id, method };
      if (params !== undefined) message.params = params;
      this.write(message).catch((error) => {
        finish(() => reject(error instanceof Error ? error : new Error(String(error))));
      });
    });
  }

  private write(message: unknown): Promise<void> {
    return new Promise((resolve, reject) => {
      const stdin = this.child?.stdin;
      if (!stdin || stdin.destroyed || !stdin.writable) {
        reject(new Error("Not connected"));
        return;
      }
      try {
        stdin.write(`${JSON.stringify(message)}\n`, (error) => {
          if (error) reject(error);
          else resolve();
        });
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }
}
