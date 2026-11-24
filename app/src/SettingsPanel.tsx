import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { AccountCard } from "./AccountCard";
import { ModelImportCard } from "./ModelImportCard";
import { SponsorCard } from "./Sponsor";
import { ThemesCard } from "./ThemesCard";
import { UninstallCard } from "./UninstallCard";
import { UpdateCard } from "./UpdateCard";
import { Icon } from "./icons";
import type { ThemeId } from "./themes";

type LocalModelId = "qwen3b" | "qwen7b";
type Progress = { stage: string; percent: number; message: string; received?: number; total?: number };
type AiToolState = { allowed: boolean; available: boolean; saving: boolean };
type Status = {
  supported: boolean;
  installed: boolean;
  running: boolean;
  starting: boolean;
  modelId: string | null;
  modelName: string | null;
  alias: string | null;
  baseUrl: string;
  dir: string;
  bytes: number;
  progress: Progress | null;
  message: string | null;
  models: Array<{ id: LocalModelId; name: string; summary: string; bytes: number; note: string }>;
};

const sf = window.sf;

function gb(bytes: number): string {
  return `${(bytes / 1_073_741_824).toFixed(bytes >= 10_737_418_240 ? 0 : 1)} GB`;
}

function errorText(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err ?? "");
  return text.replace(/^Error invoking remote method '[^']+': (Error: )?/, "").trim() || "The add-on could not finish that step.";
}

/** Settings, themes, add-ons and uninstall controls in one dialog. */
export function SettingsPanel({ onClose, onChanged, signInSignal = 0, theme, themeId, ownedThemes, onThemeChange, onThemeRedeem, onAppearanceChange, onSponsorUnlocked }: {
  onClose: () => void;
  signInSignal?: number;
  onChanged: () => void;
  theme: "dark" | "light";
  themeId: ThemeId;
  ownedThemes: readonly ThemeId[];
  onThemeChange: (themeId: ThemeId) => void;
  onThemeRedeem: (themeId: ThemeId) => void;
  onAppearanceChange: (appearance: "dark" | "light") => void;
  onSponsorUnlocked: (total: number) => void;
}) {
  const [tab, setTab] = useState<"settings" | "themes" | "addons" | "uninstall">("settings");
  const [status, setStatus] = useState<Status | null>(null);
  const [choice, setChoice] = useState<LocalModelId>("qwen3b");
  const [busy, setBusy] = useState<"install" | "use" | "start" | "stop" | "remove" | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [aiTool, setAiTool] = useState<AiToolState | null>(null);
  const [tips, setTips] = useState<boolean | null>(null);
  const [signInPrompt, setSignInPrompt] = useState<boolean | null>(null);
  // Nested dialogs capture Escape themselves; Settings must not close underneath them.
  const [accountOpen, setAccountOpen] = useState(false);
  const [releaseLogOpen, setReleaseLogOpen] = useState(false);
  // Aurora is claimed with a StudioForge account, so the theme gallery needs the sign-in state.
  const [saveSignedIn, setSaveSignedIn] = useState(false);
  const refreshSaveSignedIn = () =>
    sf.save.status().then((next) => setSaveSignedIn(next.signedIn)).catch(() => undefined);

  useEffect(() => {
    void refreshSaveSignedIn();
  }, []);

  useEffect(() => {
    if (tab === "themes") void refreshSaveSignedIn();
  }, [tab]);

  const refresh = async () => {
    const next = await sf.localAI.status();
    setStatus(next);
    if (next.modelId === "qwen3b" || next.modelId === "qwen7b") setChoice(next.modelId);
    return next;
  };

  const refreshTips = async () => {
    const prefs = await sf.settings.get() as { showTips?: boolean; showSignInPrompt?: boolean };
    setTips(prefs.showTips !== false);
    setSignInPrompt(prefs.showSignInPrompt !== false);
  };

  const setTipsEnabled = async (enabled: boolean) => {
    const before = tips;
    setTips(enabled);
    try {
      const result = await sf.settings.setTips({ showTips: enabled });
      setTips(result.showTips !== false);
    } catch {
      setTips(before);
    }
  };

  const refreshAiTool = async () => {
    const prefs = await sf.settings.get() as { allowAiMeshTool?: boolean; aiMeshToolAvailable?: boolean };
    setAiTool({
      allowed: prefs.allowAiMeshTool === true,
      available: prefs.aiMeshToolAvailable === true,
      saving: false,
    });
  };

  useEffect(() => {
    void refresh().catch((err) => setMsg({ ok: false, text: errorText(err) }));
    void refreshAiTool().catch(() => setAiTool({ allowed: false, available: false, saving: false }));
    void refreshTips().catch(() => setTips(null));
    return sf.localAI.onProgress((p) => {
      setProgress(p);
      if (p.stage === "done" || p.stage === "error" || p.stage === "cancelled") void refresh();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onPopupFlags = (event: Event) => {
      const detail = (event as CustomEvent<{ name?: string; enabled?: boolean }>).detail;
      if (detail?.name === "signin") setSignInPrompt(detail.enabled !== false);
    };
    window.addEventListener("sf:popup-flags", onPopupFlags);
    return () => window.removeEventListener("sf:popup-flags", onPopupFlags);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || accountOpen || releaseLogOpen) return;
      e.stopPropagation();
      if (busy !== "install") onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose, busy, accountOpen, releaseLogOpen]);

  const chosen = useMemo(() => status?.models.find((m) => m.id === choice), [status, choice]);
  // A data folder copied from a Windows install can leave model files behind; they are not
  // usable on a platform without the bundled server, so do not offer controls for them.
  const installed = status?.installed === true && status.supported !== false;
  const running = status?.running === true;
  const switching = installed && status?.modelId !== null && status?.modelId !== choice;
  const active = progress ?? status?.progress ?? null;
  const title = tab === "settings" ? "Settings" : tab === "themes" ? "Themes" : tab === "addons" ? "Add-ons" : "Uninstall";
  const subtitle = tab === "settings"
    ? "The 3D model and the tools chat may use. Training lives in Training monitor."
    : tab === "themes"
      ? "Choose a preset. Dark and light are appearances of the selected theme."
      : tab === "addons"
        ? "Optional extras. Nothing here needs an account."
        : "Remove StudioForge AI and choose which local data goes with it.";

  const install = async () => {
    setBusy("install");
    setMsg(null);
    setConfirmRemove(false);
    setProgress({ stage: "runtime", percent: 0, message: "Preparing the download…" });
    try {
      const r = await sf.localAI.install(choice);
      setMsg({ ok: r.ok, text: r.message });
      if (r.ok) onChanged();
    } catch (err) {
      setMsg({ ok: false, text: errorText(err) });
    } finally {
      setBusy(null);
      setProgress(null);
      await refresh().catch(() => undefined);
    }
  };

  const act = async (kind: "use" | "start" | "stop" | "remove") => {
    setBusy(kind);
    setMsg(null);
    try {
      const r = await sf.localAI[kind]();
      setMsg({ ok: r.ok, text: r.message });
      if (r.ok && (kind === "use" || kind === "remove")) onChanged();
      if (kind === "remove") setConfirmRemove(false);
    } catch (err) {
      setMsg({ ok: false, text: errorText(err) });
    } finally {
      setBusy(null);
      await refresh().catch(() => undefined);
    }
  };

  const cancel = async () => {
    await sf.localAI.cancel();
    setMsg({ ok: true, text: "Cancelling. The part already downloaded is kept so a retry can resume." });
  };

  const setAiToolEnabled = async (enabled: boolean) => {
    setAiTool((current) => current ? { ...current, allowed: enabled, saving: true } : current);
    try {
      const result = await sf.settings.setAiMeshTool({ allowAiMeshTool: enabled });
      setAiTool((current) => current ? { ...current, allowed: result.allowAiMeshTool === true, saving: false } : current);
    } catch (err) {
      setAiTool((current) => current ? { ...current, saving: false } : current);
      setMsg({ ok: false, text: errorText(err) });
    }
  };

  return createPortal(
    <div className="menu-backdrop" onClick={() => busy !== "install" && onClose()}>
      <div className="menu skills-menu settings-menu" role="dialog" aria-label="Settings" onClick={(e) => e.stopPropagation()}>
        <div className="menu-head">
          <div>
            <div className="menu-title">{title}</div>
            <div className="muted menu-sub">{subtitle}</div>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close" disabled={busy === "install"}>
            ×
          </button>
        </div>

        <div className="settings-tabs" role="tablist" aria-label="Settings sections" style={{ display: "flex", flexWrap: "wrap", gap: 8, padding: "0 20px 12px" }}>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "settings"}
            className={`btn small-btn ${tab === "settings" ? "primary" : "ghost"}`}
            onClick={() => setTab("settings")}
          >
            <Icon name="settings" size={13} />Settings
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "themes"}
            className={`btn small-btn ${tab === "themes" ? "primary" : "ghost"}`}
            onClick={() => setTab("themes")}
          >
            <Icon name="sliders" size={13} />Themes
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "addons"}
            className={`btn small-btn ${tab === "addons" ? "primary" : "ghost"}`}
            onClick={() => setTab("addons")}
          >
            <Icon name="layers" size={13} />Add-ons
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "uninstall"}
            className={`btn small-btn ${tab === "uninstall" ? "danger" : "ghost"}`}
            onClick={() => setTab("uninstall")}
          >
            <Icon name="trash" size={13} />Uninstall
          </button>
        </div>

        <div className="skills-body">
          {tab === "uninstall" && <UninstallCard />}
          {tab === "themes" && (
            <ThemesCard
              themeId={themeId}
              appearance={theme}
              ownedThemes={ownedThemes}
              accountSignedIn={saveSignedIn}
              onThemeChange={onThemeChange}
              onThemeRedeem={onThemeRedeem}
              onAppearanceChange={onAppearanceChange}
              onSponsorUnlocked={onSponsorUnlocked}
            />
          )}
          {tab !== "uninstall" && tab !== "themes" && !status && (
            <div className="turn-skeleton" aria-label="Reading add-ons" role="status">
              <span />
              <span />
              <span />
            </div>
          )}

          {tab !== "uninstall" && tab !== "themes" && status && (
            <>
              <div hidden={tab !== "addons"}>
              <div className="section-head"><Icon name="layers" size={14} />Add-ons</div>
              <section className={`localai-card ${installed ? "installed" : ""}`} aria-labelledby="localai-title">
                <div className="localai-head">
                  <div className="localai-mark" aria-hidden="true">AI</div>
                  <div className="grow-min">
                    <div className="localai-title-row">
                      <h3 id="localai-title" className="localai-title">Local AI</h3>
                      <span className={`chip ${running ? "free" : installed ? "rec" : ""}`}>
                        {running ? "Running" : installed ? "Installed" : "Not installed"}
                      </span>
                    </div>
                    <p className="localai-sub">
                      {status.supported
                        ? "Runs on this PC. No key, account, or prompts sent anywhere."
                        : "The built-in Local AI server is available in the Windows x64 build."}
                    </p>
                  </div>
                </div>

                {!status.supported && (
                  <div className="localai-note error-text">This add-on is available on Windows x64.</div>
                )}

                {status.supported && (
                <div className="localai-models" role="radiogroup" aria-label="Local model">
                  {status.models.map((m) => {
                    const isCurrent = installed && status.modelId === m.id;
                    return (
                      <label key={m.id} className={`localai-model ${choice === m.id ? "on" : ""} ${isCurrent ? "current" : ""}`}>
                        <input
                          type="radio"
                          name="localai-model"
                          value={m.id}
                          checked={choice === m.id}
                          disabled={busy === "install" || !status.supported}
                          onChange={() => {
                            setChoice(m.id);
                            setConfirmRemove(false);
                          }}
                        />
                        <span className="localai-model-main">
                          <span className="localai-model-name">
                            {m.name}
                            {isCurrent && <span className="chip free">Installed</span>}
                          </span>
                          <span className="muted small">{m.summary}</span>
                        </span>
                        <span className="localai-model-size">{gb(m.bytes)}</span>
                      </label>
                    );
                  })}
                </div>
                )}

                {status.supported && (
                  <div className="localai-meta muted small">
                    {chosen?.note} · GitHub + Hugging Face downloads. Remove deletes both.
                  </div>
                )}

                {active && busy === "install" && (
                  <div className={`localai-progress-wrap stage-${active.stage}`}>
                    <div className="localai-progress-head">
                      <span className="grow-min">{active.message}</span>
                      <span>{Math.max(0, Math.min(100, active.percent))}%</span>
                    </div>
                    <div
                      className="localai-progress"
                      role="progressbar"
                      aria-label={active.message}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={active.percent}
                    >
                      <span style={{ width: `${Math.max(0, Math.min(100, active.percent))}%` }} />
                    </div>
                    <div className="localai-progress-foot">
                      <span className="muted small">
                        {active.received && active.total
                          ? `${gb(active.received)} of ${gb(active.total)}`
                          : "The first install is the only large download."}
                      </span>
                      <button className="btn ghost small-btn" onClick={() => void cancel()}>
                        <Icon name="x" size={13} />Cancel
                      </button>
                    </div>
                  </div>
                )}

                {status.message && !active && <div className="localai-note error-text">{status.message}</div>}
                {msg && (
                  <div className={msg.ok ? "ok-text small" : "error-text small"} role="status">
                    {msg.text}
                  </div>
                )}

                <div className="localai-actions">
                  {!installed && status.supported && (
                    <button
                      className="btn primary"
                      onClick={() => void install()}
                      disabled={!status.supported || busy !== null}
                      title={status.supported ? `Download and install ${chosen?.name ?? "the model"}` : "Windows x64 only"}
                    >
                      <Icon name={busy === "install" ? "loader" : "download"} size={14} />{busy === "install" ? "Installing…" : `Install ${chosen?.name ?? "Local AI"}`}
                    </button>
                  )}

                  {installed && (
                    <>
                      <button
                        className="btn primary"
                        onClick={() => void act("use")}
                        disabled={busy !== null || status.starting}
                        title="Make this the model chat uses"
                      >
                        <Icon name={busy === "use" ? "loader" : "play"} size={14} />{busy === "use" ? "Starting…" : running ? "Use for chat" : "Start and use"}
                      </button>
                      {!running && (
                        <button className="btn" onClick={() => void act("start")} disabled={busy !== null || status.starting}>
                          <Icon name={busy === "start" || status.starting ? "loader" : "play"} size={14} />{busy === "start" || status.starting ? "Starting…" : "Start"}
                        </button>
                      )}
                      {running && (
                        <button className="btn" onClick={() => void act("stop")} disabled={busy !== null}>
                          <Icon name="stop" size={14} />Stop
                        </button>
                      )}
                      {switching && (
                        <button className="btn" onClick={() => void install()} disabled={busy !== null}>
                          <Icon name={busy === "install" ? "loader" : "download"} size={14} />Install {chosen?.name} instead
                        </button>
                      )}
                      {confirmRemove ? (
                        <>
                          <button className="btn danger" onClick={() => void act("remove")} disabled={busy !== null}>
                            <Icon name={busy === "remove" ? "loader" : "trash"} size={14} />{busy === "remove" ? "Removing…" : "Delete the files"}
                          </button>
                          <button className="btn ghost" onClick={() => setConfirmRemove(false)} disabled={busy !== null}>
                            <Icon name="check" size={14} />Keep it
                          </button>
                        </>
                      ) : (
                        <button className="btn ghost" onClick={() => setConfirmRemove(true)} disabled={busy !== null}>
                          <Icon name="trash" size={14} />Remove
                        </button>
                      )}
                      <button className="btn ghost small-btn" onClick={() => void sf.localAI.reveal()}>
                        <Icon name="folder" size={13} />Open folder
                      </button>
                    </>
                  )}
                </div>

                {installed && (
                  <div className="localai-meta muted small">
                    {status.modelName} · {gb(status.bytes)} on disk · served only on 127.0.0.1
                  </div>
                )}
              </section>

              </div>

              <div hidden={tab !== "settings"}>
              <AccountCard
                onChanged={onChanged}
                onDialogChange={setAccountOpen}
                hidden={signInPrompt === false}
                forceOpen={signInSignal}
              />

              <div className="section-head"><Icon name="cube" size={14} />3D model</div>
              <ModelImportCard onChanged={onChanged} />

              <div className="section-head"><Icon name="download" size={14} />App updates</div>
              <UpdateCard onDialogChange={setReleaseLogOpen} />

              <div className="section-head"><Icon name="message" size={14} />Popups</div>
              <section className="localai-card" aria-labelledby="tips-title">
                <div className="localai-head">
                  <div className="localai-mark" aria-hidden="true">TIP</div>
                  <div className="grow-min">
                    <div className="localai-title-row">
                      <h3 id="tips-title" className="localai-title">Helpful tips</h3>
                      <span className={`chip ${tips === false ? "" : "free"}`}>{tips === false ? "Off" : "On"}</span>
                    </div>
                    <p className="localai-sub">
                      Occasional, dismissible prompts about local AI and training. They appear at most once every two weeks
                      and stop completely when this is off.
                    </p>
                  </div>
                </div>
                <label className={`ai-tool-toggle ${tips === null ? "disabled" : ""}`} style={{ marginTop: 10 }}>
                  <input
                    type="checkbox"
                    checked={tips !== false}
                    disabled={tips === null}
                    onChange={(event) => void setTipsEnabled(event.target.checked)}
                  />
                  <span className="ai-tool-switch" aria-hidden="true" />
                  <span className="ai-tool-toggle-copy">
                    <strong>{tips === false ? "Popups off" : "Show tips"}</strong>
                    <small>{tips === false ? "No prompts will appear. Turn this on to see them again." : "Tips appear at most once every two weeks."}</small>
                  </span>
                </label>
              </section>

              <div className="section-head"><Icon name="wrench" size={14} />AI tools</div>
              <section className="localai-card ai-tool-card" aria-labelledby="ai-tool-title">
                <div className="localai-head">
                  <div className="localai-mark" aria-hidden="true">3D</div>
                  <div className="grow-min">
                    <div className="localai-title-row">
                      <h3 id="ai-tool-title" className="localai-title">Let chat build 3D models</h3>
                      <span className={`chip ${aiTool ? "free" : ""}`}>
                        {aiTool?.available ? "Ready" : "Blocky ready"}
                      </span>
                    </div>
                    <p className="localai-sub">
                      Lets chat build a .glb with the trained 3D model on this PC: it reads the description, uses the learned surface and colours plus a subject plan, and meshes it here. No connection, no download, no GPU. Saves to Downloads, and chat can import the model into the open place.
                    </p>
                  </div>
                </div>
                <label className={`ai-tool-toggle ${aiTool ? "" : "disabled"}`}>
                  <input
                    type="checkbox"
                    checked={aiTool?.allowed === true}
                    disabled={!aiTool || aiTool?.saving}
                    onChange={(event) => void setAiToolEnabled(event.target.checked)}
                  />
                  <span className="ai-tool-switch" aria-hidden="true" />
                  <span className="ai-tool-toggle-copy">
                    <strong>{aiTool?.saving ? "Saving…" : aiTool?.allowed ? "Enabled" : "Off"}</strong>
                    <small>The tool only appears in chat while this is enabled.</small>
                  </span>
                </label>
                <p className="localai-sub">
                  Rigging is separate and needs no download. With Studio connected, chat builds segmented MeshParts with
                  real Motor6D joints in Workspace.GeneratedRigs.
                </p>
              </section>

              <div className="localai-footer muted small">
                {status.supported
                  ? "Local AI is free and offline. For long Studio jobs, switch to a keyless or free API-key provider in Models. No paid APIs."
                  : "The built-in Local AI is Windows x64 only; keyless and API-key providers work here. No paid APIs."}
              </div>
              </div>
            </>
          )}
          {tab === "settings" && <SponsorCard />}
        </div>
      </div>
    </div>,
    document.body,
  );
}
