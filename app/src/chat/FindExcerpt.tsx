import type { MessageMatch } from "./chatTranscript";

/** Renders text with every query term marked, without changing the underlying transcript text. */
export function MarkedText({ text, terms }: { text: string; terms: string[] }) {
  const usable = terms.filter(Boolean);
  if (usable.length === 0) return <>{text}</>;
  const escaped = usable
    .slice()
    .sort((a, b) => b.length - a.length)
    .map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const pattern = new RegExp(`(${escaped.join("|")})`, "gi");
  return (
    <>
      {text.split(pattern).map((part, index) =>
        usable.some((term) => term.toLowerCase() === part.toLowerCase())
          ? <mark className="find-mark" key={index}>{part}</mark>
          : <span key={index}>{part}</span>,
      )}
    </>
  );
}

/** A compact evidence line for a hit inside collapsed work, reasoning, a tool record or an error. */
export function FindExcerpt({ match }: { match: MessageMatch }) {
  return (
    <div className="find-evidence" role="note" aria-label={match.label}>
      <span className="find-evidence-label">{match.label}</span>
      <p><MarkedText text={match.snippet} terms={match.terms} /></p>
    </div>
  );
}
