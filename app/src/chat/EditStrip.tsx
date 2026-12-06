import { Icon } from "../icons";

/** Explains exactly what sending an edited prompt replaces before the user commits. */
export function EditStrip({
  replaceCount,
  imageMissing,
  hasLaterTools,
  acknowledged,
  onAcknowledge,
  onCancel,
}: {
  replaceCount: number;
  imageMissing: boolean;
  hasLaterTools: boolean;
  acknowledged: boolean;
  onAcknowledge: (checked: boolean) => void;
  onCancel: () => void;
}) {
  return (
    <div className="edit-strip" role="group" aria-label="Editing message">
      <span className="edit-strip-icon" aria-hidden="true"><Icon name="pencil" size={12} /></span>
      <span className="edit-strip-copy">
        <strong>Editing your message</strong>
        <span>
          {replaceCount > 0
            ? `Sending replaces everything after this prompt (${replaceCount} message${replaceCount === 1 ? "" : "s"}).`
            : "Sending replaces this prompt and starts a new reply."}
          {imageMissing ? " The original image cannot be recovered; add it again if needed." : ""}
        </span>
        {hasLaterTools && (
          <label className="edit-strip-confirm">
            <input type="checkbox" checked={acknowledged} onChange={(event) => onAcknowledge(event.target.checked)} />
            <span>Studio changes from the replaced reply stay in place.</span>
          </label>
        )}
      </span>
      <button type="button" className="btn ghost edit-strip-cancel" onClick={onCancel} aria-label="Cancel editing" title="Cancel editing (Esc)">
        <Icon name="x" size={12} />Cancel
      </button>
    </div>
  );
}
