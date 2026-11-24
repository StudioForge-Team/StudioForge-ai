import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./icons";
import {
  onSaveStatus,
  requestSave,
  requestSync,
  type SaveStatus,
} from "./saveEvents";

const sf = window.sf;

type Step = "intro" | "email" | "code" | "ready";
type EmailMode = "create" | "signin";

function when(value: number | null | undefined): string {
  if (!value) return "not saved yet";
  const minutes = Math.max(0, Math.round((Date.now() - value) / 60_000));
  if (minutes < 1) return "saved just now";
  if (minutes < 60) return `saved ${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `saved ${hours}h ago`;
  return `saved ${new Date(value).toLocaleDateString()}`;
}

function errorText(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err ?? "");
  return text.replace(/^Error invoking remote method '[^']+': (Error: )?/, "").trim() || "That step could not finish.";
}

/**
 * The "Save your progress" popup.
 *
 * Sign in with a short code emailed to the account, or with an email and password. There is no
 * second save passphrase. Signing in is the only setup step; the shell then pulls and pushes
 * automatically. The save is private to the account through database row-level security, but it is
 * not end-to-end encrypted.
 */
export function SaveProgressDialog({
  open,
  onClose,
  onChanged,
  title = "Save your progress",
}: {
  open: boolean;
  onClose: () => void;
  onChanged: () => void;
  title?: string;
}) {
  const [status, setStatus] = useState<SaveStatus | null>(null);
  const [step, setStep] = useState<Step>("intro");
  const [mode, setMode] = useState<EmailMode>("create");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState("");
  const [codeSent, setCodeSent] = useState(false);
  const [resendWait, setResendWait] = useState(0);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [autoSave, setAutoSave] = useState(true);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const refresh = async () => {
    const next = await sf.save.status();
    setStatus(next);
    setAutoSave(next.autoSave);
    return next;
  };

  const finishSignIn = async (next: SaveStatus, note = "Signed in. Your progress saves to this account.") => {
    setStatus(next);
    setPassword("");
    setConfirm("");
    setCode("");
    setCodeSent(false);
    setResendWait(0);
    setStep("ready");
    setNotice(note);
    onChanged();
    // Pull anything this account already has, merge it, then upload the local work.
    requestSync();
  };

  useEffect(() => {
    if (!open) return;
    let live = true;
    setError("");
    setNotice("");
    setPassword("");
    setConfirm("");
    setConfirmDelete(false);
    setMode("create");
    setCode("");
    setCodeSent(false);
    setResendWait(0);
    void (async () => {
      const next = await sf.save.status();
      if (!live) return;
      setStatus(next);
      setAutoSave(next.autoSave);
      setStep(next.signedIn ? "ready" : "intro");
    })().catch((err) => {
      if (live) setError(errorText(err));
    });
    return () => {
      live = false;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  // The shell owns the chats, so it performs the save and reports the result here.
  useEffect(() => {
    if (!open) return;
    return onSaveStatus((report) => {
      setBusy(false);
      if (report.ok) {
        setNotice(report.merged ? "Merged changes from your other PC and saved." : "Saved to your account.");
        void refresh().catch(() => undefined);
      } else if (report.message) {
        setError(report.message);
      }
    });
  }, [open]);

  // Supabase refuses another code for 60 seconds; count that wait down in the button.
  useEffect(() => {
    if (resendWait <= 0) return;
    const timer = window.setTimeout(() => setResendWait((value) => Math.max(0, value - 1)), 1000);
    return () => window.clearTimeout(timer);
  }, [resendWait]);

  if (!open) return null;

  const submitEmail = async () => {
    setError("");
    setNotice("");
    if (mode === "create") {
      if (password.length < 8) {
        setError("Use at least 8 characters for your password.");
        return;
      }
      if (password !== confirm) {
        setError("Those passwords do not match. Type the same password in both boxes.");
        return;
      }
    }
    setBusy(true);
    try {
      const result = mode === "create"
        ? await sf.save.signUp(email, password)
        : await sf.save.signIn(email, password);
      if (!result.ok) {
        // An existing account is not an error: send them to the sign-in tab with the same email.
        if (mode === "create" && /already (has an account|registered|exists)/i.test(result.message ?? "")) {
          setMode("signin");
          setConfirm("");
        }
        setError(result.message ?? "That email or password did not work.");
        return;
      }
      await finishSignIn(
        result,
        mode === "create"
          ? "Account created. That password is now your sign-in — use this email and password on any PC."
          : "Signed in. Your progress saves to this account.",
      );
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const sendCode = async () => {
    setError("");
    setNotice("");
    setBusy(true);
    try {
      const result = await sf.save.sendEmailCode(email.trim());
      if (!result.ok) {
        setError(result.message ?? "The code could not be sent.");
        return;
      }
      setCodeSent(true);
      setCode("");
      setResendWait(60);
      setNotice(`Code sent to ${email.trim()}. Check the inbox and spam folder.`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const verifyCode = async () => {
    setError("");
    setNotice("");
    const digits = code.replace(/\D/g, "");
    if (digits.length < 6) {
      setError("Enter the code from the email.");
      return;
    }
    setBusy(true);
    try {
      const result = await sf.save.verifyEmailCode(email.trim(), digits);
      if (!result.ok) {
        setError(result.message ?? "That code was not accepted. Ask for a new one.");
        return;
      }
      await finishSignIn(result, "Signed in. Your progress saves to this account.");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const signOut = async () => {
    setBusy(true);
    setError("");
    try {
      await sf.save.signOut();
      await refresh();
      onChanged();
      setStep("intro");
      setNotice("Signed out. Your work stays on this PC.");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const deleteCloud = async () => {
    setBusy(true);
    setError("");
    try {
      const result = await sf.save.deleteCloud();
      if (!result.ok) {
        setError(result.message ?? "The cloud save could not be deleted.");
        return;
      }
      setConfirmDelete(false);
      await refresh();
      onChanged();
      setNotice("The cloud save was deleted. This PC still has your work.");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const signedIn = status?.signedIn === true;
  const readyDisabled = busy || !status || !status.secureStorage || !status.configured;

  return createPortal(
    <div className="save-backdrop" onClick={onClose}>
      <section
        className="save-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="save-title"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="save-head">
          <div className="save-identity">
            <div className="save-mark" aria-hidden="true"><Icon name="cloud" size={20} /></div>
            <div className="grow-min">
              <p className="save-eyebrow">StudioForge · Account</p>
              <h2 id="save-title">{title}</h2>
              <p className="save-sub">
                {signedIn ? `${status?.email || "Signed in"} · ${when(status?.lastSavedAt)}` : "Sign in once and keep every chat in sync."}
              </p>
            </div>
          </div>
          <button type="button" className="icon-btn save-close" onClick={onClose} aria-label="Close save dialog">×</button>
        </header>

        <div className="save-body">
          {status && !status.secureStorage && (
            <p className="save-error">
              Secure storage is unavailable on this computer, so the sign-in session cannot be remembered.
            </p>
          )}

          {step === "intro" && (
            <>
              <div className="save-benefits">
                <div className="save-benefit">
                  <span className="save-benefit-icon"><Icon name="message" size={15} /></span>
                  <span><strong>A code, not a password</strong><small>The same email works on this PC and any other.</small></span>
                </div>
                <div className="save-benefit">
                  <span className="save-benefit-icon"><Icon name="shield" size={15} /></span>
                  <span><strong>Private to your account</strong><small>Only your signed-in account can read this save.</small></span>
                </div>
                <div className="save-benefit">
                  <span className="save-benefit-icon"><Icon name="cloud" size={15} /></span>
                  <span><strong>Every chat is kept</strong><small>Compressed, incremental uploads — no 60-chat cap.</small></span>
                </div>
                <div className="save-benefit">
                  <span className="save-benefit-icon"><Icon name="lock" size={15} /></span>
                  <span><strong>Never uploaded</strong><small>API keys, models, training data or file paths.</small></span>
                </div>
              </div>

              <div className="save-actions save-intro-actions">
                <button
                  type="button"
                  className="btn primary"
                  disabled={readyDisabled}
                  onClick={() => {
                    setCode("");
                    setCodeSent(false);
                    setResendWait(0);
                    setStep("code");
                    setError("");
                    setNotice("");
                  }}
                >
                  <Icon name="message" size={15} />Email me a sign-in code
                </button>
                <button
                  type="button"
                  className="btn ghost"
                  disabled={readyDisabled}
                  onClick={() => { setMode("create"); setStep("email"); setError(""); }}
                >
                  <Icon name="key" size={15} />Use a password
                </button>
              </div>
              <p className="save-trust">
                <Icon name="shield" size={13} />
                {!status?.configured
                  ? "Saving is not configured in this build."
                  : "Private per-account storage · no separate save password."}
              </p>
            </>
          )}

          {step === "email" && (
            <>
              <div className="save-account-tabs" role="tablist" aria-label="Email account action">
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === "create"}
                  className={`save-account-tab ${mode === "create" ? "active" : ""}`}
                  onClick={() => { setMode("create"); setError(""); }}
                >
                  Create account
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === "signin"}
                  className={`save-account-tab ${mode === "signin" ? "active" : ""}`}
                  onClick={() => { setMode("signin"); setError(""); }}
                >
                  Sign in
                </button>
              </div>

              <p className="save-copy">
                {mode === "create"
                  ? "Choose an email and a password you will remember. That password signs you in on this PC and any other — no separate save code."
                  : "Enter the email and the password you made when you created the account."}
              </p>

              <label className="save-field">
                <span>Email</span>
                <input
                  className="input"
                  type="email"
                  value={email}
                  autoFocus
                  spellCheck={false}
                  autoComplete="email"
                  placeholder="you@example.com"
                  onChange={(event) => setEmail(event.target.value)}
                />
              </label>
              <label className="save-field">
                <span>Password</span>
                <input
                  className="input"
                  type="password"
                  value={password}
                  spellCheck={false}
                  autoComplete={mode === "create" ? "new-password" : "current-password"}
                  placeholder={mode === "create" ? "Make a password (at least 8 characters)" : "The password you made"}
                  onChange={(event) => setPassword(event.target.value)}
                  onKeyDown={(event) => { if (event.key === "Enter" && mode === "signin") void submitEmail(); }}
                />
              </label>
              {mode === "create" && (
                <label className="save-field">
                  <span>Confirm password</span>
                  <input
                    className="input"
                    type="password"
                    value={confirm}
                    spellCheck={false}
                    autoComplete="new-password"
                    placeholder="Type it again"
                    onChange={(event) => setConfirm(event.target.value)}
                    onKeyDown={(event) => { if (event.key === "Enter") void submitEmail(); }}
                  />
                </label>
              )}
              {mode === "create" && confirm.length > 0 && confirm !== password && (
                <p className="save-note">The two passwords do not match yet.</p>
              )}

              <div className="save-actions">
                <button
                  type="button"
                  className="btn primary"
                  disabled={busy || !email.trim() || !password || (mode === "create" && (!confirm || confirm !== password))}
                  onClick={() => void submitEmail()}
                >
                  <Icon name={busy ? "loader" : "check"} size={14} />
                  {busy ? "Working…" : mode === "create" ? "Create account" : "Sign in"}
                </button>
                <button type="button" className="btn ghost" onClick={() => { setStep("intro"); setError(""); }}>
                  Back
                </button>
              </div>
              <p className="save-note">
                {mode === "create"
                  ? "The account service handles the password; StudioForge never stores it. You can also sign in with an emailed code instead."
                  : "Use the same email and password you chose when you signed up."}
              </p>
            </>
          )}

          {step === "code" && (
            <>
              <p className="save-copy">
                Enter your email and we will send a short sign-in code. The same email works on this PC
                and any other — there is no password to remember.
              </p>

              <label className="save-field">
                <span>Email</span>
                <input
                  className="input"
                  type="email"
                  value={email}
                  autoFocus={!codeSent}
                  spellCheck={false}
                  autoComplete="email"
                  placeholder="you@example.com"
                  readOnly={codeSent}
                  onChange={(event) => { setEmail(event.target.value); setCodeSent(false); setCode(""); }}
                />
              </label>

              {!codeSent ? (
                <div className="save-actions">
                  <button
                    type="button"
                    className="btn primary"
                    disabled={busy || !email.trim()}
                    onClick={() => void sendCode()}
                  >
                    <Icon name={busy ? "loader" : "message"} size={14} />{busy ? "Sending…" : "Send code"}
                  </button>
                  <button type="button" className="btn ghost" onClick={() => { setStep("intro"); setError(""); setNotice(""); }}>
                    Back
                  </button>
                </div>
              ) : (
                <>
                  <label className="save-field">
                    <span>Code from the email</span>
                    <input
                      className="input"
                      type="text"
                      value={code}
                      autoFocus
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      spellCheck={false}
                      maxLength={10}
                      placeholder="The code from the email"
                      onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 10))}
                      onKeyDown={(event) => { if (event.key === "Enter") void verifyCode(); }}
                    />
                  </label>
                  <div className="save-actions">
                    <button
                      type="button"
                      className="btn primary"
                      disabled={busy || code.length < 6}
                      onClick={() => void verifyCode()}
                    >
                      <Icon name={busy ? "loader" : "check"} size={14} />{busy ? "Checking…" : "Sign in"}
                    </button>
                    <button
                      type="button"
                      className="btn ghost"
                      disabled={busy || resendWait > 0}
                      onClick={() => void sendCode()}
                    >
                      {resendWait > 0 ? `New code in ${resendWait}s` : "Send a new code"}
                    </button>
                  </div>
                  <div className="save-manage">
                    <button
                      type="button"
                      className="save-link"
                      onClick={() => { setCodeSent(false); setCode(""); setError(""); setNotice(""); }}
                    >
                      Use a different email
                    </button>
                  </div>
                </>
              )}

              <p className="save-note">
                Codes expire after about an hour. If nothing arrives, check the spam folder.
              </p>
            </>
          )}

          {step === "ready" && (
            <>
              <div className="save-status-row">
                <div className="save-status-copy">
                  <strong>{status?.lastSavedAt ? "Your progress is saved to your account." : "Ready for your first save."}</strong>
                  <span>{when(status?.lastSavedAt)}</span>
                </div>
                <span className={`chip ${signedIn ? "free" : ""}`}>{signedIn ? "On" : "Off"}</span>
              </div>

              <div className="save-actions">
                <button type="button" className="btn primary" disabled={busy} onClick={() => { setBusy(true); setNotice("Saving…"); requestSave(); }}>
                  <Icon name="cloud" size={14} />Save now
                </button>
                <button type="button" className="btn ghost" onClick={() => void sf.save.exportSave()}>
                  <Icon name="download" size={14} />Export a copy
                </button>
              </div>

              <label className="ai-tool-toggle">
                <input
                  type="checkbox"
                  checked={autoSave}
                  onChange={(event) => {
                    const next = event.target.checked;
                    setAutoSave(next);
                    void sf.save.setAutoSave(next);
                  }}
                />
                <span className="ai-tool-switch" aria-hidden="true" />
                <span className="ai-tool-toggle-copy">
                  <strong>{autoSave ? "Saving automatically" : "Manual saves only"}</strong>
                  <small>{autoSave ? "Chats, skills and preferences save a few seconds after they change." : "Use Save now when you want an upload."}</small>
                </span>
              </label>

              <div className="save-manage">
                <button
                  type="button"
                  className="save-link"
                  onClick={async () => {
                    setBusy(true);
                    setError("");
                    try {
                      const result = await sf.save.restoreSettings();
                      setNotice(result.message ?? (result.ok ? "Settings restored." : "Settings were not restored."));
                      if (!result.ok && result.message) setError(result.message);
                      onChanged();
                    } catch (err) {
                      setError(errorText(err));
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  Restore preferences and skills from this save
                </button>
              </div>

              <div className="save-danger">
                {confirmDelete ? (
                  <div className="save-confirm">
                    <p>Delete the cloud save? This PC keeps its chats, but the backup is gone.</p>
                    <div className="save-actions">
                      <button type="button" className="btn danger" disabled={busy} onClick={() => void deleteCloud()}>
                        <Icon name="trash" size={14} />Delete cloud save
                      </button>
                      <button type="button" className="btn ghost" onClick={() => setConfirmDelete(false)}>Keep it</button>
                    </div>
                  </div>
                ) : (
                  <div className="save-actions">
                    <button type="button" className="btn ghost" disabled={busy} onClick={() => setConfirmDelete(true)}>
                      <Icon name="trash" size={14} />Delete cloud save
                    </button>
                    <button type="button" className="btn ghost" disabled={busy} onClick={() => void signOut()}>
                      Sign out
                    </button>
                  </div>
                )}
              </div>
            </>
          )}

          {notice && <p className="save-ok" role="status">{notice}</p>}
          {error && <p className="save-error" role="alert">{error}</p>}
        </div>
      </section>
    </div>,
    document.body,
  );
}
