import { useEffect, useMemo, useRef, useState } from "react";
import { PROVIDERS } from "./providers";
import { RECOMMENDED, infoFor } from "./modelInfo";
import { cleanModelName, modelLabel, prettyModel } from "./modelNames";
import { levelLabel, type ReasoningCapability } from "./thinking";
import { isLocalProvider } from "./chat/modelQuality";
import { Icon } from "./icons";
import {
  buildModelChoices,
  fallbackModelChoice,
  filterModelChoices,
  groupModelChoices,
  insertFallbackChoice,
  modelChoiceAt,
  modelChoiceKey,
  modelCursorFor,
  providerLabel,
  stepModelCursor,
  type ListedModel,
  type ModelChoice,
  type ModelProvider,
} from "./chat/modelChoices";

type CatalogueResult = { ok: boolean; message: string; models?: ListedModel[] };
type Availability = { relayAvailable?: boolean; localAIInstalled?: boolean };

/** The active selection both model surfaces read before mounting the shared directory. */
export type ModelSelectionSettings = {
  providerId: string;
  model: string;
  modelName?: string;
  modelReasoning?: ReasoningCapability;
  imageInput?: boolean;
  relayAvailable?: boolean;
  localAIInstalled?: boolean;
};

const sf = window.sf;

const pickerProvider = (p: (typeof PROVIDERS)[number]): ModelProvider => ({
  id: p.id,
  name: p.name,
  description: p.description,
  recommendedModel: RECOMMENDED[p.id],
  trainsOnPrompts: p.trainsOnPrompts,
});

const PRESETS = new Map(PROVIDERS.map((p) => [p.id, p]));

/** Remove Electron's remote-method wrapper from an error so the directory shows the real cause. */
export function modelIpcMessage(err: unknown, fallback: string): string {
  const text = err instanceof Error ? err.message : String(err ?? "");
  return text.replace(/^Error invoking remote method '[^']+': (Error: )?/, "").trim() || fallback;
}

/** Keep Tab inside whichever dialog is mounted, including the page's brief loading state. */
export function trapDialogFocus(event: KeyboardEvent, dialog: HTMLElement | null): void {
  if (event.key !== "Tab" || !dialog) return;
  const focusable = [...dialog.querySelectorAll<HTMLElement>(
    'button:not(:disabled), input:not(:disabled), [tabindex]:not([tabindex="-1"])',
  )];
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (!first || !last) return;
  if (!dialog.contains(document.activeElement)) {
    event.preventDefault();
    first.focus();
  } else if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

/**
 * The one model selection flow. Both the composer directory and the full-page directory mount
 * this component, so a pick writes settings exactly the same way from either surface.
 */
async function selectModel(choice: ModelChoice): Promise<void> {
  const preset = PRESETS.get(choice.providerId);
  if (!preset) throw new Error("That provider is not available in this build.");
  const result = (await sf.settings.select({
    providerId: choice.providerId,
    baseUrl: preset.baseUrl,
    model: choice.model.id,
    name: modelLabel(choice.model),
    reasoning: choice.model.reasoning,
    vision: choice.model.vision,
  })) as { ok: boolean; message?: string };
  if (!result.ok) throw new Error(result.message || "That model could not be selected.");
}

/** One line for the row's second line: the provider, then what the model is good at. */
function rowDetail(choice: ModelChoice): string {
  if (choice.savedFallback) {
    return choice.tier === "local" ? "Saved earlier · not confirmed on this PC" : "Saved earlier · free access not confirmed";
  }
  // A missing capability must stay visible even when a published strength fills the line.
  const toolNote = choice.model.toolCalls === false ? "No Studio tools" : "";
  if (choice.facts?.strengths) return [toolNote, choice.facts.strengths].filter(Boolean).join(" · ");
  if (choice.tier === "local") return toolNote ? `Runs on this PC · ${toolNote}` : "Runs on this PC";
  const bits: string[] = [];
  if (choice.model.reasoning?.supported) bits.push("Thinking");
  if (choice.model.vision === true) bits.push("Image input");
  if (!choice.model.streaming) bits.push("No streaming");
  if (toolNote) bits.push(toolNote);
  return bits.length > 0 ? bits.join(" · ") : "Free and keyless";
}

type Props = {
  providerId: string;
  model: string;
  modelName?: string;
  reasoning?: ReasoningCapability;
  vision?: boolean;
  availability?: Availability;
  onClose: () => void;
  /** The composer surface offers a way into the full-page directory; the page itself does not. */
  onManage?: () => void;
  /** Called after a successful settings write, before the directory closes. */
  onSelected: () => Promise<void> | void;
  /** The full-page variant of the same directory, mounted by ModelMenu. */
  variant?: "popover" | "page";
};

/**
 * Every good free model from every available keyless provider in one searchable,
 * keyboard-driven list, grouped by quality. The active model is preselected so Enter never
 * silently switches it, and browsing or searching never writes settings: only activating a
 * row does.
 */
export function ModelDirectory({
  providerId,
  model,
  modelName,
  reasoning,
  vision,
  availability,
  onClose,
  onManage,
  onSelected,
  variant = "popover",
}: Props) {
  const [catalog, setCatalog] = useState<Record<string, ListedModel[]>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const [saving, setSaving] = useState<string | null>(null);
  const [pickError, setPickError] = useState<string | null>(null);
  const [selectedModel, setSelectedModel] = useState({ providerId, model });
  // Keep the exact picked choice so a failed settings refresh cannot make the fallback describe
  // the previous model or lose the picked model's capabilities.
  const [selectedChoice, setSelectedChoice] = useState<ModelChoice | null>(null);
  const rows = useRef<Array<HTMLButtonElement | null>>([]);
  const searchRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  // The cursor follows the saved model while catalogues arrive, until the reader moves it.
  const cursorTouched = useRef(false);
  const loadSeq = useRef(0);

  const available = useMemo(
    () => PROVIDERS.filter((p) => p.id === providerId
      || ((!p.requiresRelay || availability?.relayAvailable === true)
        && (!p.requiresInstall || availability?.localAIInstalled === true))),
    [providerId, availability?.relayAvailable, availability?.localAIInstalled],
  );
  const pickerProviders = useMemo(() => available.map(pickerProvider), [available]);

  const choices = useMemo(() => {
    const current = selectedModel;
    const base = buildModelChoices(
      pickerProviders,
      Object.fromEntries(
        Object.entries(catalog).map(([id, models]) => [
          id,
          models.map((m) => ({ ...m, facts: infoFor(id, m.id) })),
        ]),
      ),
      current,
    );
    // A failed catalogue must not hide the model that is already selected. Prefer the exact
    // choice that was just saved: after a failed settings refresh the props still describe the
    // previous model, while that choice carries the new name and capabilities.
    if (current.model && !base.some((choice) => choice.key === modelChoiceKey(current.providerId, current.model))) {
      const provider = pickerProviders.find((p) => p.id === current.providerId);
      if (provider) {
        const saved = selectedChoice
          && selectedChoice.providerId === current.providerId
          && selectedChoice.model.id === current.model
          ? { ...selectedChoice, savedFallback: true }
          : fallbackModelChoice(
            provider,
            current.model,
            modelName || prettyModel(current.model),
            infoFor(current.providerId, current.model),
            reasoning,
            vision,
          );
        return insertFallbackChoice(base, saved);
      }
    }
    return base;
  }, [catalog, selectedModel, selectedChoice, modelName, reasoning, vision, pickerProviders]);

  const shown = useMemo(() => filterModelChoices(choices, query), [choices, query]);
  const groups = useMemo(() => groupModelChoices(shown), [shown]);
  const hasSavedFallback = useMemo(() => shown.some((choice) => choice.savedFallback), [shown]);
  // Kilo marks its free routes as training on prompts; say so before a code-heavy request.
  const trainingProviders = useMemo(
    () => [...new Set(shown.filter((choice) => choice.model.trainsOnPrompts).map((choice) => choice.providerLabel))],
    [shown],
  );
  // A running local runtime with no models is still a provider worth showing, with a refresh path.
  // It is omitted only when the saved-model fallback already represents that provider.
  const emptyProviders = useMemo(
    () => (query.trim() ? [] : pickerProviders.filter((provider) =>
      catalog[provider.id]?.length === 0 && !choices.some((choice) => choice.providerId === provider.id))),
    [catalog, choices, pickerProviders, query],
  );

  const load = async () => {
    const request = ++loadSeq.current;
    setLoading(true);
    setPickError(null);
    setCatalog({});
    setErrors({});
    // Paint each provider as soon as it answers, so a sleeping local runtime never hides the
    // remote models that are already ready.
    await Promise.all(
      available.map(async (preset) => {
        try {
          const result = (await sf.provider.models({
            baseUrl: preset.baseUrl,
            providerId: preset.id,
          })) as CatalogueResult;
          if (request !== loadSeq.current) return;
          if (result.ok) setCatalog((previous) => ({ ...previous, [preset.id]: result.models ?? [] }));
          else setErrors((previous) => ({ ...previous, [preset.id]: result.message || "The catalogue could not be loaded." }));
        } catch (err) {
          if (request !== loadSeq.current) return;
          setErrors((previous) => ({ ...previous, [preset.id]: modelIpcMessage(err, "The catalogue could not be loaded.") }));
        }
      }),
    );
    if (request === loadSeq.current) setLoading(false);
  };

  useEffect(() => {
    void load();
    return () => {
      // A late provider response from a closed directory must not touch state.
      loadSeq.current += 1;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Start on the current model once its row exists, and keep following it while slow providers
  // add sections above it. A cursor the reader has moved is never stolen, and a typed filter
  // owns the cursor from row zero.
  useEffect(() => {
    if (cursorTouched.current || query.trim()) return;
    const current = modelChoiceKey(providerId, model);
    if (!choices.some((choice) => choice.key === current)) return;
    setCursor(modelCursorFor(choices, { providerId, model }));
  }, [choices, query, providerId, model]);

  useEffect(() => {
    setSelectedModel({ providerId, model });
    setSelectedChoice(null);
  }, [providerId, model]);

  useEffect(() => {
    setCursor((at) => Math.min(at, Math.max(0, shown.length - 1)));
  }, [shown.length]);

  useEffect(() => {
    rows.current = rows.current.slice(0, shown.length);
    rows.current[cursor]?.scrollIntoView({ block: "nearest" });
  }, [cursor, shown.length]);

  const pick = async (choice: ModelChoice) => {
    if (saving) return;
    setSaving(choice.key);
    setPickError(null);
    try {
      await selectModel(choice);
      // The settings write succeeded. Show that selection even if the follow-up settings read
      // fails, so the directory cannot invite the user to overwrite a switch already saved.
      setSelectedModel({ providerId: choice.providerId, model: choice.model.id });
      setSelectedChoice(choice);
    } catch (err) {
      setPickError(modelIpcMessage(err, "That model could not be selected."));
      setSaving(null);
      return;
    }
    // The selection is already saved. A failed refresh must say so rather than claim the pick
    // failed and invite the reader to overwrite a successful switch.
    try {
      await onSelected();
      onClose();
    } catch (err) {
      const detail = modelIpcMessage(err, "the settings read failed");
      setPickError(`The model was saved, but the app could not refresh the active settings (${detail}). Close and reopen the picker to retry the refresh.`);
    } finally {
      setSaving(null);
    }
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key === "Tab") {
        trapDialogFocus(event, dialogRef.current);
        return;
      }
      const row = event.target instanceof HTMLButtonElement && event.target.classList.contains("picker-row")
        ? event.target
        : null;
      if (event.target === searchRef.current || row) {
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          cursorTouched.current = true;
          const delta = event.key === "ArrowDown" ? 1 : -1;
          const focusedRow = row ? rows.current.indexOf(row) : -1;
          const next = stepModelCursor(shown.length, focusedRow >= 0 ? focusedRow : cursor, delta);
          setCursor(next);
          if (row) rows.current[next]?.focus();
          return;
        }
        if (event.key === "Enter" && event.target === searchRef.current) {
          event.preventDefault();
          const choice = modelChoiceAt(shown, cursor);
          if (choice) void pick(choice);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const failed = Object.entries(errors);
  const page = variant === "page";

  return (
    <>
      <div className="picker-backdrop" onClick={onClose} aria-hidden="true" />
      <div
        ref={dialogRef}
        className={`picker model-picker ${page ? "model-picker-page" : ""}`}
        role="dialog"
        aria-label="Choose a free model"
        aria-modal="true"
        aria-busy={loading}
      >
        <div className="picker-head">
          <div className="picker-heading">
            <span className="picker-title">Free models</span>
            <span className="picker-subtitle">No keys. No accounts. Just pick one.</span>
          </div>
          <span className="picker-meta" aria-live="polite">{loading ? "Loading…" : `${choices.length} models`}</span>
          <button className="icon-btn picker-x" onClick={onClose} aria-label="Close">×</button>
        </div>

        <div
          className="picker-free-bar"
          role="note"
          aria-label={hasSavedFallback
            ? "Listed free models need no API key; the saved row is not confirmed"
            : "Every model here is free and needs no API key"}
        >
          <span className="picker-free-name">Free</span>
          <span className="picker-free-dots" aria-hidden="true"><i /><i /><i /></span>
          <span className="picker-free-chip">No key</span>
        </div>

        {trainingProviders.length > 0 && (
          <div className="picker-privacy" role="note">
            {`Free models from ${trainingProviders.length === 1
              ? trainingProviders[0]
              : `${trainingProviders.slice(0, -1).join(", ")} and ${trainingProviders[trainingProviders.length - 1]}`} may train on prompts. Don't paste secrets.`}
          </div>
        )}

        <div className="search-field picker-search-field">
          <Icon name="search" size={14} />
          <input
            ref={searchRef}
            className="input picker-search"
            role="combobox"
            aria-expanded="true"
            aria-controls="model-directory"
            aria-activedescendant={shown.length > 0 ? `model-choice-${Math.min(cursor, shown.length - 1)}` : undefined}
            value={query}
            onChange={(event) => {
              cursorTouched.current = true;
              setQuery(event.target.value);
              setCursor(0);
            }}
            placeholder="Search free models"
            aria-label="Search free models"
            autoFocus
          />
        </div>

        {pickError && <div className="picker-error"><div className="error-text small" role="alert">{pickError}</div></div>}

        <div className="picker-models" id="model-directory" role="listbox" aria-label="Free models">
          {loading && shown.length === 0 && <div className="muted small pad-x picker-loading">Finding free models…</div>}
          {!loading && shown.length === 0 && (
            <div className="picker-empty muted small pad-x" role="status">
              {choices.length === 0
                ? "No free models answered. Check the connection, then press Refresh."
                : `No free model matches “${query.trim()}”.`}
            </div>
          )}
          {groups.map((group) => (
            <div className="picker-group" key={group.tier} role="group" aria-label={`${group.label}: ${group.hint}`}>
              <div className="picker-group-label">
                <span className="picker-group-name">{group.label}</span>
                <span className="picker-group-info" title={group.hint} aria-hidden="true">i</span>
                <span className="picker-group-count">{group.choices.length}</span>
              </div>
              {group.choices.map((choice) => {
                const active = choice.key === modelChoiceKey(selectedModel.providerId, selectedModel.model);
                const index = shown.indexOf(choice);
                const isCursor = index === cursor;
                return (
                  <button
                    key={choice.key}
                    ref={(el) => { rows.current[index] = el; }}
                    id={`model-choice-${index}`}
                    type="button"
                    role="option"
                    aria-selected={active}
                    className={`picker-row ${active ? "on" : ""} ${isCursor ? "cursor" : ""}`}
                    title={[cleanModelName(choice.label), choice.model.id, choice.facts?.strengths].filter(Boolean).join("\n")}
                    onMouseEnter={() => { cursorTouched.current = true; setCursor(index); }}
                    onClick={() => void pick(choice)}
                    disabled={saving !== null}
                  >
                    <span className="picker-text">
                      <span className="picker-name">
                        <span className="truncate">{cleanModelName(choice.label)}</span>
                      </span>
                      <span className="picker-sub">
                        <span className="picker-provider">{choice.providerLabel}</span>
                        <span className="picker-sub-dot" aria-hidden="true">·</span>
                        <span className="picker-sub-detail">{rowDetail(choice)}</span>
                      </span>
                    </span>
                    <span className="picker-right">
                      {saving === choice.key ? (
                        <Icon name="loader" size={14} />
                      ) : (
                        <>
                          {choice.savedFallback && <span className="picker-status picker-saved">Saved</span>}
                          {active
                            ? <span className="picker-check" aria-hidden="true">✓</span>
                            : !choice.savedFallback && (
                              <span className="picker-status">{choice.tier === "local" ? "On PC" : "Free"}</span>
                            )}
                        </>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          ))}
          {emptyProviders.map((provider) => (
            <div className="picker-group picker-group-empty" key={`empty-${provider.id}`} role="group" aria-label={`${provider.name}, no models`}>
              <div className="picker-group-label">
                <span className="picker-group-name truncate">{providerLabel(provider.name)}</span>
                <span className="picker-group-count">{isLocalProvider(provider.id) ? "On PC" : "Free"}</span>
              </div>
              <div className="picker-empty muted small">No free chat models returned.</div>
            </div>
          ))}
        </div>

        {failed.length > 0 && (
          <div className="picker-errors">
            <div className="picker-errors-title">Some free providers did not answer</div>
            {failed.map(([id, message]) => (
              <div className="muted small" key={id}>
                {PRESETS.get(id)?.name ?? id}: {message}
              </div>
            ))}
          </div>
        )}

        <div className="picker-foot">
          <span className="picker-hint muted small">↑↓ choose · ↵ select · esc close</span>
          <button className="btn ghost small-btn picker-refresh" onClick={() => void load()} disabled={loading || saving !== null}>
            <Icon name={loading ? "loader" : "refresh"} size={13} />{loading ? "Loading…" : "Refresh"}
          </button>
          {onManage && (
            <button className="picker-action" onClick={onManage} disabled={saving !== null}>
              <Icon name="sliders" size={14} /> Browse all models
            </button>
          )}
        </div>
      </div>
    </>
  );
}
