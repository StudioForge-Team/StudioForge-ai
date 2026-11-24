import { Lexer, type Token, type Tokens } from "marked";
import { useMemo, useState } from "react";
import { highlight, langLabel } from "./highlight";
import { copyText } from "./clipboard";
import { Icon } from "./icons";

/** Renders assistant Markdown as React elements: no raw HTML, no innerHTML. */
export function Markdown({ text }: { text: string }) {
  const blocks = useMemo(() => {
    // While a fenced block is still streaming, render what exists as a code block instead of
    // flashing it as prose and then snapping it into a block when the closing fence arrives.
    const fences = (text.match(/```/g) ?? []).length;
    const source = fences % 2 === 1 ? `${text}\n\`\`\`` : text;
    try {
      return Lexer.lex(source, { gfm: true, breaks: true });
    } catch {
      // A malformed message must still be readable.
      return Lexer.lex(source.replace(/[`*_[\]<>]/g, " "), { gfm: false });
    }
  }, [text]);

  return (
    <div className="md">
      {blocks.map((token, i) => (
        <Block key={i} token={token} />
      ))}
    </div>
  );
}

function Block({ token }: { token: Token }) {
  switch (token.type) {
    case "heading":
      return <Heading depth={token.depth} tokens={token.tokens} raw={token.text} />;
    case "paragraph":
      return (
        <p>
          <Inline tokens={token.tokens} fallback={token.text} />
        </p>
      );
    case "text":
      return <Inline tokens={token.tokens} fallback={token.text} />;
    case "code":
      return <CodeBlock lang={token.lang} code={token.text} />;
    case "blockquote":
      return (
        <blockquote>
          {(token.tokens ?? []).map((t, i) => (
            <Block key={i} token={t} />
          ))}
        </blockquote>
      );
    case "list":
      return <List token={token} />;
    case "hr":
      return <hr />;
    case "table":
      return <Table token={token} />;
    case "space":
      return null;
    case "html":
      // Model-produced HTML is shown as text, never injected.
      return <p className="md-raw">{token.text}</p>;
    default: {
      const raw = "raw" in token && typeof token.raw === "string" ? token.raw : "";
      return raw ? <p className="md-raw">{raw}</p> : null;
    }
  }
}

function Heading({ depth, tokens, raw }: { depth: number; tokens?: Token[]; raw?: string }) {
  const content = <Inline tokens={tokens} fallback={raw} />;
  if (depth <= 1) return <h2 className="md-h1">{content}</h2>;
  if (depth === 2) return <h3 className="md-h2">{content}</h3>;
  return <h4 className="md-h3">{content}</h4>;
}

function List({ token }: { token: Token }) {
  const list = token as Tokens.List;
  const items = list.items.map((item, i) => (
    <li key={i} className={item.task ? "md-task" : undefined}>
      {item.task && <span className={`md-check ${item.checked ? "on" : ""}`} aria-hidden="true">{item.checked ? "✓" : ""}</span>}
      {item.tokens.map((t, j) => (
        <Block key={j} token={t} />
      ))}
    </li>
  ));
  const start = typeof list.start === "number" ? list.start : undefined;
  return list.ordered ? <ol start={start}>{items}</ol> : <ul>{items}</ul>;
}

function Table({ token }: { token: Token }) {
  const table = token as Tokens.Table;
  return (
    <div className="md-table-wrap">
      <table>
        <thead>
          <tr>
            {table.header.map((cell, i) => (
              <th key={i}>
                <Inline tokens={cell.tokens} fallback={cell.text} />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row, i) => (
            <tr key={i}>
              {row.map((cell, j) => (
                <td key={j}>
                  <Inline tokens={cell.tokens} fallback={cell.text} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CodeBlock({ lang, code }: { lang?: string; code: string }) {
  const [copyState, setCopyState] = useState<"idle" | "ok" | "failed">("idle");
  const [wrap, setWrap] = useState(false);
  const clean = code.replace(/\n$/, "");
  const segments = useMemo(() => highlight(clean, lang), [clean, lang]);
  const lines = clean ? clean.split("\n").length : 0;

  const copy = async () => {
    const ok = await copyText(clean);
    setCopyState(ok ? "ok" : "failed");
    window.setTimeout(() => setCopyState("idle"), 1600);
  };

  return (
    <div className="code-block">
      <div className="code-head">
        <span className="code-lang">{langLabel(lang)}</span>
        <span className="code-lines">
          {lines} line{lines === 1 ? "" : "s"}
        </span>
        <span className="grow" />
        <button type="button" className="code-btn" onClick={() => setWrap((v) => !v)} aria-pressed={wrap}>
          <Icon name="file" size={12} />{wrap ? "No wrap" : "Wrap"}
        </button>
        <button type="button" className="code-btn" onClick={() => void copy()}>
          <Icon name={copyState === "ok" ? "check" : "copy"} size={12} />{copyState === "ok" ? "Copied" : copyState === "failed" ? "Copy failed" : "Copy"}
        </button>
      </div>
      <pre className={wrap ? "wrap" : undefined}>
        <code>
          {segments.map((s, i) =>
            s.kind ? (
              <span key={i} className={`tok ${s.kind}`}>
                {s.text}
              </span>
            ) : (
              s.text
            ),
          )}
        </code>
      </pre>
    </div>
  );
}

/** Only web links are clickable; everything else is shown as plain text. */
function safeHref(href?: string): string | null {
  if (!href) return null;
  try {
    const url = new URL(href);
    if (url.protocol === "http:" || url.protocol === "https:" || url.protocol === "mailto:") return url.href;
  } catch {
    // Relative paths are not web URLs, so they stay text.
  }
  return null;
}

type InlineToken = Token & { tokens?: Token[]; text?: string; href?: string; title?: string | null; depth?: number };

function Inline({ tokens, fallback }: { tokens?: Token[]; fallback?: string }) {
  if (!tokens || tokens.length === 0) return <>{fallback ?? ""}</>;
  return (
    <>
      {tokens.map((t, i) => (
        <InlineTokenView key={i} token={t as InlineToken} />
      ))}
    </>
  );
}

function InlineTokenView({ token }: { token: InlineToken }) {
  switch (token.type) {
    case "text":
      return token.tokens ? <Inline tokens={token.tokens} /> : <>{token.text ?? ""}</>;
    case "escape":
      return <>{token.text ?? ""}</>;
    case "strong":
      return (
        <strong>
          <Inline tokens={token.tokens} fallback={token.text} />
        </strong>
      );
    case "em":
      return (
        <em>
          <Inline tokens={token.tokens} fallback={token.text} />
        </em>
      );
    case "del":
      return (
        <del>
          <Inline tokens={token.tokens} fallback={token.text} />
        </del>
      );
    case "codespan":
      return <code className="inline-code">{token.text}</code>;
    case "br":
      return <br />;
    case "link": {
      const href = safeHref(token.href);
      const label = <Inline tokens={token.tokens} fallback={token.text} />;
      if (!href) return <span className="md-link-plain">{label}</span>;
      return (
        <a
          href={href}
          title={token.title ?? undefined}
          onClick={(e) => {
            e.preventDefault();
            window.open(href, "_blank", "noopener,noreferrer");
          }}
        >
          {label}
        </a>
      );
    }
    case "image": {
      const src = token.href ?? "";
      // Remote images are intentionally not rendered: loading one would reveal that the user
      // opened the message. Keep the strict img-src CSP and show the alt text or URL instead.
      if (!src.startsWith("data:image/")) return <span>{token.text || src}</span>;
      return <img className="md-img" src={src} alt={token.text ?? ""} loading="lazy" />;
    }
    case "html":
      return <>{token.text ?? ""}</>;
    default:
      return <>{token.text ?? ("raw" in token ? String(token.raw ?? "") : "")}</>;
  }
}
