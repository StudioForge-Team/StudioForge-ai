import { useEffect, useState } from "react";
import { Icon } from "./icons";
import { SaveProgressDialog } from "./SaveProgressDialog";
import { onSaveStatus, requestSave, type SaveStatus } from "./saveEvents";

const sf = window.sf;

function savedWhen(value: number | null | undefined): string {
  if (!value) return "Nothing uploaded yet";
  const minutes = Math.max(0, Math.round((Date.now() - value) / 60_000));
  if (minutes < 1) return "Saved just now";
  if (minutes < 60) return `Saved ${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `Saved ${hours}h ago`;
  return `Saved ${new Date(value).toLocaleDateString()}`;
}

/**
 * Settings → Account. The card is the discoverable "Sign up" entry point and the at-a-glance
 * state of the account save. The popup owns the actual flow.
 */
export function AccountCard({
  onChanged,
  onDialogChange,
  hidden = false,
  forceOpen = 0,
}: {
  onChanged: () => void;
  onDialogChange: (open: boolean) => void;
  hidden?: boolean;
  forceOpen?: number;
}) {
  const [status, setStatus] = useState<SaveStatus | null>(null);
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);

  const refresh = () => sf.save.status().then(setStatus).catch(() => undefined);

  useEffect(() => {
    void refresh();
  }, []);

  useEffect(() => {
    onDialogChange(open);
  }, [open, onDialogChange]);

  useEffect(() => {
    if (forceOpen > 0) setOpen(true);
  }, [forceOpen]);


  useEffect(() => onSaveStatus((report) => {
    setBusy(false);
    if (report.ok) {
      setNotice(report.merged ? "Merged your other PC's changes." : "Saved to your account.");
      void refresh();
    } else if (report.message) {
      setNotice(report.message);
    }
  }), []);

  const signedIn = status?.signedIn === true;

  return (
    <>
      {!hidden && (
      <section className={`localai-card account-card ${signedIn ? "installed" : ""}`} aria-labelledby="account-title">
        <div className="localai-head">
          <div className="localai-mark account-mark" aria-hidden="true">
            <Icon name={signedIn ? "shield" : "cloud"} size={19} />
          </div>
          <div className="grow-min">
            <div className="localai-title-row">
              <h3 id="account-title" className="localai-title">Save your progress</h3>
              <span className={`chip ${signedIn ? "free" : ""}`}>
                {signedIn ? "On" : "Not signed up"}
              </span>
            </div>
            <p className="localai-sub">
              {signedIn
                ? `Chats, custom skills and preferences save to your account for ${status?.email || "this account"}.`
                : "Sign in with a short code sent to your email — no password to remember. A password works too."}
            </p>
          </div>
        </div>

        <div className="account-meta">
          <span className="account-line">
            <Icon name="shield" size={12} />
            {signedIn ? savedWhen(status?.lastSavedAt) : "Private per-account storage · email code or password"}
          </span>
          <span className="account-line muted">
            <Icon name="lock" size={12} />
            API keys, attachments, model files and training data are never uploaded.
          </span>
        </div>

        <div className="account-actions">
          {signedIn ? (
            <>
              <button
                type="button"
                className="btn primary"
                disabled={busy}
                onClick={() => { setBusy(true); setNotice("Saving…"); requestSave(); }}
              >
                <Icon name={busy ? "loader" : "cloud"} size={14} />{busy ? "Saving…" : "Save now"}
              </button>
              <button type="button" className="btn" onClick={() => setOpen(true)}>
                <Icon name="settings" size={14} />Account
              </button>
            </>
          ) : (
            <>
              <button type="button" className="btn primary" onClick={() => setOpen(true)}>
                <Icon name="cloud" size={14} />Sign in or sign up
              </button>
            </>
          )}
        </div>

        {notice && <p className={notice.toLowerCase().includes("saved") || notice.toLowerCase().includes("merged") ? "ok-text small" : "error-text small"} role="status">{notice}</p>}
      </section>
      )}

      <SaveProgressDialog
        open={open}
        onClose={() => { setOpen(false); void refresh(); onChanged(); }}
        onChanged={() => { void refresh(); onChanged(); }}
      />
    </>
  );
}
