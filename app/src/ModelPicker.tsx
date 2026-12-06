import { useEffect, useMemo, useRef, useState } from "react";
import { PROVIDERS } from "./providers";
import { RECOMMENDED } from "./modelInfo";
import { modelLabel, mentionsFree } from "./modelNames";
import { PROVIDER_HINTS } from "./providerHints";
import type { ReasoningCapability } from "./thinking";
import { Icon } from "./icons";

type ModelInfo = { id: string; name?: string; streaming: boolean; toolCalls: boolean; free?: boolean; vision?: boolean; reasoning?: ReasoningCapability };
const sf = window.sf;

// Free status comes from the provider's own pricing; the id convention is only the fallback.
const FREE_ID = /(^|[/:_-])free$/i;
const isFree = (_providerId: string, id: string, fromProvider?: boolean) => fromProvider ?? FREE_ID.test(id);

type Props = {
  providerId: string;
  model: string;
  onClose: () => void;
  onManage: (connectNew?: boolean) => void;
  onPicked: (providerId: string, baseUrl: string, model: string, name?: string, reasoning?: ReasoningCapability, vision?: boolean) => void;
};

export function ModelPicker({ providerId, model, onClose, onManage, onPicked }: Props) {
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<{ text: string; code?: string } | null>(null);
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const rows = useRef<Array<HTMLButtonElement | null>>([]);

  const preset = PROVIDERS.find((p) => p.id === providerId);
  const baseUrl = preset?.baseUrl ?? "";

  const load = async () => {
    if (!baseUrl) return;
    setLoading(true);
    setError(null);
    try {
      const r = (await sf.provider.models({ baseUrl, providerId })) as { ok: boolean; message: string; code?: string; models?: ModelInfo[] };
      if (!r.ok) {
        setModels([]);
        setError({ text: r.message || "Could not load this provider's models.", code: r.code });
        return;
      }
      setModels(r.models ?? []);
    } catch (err) {
      setModels([]);
      setError({ text: err instanceof Error ? err.message : String(err) });
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  };

  useEffect(() => {
    setModels([]);
    setError(null);
    setQuery("");
    setCursor(0);
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [providerId]);

  const [shownCount, setShownCount] = useState(0);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") return onClose();
      if (shownCount === 0) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setCursor((c) => Math.min(c + 1, shownCount - 1));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setCursor((c) => Math.max(c - 1, 0));
      } else if (e.key === "Enter") {
        const pick = rows.current[cursor];
        if (pick && document.activeElement !== pick) {
          e.preventDefault();
          pick.click();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, shownCount, cursor]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q
      ? models.filter((m) => m.id.toLowerCase().includes(q) || modelLabel(m).toLowerCase().includes(q))
      : models;
    // Recommended first, then free models, then the provider's own order.
    const rank = (m: ModelInfo) =>
      (RECOMMENDED[providerId] === m.id ? 4 : 0) + (isFree(providerId, m.id, m.free) ? 2 : 0);
    return [...list].sort((a, b) => rank(b) - rank(a));
  }, [models, query, providerId]);

  useEffect(() => setShownCount(shown.length), [shown.length]);
  useEffect(() => setCursor((c) => Math.min(c, Math.max(0, shown.length - 1))), [shown.length]);
  useEffect(() => {
    rows.current = rows.current.slice(0, shown.length);
    rows.current[cursor]?.scrollIntoView({ block: "nearest" });
  }, [cursor, shown.length]);

  const hasOtherProviders = PROVIDERS.length > 1;

  return (
    <>
      <div className="picker-backdrop" onClick={onClose} aria-hidden="true" />
      <div className="picker" role="dialog" aria-label="Choose model">
        <div className="picker-head">
          <span className="dot ok" aria-hidden="true" />
          <span className="picker-prov">{preset?.name ?? providerId}</span>
          {(models.length > 0 || hasOtherProviders) && (
            <span className="picker-meta">
              {models.length > 0 && <span title={`${models.length} models listed by this provider`}>{models.length} models</span>}
              {hasOtherProviders && <span title="Free providers included">{PROVIDERS.length} free providers</span>}
            </span>
          )}
          <button className="icon-btn picker-x" onClick={onClose} aria-label="Close">×</button>
        </div>

        {(
          <>
            {models.length > 5 && (
              <div className="search-field picker-search-field">
                <Icon name="search" size={14} />
                <input
                  className="input picker-search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search models"
                  aria-label="Search models"
                  autoFocus
                />
              </div>
            )}
            <div className="picker-models" role="listbox" aria-label="Models">
              {loading && models.length === 0 && <div className="muted small pad-x">Loading models…</div>}
              {error && (
                <div className="picker-error">
                  <div className="error-text small">{error.text}</div>
                  {error.code && PROVIDER_HINTS[error.code] && <div className="muted small">{PROVIDER_HINTS[error.code]}</div>}
                  <div className="picker-error-actions">
                    <button className="btn small-btn" onClick={() => void load()}><Icon name="refresh" size={13} />Retry</button>
                    <button className="btn ghost small-btn" onClick={() => onManage()}><Icon name="sliders" size={13} />Manage provider</button>
                  </div>
                </div>
              )}
              {!loading && !error && shown.length === 0 && models.length > 0 && <div className="muted small pad-x">No model matches.</div>}
              {!loading && !error && models.length === 0 && <div className="muted small pad-x">This provider lists no chat models that can stream replies.</div>}
              {shown.map((m, i) => {
                const active = m.id === model;
                return (
                  <button
                    key={m.id}
                    ref={(el) => {
                      rows.current[i] = el;
                    }}
                    type="button"
                    role="option"
                    aria-selected={active}
                    className={`picker-row ${active ? "on" : ""} ${i === cursor ? "cursor" : ""}`}
                    title={[
                      m.streaming ? "Streams replies" : "Does not stream",
                      m.toolCalls ? "Supports tools" : "No tool calls",
                      m.reasoning
                        ? m.reasoning.supported
                          ? m.reasoning.efforts?.length
                            ? `Thinking levels: ${m.reasoning.efforts.join(", ")}`
                            : "Thinks automatically; no levels offered"
                          : "No thinking support advertised"
                        : "Thinking levels not published by this provider",
                      m.vision === true ? "Accepts images" : m.vision === false ? "Text only: no image input" : "Image input not published by this provider",
                    ].join(" · ")}
                    onMouseEnter={() => setCursor(i)}
                    onClick={() => onPicked(providerId, baseUrl, m.id, modelLabel(m), m.reasoning, m.vision)}
                  >
                    <span className="picker-text">
                      <span className="picker-name">
                        {modelLabel(m)}
                        {isFree(providerId, m.id, m.free) && !mentionsFree(modelLabel(m)) && <span className="free-tag">(free)</span>}
                        {RECOMMENDED[providerId] === m.id && <span className="chip rec picker-chip">Recommended</span>}
                      </span>
                      {modelLabel(m) !== m.id && <span className="picker-id">{m.id}</span>}
                    </span>
                    {active && <span className="picker-check" aria-hidden="true">✓</span>}
                  </button>
                );
              })}
            </div>
            <div className="picker-foot">
              <button className="picker-action" onClick={() => onManage()}>
                <Icon name="settings" size={14} /> Manage models
              </button>
              <button className="picker-action" onClick={() => onManage(true)}>
                <Icon name="plus" size={14} /> Switch free provider
              </button>
            </div>
          </>
        )}
      </div>
    </>
  );
}
