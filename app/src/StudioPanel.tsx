import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./icons";

const sf = window.sf;

export type StudioInfo = {
  status: string;
  stage?: string;
  step?: string;
  message?: string;
  hint?: string;
  count?: number;
  name?: string;
};

export type StudioWindow = { id: string; name: string; placeId?: string };

type DiagStep = { name: string; ok: boolean; detail: string };
type ToolList = { tools: Array<{ name: string; description: string }>; total: number };

/** Roblox Studio connection: live state, actions, window choice, tool count and diagnostics. */
export function StudioPanel({
  info,
  instances,
  activeId,
  onConnect,
  onClose,
}: {
  info: StudioInfo;
  instances: StudioWindow[];
  activeId: string | null;
  onConnect: () => void;
  onClose: () => void;
}) {
  const connected = info.status === "connected";
  const connecting = info.status === "connecting";
  const waiting = connecting && info.stage === "wait";
  const failed = info.status === "error";
  const [steps, setSteps] = useState<DiagStep[] | null>(null);
  const [diagnosing, setDiagnosing] = useState(false);
  const [tools, setTools] = useState<ToolList | null>(null);
  const [notice, setNotice] = useState("");
  const [opening, setOpening] = useState(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  // Only the newest check may write its report: a slow older answer must not overwrite a newer one.
  const diagSeq = useRef(0);

  const runDiagnose = useCallback(async () => {
    const seq = ++diagSeq.current;
    setDiagnosing(true);
    try {
      const result = await sf.studio.diagnose();
      if (seq === diagSeq.current) setSteps(Array.isArray(result) ? (result as DiagStep[]) : []);
    } catch {
      if (seq === diagSeq.current) setSteps([{ name: "Connection check", ok: false, detail: "The diagnostic check did not answer." }]);
    } finally {
      if (seq === diagSeq.current) setDiagnosing(false);
    }
  }, []);

  // The check is read-only, so run it on open and again after each change of the connection state
  // or wait hint (the hint changes once Studio is detected as open).
  const stateKey = `${info.status}|${info.stage ?? ""}|${info.name ?? ""}|${info.step ?? ""}`;
  useEffect(() => {
    void runDiagnose();
  }, [stateKey, runDiagnose]);

  useEffect(() => {
    if (!connected) {
      setTools(null);
      return;
    }
    let live = true;
    void sf.studio
      .tools()
      .then((list) => {
        if (live) setTools(list);
      })
      .catch(() => {
        if (live) setTools({ tools: [], total: 0 });
      });
    return () => {
      live = false;
    };
  }, [connected, info.name, info.count]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      onCloseRef.current();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const openStudio = async () => {
    setNotice("");
    setOpening(true);
    try {
      const result = await sf.studio.openStudio();
      if (result && !result.ok && result.message) setNotice(result.message);
    } catch {
      setNotice("Roblox Studio could not be opened from this app.");
    } finally {
      setOpening(false);
    }
  };

  const refresh = async () => {
    setNotice("");
    try {
      const result = await sf.studio.refresh();
      if (result && !result.ok && result.message) setNotice(result.message);
    } catch {
      setNotice("The connection check did not answer.");
    }
  };

  const disconnect = async () => {
    setNotice("");
    try {
      await sf.studio.disconnect();
    } catch {
      setNotice("Studio could not be disconnected.");
    }
  };

  const active = instances.find((item) => item.id === activeId) ?? instances[0];
  const title = connected
    ? info.count && info.count > 1
      ? `Connected · ${info.count} Studio windows`
      : "Connected to Roblox Studio"
    : connecting
      ? waiting
        ? "Waiting for Roblox Studio"
        : info.step ?? "Connecting to Roblox Studio…"
      : failed
        ? "Could not connect to Roblox Studio"
        : "Not connected";

  return createPortal(
    <div className="menu-backdrop" onClick={onClose}>
      <div className="menu studio-panel" role="dialog" aria-label="Roblox Studio connection" onClick={(e) => e.stopPropagation()}>
        <div className="menu-head">
          <div>
            <div className="menu-title">Roblox Studio</div>
            <div className="muted menu-sub">Connect StudioForge to your open place so chat can read, check and change it.</div>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close Studio connection">
            ×
          </button>
        </div>
        <div className="studio-panel-body">
          <div className={`studio-status ${connected ? "ok" : connecting ? "wait" : failed ? "err" : "idle"}`} role="status" aria-live="polite">
            <span className="studio-status-dot" aria-hidden="true" />
            <div className="studio-status-copy">
              <div className="studio-status-title">{title}</div>
              {connected && (
                <div className="muted small">
                  {active ? `${active.name}${active.placeId ? ` · place ${active.placeId}` : " · local place"}` : "Studio answered a read-only request."}
                </div>
              )}
              {connecting && (
                <div className="muted small">
                  {waiting
                    ? info.step ?? "Studio connects on its own when your place is open and the MCP server is on."
                    : "This usually takes a few seconds."}
                </div>
              )}
              {failed && (
                <>
                  <div className="studio-status-error">{info.message}</div>
                  {info.hint && <div className="muted small">{info.hint}</div>}
                </>
              )}
              {!connected && !connecting && !failed && (
                <div className="muted small">Connect to read, check and change the place that is open in Studio.</div>
              )}
            </div>
          </div>

          <div className="studio-actions">
            {connected ? (
              <>
                <button type="button" className="btn small-btn" onClick={() => void refresh()}>
                  <Icon name="refresh" size={13} />
                  Refresh
                </button>
                <button type="button" className="btn ghost small-btn" onClick={() => void disconnect()}>
                  <Icon name="x" size={13} />
                  Disconnect
                </button>
              </>
            ) : connecting ? (
              <>
                {waiting && (
                  <button type="button" className="btn small-btn" onClick={() => void openStudio()} disabled={opening}>
                    <Icon name="external" size={13} />
                    {opening ? "Opening…" : "Open Studio"}
                  </button>
                )}
                <button type="button" className="btn ghost small-btn" onClick={() => void disconnect()}>
                  <Icon name="x" size={13} />
                  Stop
                </button>
              </>
            ) : (
              <>
                <button type="button" className="btn primary small-btn" onClick={onConnect}>
                  <Icon name="plug" size={13} />
                  {failed ? "Retry connection" : "Connect Studio"}
                </button>
                <button type="button" className="btn ghost small-btn" onClick={() => void openStudio()} disabled={opening}>
                  <Icon name="external" size={13} />
                  {opening ? "Opening…" : "Open Studio"}
                </button>
              </>
            )}
          </div>
          {notice && (
            <div className="studio-notice muted small" role="alert">
              {notice}
            </div>
          )}

          {connected && instances.length > 1 && (
            <div className="studio-section">
              <div className="side-label">Studio window</div>
              <div className="studio-windows" role="radiogroup" aria-label="Studio window">
                {instances.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    role="radio"
                    aria-checked={item.id === activeId}
                    className={`studio-window${item.id === activeId ? " on" : ""}`}
                    onClick={() => void sf.studio.setActive(item.id)}
                  >
                    <span className="studio-window-dot" aria-hidden="true" />
                    <span className="truncate">{item.name}</span>
                    {item.placeId && <span className="muted small studio-window-place">place {item.placeId}</span>}
                  </button>
                ))}
              </div>
            </div>
          )}

          {connected && (
            <div className="studio-section studio-tools" role="status">
              <Icon name="wrench" size={12} />
              <span>
                {tools
                  ? `${tools.tools.length} Studio tool${tools.tools.length === 1 ? "" : "s"} ready for chat${tools.total > tools.tools.length ? ` · ${tools.total} tools on the bridge` : ""}`
                  : "Reading the Studio tool list…"}
              </span>
            </div>
          )}

          <div className="studio-section">
            <div className="studio-diag-head">
              <div className="side-label">Connection check</div>
              <button type="button" className="btn ghost small-btn" onClick={() => void runDiagnose()} disabled={diagnosing}>
                <Icon name="refresh" size={12} />
                {diagnosing ? "Checking…" : "Run again"}
              </button>
            </div>
            <ul className="studio-diag">
              {steps === null && <li className="studio-diag-loading muted small">Running read-only checks…</li>}
              {(steps ?? []).map((step) => (
                <li key={step.name} className={step.ok ? "ok" : "warn"}>
                  <span className="studio-diag-mark" aria-hidden="true">
                    <Icon name={step.ok ? "check" : "x"} size={11} />
                  </span>
                  <span className="studio-diag-name">{step.name}</span>
                  <span className="muted small studio-diag-detail">{step.detail}</span>
                </li>
              ))}
            </ul>
          </div>

          <p className="muted small studio-help">
            In Roblox Studio, open your place and turn on Assistant ⟩ Manage MCP Servers ⟩ “Enable Studio as MCP server”. StudioForge keeps the
            bridge ready while the app runs, so Studio connects on its own when you open a place.
          </p>
        </div>
      </div>
    </div>,
    document.body,
  );
}
