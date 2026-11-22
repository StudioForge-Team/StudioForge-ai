import { useEffect, useState } from "react";
import type { UpdateStatus } from "../electron/updateState";

const sf = window.sf;

/** A small, fixed banner shown only when a downloaded update is waiting for a restart. */
export function UpdateBanner() {
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    void sf.updates.status().then((next) => {
      if (live) setStatus(next);
    }).catch(() => undefined);
    const off = sf.updates.onStatus((next) => {
      if (live) setStatus(next);
    });
    return () => {
      live = false;
      off();
    };
  }, []);

  if (!status || (status.phase !== "ready" && status.phase !== "installing")) return null;

  const restart = async () => {
    setBusy(true);
    try {
      await sf.updates.install();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="update-banner" role="status" aria-live="polite">
      <span>
        {status.phase === "installing"
          ? "Restarting to install the update…"
          : `StudioForge AI ${status.availableVersion ?? status.version} is ready.`}
      </span>
      {status.phase === "ready" && (
        <button type="button" className="btn primary small-btn" onClick={() => void restart()} disabled={busy}>
          {busy ? "Restarting…" : "Restart to update"}
        </button>
      )}
    </div>
  );
}
