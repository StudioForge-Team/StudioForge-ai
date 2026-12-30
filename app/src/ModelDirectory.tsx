import { useEffect, useMemo, useRef, useState } from "react";
import { PROVIDERS } from "./providers";
import { RECOMMENDED, infoFor } from "./modelInfo";
import { modelLabel, prettyModel } from "./modelNames";
import { thinkingView, type ReasoningCapability } from "./thinking";
import { ThinkingControl } from "./ThinkingControl";
import { UltracodeControl } from "./UltracodeControl";
import { FORGE_CHAT_PROVIDER } from "./chat/forgeChatModel";
import { clampUltracodeMinutes, ULTRACODE_DEFAULT_MINUTES } from "./chat/ultracodeModel";
import { isLocalProvider } from "./chat/modelQuality";
import { Icon } from "./icons";
import {
  buildModelChoices,
  contextLabel,
  fallbackModelChoice,
  filterModelChoices,
  groupModelChoices,
  insertFallbackChoice,
  modelChoiceAt,
  modelChoiceKey,
  modelCursorFor,
  modelFamilyKey,
  providerLabel,
  stepModelCursor,
  type ListedModel,
  type ModelChoice,
  type ModelProvider,
} from "./chat/modelChoices";

type CatalogueResult = { ok: boolean; message: string; models?: ListedModel[] };
type Availability = { relayAvailable?: boolean; keyedProviders?: string[] };

/** The active selection both model surfaces read before mounting the shared directory. */
export type ModelSelectionSettings = {
  providerId: string;
  model: string;
  modelName?: string;
  modelReasoning?: ReasoningCapability;
  thinking?: string;
  /** Forge V1.0 at Ultra: keep working toward a deadline the user chose (Ultracode). */
  ultracode?: boolean;
  /** The custom Ultracode time in minutes (1..480). */
  ultracodeMinutes?: number;
  imageInput?: boolean;
  /** The published input window for the active model, in tokens. */
  modelContext?: number;
  relayAvailable?: boolean;
  /** Providers whose owner key is present in this build. */
  keyedProviders?: string[];
};

const sf = window.sf;

const pickerProvider = (p: (typeof PROVIDERS)[number]): ModelProvider => ({
  id: p.id,
  name: p.name,
  description: p.description,
  recommendedModel: RECOMMENDED[p.id],
  keyed: p.keyed,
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
    context: choice.contextWindow,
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
  const window = contextLabel(choice.contextWindow);
  if (choice.facts?.strengths) {
    // The facts usually name the window already; only add it when they do not, to avoid repeats.
    const facts = window && !/context/i.test(choice.facts.strengths)
      ? `${choice.facts.strengths} · ${window}`
      : choice.facts.strengths;
    return [toolNote, facts].filter(Boolean).join(" · ");
  }
  if (choice.tier === "local") return toolNote ? `Runs on this PC · ${toolNote}` : "Runs on this PC";
  const bits: string[] = [];
  if (window) bits.push(window);
  if (choice.model.reasoning?.supported) bits.push("Thinking");
  if (choice.model.vision === true) bits.push("Image input");
  if (!choice.model.streaming) bits.push("No streaming");
  if (toolNote) bits.push(toolNote);
  if (bits.length > 0) return bits.join(" · ");
  return PRESETS.get(choice.providerId)?.keyed ? "Free through the app" : "Free and keyless";
}

type Props = {
  providerId: string;
  model: string;
  modelName?: string;
  reasoning?: ReasoningCapability;
  thinking?: string;
  ultracode?: boolean;
  ultracodeMinutes?: number;
  vision?: boolean;
  /** The active model's published input window, so a failed catalogue row still shows it. */
  contextWindow?: number;
  availability?: Availability;
  onClose: () => void;
  /** The composer surface offers a way into the full-page directory; the page itself does not. */
  onManage?: () => void;
  /** Called after a successful settings write. The page closes; the composer menu stays open. */
  onSelected: () => Promise<void> | void;
  /** Save a thinking level without changing the selected model or closing the directory. */
  onThinking: (thinking: string) => Promise<void>;
  /** Save Ultracode and its custom time without changing the selected model or closing. */
  onUltracode?: (active: boolean, minutes: number) => Promise<void> | void;
  /** The full-page variant of the same directory, mounted by ModelMenu. */
  variant?: "popover" | "page";
};

/**
 * Every good free model from every available free provider in one searchable,
 * keyboard-driven list, grouped by quality. The active model is preselected so Enter never
 * silently switches it, and browsing or searching never writes settings: only activating a
 * row does. The composer menu stays open after a pick, so another model is one click away.
 */
export function ModelDirectory({
  providerId,
  model,
  modelName,
  reasoning,
  thinking,
  ultracode = false,
  ultracodeMinutes = ULTRACODE_DEFAULT_MINUTES,
  vision,
  contextWindow,
  availability,
  onClose,
  onManage,
  onSelected,
  onThinking,
  onUltracode,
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
  // Only the saved model opens at its own row. Hover must never scroll the list under the pointer.
  const scrollCursor = useRef(true);
  const followedKey = useRef("");
  const loadSeq = useRef(0);

  const keyedProviders = availability?.keyedProviders;
  const available = useMemo(
    () => PROVIDERS.filter((p) => {
      if (isLocalProvider(p.id) || p.virtual) return false;
      if (p.id === providerId) return true;
      // A keyed free option appears only when the build supplies its key.
      if (p.keyed && !keyedProviders?.includes(p.id)) return false;
      if (p.requiresRelay && availability?.relayAvailable !== true) return false;
      return true;
    }),
    [providerId, keyedProviders, availability?.relayAvailable],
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
      { brandForge: true },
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
            contextWindow,
          );
        return insertFallbackChoice(base, saved);
      }
    }
    return base;
  }, [catalog, selectedModel, selectedChoice, modelName, reasoning, vision, contextWindow, pickerProviders]);

  const shown = useMemo(() => filterModelChoices(choices, query), [choices, query]);
  const groups = useMemo(() => groupModelChoices(shown), [shown]);
  // A remote provider with no models is still worth showing, with a refresh path. Local runtimes
  // are kept out of this free cloud directory.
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
    const family = modelFamilyKey(model);
    const match = choices.find((choice) => choice.key === current || modelFamilyKey(choice.model.id) === family);
    if (!match) {
      followedKey.current = "";
      return;
    }
    // A settings reload can rebuild the same list. Follow only a real model change, so the scroll
    // flag is not armed for the next hover when nothing moved.
    if (followedKey.current === match.key) return;
    followedKey.current = match.key;
    scrollCursor.current = true;
    setCursor(modelCursorFor(choices, { providerId, model }));
  }, [choices, query, providerId, model]);

  useEffect(() => {
    setSelectedModel({ providerId, model });
    setSelectedChoice(null);
  }, [providerId, model]);

  useEffect(() => {
    // A new result set starts at its first row, so bring that row into view once.
    scrollCursor.current = true;
    setCursor((at) => Math.min(at, Math.max(0, shown.length - 1)));
  }, [shown.length]);

  useEffect(() => {
    rows.current = rows.current.slice(0, shown.length);
    if (!scrollCursor.current) return;
    scrollCursor.current = false;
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
      // The full-page directory is a page, so a successful pick returns to the chat. The
      // composer menu stays open so the reader can switch again without reopening it.
      if (variant === "page") onClose();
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
          else rows.current[next]?.scrollIntoView({ block: "nearest" });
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
  const think = thinkingView(reasoning, thinking);
  const localCurrent = isLocalProvider(providerId);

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
            <span className="picker-title">Best free models</span>
            <span className="picker-subtitle">Free models. No paid plans.</span>
          </div>
          <span className="picker-meta" aria-live="polite">{loading ? "Loading…" : `${choices.length} models`}</span>
          <button className="icon-btn picker-x" onClick={onClose} aria-label="Close">×</button>
        </div>

        {localCurrent ? (
          <div className="picker-privacy" role="note">
            Local models are hidden from this list. Pick a free cloud model.
          </div>
        ) : (
          <div className="picker-thinking">
            <ThinkingControl
              view={think}
              model={modelName || prettyModel(model)}
              disabled={!model}
              onSelect={onThinking}
            />
            {providerId === FORGE_CHAT_PROVIDER && think.value === "ultra" && onUltracode && (
              <UltracodeControl
                active={ultracode === true}
                minutes={clampUltracodeMinutes(ultracodeMinutes)}
                onSave={onUltracode}
              />
            )}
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
              scrollCursor.current = true;
              const nextQuery = event.target.value;
              if (!nextQuery.trim()) followedKey.current = "";
              setQuery(nextQuery);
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
                const active = choice.key === modelChoiceKey(selectedModel.providerId, selectedModel.model)
                  || modelFamilyKey(choice.model.id) === modelFamilyKey(selectedModel.model);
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
                    title={[modelLabel(choice.model), choice.model.id, choice.facts?.strengths].filter(Boolean).join("\n")}
                    onMouseEnter={() => { cursorTouched.current = true; setCursor(index); }}
                    onClick={() => void pick(choice)}
                    disabled={saving !== null}
                  >
                    <span className="picker-text">
                      <span className="picker-name">
                        <span className="truncate">{modelLabel(choice.model)}</span>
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
                          {choice.contextWindow ? (
                            <span
                              className="picker-window"
                              title={`${choice.contextWindow.toLocaleString()} token context window`}
                            >
                              {contextLabel(choice.contextWindow).replace(" context", "")}
                            </span>
                          ) : null}
                          {choice.facts?.quickStart && <span className="picker-status picker-fast">Fast</span>}
                          {choice.savedFallback && <span className="picker-status picker-saved">Saved</span>}
                          {active
                            ? <span className="picker-check" aria-hidden="true">✓</span>
                            : !choice.savedFallback && !choice.facts?.quickStart && (
                              <span className="picker-status">{choice.tier === "local" || choice.providerId === "forge" ? "On PC" : "Free"}</span>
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
