import { Icon } from "./icons";
import { SponsorCard } from "./Sponsor";
import { SponsorUnlock } from "./SponsorUnlock";
import { loadDonationHistory, monthKey, monthlyTotals } from "./donationStats";
import { loadSponsorTotal } from "./sponsorAccess";

const money = (value: number) => `$${value.toLocaleString()}`;

/**
 * The dedicated donations area: the saved total, this month's giving, the code redemption
 * ladder and a short receipt history. The quiet support card lives here instead of in Settings.
 */
export function DonationsPanel({
  onUnlocked,
  onOpenLeaderboards,
}: {
  onUnlocked: (total: number) => void;
  onOpenLeaderboards: () => void;
}) {
  const total = loadSponsorTotal();
  const history = loadDonationHistory();
  const months = monthlyTotals(history);
  const thisMonth = months[monthKey()] ?? 0;

  return (
    <section className="community-view" aria-labelledby="donations-title">
      <header className="community-head">
        <div>
          <div className="tm-eyebrow">STUDIOFORGE LABS <span> / </span> SUPPORT</div>
          <div className="tm-title-row">
            <h1 id="donations-title" className="tm-title">Donations</h1>
            {total > 0 && <span className="chip free">Supporter</span>}
          </div>
          <p className="tm-sub">
            Donations are saved on this PC. They pay for code signing, notarization and hosting,
            and unlock the Ember, Nebula and Aurum presets.
          </p>
        </div>
        <div className="tm-actions">
          <button type="button" className="btn ghost" onClick={onOpenLeaderboards}>
            <Icon name="trophy" size={14} />Leaderboards
          </button>
        </div>
      </header>

      <div className="donation-stats">
        <div className="donation-stat donation-stat-total">
          <span className="tm-stat-label">Total donated</span>
          <strong className="donation-total-value">{money(total)}</strong>
          <span className="tm-stat-note">{total > 0 ? "Saved on this PC" : "No donation redeemed yet"}</span>
        </div>
        <div className="donation-stat">
          <span className="tm-stat-label">This month</span>
          <strong className="donation-stat-value">{money(thisMonth)}</strong>
          <span className="tm-stat-note">Counts toward the monthly board</span>
        </div>
        <div className="donation-stat">
          <span className="tm-stat-label">Donations</span>
          <strong className="donation-stat-value">{history.length}</strong>
          <span className="tm-stat-note">Codes redeemed here</span>
        </div>
      </div>

      <SponsorUnlock onUnlocked={onUnlocked} />

      <div className="tm-grid">
        <SponsorCard />
        <section className="tm-card" aria-labelledby="donation-history-title">
          <div className="tm-card-head">
            <div>
              <h2 id="donation-history-title" className="tm-card-title">Donation history</h2>
              <p className="tm-card-sub">Newest first. The running total is what unlocks presets.</p>
            </div>
            <span className="tm-chip">{history.length > 0 ? `${history.length} total` : "Empty"}</span>
          </div>
          {history.length === 0 ? (
            <p className="tm-empty">
              No donations yet. Redeem a code above and the amount appears here and on the
              leaderboards.
            </p>
          ) : (
            <div className="donation-history">
              {history.slice(0, 8).map((entry) => (
                <div className="donation-history-row" key={`${entry.codeId}-${entry.at}`}>
                  <span className="donation-history-mark" aria-hidden="true">
                    <Icon name="heart" size={13} />
                  </span>
                  <span className="donation-history-copy">
                    <strong>{entry.amount > 0 ? money(entry.amount) : "Tier update"}</strong>
                    <span>
                      {new Date(entry.at).toLocaleDateString(undefined, {
                        month: "short",
                        day: "numeric",
                        year: "numeric",
                      })}
                      {" · "}running total {money(entry.total)}
                    </span>
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      <section className="cm-card cm-award-teaser" aria-labelledby="donation-award-title">
        <div className="cm-award-mark" aria-hidden="true"><Icon name="trophy" size={18} /></div>
        <div>
          <h2 id="donation-award-title" className="tm-card-title">The donor preset</h2>
          <p className="tm-card-sub">
            Top three signed-in donors on the all-time donations board when a month closes earn
            Patron, a permanent champion-green and champagne-gold preset. It is awarded
            automatically at the close, not while the month is still open.
          </p>
        </div>
        <button type="button" className="btn ghost" onClick={onOpenLeaderboards}>
          View donations board
        </button>
      </section>
    </section>
  );
}
