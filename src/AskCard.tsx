import { useEffect, useRef, useState } from "react";
import { Icon } from "./icons";

export type AskQuestion = { questionId: string; question: string; options: string[] };

/** A focused question from the AI. Answering resumes the paused tool call. */
export function AskCard({
  q,
  onAnswer,
  onDismiss,
}: {
  q: AskQuestion;
  onAnswer: (answer: string) => void;
  onDismiss: () => void;
}) {
  const [text, setText] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  // The question is the next thing the user must do, so put the cursor there.
  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const submit = (value: string) => {
    const answer = value.trim();
    if (answer) onAnswer(answer);
  };

  return (
    <div className="ask-card" role="group" aria-label="Question from the AI">
      <div className="ask-head">
        <span className="ask-title">The AI needs your input</span>
        <button type="button" className="ask-x" onClick={onDismiss} aria-label="Dismiss question" title="Dismiss without answering">
          ×
        </button>
      </div>
      <div className="ask-question">{q.question}</div>
      {q.options.length > 0 && (
        <div className="ask-options">
          {q.options.map((option) => (
            <button key={option} type="button" className="suggest-chip" onClick={() => submit(option)}>
              {option}
            </button>
          ))}
        </div>
      )}
      <div className="ask-input-row">
        <input
          ref={inputRef}
          className="input"
          value={text}
          placeholder="Type your answer…"
          aria-label="Your answer"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              submit(text);
            }
          }}
        />
        <button type="button" className="btn primary" disabled={!text.trim()} onClick={() => submit(text)}>
          <Icon name="arrow-up" size={14} />Answer
        </button>
      </div>
    </div>
  );
}
