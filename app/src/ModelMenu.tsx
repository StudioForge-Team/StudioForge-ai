import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { PROVIDERS, type ProviderPreset } from "./providers";
import { RECOMMENDED, infoFor } from "./modelInfo";
import { modelLabel, mentionsFree } from "./modelNames";
import { PROVIDER_HINTS } from "./providerHints";
import { levelLabel, thinkingView, type ReasoningCapability } from "./thinking";
import { Icon } from "./icons";

type ModelInfo = { id: string; name?: string; streaming: boolean; toolCalls: boolean; free?: boolean; vision?: boolean; reasoning?: ReasoningCapability };
type Settings = {
  baseUrl: string;
  model: string;
  modelName?: string;
  providerId: string;
  thinking: string;
  modelReasoning?: ReasoningCapability;
  localAIInstalled?: boolean;
  keyCounts?: Record<string, number>;
};

type KeyInfo = { active: string; items: Array<{ id: string; label: string; baseUrl?: string }> };
type HealthState = "checking" | "ready" | "busy" | "down" | "key" | "offline" | "unknown";
type Health = { state: HealthState; message?: string; retrySeconds?: number; model?: string };

const sf = window.sf;
const FREE_ID = /(^|[/:_-])free$/i;
const LOCAL_PROVIDERS = new Set(["ollama", "lmstudio", "localai"]);
const isFree = (_providerId: string, id: string, fromProvider?: boolean) => fromProvider ?? FREE_ID.test(id);
const HEALTH_TTL_MS = 60_000;
const HEALTH_CACHE = new Map<string, { at: number; health: Health }>();

/** "45s", "11h", "2d" for the compact provider status. */
function waitLabel(seconds?: number): string {
  if (!seconds || seconds <= 0) return "";
  if (seconds < 60) return `${Math.max(1, Math.ceil(seconds))}s`;
  if (seconds < 3600) return `${Math.ceil(seconds / 60)}m`;
  if (seconds < 86400) return `${Math.ceil(seconds / 3600)}h`;
  return `${Math.ceil(seconds / 86400)}d`;
}

function healthFromResult(
  r: { ok: boolean; message: string; code?: string; retrySeconds?: number },
  hasKey: boolean,
): Health {
  if (r.ok) return { state: "ready", message: "Answered a test request." };
  if (r.code === "auth") {
    return {
      state: "key",
      message: hasKey ? "The saved key was rejected." : "Add a free API key, or choose a free no-key model.",
    };
  }
  if (r.code === "rate" || r.code === "credit") {
    return { state: "busy", retrySeconds: r.retrySeconds, message: r.message };
  }
  if (r.code === "network") return { state: "offline", message: r.message };
  return { state: "down", message: r.message };
}

function healthLabel(h: Health): string {
  switch (h.state) {
    case "checking": return "Checking…";
    case "ready": return "Ready";
    case "busy": return h.retrySeconds ? `Busy · ${waitLabel(h.retrySeconds)}` : "Busy";
    case "down": return "Out of order";
    case "key": return "Key needed";
    case "offline": return "Not running";
    default: return "Not checked";
  }
}

function healthNote(h: Health, providerName: string): string {
  switch (h.state) {
    case "checking": return `Checking ${providerName}…`;
    case "ready": return "The tested model answered. You can send with this provider.";
    case "busy": return h.retrySeconds
      ? `The tested model is busy. Come back in ${waitLabel(h.retrySeconds)}, or pick a model that is not marked Out of order.`
      : "The tested model is busy. Come back shortly, or pick a model that is not marked Out of order.";
    case "down": return "The tested model is out of order. Pick another model, or a provider marked Ready.";
    case "key": return "Add its free key, or choose a free no-key provider marked Ready.";
    case "offline": return "Start it, or choose another provider marked Ready.";
    case "unknown": return "The check did not finish. Try again, or choose another provider marked Ready.";
    default: return "Select this provider to check it.";
  }
}

function ipcMessage(err: unknown, fallback: string): string {
  const text = err instanceof Error ? err.message : String(err ?? "");
  const cleaned = text.replace(/^Error invoking remote method '[^']+': (Error: )?/, "").trim();
  return cleaned || fallback;
}

function presetFor(id: string): ProviderPreset {
  return PROVIDERS.find((p) => p.id === id) ?? PROVIDERS[0];
}

/** Compact token counts for the model metadata line. */
function tokenCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (n >= 1_000) return `${Math.floor(n / 1_000)}K`;
  return String(n);
}

/** Choose one of the free providers and one of its models. Free-key providers ask once for their key. */
export function ModelMenu({ onClose, onChanged }: { onClose: () => void; onChanged: () => void }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [providerId, setProviderId] = useState("pollinations");
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [model, setModel] = useState("");
  const [query, setQuery] = useState("");
  const [freeOnly, setFreeOnly] = useState(false);
  const [sortBy, setSortBy] = useState<"best" | "tokens">("best");
  const [busy, setBusy] = useState(false);
  const [modelError, setModelError] = useState<{ text: string; code?: string } | null>(null);
  const [testState, setTestState] = useState<{ busy: boolean; ok?: boolean; text?: string; code?: string; retrySeconds?: number }>({ busy: false });
  const [health, setHealth] = useState<Record<string, Health>>({});
  const [provQuery, setProvQuery] = useState("");
  const [keyInfo, setKeyInfo] = useState<KeyInfo | null>(null);
  const [keyInput, setKeyInput] = useState("");
  const [keyFormOpen, setKeyFormOpen] = useState(false);
  const [savingKey, setSavingKey] = useState(false);
  const [keyError, setKeyError] = useState("");

  const preset = presetFor(providerId);
  const baseUrl = preset.baseUrl;
  const hasKey = (keyInfo?.items.length ?? 0) > 0;

  const refresh = async () => {
    const next = (await sf.settings.get()) as Settings;
    setSettings(next);
    return next;
  };

  useEffect(() => {
    void refresh().then((next) => {
      const id = PROVIDERS.some((p) => p.id === next.providerId) ? next.providerId : "pollinations";
      setProviderId(id);
      setModel(next.model);
    }).catch((err) => setModelError({ text: ipcMessage(err, "The free providers could not be loaded.") }));
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const applyPick = async (pid: string, picked: ModelInfo) => {
    const chosen = presetFor(pid);
    await sf.settings.select({
      providerId: pid,
      baseUrl: chosen.baseUrl,
      model: picked.id,
      name: modelLabel(picked),
      reasoning: picked.reasoning,
      vision: picked.vision,
    });
    const fresh = await refresh();
    setModel(fresh.model);
    onChanged();
  };

  const loadKeyInfo = async (pid: string) => {
    const info = (await sf.settings.listKeys(pid)) as KeyInfo;
    setKeyInfo(info);
    return info;
  };

  const saveKey = async () => {
    const apiKey = keyInput.trim();
    if (!apiKey) {
      setKeyError("Paste the free API key first.");
      return;
    }
    setSavingKey(true);
    setKeyError("");
    try {
      const r = await sf.settings.saveKey({ providerId, baseUrl, apiKey });
      if (!r.ok) {
        setKeyError(r.message ?? "The free API key could not be saved.");
        return;
      }
      setKeyInput("");
      const info = await loadKeyInfo(providerId);
      setKeyFormOpen(false);
      onChanged();
      if (info.items.length > 0) {
        await refresh();
        await loadModels(providerId);
        void checkHealth(true, providerId);
      }
    } catch (err) {
      setKeyError(ipcMessage(err, "The free API key could not be saved."));
    } finally {
      setSavingKey(false);
    }
  };

  const loadModels = async (pid = providerId) => {
    const chosen = presetFor(pid);
    setBusy(true);
    setModelError(null);
    try {
      const r = (await sf.provider.models({ baseUrl: chosen.baseUrl, providerId: pid })) as {
        ok: boolean;
        message: string;
        code?: string;
        models?: ModelInfo[];
      };
      if (!r.ok) {
        setModels([]);
        setModelError({ text: r.message, code: r.code });
        return;
      }
      const list = r.models ?? [];
      setModels(list);
      const current = (await sf.settings.get()) as Settings;
      // A provider with no saved model starts on its recommended free model. A saved model
      // that disappeared from the catalogue is replaced the same way instead of failing later.
      const saved = current.providerId === pid ? current.model : "";
      const savedModel = list.find((m) => m.id === saved);
      const recommended = list.find((m) => m.id === RECOMMENDED[pid]) ?? list.find((m) => isFree(pid, m.id, m.free));
      if (recommended && (!saved || !savedModel)) {
        setModel(recommended.id);
        await applyPick(pid, recommended);
      }
    } catch (err) {
      setModels([]);
      setModelError({ text: ipcMessage(err, "The free provider's model list could not be loaded.") });
    } finally {
      setBusy(false);
    }
  };

  /** Live provider availability, cached briefly so opening the menu does not spend free quota. */
  const checkHealth = async (force = false, onlyId?: string) => {
    // Read the saved key counts at check time: a key saved in this menu must not leave the
    // provider stuck on "Key needed" until the menu is reopened.
    const current = (await sf.settings.get().catch(() => settings)) as Settings | null;
    const targets = PROVIDERS.filter((p) => (!p.requiresInstall || current?.localAIInstalled === true) && (!onlyId || p.id === onlyId));
    setHealth((prev) => ({
      ...prev,
      ...Object.fromEntries(targets.map((p) => [p.id, { state: "checking" as const }])),
    }));
    await Promise.all(
      targets.map(async (p) => {
        const keyCount = current?.keyCounts?.[p.id] ?? 0;
        let result: Health;
        if (p.requiresKey && keyCount === 0) {
          result = { state: "key", message: "Add a free API key, or choose a free no-key model." };
        } else if (p.requiresInstall && current?.localAIInstalled !== true) {
          result = { state: "offline", message: "Install the built-in Local AI from Settings." };
        } else {
          const testModel = current?.providerId === p.id ? current.model || RECOMMENDED[p.id] : RECOMMENDED[p.id];
          if (!testModel) {
            result = { state: "unknown", message: "Select this provider to load its models." };
          } else {
            const cacheKey = `${p.id}:${testModel}`;
            const cached = HEALTH_CACHE.get(cacheKey);
            // The selected provider is checked fresh every time the menu opens: the last chat may
            // just have hit its quota, and a stale "Ready" would contradict the error card.
            if (!force && p.id !== current?.providerId && cached && Date.now() - cached.at < HEALTH_TTL_MS) {
              result = cached.health;
            } else {
              try {
                const r = await sf.provider.test({ providerId: p.id, baseUrl: p.baseUrl, model: testModel });
                result = { ...healthFromResult(r, keyCount > 0), model: testModel };
                HEALTH_CACHE.set(cacheKey, { at: Date.now(), health: result });
              } catch (err) {
                result = { state: "unknown", message: ipcMessage(err, "The availability check failed.") };
              }
            }
          }
        }
        // Paint each provider as soon as its own check finishes, so one slow free route does not
        // leave every row saying "Checking…".
        setHealth((prev) => ({ ...prev, [p.id]: result }));
      }),
    );
  };

  useEffect(() => {
    if (!settings) return;
    void checkHealth(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings?.providerId, settings?.model, settings?.localAIInstalled]);

  useEffect(() => {
    setModels([]);
    setQuery("");
    setFreeOnly(false);
    setTestState({ busy: false });
    setModelError(null);
    setKeyInfo(null);
    setKeyInput("");
    setKeyError("");
    setKeyFormOpen(false);
    void (async () => {
      try {
        if (preset.requiresKey) {
          const info = await loadKeyInfo(providerId);
          if (info.items.length === 0) {
            setKeyFormOpen(true);
            return;
          }
        }
        await loadModels(providerId);
      } catch (err) {
        setModelError({ text: ipcMessage(err, "The free provider could not be loaded.") });
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [providerId]);

  const pickModel = async (picked: ModelInfo) => {
    setModel(picked.id);
    setTestState({ busy: false });
    try {
      await applyPick(providerId, picked);
    } catch (err) {
      setModelError({ text: ipcMessage(err, "That model could not be selected.") });
    }
  };

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = models.filter(
      (m) =>
        (!freeOnly || isFree(providerId, m.id, m.free)) &&
        (!q || m.id.toLowerCase().includes(q) || modelLabel(m).toLowerCase().includes(q)),
    );
    const quality = (m: ModelInfo) => infoFor(providerId, m.id)?.quality ?? 0;
    const context = (m: ModelInfo) => infoFor(providerId, m.id)?.context ?? 0;
    const maxOutput = (m: ModelInfo) => infoFor(providerId, m.id)?.maxOutput ?? 0;
    const recommended = (m: ModelInfo) => (RECOMMENDED[providerId] === m.id ? 1 : 0);
    const free = (m: ModelInfo) => (isFree(providerId, m.id, m.free) ? 1 : 0);
    const name = (a: ModelInfo, b: ModelInfo) => modelLabel(a).localeCompare(modelLabel(b));
    return [...list].sort((a, b) => {
      const tokens = context(b) - context(a) || maxOutput(b) - maxOutput(a) || quality(b) - quality(a);
      const best = quality(b) - quality(a) || context(b) - context(a) || maxOutput(b) - maxOutput(a);
      return (
        (sortBy === "tokens" ? tokens : best) ||
        recommended(b) - recommended(a) ||
        free(b) - free(a) ||
        name(a, b)
      );
    });
  }, [models, query, providerId, freeOnly, sortBy]);

  const freeCount = useMemo(() => models.filter((m) => isFree(providerId, m.id, m.free)).length, [models, providerId]);
  const thinkCount = useMemo(() => models.filter((m) => m.reasoning?.efforts?.length).length, [models]);
  const think = thinkingView(settings?.modelReasoning, settings?.thinking);
  const currentHealth: Health = health[providerId] ?? { state: "checking", message: "Checking this provider…" };

  const providers = useMemo(() => {
    const q = provQuery.trim().toLowerCase();
    return PROVIDERS.filter((p) => !p.requiresInstall || settings?.localAIInstalled === true).filter(
      (p) => !q || p.name.toLowerCase().includes(q) || p.id.includes(q),
    );
  }, [provQuery, settings]);

  const runTest = async () => {
    if (!model) return setTestState({ busy: false, ok: false, text: "Pick a model first." });
    setTestState({ busy: true });
    try {
      const r = await sf.provider.test({ providerId, baseUrl, model });
      const result: Health = { ...healthFromResult(r, (keyInfo?.items.length ?? 0) > 0), model };
      setHealth((prev) => ({ ...prev, [providerId]: result }));
      HEALTH_CACHE.set(`${providerId}:${model}`, { at: Date.now(), health: result });
      setTestState({ busy: false, ok: r.ok, text: r.message, code: r.code, retrySeconds: r.retrySeconds });
    } catch (err) {
      setTestState({ busy: false, ok: false, text: ipcMessage(err, "The model test failed."), code: "network" });
    }
  };

  const setThinking = async (thinking: string) => {
    if (!settings) return;
    await sf.settings.save({ baseUrl: settings.baseUrl, model: settings.model, thinking });
    setSettings({ ...settings, thinking });
    onChanged();
  };

  return createPortal(
    <div className="menu-backdrop" onClick={onClose}>
      <div className="menu" role="dialog" aria-label="Model menu" onClick={(e) => e.stopPropagation()}>
        <div className="menu-head">
          <div>
            <div className="menu-title">Free models</div>
            <div className="muted menu-sub">Free only. Keyless needs no account; Groq, Gemini and NVIDIA use a free key. Status is checked when this opens: pick Ready, or come back for Busy. Only streaming chat models are listed.</div>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close">×</button>
        </div>

        <div className="menu-body">
          <div className="menu-col providers">
            <input
              className="input prov-search"
              value={provQuery}
              onChange={(e) => setProvQuery(e.target.value)}
              placeholder="Find a free provider"
              aria-label="Find a free provider"
            />
            <div role="radiogroup" aria-label="Free provider" className="prov-list">
              {providers.map((p) => {
                const h = health[p.id] ?? { state: "checking" as const };
                return (
                  <button
                    key={p.id}
                    type="button"
                    role="radio"
                    aria-checked={providerId === p.id}
                    aria-label={`${p.name}, ${healthLabel(h)}`}
                    className={`prov ${providerId === p.id ? "on" : ""}`}
                    title={h.message || p.description}
                    onClick={() => {
                      if (p.id === providerId) return;
                      setProviderId(p.id);
                    }}
                  >
                    <span className="prov-copy">
                      <span className="prov-name">{p.name}</span>
                      <span className={`prov-health ${h.state}`} title={h.message}>{healthLabel(h)}</span>
                    </span>
                    <span className={`prov-tag ${LOCAL_PROVIDERS.has(p.id) ? "local" : p.requiresKey ? "key" : p.recommended ? "rec" : ""}`}>
                      {LOCAL_PROVIDERS.has(p.id) ? "On PC" : p.requiresKey ? "Free key" : p.recommended ? "Recommended" : "Free"}
                    </span>
                  </button>
                );
              })}
              {providers.length === 0 && <div className="muted small pad-x">No free provider matches.</div>}
            </div>
          </div>

          <div className="menu-col main model-view">
            <div className="menu-msg ok-text small" role="status">
              {preset.requiresKey ? "Free API key · no billing." : "Free · no key needed."} {preset.name} {preset.description}
            </div>

            <div className={`health-note ${currentHealth.state}`} role="status" title={currentHealth.message}>
              <span className={`health-dot ${currentHealth.state}`} aria-hidden="true" />
              <div className="health-copy">
                <span className="health-title">{healthLabel(currentHealth)}</span>
                <span className="muted small">{healthNote(currentHealth, preset.name)}</span>
              </div>
              <button
                type="button"
                className="btn ghost small-btn health-check"
                onClick={() => void checkHealth(true, providerId)}
                disabled={currentHealth.state === "checking"}
              >
                <Icon name="refresh" size={13} />Check again
              </button>
            </div>

            {preset.requiresKey && (
              <div className="keybox free-key-box">
                {keyFormOpen || !hasKey ? (
                  <>
                    <div className="key-head">
                      <strong>{preset.keyLabel ?? "Free API key"}</strong>
                      <span className="muted small">
                        Create it on {preset.name.replace(" (free key)", "")}’s site and paste it here. It is encrypted on this PC and never shown again.
                        {preset.keyUrl && (
                          <>
                            {" "}
                            <a href={preset.keyUrl} target="_blank" rel="noreferrer">
                              Create a free key ↗
                            </a>
                          </>
                        )}
                      </span>
                    </div>
                    <div className="key-input">
                      <input
                        className="input"
                        type="password"
                        value={keyInput}
                        onChange={(e) => setKeyInput(e.target.value)}
                        placeholder={`Paste ${preset.keyLabel ?? "free API key"}`}
                        aria-label={preset.keyLabel ?? "Free API key"}
                        autoComplete="off"
                        spellCheck={false}
                      />
                      <button className="btn primary small-btn" type="button" onClick={() => void saveKey()} disabled={savingKey || !keyInput.trim()}>
                        <Icon name={savingKey ? "loader" : "key"} size={13} />{savingKey ? "Saving…" : "Save key"}
                      </button>
                      {hasKey && (
                        <button className="btn ghost small-btn" type="button" onClick={() => { setKeyFormOpen(false); setKeyInput(""); setKeyError(""); }}>
                          <Icon name="x" size={13} />Cancel
                        </button>
                      )}
                    </div>
                    {keyError && <div className="error-text small" role="alert">{keyError}</div>}
                  </>
                ) : (
                  <div className="key-saved-row">
                    <span className="chip free">Key saved</span>
                    <span className="muted small">Encrypted on this computer. Paste a new key to replace it.</span>
                    <button className="btn ghost small-btn" type="button" onClick={() => setKeyFormOpen(true)}><Icon name="key" size={13} />Replace key</button>
                  </div>
                )}
              </div>
            )}

            <div className="menu-toolbar">
              <div className="search-field">
                <Icon name="search" size={14} />
                <input className="input search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search models" aria-label="Search models" />
              </div>
              <button className="btn" onClick={() => void loadModels()} disabled={busy || (preset.requiresKey && !hasKey)}><Icon name={busy ? "loader" : "refresh"} size={14} />{busy ? "Loading…" : "Refresh"}</button>
              <button
                type="button"
                className={`btn ${freeOnly ? "on" : ""}`}
                aria-pressed={freeOnly}
                disabled={freeCount === 0 || (preset.requiresKey && !hasKey)}
                title={preset.requiresKey && !hasKey ? "Save a free key to load models" : freeCount === 0 ? "This provider's list has no free models" : "Show only free models"}
                onClick={() => setFreeOnly((v) => !v)}
              >
                <Icon name="sparkles" size={13} />Free                {freeCount > 0 ? ` (${freeCount})` : ""}
              </button>
            </div>

            <div className="model-sort-row">
              <span className="muted small">Sort</span>
              <div className="seg model-sort" role="group" aria-label="Sort models">
                <button
                  type="button"
                  className={sortBy === "best" ? "on" : ""}
                  aria-pressed={sortBy === "best"}
                  title="Highest published quality index first"
                  onClick={() => setSortBy("best")}
                >
                  Best
                </button>
                <button
                  type="button"
                  className={sortBy === "tokens" ? "on" : ""}
                  aria-pressed={sortBy === "tokens"}
                  title="Largest context window first, then most output tokens"
                  onClick={() => setSortBy("tokens")}
                >
                  Most tokens
                </button>
              </div>
            </div>

            <div className="models" role="listbox" aria-label="Free models">
              <div className="group-label">
                {filtered.length} model{filtered.length === 1 ? "" : "s"}
                {freeCount > 0 ? ` · ${freeCount} free` : ""}
                {thinkCount > 0 ? ` · ${thinkCount} with thinking levels` : ""} · as listed by {preset.name}
              </div>
                                {modelError && (
                    <div className="model-error" role="alert">
                      <div className="error-text small">{modelError.text}</div>
                      {modelError.code && PROVIDER_HINTS[modelError.code] && <div className="muted small">{PROVIDER_HINTS[modelError.code]}</div>}
                      <div className="model-error-actions">
                        <button type="button" className="btn small-btn" onClick={() => void loadModels()} disabled={busy || (preset.requiresKey && !hasKey)}><Icon name="refresh" size={13} />Retry</button>
                        {preset.requiresKey && <button type="button" className="btn ghost small-btn" onClick={() => setKeyFormOpen(true)}><Icon name="key" size={13} />Replace key</button>}
                      </div>
                    </div>
                  )}
              {filtered.map((m) => (
                <ModelRow
                  key={m.id}
                  m={m}
                  active={m.id === model}
                  onPick={() => void pickModel(m)}
                  free={isFree(providerId, m.id, m.free)}
                  info={infoFor(providerId, m.id)}
                  recommended={RECOMMENDED[providerId] === m.id}
                  health={health[providerId]?.model === m.id ? health[providerId] : undefined}
                />
              ))}
              {!busy && !modelError && filtered.length === 0 && (
                <div className="muted small pad">
                  {preset.requiresKey && !hasKey
                    ? "Save a free key above to load this provider's models."
                    : freeOnly
                      ? "No free models in this provider's list."
                      : models.length === 0
                        ? "This provider lists no chat models that can stream replies."
                        : "No models match."}
                </div>
              )}
              {busy && models.length === 0 && <div className="muted small pad">Loading models…</div>}
            </div>

            {(testState.busy || testState.text) && (
              <div className={`test-result small ${testState.ok ? "ok-text" : "error-text"}`} role="status">
                <div>{testState.busy ? "Sending a free test request…" : testState.text}</div>
                {!testState.busy && !testState.ok && testState.retrySeconds ? (
                  <div className="muted">Come back in {waitLabel(testState.retrySeconds)}, or choose another model.</div>
                ) : null}
                {!testState.busy && !testState.ok && testState.code && testState.code !== "model" && PROVIDER_HINTS[testState.code] && (
                  <div className="muted">{PROVIDER_HINTS[testState.code]}</div>
                )}
              </div>
            )}

            <div className="menu-foot">
              <div className="thinking" title={think.note}>
                <span className="muted small">Thinking</span>
                {think.disabled ? (
                  <span className="pill think-static">{think.options[0]?.label ?? "Automatic"}</span>
                ) : (
                  <div className="seg" role="group" aria-label="Thinking level">
                    {think.options.map((t) => (
                      <button
                        key={t.value}
                        type="button"
                        className={think.value === t.value ? "on" : ""}
                        aria-pressed={think.value === t.value}
                        onClick={() => void setThinking(t.value)}
                      >
                        {t.label}
                      </button>
                    ))}
                  </div>
                )}
                {think.unknown && <span className="chip warn" title={think.note}>Not published</span>}
              </div>
              <button
                type="button"
                className="btn ghost"
                onClick={() => void runTest()}
                disabled={testState.busy || !model || (preset.requiresKey && !hasKey)}
                title={model ? `Send one small request with ${model}` : "Pick a model first"}
              >
                <Icon name={testState.busy ? "loader" : "activity"} size={13} />{testState.busy ? "Testing…" : "Test model"}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function ModelRow({ m, active, onPick, free, info, recommended, health }: { m: ModelInfo; active: boolean; onPick: () => void; free?: boolean; info?: import("./modelInfo").ModelInfo; recommended?: boolean; health?: Health }) {
  return (
    <button type="button" role="option" aria-selected={active} className={`model-row ${active ? "on" : ""}`} onClick={onPick}>
      <span className="model-main">
        <span className="model-name">
          {modelLabel(m)}
          {free && !mentionsFree(modelLabel(m)) && <span className="free-tag">(free)</span>}
        </span>
        {modelLabel(m) !== m.id && <span className="model-id muted small">{m.id}</span>}
        {m.reasoning &&
          (m.reasoning.supported ? (
            <span className="model-think small" title={m.reasoning.source === "model" ? "Levels from the model maker's documentation" : "Levels reported by the provider"}>
              {m.reasoning.efforts?.length
                ? `Thinking levels: ${m.reasoning.efforts.map((e) => levelLabel(e)).join(" · ")}`
                : "Thinking: automatic, no levels offered"}
            </span>
          ) : (
            <span className="model-think muted small">Thinking: not offered by this model</span>
          ))}
        {info?.strengths && <span className="model-desc muted small">{info.strengths}</span>}
        {info?.limits && <span className="model-desc small">{info.limits}</span>}
        {(info?.context || info?.maxOutput || info?.quality !== undefined) && (
          <span className="model-stats muted small" title={info.quality !== undefined ? "Artificial Analysis Intelligence Index v5.0.1" : undefined}>
            {info.context ? `${tokenCount(info.context)} context` : ""}
            {info.context && info.maxOutput ? " · " : ""}
            {info.maxOutput ? `${tokenCount(info.maxOutput)} max output` : ""}
            {info.quality !== undefined ? `${info.context || info.maxOutput ? " · " : ""}Index ${info.quality}` : ""}
          </span>
        )}
      </span>
      <span className="chips">
        {health && health.state === "ready" && <span className="chip free">Ready</span>}
        {health && (health.state === "busy" || health.state === "down" || health.state === "key") && (
          <span className={`chip ${health.state === "busy" ? "warn" : ""}`}>{healthLabel(health)}</span>
        )}
        {recommended && <span className="chip rec">Recommended</span>}
        {!m.streaming && <span className="chip warn">No streaming</span>}
        {!m.toolCalls && <span className="chip">No tools</span>}
      </span>
    </button>
  );
}
