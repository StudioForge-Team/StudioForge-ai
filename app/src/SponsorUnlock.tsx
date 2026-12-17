import { useState } from "react";
import { Icon } from "./icons";
import { SPONSOR_URL } from "./sponsorConfig";
import { SPONSOR_UNLOCKS, loadSponsorTotal, verifySponsorCode } from "./sponsorAccess";
import { recordDonation, requestLeaderboardCheck, syncDonationStatus } from "./donationStats";
import { themeById } from "./themes";

function nextTier(total: number) {
  return SPONSOR_UNLOCKS.find((entry) => total < entry.minTotal) ?? null;
}

/**
 * Verification lives next to the themes it unlocks: one field, one button, no account and no
 * network call. The signed code proves the donation; the app only checks the signature.
 */
export function SponsorUnlock({ onUnlocked }: { onUnlocked: (total: number) => void }) {
  const [total, setTotal] = useState(() => loadSponsorTotal());
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; message: string } | null>(null);

  const upcoming = nextTier(total);
  const progress = upcoming
    ? Math.min(100, Math.round((total / upcoming.minTotal) * 100))
    : 100;
  const firstTier = SPONSOR_UNLOCKS[0];
  const secondTier = SPONSOR_UNLOCKS[1];
  const firstUnlockCopy = firstTier
    ? `${firstTier.minTotal <= 1 ? "Any donation" : `$${firstTier.minTotal}`} unlocks ${firstTier.name}.`
    : "";
  const secondUnlockCopy = secondTier ? `$${secondTier.minTotal} unlocks ${secondTier.name}.` : "";

  const submit = async () => {
    if (!code.trim() || busy) return;
    setBusy(true);
    setStatus(null);
    const previousTotal = loadSponsorTotal();
    const result = await verifySponsorCode(code);
    setBusy(false);
    if (!result.ok) {
      setStatus({ ok: false, message: result.message });
      return;
    }
    if (result.codeId) recordDonation({ codeId: result.codeId, total: result.total, previousTotal });
    void syncDonationStatus(loadSponsorTotal()).then(requestLeaderboardCheck);
    const savedTotal = loadSponsorTotal();
    const unlocked = SPONSOR_UNLOCKS.filter((entry) => savedTotal >= entry.minTotal).map((entry) => entry.name);
    setTotal(savedTotal);
    setCode("");
    setStatus({
      ok: true,
      message: unlocked.length > 0
        ? `$${savedTotal} donated. ${unlocked.join(", ")} unlocked.`
        : `$${savedTotal} donated. Thank you.`,
    });
    onUnlocked(result.total);
  };

  const paste = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text.trim()) setCode(text.trim());
      else setStatus({ ok: false, message: "The clipboard is empty." });
    } catch {
      setStatus({ ok: false, message: "Clipboard access was blocked. Paste with Ctrl+V." });
    }
  };

  return (
    <section className="sponsor-unlock" aria-labelledby="sponsor-unlock-title">
      <div className="sponsor-unlock-head">
        <div className="sponsor-unlock-mark" aria-hidden="true"><Icon name="heart" size={17} /></div>
        <div className="grow-min">
          <h4 id="sponsor-unlock-title">Donation themes</h4>
          <p>
            Donate on GitHub, then paste the code from your thank-you message.
          </p>
        </div>
        <span className={`sponsor-unlock-total ${total > 0 ? "on" : ""}`}>
          {total > 0 ? `$${total} donated` : "No donation yet"}
        </span>
      </div>

      <div className="sponsor-tier-grid">
        {SPONSOR_UNLOCKS.map((tier) => {
          const unlocked = total >= tier.minTotal;
          const preview = themeById(tier.themeId).preview.dark;
          return (
            <article key={tier.themeId} className={`sponsor-tier ${unlocked ? "on" : ""}`}>
              <div className="sponsor-tier-top">
                <span
                  className="sponsor-tier-swatch"
                  aria-hidden="true"
                  style={{ background: `linear-gradient(135deg, ${preview.accent}, ${preview.accentAlt ?? preview.accent})` }}
                />
                <span className="sponsor-tier-name">{tier.name}</span>
                <span className="sponsor-tier-price">
                  {tier.minTotal === 1 ? "Any amount" : `$${tier.minTotal}+`}
                </span>
              </div>
              <p>{tier.blurb}</p>
              <span className="sponsor-tier-state">
                {unlocked ? <><Icon name="check" size={11} />Unlocked</> : <><Icon name="lock" size={11} />Locked</>}
              </span>
            </article>
          );
        })}
      </div>

      {upcoming ? (
        <div className="sponsor-progress">
          <div className="sponsor-progress-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress}>
            <span style={{ width: `${progress}%` }} />
          </div>
          <span className="sponsor-progress-copy">
            {total === 0
              ? [firstUnlockCopy, secondUnlockCopy].filter(Boolean).join(" ")
              : `$${Math.max(0, upcoming.minTotal - total)} more unlocks ${upcoming.name}.`}
          </span>
        </div>
      ) : (
        <p className="sponsor-progress-copy done">Every donation preset is unlocked. Thank you.</p>
      )}

      <form
        className="sponsor-unlock-form"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <input
          className="input"
          type="text"
          value={code}
          onChange={(event) => setCode(event.target.value)}
          placeholder="Paste your donation code"
          spellCheck={false}
          autoComplete="off"
          aria-label="Donation code"
        />
        <button className="btn ghost" type="button" onClick={() => void paste()}>
          <Icon name="copy" size={13} />Paste
        </button>
        <button className="btn primary" type="submit" disabled={busy || !code.trim()}>
          <Icon name={busy ? "loader" : "check"} size={13} />{busy ? "Checking…" : "Verify"}
        </button>
      </form>

      {status && (
        <p className={`sponsor-unlock-status ${status.ok ? "ok" : "error"}`} role="status">
          {status.message}
        </p>
      )}

      <div className="sponsor-unlock-foot">
        <a href={SPONSOR_URL} target="_blank" rel="noreferrer">
          <Icon name="external" size={12} />Donate on GitHub
        </a>
        <span>Codes work once and stay on this PC.</span>
      </div>
    </section>
  );
}
