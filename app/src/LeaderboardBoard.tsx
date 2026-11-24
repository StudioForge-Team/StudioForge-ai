import type { ReactNode } from "react";
import { Avatar } from "./Avatar";

export type LeaderboardRow = {
  id: string;
  name: string;
  avatar: string;
  meta: string;
  value: string;
  unit?: string;
  me?: boolean;
};

function rankTone(place: number): string {
  return place === 1 ? "cm-rank-gold" : place === 2 ? "cm-rank-silver" : place === 3 ? "cm-rank-bronze" : "";
}

/**
 * Shared card and scrollable participant list for both community boards. Keeping the markup in
 * one place is what makes donations and training line up row for row.
 */
export function LeaderboardBoard({
  id,
  title,
  subtitle,
  badge,
  rows,
  loadingText,
  emptyText,
  note,
}: {
  id: string;
  title: string;
  subtitle: string;
  badge: ReactNode;
  rows: LeaderboardRow[] | null;
  loadingText: string;
  emptyText: string;
  note: ReactNode;
}) {
  return (
    <section className="tm-card cm-leaderboard-card" aria-labelledby={id}>
      <div className="tm-card-head">
        <div>
          <h2 id={id} className="tm-card-title">{title}</h2>
          <p className="tm-card-sub">{subtitle}</p>
        </div>
        {badge}
      </div>

      <div className="cm-board-scroll" role="region" aria-label={`${title} participants`} tabIndex={0}>
        {rows === null ? (
          <p className="tm-empty">{loadingText}</p>
        ) : rows.length === 0 ? (
          <p className="tm-empty">{emptyText}</p>
        ) : (
          <div className="cm-board">
            {rows.map((row, index) => (
              <div className={`cm-board-row ${row.me ? "me" : ""}`} key={row.id}>
                <span className={`cm-rank ${rankTone(index + 1)}`}>{index + 1}</span>
                <Avatar src={row.avatar} name={row.name} size={25} />
                <span className="cm-board-copy">
                  <span className="cm-board-name">
                    {row.name}
                    {row.me && <span className="chip">you</span>}
                  </span>
                  {row.meta && <span className="cm-board-meta">{row.meta}</span>}
                </span>
                <span className="cm-board-amount">
                  {row.value}
                  {row.unit && <span className="cm-board-unit">{row.unit}</span>}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      <p className="cm-board-note">{note}</p>
    </section>
  );
}
