import { useEffect, useMemo, useState } from "react";
import { updateLabel } from "./releaseLog";
import { Icon } from "./icons";

type DataChoice = "preferences" | "chats" | "models" | "training" | "updates";
type UninstallInfo = {
  supported: boolean;
  version: string;
  installDir: string | null;
  platform?: string;
  reason?: string;
};
type ChoiceState = Record<DataChoice, boolean>;

const OPTIONS: Array<{ id: DataChoice; title: string; note: string }> = [
  {
    id: "preferences",
    title: "Settings, API keys & skills",
    note: "Removes your model choices, saved provider keys, behavior preferences and custom skills.",
  },
  {
    id: "chats",
    title: "Chat history",
    note: "Removes conversations saved on this PC. Exported or copied text is not affected.",
  },
  {
    id: "models",
    title: "Downloaded models & learned 3D data",
    note: "Removes local AI models, imported 3D models and the mesh lessons learned on this PC.",
  },
  {
    id: "training",
    title: "Training data & trainer files",
    note: "Removes trainer data, scene caches, imports, backups and contribution working files.",
  },
  {
    id: "updates",
    title: "Update cache & logs",
    note: "Removes downloaded update packages, updater history and the local update log.",
  },
];

const EMPTY: ChoiceState = {
  preferences: false,
  chats: false,
  models: false,
  training: false,
  updates: false,
};

function errorText(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err ?? "");
  return (
    text
      .replace(/^Error invoking remote method '[^']+': (Error: )?/, "")
      .trim() || "The uninstall could not start."
  );
}

const sf = window.sf;

/** Settings → Uninstall: remove the app and choose which local data should go with it. */
export function UninstallCard() {
  const [info, setInfo] = useState<UninstallInfo | null>(null);
  const [selected, setSelected] = useState<ChoiceState>(EMPTY);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    let alive = true;
    void sf.uninstall
      .info()
      .then((next) => {
        if (alive) setInfo(next);
      })
      .catch((err) => {
        if (alive) {
          setInfo({
            supported: false,
            version: "",
            installDir: null,
            platform: "",
            reason: errorText(err),
          });
        }
      });
    return () => {
      alive = false;
    };
  }, []);

  const selectedOptions = useMemo(
    () => OPTIONS.filter((option) => selected[option.id]),
    [selected],
  );
  const allSelected = selectedOptions.length === OPTIONS.length;

  const change = (id: DataChoice, enabled: boolean) => {
    setSelected((current) => ({ ...current, [id]: enabled }));
    setConfirming(false);
    setMsg(null);
  };

  const toggleAll = () => {
    const next = !allSelected;
    setSelected(
      Object.fromEntries(OPTIONS.map((option) => [option.id, next])) as ChoiceState,
    );
    setConfirming(false);
    setMsg(null);
  };

  const run = async () => {
    if (!info?.supported || busy) return;
    setBusy(true);
    setMsg(null);
    try {
      const result = await sf.uninstall.run(selected);
      if (!result.ok) {
        setMsg({ ok: false, text: result.message });
        setBusy(false);
        setConfirming(false);
        return;
      }
      setMsg({ ok: true, text: result.message });
    } catch (err) {
      setMsg({ ok: false, text: errorText(err) });
      setBusy(false);
      setConfirming(false);
    }
  };

  if (!info) {
    return (
      <div className="turn-skeleton" aria-label="Checking the uninstaller" role="status">
        <span />
        <span />
        <span />
      </div>
    );
  }

  if (info.platform === "darwin") {
    return (
      <section className="uninstall-card" aria-labelledby="uninstall-title">
        <div className="localai-head">
          <div className="localai-mark uninstall-mark" aria-hidden="true">!</div>
          <div className="grow-min">
            <div className="localai-title-row">
              <h3 id="uninstall-title" className="localai-title">Uninstall StudioForge AI</h3>
              {info.version && <span className="chip">{updateLabel(info.version)}</span>}
            </div>
            <p className="localai-sub">macOS apps are removed in Finder, not from inside the app.</p>
          </div>
        </div>
        <div className="uninstall-note">
          Quit StudioForge AI, open <strong>Applications</strong>, and drag <strong>StudioForge AI</strong> to the Trash.
        </div>
        <p className="localai-sub">
          Your chats, settings and imported models stay in <code>~/Library/Application Support/StudioForge AI</code>; training data and trainer exports stay in <code>~/Library/Application Support/StudioForge</code>, unless you remove those folders yourself.
        </p>
      </section>
    );
  }

  return (
    <section className="uninstall-card" aria-labelledby="uninstall-title">
      <div className="localai-head">
        <div className="localai-mark uninstall-mark" aria-hidden="true">!</div>
        <div className="grow-min">
          <div className="localai-title-row">
            <h3 id="uninstall-title" className="localai-title">Uninstall StudioForge AI</h3>
            {info.version && <span className="chip">{updateLabel(info.version)}</span>}
          </div>
          <p className="localai-sub">
            Removes the app and its shortcuts. Choose what else should be removed from this PC.
          </p>
        </div>
      </div>

      {!info.supported && (
        <div className="uninstall-unsupported" role="status">
          {info.reason ?? "The uninstaller is not available in this build."}
        </div>
      )}

      <div className="uninstall-fixed">
        <span className="uninstall-tick" aria-hidden="true">✓</span>
        <span className="uninstall-option-copy">
          <strong>Application files & shortcuts</strong>
          <small>Always removed by the installer.</small>
        </span>
        <span className="chip">Required</span>
      </div>

      <div className="uninstall-section-row">
        <strong>Also remove</strong>
        <button type="button" className="btn ghost small-btn" onClick={toggleAll} disabled={busy}>
          <Icon name={allSelected ? "x" : "check"} size={13} />{allSelected ? "Clear all" : "Select all"}
        </button>
      </div>

      <div className="uninstall-options">
        {OPTIONS.map((option) => (
          <label key={option.id} className="uninstall-option">
            <input
              type="checkbox"
              checked={selected[option.id]}
              disabled={busy}
              onChange={(event) => change(option.id, event.target.checked)}
            />
            <span className="uninstall-option-copy">
              <strong>{option.title}</strong>
              <small>{option.note}</small>
            </span>
          </label>
        ))}
      </div>

      <p className="uninstall-note">
        Settings and chats are kept unless you select them. Once the uninstall starts, the app will
        close and this cannot be undone.
      </p>

      {msg && (
        <div className={msg.ok ? "ok-text small" : "error-text small"} role="status">
          {msg.text}
        </div>
      )}

      {info.supported && !confirming && (
        <div className="uninstall-actions">
          <button
            type="button"
            className="btn danger"
            onClick={() => setConfirming(true)}
            disabled={busy}
          >
            <Icon name="trash" size={14} />Uninstall StudioForge AI
          </button>
        </div>
      )}

      {info.supported && confirming && (
        <div className="uninstall-confirm">
          <div>
            <strong>
              Uninstall StudioForge AI
              {selectedOptions.length > 0 ? " and delete the selected data" : ""}?
            </strong>
            <p>
              {selectedOptions.length > 0
                ? `Also removing: ${selectedOptions.map((option) => option.title).join(", ")}.`
                : "Your settings and chats will be kept."}{" "}
              This cannot be undone.
            </p>
          </div>
          <div className="uninstall-actions">
            <button type="button" className="btn danger" onClick={() => void run()} disabled={busy}>
              <Icon name={busy ? "loader" : "trash"} size={14} />{busy ? "Uninstalling…" : "Yes, uninstall"}
            </button>
            <button
              type="button"
              className="btn ghost"
              onClick={() => setConfirming(false)}
              disabled={busy}
            >
              <Icon name="x" size={14} />Cancel
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
