import type { ReactNode } from "react";
import { Avatar } from "./Avatar";
import { Icon } from "./icons";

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
 * Shared card and compact participant list for both community boards. Keeping the markup in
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
  icon = "trophy",
}: {
  id: string;
  title: string;
  subtitle: string;
  badge?: ReactNode;
  rows: LeaderboardRow[] | null;
  loadingText: string;
  emptyText: string;
  icon?: "trophy" | "heart";
}) {
  return (
    <section className="cm-board-card" aria-labelledby={id}>
      <div className="cm-board-head">
        <span className="cm-board-mark" aria-hidden="true"><Icon name={icon} size={16} /></span>
        <div className="cm-board-heading">
          <h2 id={id} className="cm-board-title">{title}</h2>
          <p className="cm-board-sub">{subtitle}</p>
        </div>
        {badge && <div className="cm-board-badge">{badge}</div>}
      </div>

      <div className="cm-board-scroll" role="region" aria-label={`${title} participants`} tabIndex={rows && rows.length > 6 ? 0 : undefined}>
        {rows === null ? (
          <div className="cm-board-empty"><p>{loadingText}</p></div>
        ) : rows.length === 0 ? (
          <div className="cm-board-empty">
            <span className="cm-board-empty-mark" aria-hidden="true"><Icon name={icon} size={16} /></span>
            <p>{emptyText}</p>
          </div>
        ) : (
          <div className="cm-board-list">
            {rows.map((row, index) => {
              const place = index + 1;
              return (
                <div
                  className={`cm-board-row ${row.me ? "is-me" : ""} ${place <= 3 ? `is-top is-top-${place}` : ""}`}
                  key={row.id}
                >
                  <span className={`cm-rank ${rankTone(place)}`}>{place}</span>
                  <Avatar src={row.avatar} name={row.name} size={30} />
                  <span className="cm-board-copy">
                    <span className="cm-board-name">
                      <span className="cm-board-name-text">{row.name}</span>
                      {row.me && <span className="cm-you">you</span>}
                    </span>
                    {row.meta && <span className="cm-board-meta">{row.meta}</span>}
                  </span>
                  <span className="cm-board-amount">
                    {row.value}
                    {row.unit && <span className="cm-board-unit">{row.unit}</span>}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
