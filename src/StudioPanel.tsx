import { useEffect, useState } from "react";
import { copyText } from "./clipboard";
import { Icon } from "./icons";

type StudioInstance = { id: string; name: string; placeId?: string };

type Stage = "check" | "bridge" | "verify" | "retry";

type PairingState =
  | { status: "idle" }
  | { status: "connecting"; step: string; stage?: Stage; attempt?: number }
  | { status: "connected"; instances: StudioInstance[]; activeId: string | null; checkedAt: number }
  | { status: "error"; message: string; hint: string; step: string; code?: PairingCode };

type PairingCode =
  | "platform"
  | "not-installed"
  | "no-launcher"
  | "studio-closed"
  | "mcp-disabled"
  | "bridge"
  | "verify"
  | "dropped"
  | "reconnect";

type DiagStep = { name: string; ok: boolean; detail: string };

const sf = window.sf;

/** Friendly names for the Studio tools offered to the AI. */
const TOOL_NAMES: Record<string, string> = {
  get_studio_state: "Studio state",
  search_game_tree: "Game tree",
  inspect_instance: "Inspect instance",
  script_search: "Find scripts",
  script_grep: "Search code",
  script_read: "Read script",
  get_console_output: "Output log",
  multi_edit: "Edit scripts",
  execute_luau: "Run Luau",
  start_stop_play: "Playtest",
  search_asset: "Find assets",
  insert_asset: "Insert asset",
  screen_capture: "Capture viewport",
  user_mouse_input: "Simulate pointer",
  user_keyboard_input: "Simulate keyboard",
  http_get: "Roblox docs",
};

/** The three things pairing does, shown while it runs. */
const STAGES: Array<{ id: Exclude<Stage, "retry">; label: string }> = [
  { id: "check", label: "Find Roblox Studio" },
  { id: "bridge", label: "Start the MCP bridge" },
  { id: "verify", label: "Ask Studio for its open places" },
];

function stageIndex(stage: Stage | undefined): number {
  if (stage === "retry") return 1;
  const i = STAGES.findIndex((s) => s.id === stage);
  return i < 0 ? 0 : i;
}

/** What went wrong, in the words a Roblox creator uses, and the one action that fixes it. */
const FAILURES: Record<PairingCode, { title: string; where: string; action: "retry" | "open-studio" | "guide" | "install" }> = {
  platform: { title: "Roblox Studio pairing needs Windows or macOS", where: "This build is not running on Windows or macOS", action: "retry" },
  "not-installed": { title: "Roblox Studio is not installed", where: "StudioForge looked in the usual Roblox Studio install locations", action: "install" },
  "no-launcher": { title: "Studio's MCP launcher is missing", where: "Roblox ships the MCP launcher with Studio itself", action: "guide" },
  "studio-closed": { title: "Roblox Studio is not running", where: "Pairing reached Studio but no window answered", action: "open-studio" },
  "mcp-disabled": { title: "Studio's MCP server is off", where: "Studio is open but declined the connection", action: "guide" },
  bridge: { title: "The MCP bridge would not start", where: "The launcher exited before Studio answered", action: "retry" },
  verify: { title: "Studio did not answer the check", where: "The bridge started but the reply never arrived", action: "retry" },
  dropped: { title: "Studio stopped reporting a place", where: "The connection was working a moment ago", action: "retry" },
  reconnect: { title: "Studio kept dropping the connection", where: "Five reconnect attempts failed", action: "retry" },
};

/** "12s ago" for the last successful check. */
function since(ts: number, now: number): string {
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 5) return "just now";
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  return `${Math.floor(s / 3600)}h ago`;
}

export function StudioPanel({ onDevicePass }: { onDevicePass?: (labels: string[]) => void }) {
  const [devices, setDevices] = useState<Array<{ label: string; core: boolean }>>([]);
  useEffect(() => {
    void sf.studio.devices().then((list) => setDevices(list));
  }, []);
  const [state, setState] = useState<PairingState>({ status: "idle" });
  const [diag, setDiag] = useState<DiagStep[] | null>(null);
  const [diagBusy, setDiagBusy] = useState(false);
  const [opening, setOpening] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [now, setNow] = useState(Date.now());
  const [tools, setTools] = useState<{ tools: Array<{ name: string; description: string }>; total: number }>({
    tools: [],
    total: 0,
  });
  const [askBeforeEdits, setAskBeforeEdits] = useState(false);

  // The write guard is a preference, not connection state, so it is read once from settings.
  useEffect(() => {
    void sf.settings.get().then((s) => setAskBeforeEdits((s as { askBeforeEdits?: boolean }).askBeforeEdits === true));
  }, []);

  useEffect(() => {
    void sf.studio.state().then((s) => setState(s as PairingState));
    return sf.studio.onState((s) => {
      setState(s as PairingState);
      setNotice(null);
    });
  }, []);

  const connected = state.status === "connected";
  const busy = state.status === "connecting";

  // A clock for "last checked", plus a periodic silent refresh so a closed Studio shows up.
  useEffect(() => {
    if (!busy && !connected) return;
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(tick);
  }, [busy, connected]);

  useEffect(() => {
    if (!connected) return;
    const poll = window.setInterval(() => void sf.studio.refresh(), 20_000);
    return () => window.clearInterval(poll);
  }, [connected]);

  // The cached tool list arrives after pairing; showing it is the proof the AI can act, not just chat.
  useEffect(() => {
    if (!connected) {
      setTools({ tools: [], total: 0 });
      return;
    }
    let cancelled = false;
    void sf.studio.tools().then((v) => {
      if (!cancelled) setTools(v);
    });
    return () => {
      cancelled = true;
    };
  }, [connected]);

  const connect = () => {
    setDiag(null);
    setNotice(null);
    void sf.studio.connect();
  };

  const openStudioNow = async () => {
    setOpening(true);
    try {
      const r = await sf.studio.openStudio();
      setNotice({ ok: r.ok, text: r.ok ? `${r.message} Turn on its MCP server, then press Retry.` : `Studio could not be opened: ${r.message}` });
    } finally {
      setOpening(false);
    }
  };

  // A failure should arrive with evidence, so the environment check runs without being asked.
  useEffect(() => {
    if (state.status !== "error") return;
    let cancelled = false;
    setDiagBusy(true);
    void sf.studio
      .diagnose()
      .then((steps) => {
        if (!cancelled) setDiag(steps as DiagStep[]);
      })
      .finally(() => {
        if (!cancelled) setDiagBusy(false);
      });
    return () => {
      cancelled = true;
    };
  }, [state.status, state.status === "error" ? state.step + state.message : ""]);

  const refresh = async () => {
    const r = await sf.studio.refresh();
    setNotice({ ok: r.ok, text: r.message });
  };

  /** Optimistic: the checkbox reacts immediately, then follows the saved value. */
  const toggleGuard = async () => {
    const next = !askBeforeEdits;
    setAskBeforeEdits(next);
    try {
      const r = await sf.settings.setGuard({ askBeforeEdits: next });
      setAskBeforeEdits(r.askBeforeEdits);
    } catch {
      setAskBeforeEdits(!next);
      setNotice({ ok: false, text: "The approval setting could not be saved." });
    }
  };

  const runDiagnostics = async () => {
    setDiagBusy(true);
    try {
      setDiag((await sf.studio.diagnose()) as DiagStep[]);
    } finally {
      setDiagBusy(false);
    }
  };

  const copyReport = () => {
    if (!diag) return;
    const text = diag.map((d) => `${d.ok ? "[ok]" : "[--]"} ${d.name}: ${d.detail}`).join("\n");
    void copyText(`StudioForge AI — Studio diagnostics\n${text}`).then((ok) =>
      setNotice({ ok, text: ok ? "Diagnostic report copied." : "The report could not be copied." }),
    );
  };

  // The main process should always send instances, but a malformed state must not blank the window.
  const instances = state.status === "connected" ? state.instances ?? [] : [];
  const active = state.status === "connected" ? instances.find((i) => i.id === state.activeId) : undefined;
  // Two open places can share a name; the place id is the only reliable way to tell them apart.
  const nameCounts = new Map<string, number>();
  for (const i of instances) nameCounts.set(i.name, (nameCounts.get(i.name) ?? 0) + 1);
  const labelFor = (i: StudioInstance) =>
    (nameCounts.get(i.name) ?? 0) > 1 && i.placeId ? `${i.name} (Place ${i.placeId})` : i.name;
  const openGuide = () => window.open("https://create.roblox.com/docs/studio/mcp", "_blank", "noopener");

  return (
    <div className="panel right">
      <div className="brand studio-head">
        <span>Roblox Studio</span>
        <StatusBadge state={state} />
      </div>

      <div className="studio-body">
        {state.status === "idle" && (
          <>
            <div className="card studio-card">
              <div className="studio-card-title">Pair in three steps</div>
              <ol className="studio-steps">
                <li>
                  <span className="step-num">1</span>
                  <span>Open your place in Roblox Studio.</span>
                </li>
                <li>
                  <span className="step-num">2</span>
                  <span>
                    In Studio, open <strong>Assistant ⟩ Manage MCP Servers</strong> and turn on{" "}
                    <strong>Enable Studio as MCP server</strong>.
                  </span>
                </li>
                <li>
                  <span className="step-num">3</span>
                  <span>Press Connect below. StudioForge starts the bridge and checks the link.</span>
                </li>
              </ol>
            </div>
            <button className="btn primary block" onClick={connect}>
              <Icon name="plug" size={15} />Connect to Roblox Studio
            </button>
            <button className="studio-guide-link" onClick={openGuide}>
              <Icon name="book" size={12} />Official MCP setup guide<Icon name="external" size={11} />
            </button>
          </>
        )}

        {busy && (
          <div className="card studio-card" role="status" aria-live="polite">
            <div className="studio-progress">
              <span className="studio-spinner" aria-hidden="true" />
              <span>{state.step}</span>
            </div>
            <ol className="connect-steps">
              {STAGES.map((s) => {
                const pos = stageIndex(state.stage);
                const mine = stageIndex(s.id);
                const done = pos > mine;
                const current = pos === mine;
                return (
                  <li key={s.id} className={done ? "done" : current ? "current" : "pending"}>
                    <span className="stage-mark" aria-hidden="true">
                      {done ? "✓" : current ? <span className="stage-pulse" /> : ""}
                    </span>
                    <span>{s.label}</span>
                  </li>
                );
              })}
            </ol>
            <div className="muted small" style={{ marginTop: 8 }}>
              This usually takes a few seconds. Keep Studio open.
            </div>
            <button className="btn ghost small-btn" style={{ marginTop: 10 }} onClick={() => void sf.studio.disconnect()}>
              <Icon name="x" size={13} />Cancel
            </button>
          </div>
        )}

        {state.status === "error" && (
          <div className="card studio-card studio-error" role="alert">
            <div className="studio-error-head">
              <span className="error-mark" aria-hidden="true">
                !
              </span>
              <div>
                <div className="error-title">{FAILURES[state.code ?? "bridge"].title}</div>
                <div className="muted small">{FAILURES[state.code ?? "bridge"].where}</div>
              </div>
            </div>
            <div className="studio-error-detail">{state.message}</div>
            {state.hint && <div className="studio-error-hint">{state.hint}</div>}
            <div className="studio-actions">
              {FAILURES[state.code ?? "bridge"].action === "open-studio" && (
                <button className="btn primary" onClick={() => void openStudioNow()} disabled={opening}>
                  <Icon name={opening ? "loader" : "external"} size={14} />{opening ? "Opening…" : "Open Roblox Studio"}
                </button>
              )}
              {FAILURES[state.code ?? "bridge"].action === "install" && (
                <button className="btn primary" onClick={() => window.open("https://www.roblox.com/download/studio", "_blank", "noopener")}>
                  <Icon name="download" size={14} />Get Roblox Studio<Icon name="external" size={12} />
                </button>
              )}
              {FAILURES[state.code ?? "bridge"].action === "guide" && (
                <button className="btn primary" onClick={openGuide}>
                  <Icon name="book" size={14} />Open setup guide
                </button>
              )}
              <button className={`btn ${FAILURES[state.code ?? "bridge"].action === "retry" ? "primary" : ""}`} onClick={connect}>
                <Icon name="refresh" size={14} />Retry
              </button>
              <button className="btn ghost" onClick={() => void runDiagnostics()} disabled={diagBusy}>
                <Icon name={diagBusy ? "loader" : "wrench"} size={14} />{diagBusy ? "Checking…" : "Diagnostics"}
              </button>
            </div>
            {FAILURES[state.code ?? "bridge"].action !== "guide" && (
              <button className="studio-guide-link" onClick={openGuide}>
                <Icon name="book" size={12} />Official MCP setup guide<Icon name="external" size={11} />
              </button>
            )}
          </div>
        )}

        {connected && (
          <>
            <div className="card studio-card">
              <div className="studio-place-head">
                <div className="studio-place-name" title={active?.name}>
                  {active?.name ?? "Studio window"}
                </div>
                <span className="chip live-chip">Live</span>
              </div>
              <div className="studio-place-meta">
                <span>Official Roblox MCP</span>
                <span aria-hidden="true">·</span>
                <span>checked {since(state.checkedAt, now)}</span>
              </div>
              <label className="field" style={{ marginTop: 12 }}>
                <span>Editing window</span>
                <select
                  className="input"
                  value={state.activeId ?? ""}
                  onChange={(e) => void sf.studio.setActive(e.target.value)}
                  aria-label="Studio window"
                >
                  {instances.map((i) => (
                    <option key={i.id} value={i.id}>
                      {labelFor(i)}
                    </option>
                  ))}
                </select>
              </label>
              <div className="muted small" style={{ marginTop: 6 }}>
                {active ? "Only this window is edited; other open places stay untouched." : "Choose which open place the AI edits."}
              </div>
              <div className="studio-place">
                {active?.placeId ? (
                  <>
                    Place ID <code>{active.placeId}</code>
                  </>
                ) : (
                  "Local place — not published to Roblox"
                )}
              </div>
              <div className="studio-actions compact-actions">
                <button className="btn ghost small-btn" onClick={() => void refresh()} title="Re-read the open Studio windows">
                  <Icon name="refresh" size={13} />Refresh
                </button>
                <button
                  className="btn ghost small-btn"
                  onClick={() => void runDiagnostics()}
                  disabled={diagBusy}
                  title="Run a read-only connection check"
                  aria-label="Run diagnostics"
                >
                  <Icon name={diagBusy ? "loader" : "check"} size={13} />{diagBusy ? "Checking…" : "Check"}
                </button>
                <button className="btn ghost small-btn" onClick={() => void sf.studio.disconnect()} title="Close the MCP bridge">
                  <Icon name="x" size={13} />Disconnect
                </button>
              </div>
            </div>
            <div className="card studio-card">
              <div className="studio-card-title">Full device pass</div>
              <div className="muted small">
                Runs the interface at every screen size through Studio&apos;s device simulator: set the emulated device, run the layout audit
                in the client, capture what it looks like, fix, then re-audit that size.
              </div>
              {devices.length > 0 && (
                <div className="tool-chip-list">
                  {devices
                    .filter((d) => d.core)
                    .map((d) => (
                      <span key={d.label} className="tool-chip" title={d.label}>
                        {d.label.replace(/\(.*\)/, "").trim()}
                      </span>
                    ))}
                </div>
              )}
              <button
                className="btn primary small-btn"
                disabled={!onDevicePass}
                title="Write the device pass request into the composer"
                onClick={() => onDevicePass?.(devices.filter((d) => d.core).map((d) => d.label))}
              >
                <Icon name="panel-right" size={13} />Set up a device pass
              </button>
              <div className="muted small">
                {devices.length > 0
                  ? `${devices.filter((d) => d.core).length} of ${devices.length} profiles are checked by default; ask for the rest by name.`
                  : "Loading the device list…"}
              </div>
            </div>
            <div className="card studio-card">
              <div className="studio-card-title">Tools the AI can use</div>
              {tools.tools.length === 0 ? (
                <div className="muted small">Studio did not report a supported tool set. Reconnect, or update Studio.</div>
              ) : (
                <>
                  <div className="muted small">
                    {tools.tools.length} of {tools.total} Studio tools are offered to the AI.
                  </div>
                  <div className="tool-chip-list">
                    {tools.tools.map((t) => (
                      <span key={t.name} className="tool-chip" title={t.description || t.name}>
                        {TOOL_NAMES[t.name] ?? t.name.replace(/_/g, " ")}
                      </span>
                    ))}
                  </div>
                  <div className="muted small">
                    {askBeforeEdits
                      ? "Each edit or code run waits for your approval."
                      : "The AI applies edits and runs code directly. Every step is logged."}
                  </div>
                </>
              )}
              <label className="switch guard-switch">
                <input type="checkbox" checked={askBeforeEdits} onChange={() => void toggleGuard()} />
                <span>Ask before edits and code runs</span>
              </label>
            </div>
            <div className="muted small studio-hint">
              {state.instances.length} Studio window{state.instances.length === 1 ? "" : "s"} open. Rechecked every 20
              seconds; the bridge reconnects on its own if Studio restarts.
            </div>
          </>
        )}

        {notice && (
          <div className={`studio-notice ${notice.ok ? "ok-text" : "error-text"}`} role="status">
            {notice.text}
          </div>
        )}

        {diag && (
          <div className="studio-diag">
            <div className="studio-row">
              <span className="section-title" style={{ padding: 0 }}>
                Diagnostic report
              </span>
              <button className="btn ghost small-btn" onClick={copyReport}>
                <Icon name="copy" size={13} />Copy
              </button>
            </div>
            <ul className="diag-list">
              {diag.map((d) => (
                <li key={d.name}>
                  <span className={`dot ${d.ok ? "ok" : "err"}`} aria-hidden="true" />
                  <div>
                    <div className="diag-name">
                      {d.name}
                      <span className={`chip ${d.ok ? "free" : "warn"}`}>{d.ok ? "ok" : "check"}</span>
                    </div>
                    <div className="diag-detail">{d.detail}</div>
                  </div>
                </li>
              ))}
            </ul>
            {state.status === "idle" && (
              <button className="btn small-btn" onClick={connect}>
                <Icon name="refresh" size={13} />Retry connection
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function StatusBadge({ state }: { state: PairingState }) {
  const map = {
    idle: { cls: "", text: "Not connected" },
    connecting: { cls: "warn", text: "Connecting" },
    connected: { cls: "ok", text: "Connected" },
    error: { cls: "err", text: "Error" },
  } as const;
  // An unexpected status must not blank the whole window.
  const m = map[state.status] ?? { cls: "", text: state.status || "Unknown" };
  return (
    <span className="badge">
      <span className={`dot ${m.cls}`} />
      {m.text}
    </span>
  );
}
