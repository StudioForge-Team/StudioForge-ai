import { useEffect, useState } from "react";
import { Icon } from "./icons";
import { FORGE_3D_NAME } from "../electron/modelBrand";

type ModelStatus = Awaited<ReturnType<typeof window.sf.trained.status>>;
type ModelList = Awaited<ReturnType<typeof window.sf.trained.list>>;
type ModelEntry = ModelList["models"][number];

const sf = window.sf;

function when(iso: string): string {
  if (!iso) return "never";
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return "never";
  const minutes = Math.round((Date.now() - time) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.round(hours / 24)} d ago`;
}

function size(bytes: number): string {
  if (!bytes) return "";
  const mb = bytes / 1_048_576;
  return `${mb >= 10 ? mb.toFixed(0) : mb.toFixed(1)} MB`;
}

function kindLabel(kind: ModelEntry["kind"]): string {
  switch (kind) {
    case "bundled":
      return "built into this build";
    case "trainer":
      return "training export on this PC";
    case "contribution":
      return "contribution export";
    case "import":
      return "imported file";
    default:
      return "installed copy";
  }
}

function detail(model: ModelEntry, activeRevision: number): string {
  const parts = [`${model.grid}³`];
  if (model.colourGrid) parts.push(`${model.colourGrid}³ colour`);
  if (model.steps) parts.push(`${model.steps.toLocaleString()} steps`);
  if (model.scenes) parts.push(`${model.scenes.toLocaleString()} scenes`);
  // IoU from different model revisions used different scoring protocols; showing 4.3% next to
  // 63.8% makes the high-detail model look worse when the numbers are not comparable.
  if (model.imageIou !== null && model.modelRevision > 0 && model.modelRevision === activeRevision) {
    parts.push(`${(model.imageIou * 100).toFixed(1)}% image IoU`);
  }
  parts.push(kindLabel(model.kind));
  return parts.join(" · ");
}

function errorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error ?? "");
  return text.replace(/^Error invoking remote method '[^']+': (Error: )?/, "").trim() || "That model could not be used.";
}

/** Settings → 3D model: choose the active checkpoint, import one, or follow automatic updates. */
export function ModelImportCard({ onChange, onChanged }: { onChange?: () => void; onChanged?: () => void }) {
  const [status, setStatus] = useState<ModelStatus | null>(null);
  const [list, setList] = useState<ModelList | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const refresh = async () => {
    try {
      setStatus(await sf.trained.status());
    } catch {
      setStatus(null);
    }
    try {
      setList(await sf.trained.list());
    } catch {
      setList(null);
    }
  };

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), 5000);
    const stop = sf.trained.onChange(() => void refresh());
    return () => {
      clearInterval(timer);
      stop();
    };
    // The bridge is stable; refresh only writes component state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const changed = () => {
    onChange?.();
    onChanged?.();
    void refresh();
  };

  const choose = async (id: string, name: string) => {
    setBusy(id);
    setMessage(null);
    try {
      const result = await sf.trained.select(id);
      if (result.status) setStatus(result.status);
      if (result.ok) {
        setMessage({
          ok: true,
          text: id === "bundled"
                          ? "The built-in Forge 3D model is active and pinned. Choose Automatic to follow newer training exports."
            : `${name} is active and pinned. Newer training from the same source can still replace it after the quality check; choose Automatic to follow every newer model.`,
        });
        changed();
      } else {
        setMessage({ ok: false, text: result.message ?? "That model could not be selected." });
      }
    } catch (error) {
      setMessage({ ok: false, text: errorText(error) });
    } finally {
      setBusy(null);
    }
  };

  const automatic = async () => {
    setBusy("auto");
    setMessage(null);
    try {
      const result = await sf.trained.useAuto();
      if (result.status) setStatus(result.status);
      setMessage({
        ok: result.ok,
        text: result.ok
          ? "Automatic updates are on. Newer training exports and imported models become active without a restart."
          : result.message ?? "Automatic updates could not be enabled.",
      });
      if (result.ok) changed();
    } catch (error) {
      setMessage({ ok: false, text: errorText(error) });
    } finally {
      setBusy(null);
    }
  };

  const importFile = async () => {
    setBusy("import");
    setMessage(null);
    try {
      const result = await sf.trained.import();
      if (result.status) setStatus(result.status);
      if (result.canceled) return;
      setMessage({
        ok: result.ok,
        text: result.ok
          ? "Model installed and pinned. New builds use it from now on."
          : result.message ?? "That file could not be imported.",
      });
      if (result.ok) changed();
    } catch (error) {
      setMessage({ ok: false, text: errorText(error) });
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    setBusy("remove");
    setMessage(null);
    try {
      const result = await sf.trained.remove();
      if (result.status) setStatus(result.status);
      const removed = !result.status?.hasInstalledCopy;
      setMessage({
        ok: removed,
        text: removed
          ? "Installed copy removed. The built-in Forge 3D model is active."
          : "The built-in Forge 3D model is active. The installed copy is locked and will be ignored on restart.",
      });
      changed();
    } catch (error) {
      setMessage({ ok: false, text: errorText(error) });
    } finally {
      setBusy(null);
    }
  };

  const models = list?.models ?? [];
  const mode = list?.mode ?? status?.mode ?? "auto";
  const pinned = mode === "pinned";
  const showFile = Boolean(status?.hasInstalledCopy);
  const pinnedToBundled = pinned && status?.selectionId === "bundled";
  const quality = status?.imageIou !== null && status?.imageIou !== undefined && status.modelRevision > 0
    ? ` · ${(status.imageIou * 100).toFixed(1)}% held-out image IoU · eval revision ${status.modelRevision}`
    : "";

  return (
    <section className="localai-card installed" aria-labelledby="own-model-title">
      <div className="localai-head">
        <div className="localai-mark" aria-hidden="true">MF</div>
        <div className="grow-min">
          <div className="localai-title-row">
            <h3 id="own-model-title" className="localai-title">{FORGE_3D_NAME} models</h3>
            <span className="chip free">{status?.name ?? "Loading…"}</span>
            <span className="chip">{pinned ? "Pinned" : "Auto-update"}</span>
          </div>
          <p className="localai-sub">
            {status?.installed
              ? `${status.summary}${status.steps ? ` · ${status.steps.toLocaleString()} steps` : ""}${status.scenes ? ` · ${status.scenes.toLocaleString()} scenes` : ""}${quality}.`
              : "No model could be loaded. Pick a model below or import a trainer export."}
          </p>
        </div>
      </div>

      {status?.loadError && (
        <p className="localai-sub" role="alert" style={{ color: "#f0b34a" }}>
          {status.loadError}
        </p>
      )}

      <div className="localai-models" role="radiogroup" aria-label="Available Forge 3D models">
        <button
          type="button"
          role="radio"
          aria-checked={mode === "auto"}
          className={`localai-model ${mode === "auto" ? "on current" : ""}`}
          disabled={busy !== null}
          onClick={() => void automatic()}
        >
          <span className={`model-pick-dot ${mode === "auto" ? "on" : ""}`} aria-hidden="true" />
          <span className="localai-model-main">
            <span className="localai-model-name">
              Automatic
              {mode === "auto" && <span className="chip free">On</span>}
              {busy === "auto" && <span className="chip">Checking…</span>}
            </span>
            <span className="localai-sub">Follow the newest training export or imported model on this PC.</span>
          </span>
        </button>

        {models.map((model) => {
          const active = model.active;
          return (
            <button
              key={model.id}
              type="button"
              role="radio"
              aria-checked={pinned && active}
              className={`localai-model ${active ? "current" : ""} ${pinned && active ? "on" : ""}`}
              disabled={busy !== null}
              onClick={() => void choose(model.id, model.name)}
            >
              <span className={`model-pick-dot ${pinned && active ? "on" : ""}`} aria-hidden="true" />
              <span className="localai-model-main">
                <span className="localai-model-name">
                  {model.name}
                  {model.builtIn && <span className="chip">Built in</span>}
                  {active && <span className="chip free">In use</span>}
                  {busy === model.id && <span className="chip">Switching…</span>}
                </span>
                <span className="localai-sub">{detail(model, status?.modelRevision ?? 0)}</span>
              </span>
              {model.bytes > 0 && <span className="localai-model-size">{size(model.bytes)}</span>}
            </button>
          );
        })}
      </div>

      <p className="localai-sub">
        {pinned
          ? pinnedToBundled
            ? "The built-in Forge 3D model is pinned. Choose Automatic to follow newer training exports."
            : "Pinned to this model file. Newer training from the same source can replace it after the quality check, but other models will not. Choose Automatic to follow every newer export."
          : "New training exports, downloads and dropped model files are picked up live; the newest one that passes validation becomes active."}
        {" "}The 32³ and 64³ Forge 3D models both work, and switching needs no restart.
        {" "}Held-out IoU is shown only when a model uses the active model's evaluation revision; scores from different revisions are not comparable.
      </p>

      <div className="localai-meta muted small">
        Trainer: {status?.trainerRunning ? "running now" : "not running"}
        {status?.trainerSteps ? ` · ${status.trainerSteps.toLocaleString()} steps · loss ${status.trainerLoss.toFixed(3)} · brick ${status.blockLoss ? status.blockLoss.toFixed(3) : "—"}` : ""}
        {status?.trainerExportAt ? ` · last export ${when(status.trainerExportAt)}` : " · no export yet"}
      </div>

      <div className="localai-actions">
        <button type="button" className="btn btn-primary" disabled={busy !== null} onClick={() => void importFile()}>
          <Icon name={busy === "import" ? "loader" : "upload"} size={14} />{busy === "import" ? "Working…" : "Import model file"}
        </button>
        <button type="button" className="btn" disabled={busy !== null} onClick={() => void sf.trained.revealImports()}>
          <Icon name="folder" size={14} />Open imports folder
        </button>
        {showFile && (
          <button type="button" className="btn" disabled={busy !== null} onClick={() => void sf.trained.reveal()}>
            <Icon name="file" size={14} />Show file
          </button>
        )}
        {status?.hasInstalledCopy && (
          <button type="button" className="btn ghost" disabled={busy !== null} onClick={() => void remove()}>
            <Icon name={busy === "remove" ? "loader" : "trash"} size={14} />{busy === "remove" ? "Removing…" : "Remove installed copy"}
          </button>
        )}
      </div>
      {message && <p className={`localai-sub ${message.ok ? "" : "danger"}`}>{message.text}</p>}
    </section>
  );
}
