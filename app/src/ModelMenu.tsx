import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ModelDirectory,
  trapDialogFocus,
  type ModelSelectionSettings,
} from "./ModelDirectory";
import { Icon } from "./icons";

/**
 * The full-page model directory. App owns the active selection, so this wrapper only mounts the
 * same searchable, all-provider directory used by the composer. Searching or moving through
 * providers never writes settings; only picking a row does.
 */
export function ModelMenu({
  settings,
  settingsError,
  onRetry,
  onClose,
  onSelected,
  onThinking,
  onUltracode,
}: {
  settings: ModelSelectionSettings | null;
  settingsError: string | null;
  onRetry: () => Promise<unknown>;
  onClose: () => void;
  onSelected: () => Promise<void> | void;
  onThinking: (thinking: string) => Promise<void>;
  onUltracode?: (active: boolean, minutes: number) => Promise<void> | void;
}) {
  const [retrying, setRetrying] = useState(false);
  const loadingRef = useRef<HTMLDivElement>(null);

  // The shared directory owns keyboard closing once it mounts; this covers the brief load/error
  // state so Escape always leaves the page and Tab cannot walk into the page behind it.
  useEffect(() => {
    if (settings) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      trapDialogFocus(event, loadingRef.current);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [settings, onClose]);

  const retry = async () => {
    if (retrying) return;
    setRetrying(true);
    try {
      await onRetry();
    } catch {
      // App keeps the error text; the shell stays open for another try.
    } finally {
      setRetrying(false);
    }
  };

  return createPortal(
    <div className="model-page">
      {settings ? (
        <ModelDirectory
          variant="page"
          providerId={settings.providerId}
          model={settings.model}
          modelName={settings.modelName}
          reasoning={settings.modelReasoning}
          thinking={settings.thinking}
          ultracode={settings.ultracode}
          ultracodeMinutes={settings.ultracodeMinutes}
          vision={settings.imageInput}
          contextWindow={settings.modelContext}
          availability={{
            relayAvailable: settings.relayAvailable,
            keyedProviders: settings.keyedProviders,
          }}
          onClose={onClose}
          onSelected={onSelected}
          onThinking={onThinking}
          onUltracode={onUltracode}
        />
      ) : (
        <>
          <div className="picker-backdrop" onClick={onClose} aria-hidden="true" />
          <div
            ref={loadingRef}
            className="picker model-picker model-picker-page"
            role="dialog"
            aria-label="Choose a model"
            aria-modal="true"
            aria-busy={!settingsError}
          >
            <div className="picker-head">
              <div className="picker-heading">
                <span className="picker-title">Free models</span>
                <span className="picker-subtitle">Free models. No paid plans.</span>
              </div>
              <span className="picker-meta"><span>Free to use</span></span>
              <button className="icon-btn picker-x" onClick={onClose} aria-label="Close" autoFocus>×</button>
            </div>
            <div className="picker-models">
              {settingsError ? (
                <div className="picker-error">
                  <div className="error-text small" role="alert">{settingsError}</div>
                  <div className="picker-error-actions">
                    <button type="button" className="btn small-btn" onClick={() => void retry()} disabled={retrying}>
                      <Icon name="refresh" size={13} />Retry
                    </button>
                  </div>
                </div>
              ) : (
                <div className="muted small pad-x">{retrying ? "Retrying the active model…" : "Loading the active model…"}</div>
              )}
            </div>
          </div>
        </>
      )}
    </div>,
    document.body,
  );
}
