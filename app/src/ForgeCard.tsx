import { useEffect, useState } from "react";
import type { ForgeStatus } from "../electron/forgeTypes";
import { Icon } from "./icons";
import { FORGE_3D_NAME } from "../electron/modelBrand";

const sf = window.sf;

function n(value: number): string {
  return Number.isFinite(value) ? value.toLocaleString() : "0";
}

function when(iso: string): string {
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return "never";
  const minutes = Math.round((Date.now() - time) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 24 ? `${hours} h ago` : `${Math.round(hours / 24)} d ago`;
}

/**
 * Forge 3D is the app's own local 3D model, not a downloaded chat model.
 * The card lives in Add-ons because it installs learned weights and a corpus on this PC.
 */
export function ForgeCard({ onChanged }: { onChanged?: () => void }) {
  const [status, setStatus] = useState<ForgeStatus | null>(null);
  const [busy, setBusy] = useState<"add" | "use" | "install" | "remove" | "disable" | "train" | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const refresh = async () => {
    try {
      setStatus(await sf.forge.status());
    } catch {
      setStatus(null);
    }
  };

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), 5_000);
    const off = sf.forge.onChange((next) => setStatus(next));
    return () => {
      window.clearInterval(timer);
      off();
    };
  }, []);

  const add = async () => {
    setBusy("add");
    setMessage(null);
    try {
      const result = await sf.forge.pick();
      setStatus(result.status);
      if (!result.canceled) setMessage({ ok: result.ok, text: result.message });
    } catch (error) {
      setMessage({ ok: false, text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(null);
    }
  };

  const install = async () => {
    setBusy("install");
    setMessage(null);
    try {
      const result = await sf.forge.install();
      if (result.canceled) return;
      setMessage({ ok: result.ok, text: result.message });
      setStatus(result.status);
      onChanged?.();
    } catch (error) {
      setMessage({ ok: false, text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    setBusy("remove");
    setMessage(null);
    try {
      const result = await sf.forge.remove();
      setMessage({ ok: result.ok, text: result.message });
      setStatus(result.status);
      onChanged?.();
    } catch (error) {
      setMessage({ ok: false, text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(null);
    }
  };

  const disable = async () => {
    setBusy("disable");
    setMessage(null);
    try {
      const result = await sf.forge.disable();
      setMessage({ ok: result.ok, text: result.message });
      setStatus(result.status);
      onChanged?.();
    } catch (error) {
      setMessage({ ok: false, text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(null);
    }
  };

  const train = async () => {
    setBusy("train");
    setMessage(null);
    try {
      const current = await sf.contribute.status();
      const next = await sf.contribute.save({ enabled: true, targets: { ...(current.targets ?? { modeler: true, forge: false }), forge: true } });
      if (!next.supported || !next.enabled) {
        setMessage({ ok: false, text: next.message || "Trainer is not available in this build." });
      } else {
        setMessage({ ok: true, text: next.message || "Trainer is on. The 3D model learns from Roblox scenes in quiet passes on this PC." });
      }
    } catch (error) {
      setMessage({ ok: false, text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(null);
    }
  };

  const use = async () => {
    setBusy("use");
    setMessage(null);
    try {
      const result = await sf.forge.use();
      setStatus(result.status);
      setMessage({ ok: result.ok, text: result.message });
      onChanged?.();
    } catch (error) {
      setMessage({ ok: false, text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(null);
    }
  };

  const score = status?.imageIou !== null && status?.imageIou !== undefined
    ? ` · ${(status.imageIou * 100).toFixed(1)}% held-out image IoU`
    : "";
  const stateLabel = status?.active
    ? "Installed · Enabled · Active"
    : status?.installed
      ? status.enabled ? "Installed · Enabled · Inactive" : "Installed · Disabled · Inactive"
      : "Not installed";

  return (
    <section className={`localai-card ${status?.installed ? "installed" : ""}`} aria-labelledby="forge-ai-title">
      <div className="localai-head">
        <div className="localai-mark" aria-hidden="true">MF</div>
        <div className="grow-min">
          <div className="localai-title-row">
            <h3 id="forge-ai-title" className="localai-title">{FORGE_3D_NAME}</h3>
            <span className={`chip ${status?.active ? "free" : ""}`}>{stateLabel}</span>
          </div>
          <p className="localai-sub">
            StudioForge&apos;s own local 3D game model. Forge 3D learns from Roblox place files and
            toolbox models on this PC. No Qwen, no account and no cloud chat service.
          </p>
        </div>
      </div>

      {!status && <p className="localai-sub">Reading Forge 3D…</p>}

      {status && (
        <>
          <div className="localai-meta muted small">
            {status.modelName} · {n(status.modelSteps)} steps · {n(status.modelScenes)} training scenes{score}
          </div>
          <div className="localai-meta muted small" style={{ marginTop: 4 }}>
            {status.scenes > 0
              ? `${n(status.scenes)} Roblox scenes built for Forge 3D from ${n(status.files)} files`
              : "No Roblox games added yet"}
            {status.lastImportAt ? ` · last: ${status.lastSource || "Roblox data"} ${when(status.lastImportAt)}` : ""}
          </div>
          {status.corpusScenes > 0 && (
            <div className="localai-meta muted small" style={{ marginTop: 4 }}>
              {n(status.corpusScenes)} scenes in the training corpus. Trainer learns new scenes when it is on.
            </div>
          )}
        </>
      )}

      {status?.message && !message && <p className="localai-sub">{status.message}</p>}
            {message && <p className={`localai-sub ${message.ok ? "" : "danger"}`}>{message.text}</p>}

      <div className="localai-actions">
        <button type="button" className="btn primary" onClick={() => void add()} disabled={!status?.supported || busy !== null}>
          <Icon name={busy === "add" ? "loader" : "folder"} size={14} />
          {busy === "add" ? "Reading Roblox files…" : "Add games, models or a pack"}
        </button>
        {!status?.installed && (
          <button type="button" className="btn" onClick={() => void install()} disabled={busy !== null}>
            <Icon name={busy === "install" ? "loader" : "download"} size={14} />Install Forge 3D checkpoint
          </button>
        )}
        {status?.installed && !status.active && (
          <button type="button" className="btn" onClick={() => void use()} disabled={busy !== null}>
            <Icon name={busy === "use" ? "loader" : "play"} size={14} />Use Forge 3D
          </button>
        )}
        {status?.installed && status.enabled && (
          <button type="button" className="btn ghost" onClick={() => void disable()} disabled={busy !== null}>
            <Icon name={busy === "disable" ? "loader" : "stop"} size={14} />Disable
          </button>
        )}
        {status?.installed && (
          <button type="button" className="btn ghost" onClick={() => void remove()} disabled={busy !== null}>
            <Icon name={busy === "remove" ? "loader" : "trash"} size={14} />Remove
          </button>
        )}
        <button type="button" className="btn" onClick={() => void train()} disabled={!status?.supported || busy !== null}>
          <Icon name={busy === "train" ? "loader" : "play"} size={14} />Train Forge 3D in Trainer
        </button>
        {status?.installed && (
          <button type="button" className="btn ghost small-btn" onClick={() => void install()} disabled={busy !== null}>
            <Icon name={busy === "install" ? "loader" : "download"} size={13} />Replace checkpoint
          </button>
        )}
        <button type="button" className="btn ghost small-btn" onClick={() => void sf.forge.reveal()}>
          <Icon name="folder" size={13} />Open add-on folder
        </button>
      </div>

      <p className="localai-sub" style={{ marginTop: 8 }}>
        Add uncopylocked places or toolbox models one at a time, choose a folder, or choose a
        .sfpack game pack for a large collection. Forge 3D keeps the parts that form real assemblies
        and drops giant baseplates. Turn on Trainer to learn the new scenes; only a model that improves
        its held-out score is installed. This card is only for Forge 3D.
      </p>
    </section>
  );
}
