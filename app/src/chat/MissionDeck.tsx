import { Icon } from "../icons";
import { CHAT_MISSIONS } from "./missions";

/** The starter deck on an empty conversation. */
export function MissionDeck({ onPick }: { onPick: (prompt: string) => void }) {
  return (
    <div className="mission-grid" role="group" aria-label="Starting missions">
      {CHAT_MISSIONS.map((mission) => (
        <button
          key={mission.title}
          type="button"
          className="mission-card"
          onClick={() => onPick(mission.prompt)}
          title="Load this mission into the composer"
        >
          <span className="mission-icon" aria-hidden="true"><Icon name={mission.icon} size={17} /></span>
          <span className="mission-copy">
            <span className="mission-kicker">{mission.kicker}</span>
            <span className="mission-title">{mission.title}</span>
            <span className="mission-detail">{mission.detail}</span>
          </span>
          <span className="mission-go" aria-hidden="true"><Icon name="chevron-right" size={14} /></span>
        </button>
      ))}
    </div>
  );
}
