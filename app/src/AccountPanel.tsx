import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { Avatar } from "./Avatar";
import { Icon } from "./icons";
import { SaveProgressDialog } from "./SaveProgressDialog";
import { loadSponsorTotal } from "./sponsorAccess";
import { requestLeaderboardCheck, syncDonationStatus } from "./donationStats";
import { onSaveStatus, requestSave } from "./saveEvents";
import type { ThemeId } from "./themes";

const sf = window.sf;
type SaveStatus = Awaited<ReturnType<typeof sf.save.status>>;
type ProfileResult = Awaited<ReturnType<typeof sf.account.profile>>;

function when(value: number | null | undefined): string {
  if (!value) return "Nothing uploaded yet";
  const minutes = Math.max(0, Math.round((Date.now() - value) / 60_000));
  if (minutes < 1) return "Saved just now";
  if (minutes < 60) return `Saved ${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `Saved ${hours}h ago`;
  return `Saved ${new Date(value).toLocaleDateString()}`;
}

function readImage(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(new Error("That image could not be read."));
    reader.readAsDataURL(file);
  });
}

/** Crop to a square and shrink so the profile photo travels with the leaderboard status file. */
function squareAvatar(dataUrl: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => {
      const size = 96;
      const canvas = document.createElement("canvas");
      canvas.width = size;
      canvas.height = size;
      const context = canvas.getContext("2d");
      if (!context) {
        reject(new Error("This PC could not prepare the photo."));
        return;
      }
      const scale = Math.max(size / image.width, size / image.height);
      const width = image.width * scale;
      const height = image.height * scale;
      context.drawImage(image, (size - width) / 2, (size - height) / 2, width, height);
      resolve(canvas.toDataURL("image/jpeg", 0.86));
    };
    image.onerror = () => reject(new Error("That file is not an image this PC can read."));
    image.src = dataUrl;
  });
}

/**
 * Account replaces the old leaderboard-name card and the sign-in card that used to live in
 * Settings. It is both the community identity and the existing account-backed progress save.
 */
export function AccountPanel({
  ownedThemes,
  signInSignal = 0,
  onSignInOpened,
  onChanged,
  onOpenLeaderboards,
  onOpenDonations,
}: {
  ownedThemes: readonly ThemeId[];
  signInSignal?: number;
  onSignInOpened?: () => void;
  onChanged: () => void;
  onOpenLeaderboards: () => void;
  onOpenDonations: () => void;
}) {
  const [status, setStatus] = useState<SaveStatus | null>(null);
  const [profile, setProfile] = useState<ProfileResult | null>(null);
  const [name, setName] = useState("");
  const [avatar, setAvatar] = useState("");
  const [saved, setSaved] = useState({ name: "", avatar: "" });
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [open, setOpen] = useState(false);
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const signedIn = status?.signedIn === true;
  const owner = status?.owner === true;
  const total = loadSponsorTotal();
  const displayName = name.trim() || profile?.name || "";
  const dirty = name.trim() !== saved.name || avatar !== saved.avatar;

  const refresh = async () => {
    const next = await sf.save.status();
    setStatus(next);
    if (!next.signedIn) {
      setProfile(null);
      setName("");
      setAvatar("");
      setSaved({ name: "", avatar: "" });
      return;
    }
    const nextProfile = await sf.account.profile();
    setProfile(nextProfile);
    setName(nextProfile.name);
    setAvatar(nextProfile.avatar);
    setSaved({ name: nextProfile.name, avatar: nextProfile.avatar });
  };

  useEffect(() => {
    void refresh().catch((error) => {
      setNotice({ ok: false, text: error instanceof Error ? error.message : String(error) });
    });
  }, []);

  useEffect(() => {
    if (signInSignal <= 0) return;
    setOpen(true);
    // Clear the request so returning to Account later does not reopen the dialog by itself.
    onSignInOpened?.();
  }, [signInSignal, onSignInOpened]);

  // A save from the dialog or the Save now button updates the timestamp on this page.
  useEffect(() => onSaveStatus((report) => {
    if (report.ok) {
      setNotice({ ok: true, text: report.merged ? "Saved and merged with your other PC." : "Saved to your account." });
      void refresh().catch(() => undefined);
    } else if (report.message) {
      setNotice({ ok: false, text: report.message });
    }
  }), []);

  const changeAvatar = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (!owner) {
      setNotice({ ok: false, text: "Profile photos are limited to the StudioForge owner account." });
      return;
    }
    if (!/^image\/(?:png|jpe?g|webp)$/i.test(file.type)) {
      setNotice({ ok: false, text: "Choose a PNG, JPEG or WebP image." });
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      setNotice({ ok: false, text: "That image is larger than 8 MB. Choose a smaller one." });
      return;
    }
    setUploading(true);
    setNotice(null);
    try {
      const raw = await readImage(file);
      const square = await squareAvatar(raw);
      if (square.length > 160_000) throw new Error("That photo is still too large after resizing.");
      setAvatar(square);
    } catch (error) {
      setNotice({ ok: false, text: error instanceof Error ? error.message : String(error) });
    } finally {
      setUploading(false);
    }
  };

  const saveProfile = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const result = await sf.account.saveProfile({ name: name.trim(), avatar });
      if (!result.ok) {
        setNotice({ ok: false, text: result.message ?? "The profile could not be saved." });
        return;
      }
      setName(result.name);
      setAvatar(result.avatar);
      setSaved({ name: result.name, avatar: result.avatar });
      setProfile((current) => current ? { ...current, name: result.name, avatar: result.avatar } : result);
      void syncDonationStatus(loadSponsorTotal()).then(requestLeaderboardCheck);
      setNotice({ ok: true, text: result.name ? `Saved. You appear as ${result.name}.` : "Saved. You appear as Anonymous." });
      onChanged();
    } catch (error) {
      setNotice({ ok: false, text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(false);
    }
  };

  const signOut = async () => {
    setBusy(true);
    setNotice(null);
    try {
      await sf.save.signOut();
      setConfirmSignOut(false);
      await refresh();
      setNotice({ ok: true, text: "Signed out. Your work stays on this PC and your profile is kept for next time." });
      onChanged();
    } catch (error) {
      setNotice({ ok: false, text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="community-view account-view" aria-labelledby="account-title">
      <header className="community-head">
        <div>
          <div className="tm-eyebrow">STUDIOFORGE LABS <span> / </span> ACCOUNT</div>
          <div className="tm-title-row">
            <h1 id="account-title" className="tm-title">Account</h1>
            <span className={`tm-chip ${signedIn ? "on" : ""}`}>{signedIn ? "Signed in" : "Signed out"}</span>
          </div>
          <p className="tm-sub">
            Your name and photo are your community identity on the leaderboards. The same account
            keeps your chats and preferences in sync.
          </p>
        </div>
        <div className="tm-actions">
          <button type="button" className="btn ghost" onClick={onOpenLeaderboards}>
            <Icon name="trophy" size={14} />Leaderboards
          </button>
          <button type="button" className="btn ghost" onClick={onOpenDonations}>
            <Icon name="heart" size={14} />Donations
          </button>
        </div>
      </header>

      {!status && (
        <div className="turn-skeleton" aria-label="Reading account" role="status">
          <span /><span /><span />
        </div>
      )}

      {notice && <p className={notice.ok ? "ok-text small" : "error-text small"} role="status">{notice.text}</p>}

      {status && !signedIn && (
        <>
          <section className="account-hero account-hero-out" aria-labelledby="account-join-title">
            <div className="account-hero-mark" aria-hidden="true"><Icon name="user" size={30} /></div>
            <div className="grow-min">
              <span className="account-kicker">COMMUNITY IDENTITY</span>
              <h2 id="account-join-title">Sign in to join the boards</h2>
              <p>
                Sign in with the StudioForge account that saves your progress. Only signed-in
                accounts appear on the contribution and donations leaderboards, with the name and
                photo you choose here.
              </p>
              <div className="account-actions">
                <button type="button" className="btn primary" onClick={() => setOpen(true)}>
                  <Icon name="user" size={14} />Sign in or create account
                </button>
                <button type="button" className="btn ghost" onClick={onOpenLeaderboards}>
                  <Icon name="trophy" size={14} />See leaderboards
                </button>
              </div>
              <p className="account-note">
                <Icon name="shield" size={12} />Email code or password · no card · also saves chats and preferences.
              </p>
            </div>
          </section>

          <div className="account-benefits">
            <div className="account-benefit">
              <span className="account-benefit-icon"><Icon name="user" size={17} /></span>
              <strong>One identity</strong>
              <p>Your name and photo follow the account on this PC and appear on both boards.</p>
            </div>
            <div className="account-benefit">
              <span className="account-benefit-icon"><Icon name="trophy" size={17} /></span>
              <strong>Category presets</strong>
              <p>Finish a month in the top three on donations or training to earn that board's preset.</p>
            </div>
            <div className="account-benefit">
              <span className="account-benefit-icon"><Icon name="cloud" size={17} /></span>
              <strong>Progress save</strong>
              <p>The same sign-in keeps chats, skills and preferences in sync across PCs.</p>
            </div>
          </div>

          <section className="cm-card cm-award-teaser">
            <div className="cm-award-mark" aria-hidden="true"><Icon name="trophy" size={18} /></div>
            <div className="grow-min">
              <h2 className="tm-card-title">How leaderboard presets work</h2>
              <p className="tm-card-sub">
                The top three on the donations board when a month closes earn Patron, and the top
                three on the training board earn Artisan the same way. Both are awarded
                automatically at the close — no code or claim step — and stay owned.
              </p>
            </div>
            <button type="button" className="btn ghost" onClick={onOpenLeaderboards}>View board</button>
          </section>
        </>
      )}

      {status && signedIn && (
        <>
          <section className="account-hero" aria-labelledby="account-identity-title">
            <Avatar src={avatar} name={displayName || status.email} size={72} className="account-hero-avatar" />
            <div className="grow-min">
              <span className="account-kicker">COMMUNITY IDENTITY</span>
              <h2 id="account-identity-title">{displayName || status.email.split("@")[0] || "StudioForge account"}</h2>
              <p>{status.email}</p>
              <div className="account-chips">
                <span className="chip free">Signed in</span>
                <span className="chip">{total > 0 ? `$${total.toLocaleString()} donated` : "No donations yet"}</span>
                <span className="chip">{ownedThemes.length} presets owned</span>
              </div>
            </div>
            <button type="button" className="btn primary" onClick={() => setOpen(true)}>
              <Icon name="shield" size={14} />Manage account
            </button>
          </section>

          <div className="account-columns">
            <section className="localai-card account-profile-card" aria-labelledby="account-profile-title">
              <div className="localai-head">
                <div className="localai-mark" aria-hidden="true"><Icon name="user" size={18} /></div>
                <div className="grow-min">
                  <div className="localai-title-row">
                    <h3 id="account-profile-title" className="localai-title">Leaderboard profile</h3>
                    <span className={`chip ${dirty ? "" : "free"}`}>{dirty ? "Unsaved" : "Saved"}</span>
                  </div>
                  <p className="localai-sub">
                    {owner
                      ? "This is the name and photo other players see on your rows."
                      : "This is the name other players see on your rows. Profile photos are owner-only."}
                  </p>
                </div>
              </div>

              <div className="account-profile-grid">
                <div className="account-avatar-editor">
                  <Avatar src={avatar} name={name} size={88} />
                  {owner && (
                    <>
                      <div className="account-avatar-actions">
                        <button type="button" className="btn small-btn" disabled={uploading} onClick={() => fileInput.current?.click()}>
                          <Icon name={uploading ? "loader" : "upload"} size={13} />{uploading ? "Preparing…" : "Upload"}
                        </button>
                        {avatar && (
                          <button type="button" className="btn ghost small-btn" disabled={uploading} onClick={() => setAvatar("")}>
                            <Icon name="x" size={13} />Remove
                          </button>
                        )}
                      </div>
                      <input
                        ref={fileInput}
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        hidden
                        onChange={(event) => void changeAvatar(event)}
                      />
                      <span className="account-avatar-note">Square crop · safety-checked on save</span>
                    </>
                  )}
                  {!owner && (
                    <span className="account-avatar-note">Profile photos are limited to the StudioForge owner account.</span>
                  )}
                </div>

                <div className="account-name-editor">
                  <label className="account-field">
                    <span>Display name</span>
                    <input
                      className="input"
                      value={name}
                      maxLength={32}
                      placeholder="Anonymous"
                      aria-label="Leaderboard display name"
                      onChange={(event) => setName(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" && dirty && !busy) void saveProfile();
                      }}
                    />
                  </label>
                  <div className="account-preview">
                    <Avatar src={avatar} name={name} size={30} />
                    <div>
                      <strong>{name.trim() || "Anonymous"}</strong>
                      <span>Leaderboard preview</span>
                    </div>
                    <span className="chip">you</span>
                  </div>
                  <div className="account-actions">
                    <button type="button" className="btn primary" disabled={busy || uploading || !dirty} onClick={() => void saveProfile()}>
                      <Icon name={busy ? "loader" : "check"} size={14} />{busy ? "Saving…" : "Save profile"}
                    </button>
                    {dirty && (
                      <button
                        type="button"
                        className="btn ghost"
                        disabled={busy}
                        onClick={() => { setName(saved.name); setAvatar(saved.avatar); setNotice(null); }}
                      >
                        Reset
                      </button>
                    )}
                  </div>
                  <p className="account-note">
                    <Icon name="trophy" size={12} />Without a name you appear as Anonymous, but still count toward the donation board.
                  </p>
                </div>
              </div>
            </section>

            <div className="account-side">
              <section className="localai-card" aria-labelledby="account-save-title">
                <div className="localai-head">
                  <div className="localai-mark" aria-hidden="true"><Icon name="cloud" size={18} /></div>
                  <div className="grow-min">
                    <div className="localai-title-row">
                      <h3 id="account-save-title" className="localai-title">Progress save</h3>
                      <span className={`chip ${status.lastSavedAt ? "free" : ""}`}>{status.lastSavedAt ? "On" : "Ready"}</span>
                    </div>
                    <p className="localai-sub">{when(status.lastSavedAt)}</p>
                  </div>
                </div>
                <div className="account-actions">
                  <button type="button" className="btn primary" disabled={busy} onClick={() => { setNotice({ ok: true, text: "Saving…" }); requestSave(); }}>
                    <Icon name="cloud" size={14} />Save now
                  </button>
                  <button type="button" className="btn ghost" onClick={() => setOpen(true)}>
                    <Icon name="settings" size={14} />Save settings
                  </button>
                </div>
                <p className="account-note">
                  <Icon name="lock" size={12} />API keys, attachments, models and training data are never uploaded.
                </p>
              </section>

              <section className="localai-card" aria-labelledby="account-community-title">
                <div className="localai-head">
                  <div className="localai-mark" aria-hidden="true"><Icon name="trophy" size={18} /></div>
                  <div className="grow-min">
                    <div className="localai-title-row">
                      <h3 id="account-community-title" className="localai-title">Community</h3>
                    </div>
                    <p className="localai-sub">Your signed-in account is your entry on every board.</p>
                  </div>
                </div>
                <div className="account-stat-grid">
                  <div className="account-stat">
                    <span>Donated</span>
                    <strong>${total.toLocaleString()}</strong>
                  </div>
                  <div className="account-stat">
                    <span>Presets</span>
                    <strong>{ownedThemes.length}</strong>
                  </div>
                </div>
                <div className="account-actions">
                  <button type="button" className="btn ghost" onClick={onOpenLeaderboards}>Leaderboards</button>
                  <button type="button" className="btn ghost" onClick={onOpenDonations}>Donations</button>
                </div>
              </section>

              <section className="account-danger">
                {confirmSignOut ? (
                  <div className="account-confirm">
                    <p>Sign out? You will disappear from the boards on this PC. Your work and profile stay here.</p>
                    <div className="account-actions">
                      <button type="button" className="btn danger" disabled={busy} onClick={() => void signOut()}>
                        <Icon name={busy ? "loader" : "user"} size={14} />{busy ? "Signing out…" : "Sign out"}
                      </button>
                      <button type="button" className="btn ghost" disabled={busy} onClick={() => setConfirmSignOut(false)}>Stay signed in</button>
                    </div>
                  </div>
                ) : (
                  <button type="button" className="btn ghost" disabled={busy} onClick={() => setConfirmSignOut(true)}>
                    <Icon name="user" size={14} />Sign out
                  </button>
                )}
              </section>
            </div>
          </div>
        </>
      )}

      <SaveProgressDialog
        open={open}
        title="Your account"
        onClose={() => { setOpen(false); void refresh().catch(() => undefined); onChanged(); }}
        onChanged={() => { void refresh().catch(() => undefined); onChanged(); }}
      />
    </section>
  );
}
