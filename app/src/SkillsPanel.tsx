import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { copyText } from "./clipboard";
import { Icon } from "./icons";
import { shortcutText } from "./shortcutText";

type Studio = { name: string; summary: string; short: string };
type Training = { name: string; summary: string; short: string; enabled: boolean; chars: number };
type Custom = { id: string; name: string; description: string; body: string; enabled: boolean };
type Draft = { id?: string; name: string; description: string; body: string; enabled: boolean };
type Limits = { bodyMax: number; descriptionMax: number };

const sf = window.sf;
const EMPTY: Draft = { name: "", description: "", body: "", enabled: true };
const NAME_RULE = /^[a-z][a-z0-9-]{1,39}$/;

const TEMPLATE = `## Conventions
- Follow the project's existing naming and folder layout.

## Steps
1. Read the relevant scripts before editing.
2. Make the smallest change that solves the problem.

## Checks
- [ ] Client and server boundaries respected
- [ ] No unrelated code changed
`;

export function SkillsPanel({ onClose }: { onClose: () => void }) {
  const [studio, setStudio] = useState<Studio[]>([]);
  const [training, setTraining] = useState<Training[]>([]);
  const [custom, setCustom] = useState<Custom[]>([]);
  const [limits, setLimits] = useState<Limits>({ bodyMax: 20000, descriptionMax: 160 });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [query, setQuery] = useState("");
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [tab, setTab] = useState<"edit" | "preview">("edit");
  const [busy, setBusy] = useState(false);
  // Built-in skills live in Roblox Studio; their text is fetched on demand and never edited here.
  const [builtin, setBuiltin] = useState<Studio | null>(null);
  const [builtinText, setBuiltinText] = useState<string | null>(null);
  const [builtinError, setBuiltinError] = useState<string | null>(null);
  const [builtinBusy, setBuiltinBusy] = useState(false);
  // Training packs are bundled with the app: they read instantly and work without Studio.
  const [pack, setPack] = useState<Training | null>(null);
  const [packText, setPackText] = useState<string | null>(null);
  const [packError, setPackError] = useState<string | null>(null);
  const [packBusy, setPackBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [studioOk, setStudioOk] = useState(false);

  const refresh = () =>
    void sf.skills.list().then((r) => {
      setStudio(r.studio);
      setTraining(r.training);
      setCustom(r.custom);
      if (r.limits) setLimits(r.limits);
    });

  useEffect(() => {
    refresh();
  }, []);

  // Built-in skills are read from the open Studio, so say so when there is no connection.
  useEffect(() => {
    const apply = (s: unknown) => setStudioOk((s as { status?: string }).status === "connected");
    void sf.studio.state().then(apply);
    return sf.studio.onState(apply);
  }, []);

  const original = draft?.id ? custom.find((c) => c.id === draft.id) : undefined;
  const dirty = !!draft && JSON.stringify(draft) !== JSON.stringify(original ?? EMPTY);
  // A fresh form is not "wrong" yet: show validation only after the reader starts filling it in.
  const drafted = !!draft && Boolean(draft.name || draft.description || draft.body);

  const closeEditor = () => {
    if (pack) {
      setPack(null);
      setPackText(null);
      setPackError(null);
      return;
    }
    if (builtin) {
      setBuiltin(null);
      setBuiltinText(null);
      setBuiltinError(null);
      return;
    }
    if (!draft) return onClose();
    if (dirty) return setConfirmDiscard(true);
    setDraft(null);
    setConfirmDiscard(false);
    setMsg(null);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      if (confirmDiscard) setConfirmDiscard(false);
      else if (draft || builtin || pack) closeEditor();
      else onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft, dirty, confirmDiscard, onClose, builtin, pack]);

  const copyBuiltin = async () => {
    if (!builtinText) return;
    const ok = await copyText(builtinText);
    setCopied(ok);
    window.setTimeout(() => setCopied(false), 1600);
  };

  const openPack = async (t: Training) => {
    setPack(t);
    setPackText(null);
    setPackError(null);
    setPackBusy(true);
    try {
      const r = await sf.skills.readTraining(t.name);
      if (r.ok && r.text) setPackText(r.text);
      else setPackError(r.message ?? "The training pack could not be read.");
    } finally {
      setPackBusy(false);
    }
  };

  const togglePack = async (t: Training) => {
    const r = await sf.skills.setTraining(t.name, !t.enabled);
    if (!r.ok) setMsg({ ok: false, text: r.message });
    refresh();
  };

  const copyPack = async () => {
    if (!packText) return;
    const ok = await copyText(packText);
    setCopied(ok);
    window.setTimeout(() => setCopied(false), 1600);
  };

  const openBuiltin = async (k: Studio) => {
    setBuiltin(k);
    setBuiltinText(null);
    setBuiltinError(null);
    setBuiltinBusy(true);
    try {
      const r = await sf.skills.readStudio(k.name);
      if (r.ok && r.text) setBuiltinText(r.text);
      else setBuiltinError(r.message ?? "The instructions could not be read.");
    } finally {
      setBuiltinBusy(false);
    }
  };

  const problem = useMemo(() => {
    if (!draft) return null;
    if (!draft.name.trim()) return "A name is required.";
    if (!NAME_RULE.test(draft.name.trim())) return "Use 2–40 lowercase letters, digits or hyphens, starting with a letter.";
    if (studio.some((s) => s.name === draft.name.trim())) return "That name belongs to a built-in skill.";
    if (custom.some((c) => c.name === draft.name.trim() && c.id !== draft.id)) return "Another skill already uses that name.";
    if (!draft.description.trim()) return "Describe when the AI should use this skill.";
    if (draft.description.length > limits.descriptionMax) return `Keep the description to ${limits.descriptionMax} characters or fewer.`;
    if (!draft.body.trim()) return "The skill needs instructions.";
    if (draft.body.length > limits.bodyMax) return `Instructions must be ${limits.bodyMax.toLocaleString()} characters or fewer.`;
    return null;
  }, [draft, studio, custom, limits]);

  const save = async () => {
    if (!draft || problem) return;
    setBusy(true);
    try {
      const payload = { ...draft, name: draft.name.trim(), description: draft.description.trim(), body: draft.body };
      const r = await sf.skills.save(payload);
      setMsg({ ok: r.ok, text: r.message });
      if (r.ok) {
        setDraft(null);
        setConfirmDiscard(false);
        refresh();
      }
    } finally {
      setBusy(false);
    }
  };

  // Ctrl+S / Cmd+S saves the open skill; the editor is a long form, so the mouse should not be required.
  useEffect(() => {
    if (!draft) return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "s") return;
      e.preventDefault();
      if (!problem && !busy) void save();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft, problem, busy]);

  const toggle = async (c: Custom) => {
    const r = await sf.skills.save({ id: c.id, name: c.name, description: c.description, body: c.body, enabled: !c.enabled });
    if (!r.ok) setMsg({ ok: false, text: r.message });
    refresh();
  };

  const remove = async (id: string) => {
    await sf.skills.delete(id);
    setConfirmDelete(null);
    setMsg({ ok: true, text: "Skill deleted." });
    refresh();
  };

  // Every request carries the names and descriptions of all built-ins plus enabled custom skills.
  const enabledCount = custom.filter((c) => c.enabled).length;
  const enabledPacks = training.filter((t) => t.enabled).length;
  // Only the names and summaries are sent every turn; the bodies are attached or loaded on demand.
  const promptChars =
    (studioOk ? studio.reduce((n, k) => n + k.name.length + k.short.length + 4, 0) : 0) +
    training.filter((t) => t.enabled).reduce((n, t) => n + t.name.length + t.short.length + 4, 0) +
    custom.filter((c) => c.enabled).reduce((n, c) => n + c.name.length + c.description.length + 4, 0);
  const approxTokens = Math.ceil(promptChars / 4);

  const q = query.trim().toLowerCase();
  const shownStudio = studio.filter((s) => s.name.toLowerCase().includes(q) || s.summary.toLowerCase().includes(q));
  const shownTraining = training.filter((t) => t.name.toLowerCase().includes(q) || t.summary.toLowerCase().includes(q));
  const shownCustom = custom.filter((c) => c.name.toLowerCase().includes(q) || c.description.toLowerCase().includes(q));

  return createPortal(
    <div className="menu-backdrop" onClick={closeEditor}>
      <div className="menu skills-menu" role="dialog" aria-label="Skills" onClick={(e) => e.stopPropagation()}>
        <div className="menu-head">
          <div>
            <div className="menu-title">Skills</div>
            <div className="muted menu-sub">
              {studio.length} built-in · {enabledPacks}/{training.length} packs
              {custom.length > 0 ? ` · ${enabledCount}/${custom.length} yours` : ""} · ~{approxTokens.toLocaleString()} tokens/request
            </div>
          </div>
          <button className="icon-btn" onClick={closeEditor} aria-label="Close">
            ×
          </button>
        </div>

        <div className="skills-body">
          {pack ? (
            <div className="skill-preview">
              <div className="skills-head-row" style={{ marginTop: 0 }}>
                <div>
                  <div className="section-head"><Icon name="book" size={14} />{pack.name}</div>
                  <div className="muted small">{pack.summary}</div>
                </div>
                <button className="btn ghost" onClick={closeEditor}>
                  <Icon name="arrow-left" size={14} />Back to skills
                </button>
              </div>

              <div className="builtin-note">
                Bundled and works offline. When on, matching requests attach it automatically.
              </div>

              {packBusy && (
                <div className="turn-skeleton" aria-label="Reading the training pack" role="status">
                  <span />
                  <span />
                  <span />
                </div>
              )}

              {packError && !packBusy && <div className="error-text small">{packError}</div>}

              {packText && !packBusy && (
                <>
                  <pre className="builtin-text">{packText}</pre>
                  <div className="skills-head-row" style={{ marginTop: 0 }}>
                    <span className="muted small">
                      {packText.length.toLocaleString()} chars · ~{Math.ceil(packText.length / 4).toLocaleString()} tokens when attached
                    </span>
                    <button className="btn ghost small-btn" onClick={() => void copyPack()}>
                      <Icon name={copied ? "check" : "copy"} size={13} />{copied ? "Copied" : "Copy reference"}
                    </button>
                  </div>
                </>
              )}
            </div>
          ) : builtin ? (
            <div className="skill-preview">
              <div className="skills-head-row" style={{ marginTop: 0 }}>
                <div>
                  <div className="section-head"><Icon name="cube" size={14} />{builtin.name}</div>
                  <div className="muted small">{builtin.summary}</div>
                </div>
                <button className="btn ghost" onClick={closeEditor}>
                  <Icon name="arrow-left" size={14} />Back to skills
                </button>
              </div>

              <div className="builtin-note">
                Ships with Roblox Studio and can't be edited here. The AI loads it on demand.
              </div>

              {builtinBusy && (
                <div className="turn-skeleton" aria-label="Reading the skill from Studio" role="status">
                  <span />
                  <span />
                  <span />
                </div>
              )}

              {builtinError && !builtinBusy && (
                <div className="skill-empty">
                  <div className="error-text small">{builtinError}</div>
                  <div className="muted small" style={{ marginTop: 6 }}>
                    Open your place in Studio, enable Assistant ⟩ Manage MCP Servers, then load the skill again.
                  </div>
                  <button className="btn small-btn" style={{ marginTop: 10 }} onClick={() => void openBuiltin(builtin)}>
                    <Icon name="refresh" size={13} />Try again
                  </button>
                </div>
              )}

              {builtinText && !builtinBusy && (
                <>
                  <pre className="builtin-text">{builtinText}</pre>
                  <div className="skills-head-row" style={{ marginTop: 0 }}>
                    <span className="muted small">
                      {builtinText.length.toLocaleString()} chars · ~{Math.ceil(builtinText.length / 4).toLocaleString()} tokens
                    </span>
                    <button
                      className="btn ghost small-btn"
                      onClick={() => void copyBuiltin()}
                    >
                      <Icon name={copied ? "check" : "copy"} size={13} />{copied ? "Copied" : "Copy instructions"}
                    </button>
                  </div>
                </>
              )}
            </div>
          ) : !draft ? (
            <>
              <div className="skills-toolbar">
                <div className="search-field">
                  <Icon name="search" size={14} />
                  <input
                    className="input search"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Search skills"
                    aria-label="Search skills"
                    autoFocus
                  />
                </div>
                <button
                  className="btn primary"
                  onClick={() => {
                    setDraft({ ...EMPTY });
                    setMsg(null);
                    setTab("edit");
                  }}
                >
                  <Icon name="plus" size={14} />New skill
                </button>
              </div>

              {msg && <div className={msg.ok ? "ok-text small" : "error-text small"} role="status">{msg.text}</div>}

              <div className="skills-intro muted small">
                Names and short routing tags are always sent; full instructions load on demand.
              </div>

              <div className="skills-head-row">
                <div className="section-head"><Icon name="cube" size={14} />Built-in Studio skills</div>
                {!studioOk && (
                  <span className="chip warn" title="Built-in instructions are read from Studio; connect it to preview them">
                    Needs Studio
                  </span>
                )}
              </div>
              <div className="skill-list">
                {shownStudio.map((k) => (
                  <button
                    key={k.name}
                    type="button"
                    className="skill-row skill-open"
                    onClick={() => void openBuiltin(k)}
                    aria-label={`Read ${k.name} instructions`}
                  >
                    <div className="grow-min">
                      <div className="skill-name">{k.name}</div>
                      <div className="muted small">{k.summary}</div>
                    </div>
                    <span className="chip">From Studio</span>
                    <span className="skill-chev" aria-hidden="true">›</span>
                  </button>
                ))}
                {shownStudio.length === 0 && <div className="muted small pad">No built-in skill matches.</div>}
              </div>

              <div className="skills-head-row">
                <div className="section-head"><Icon name="book" size={14} />Training packs</div>
                <span className="chip" title="Bundled with StudioForge; no Studio connection needed">
                  Works offline
                </span>
              </div>
              <div className="skills-intro muted small">
                Matching requests attach the full pack automatically, up to two per task. Off removes it from the prompt.
              </div>
              <div className="skill-list">
                {shownTraining.map((t) => (
                  <div key={t.name} className={`skill-row ${t.enabled ? "" : "off"}`}>
                    <button type="button" className="flat-open grow-min" onClick={() => void openPack(t)} aria-label={`Read ${t.name}`}>
                      <div className="skill-name">{t.name}</div>
                      <div className="muted small">{t.summary}</div>
                    </button>
                    <span className="chip" title={`Auto-matches: ${t.short}. ${Math.ceil(t.chars / 4).toLocaleString()} tokens when attached`}>
                      ~{Math.ceil(t.chars / 4).toLocaleString()} tok
                    </span>
                    <label className="switch">
                      <input type="checkbox" checked={t.enabled} onChange={() => void togglePack(t)} aria-label={`Enable ${t.name}`} />
                      <span>{t.enabled ? "On" : "Off"}</span>
                    </label>
                  </div>
                ))}
                {shownTraining.length === 0 && <div className="muted small pad">No training pack matches.</div>}
              </div>

              <div className="section-head" style={{ marginTop: 6 }}><Icon name="sparkles" size={14} />Your skills</div>
              {shownCustom.length === 0 && (
                <div className="skill-empty muted small">
                  {custom.length === 0 ? "No skills of your own yet. Add one to teach the AI your project's rules." : "No skill of yours matches that search."}
                </div>
              )}
              <div className="skill-list">
                {shownCustom.map((c) => (
                  <div key={c.id} className={`skill-row ${c.enabled ? "" : "off"}`}>
                    <div className="grow-min">
                      <div className="skill-name">{c.name}</div>
                      <div className="muted small">{c.description}</div>
                    </div>
                    <div className="skill-actions">
                      <label className="switch">
                        <input type="checkbox" checked={c.enabled} onChange={() => void toggle(c)} aria-label={`Enable ${c.name}`} />
                        <span>{c.enabled ? "On" : "Off"}</span>
                      </label>
                      <button className="btn ghost" onClick={() => { setDraft({ ...c }); setMsg(null); setTab("edit"); }}>
                        <Icon name="pencil" size={13} />Edit
                      </button>
                      {confirmDelete === c.id ? (
                        <>
                          <button className="btn danger small-btn" onClick={() => void remove(c.id)}><Icon name="trash" size={13} />Confirm delete</button>
                          <button className="btn ghost small-btn" onClick={() => setConfirmDelete(null)}><Icon name="x" size={13} />Cancel</button>
                        </>
                      ) : (
                        <button className="btn ghost danger" onClick={() => setConfirmDelete(c.id)}><Icon name="trash" size={13} />Delete</button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <div className="skill-editor">
              <div className="skills-head-row" style={{ marginTop: 0 }}>
                <div className="section-head"><Icon name={draft.id ? "pencil" : "plus"} size={14} />{draft.id ? `Edit ${original?.name ?? draft.name}` : "New skill"}</div>
                <div className="seg" role="tablist" aria-label="Editor mode">
                  <button role="tab" aria-selected={tab === "edit"} className={tab === "edit" ? "on" : ""} onClick={() => setTab("edit")}><Icon name="pencil" size={12} />Edit</button>
                  <button role="tab" aria-selected={tab === "preview"} className={tab === "preview" ? "on" : ""} onClick={() => setTab("preview")}><Icon name="eye" size={12} />Preview</button>
                </div>
              </div>

              {tab === "edit" ? (
                <>
                  <label className="field">
                    <span>Name</span>
                    <input
                      className="input"
                      value={draft.name}
                      onChange={(e) => setDraft({ ...draft, name: e.target.value.toLowerCase() })}
                      placeholder="roblox-shop-ui"
                      spellCheck={false}
                      autoFocus
                    />
                    <span className="field-hint">Lowercase letters, digits and hyphens. The AI sees this name.</span>
                  </label>

                  <label className="field">
                    <span>
                      When to use it
                      <span className={`char-count ${draft.description.length > limits.descriptionMax ? "over" : ""}`}>
                        {draft.description.length}/{limits.descriptionMax}
                      </span>
                    </span>
                    <input
                      className="input"
                      value={draft.description}
                      onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                      placeholder="Building a shop UI with ScrollingFrames and device scaling"
                    />
                    <span className="field-hint">Sent with every request in the skill list, so keep it short.</span>
                  </label>

                  <label className="field">
                    <span>
                      Instructions
                      <span className={`char-count ${draft.body.length > limits.bodyMax ? "over" : ""}`}>
                        {draft.body.length.toLocaleString()}/{limits.bodyMax.toLocaleString()}
                      </span>
                    </span>
                    <textarea
                      className="input textarea-tall"
                      value={draft.body}
                      onChange={(e) => setDraft({ ...draft, body: e.target.value })}
                      placeholder="Rules, conventions and steps the AI should follow…"
                      spellCheck={false}
                    />
                  </label>

                  <div className="skill-editor-tools">
                    <button className="btn ghost small-btn" onClick={() => setDraft({ ...draft, body: draft.body ? `${draft.body}\n${TEMPLATE}` : TEMPLATE })}>
                      <Icon name="file" size={13} />Insert template
                    </button>
                    <span className="muted small">Only loaded when the AI asks for this skill.</span>
                  </div>
                </>
              ) : (
                <div className="skill-preview">
                  <div className="preview-block">
                    <div className="preview-label">In the skill list, every request</div>
                    <pre>{`- ${draft.name || "skill-name"}: ${draft.description || "when to use it"}`}</pre>
                  </div>
                  <div className="preview-block">
                    <div className="preview-label">Loaded when the AI calls load_skill</div>
                    <pre>{`## Skill: ${draft.name || "skill-name"}\n${draft.body || "(no instructions yet)"}`}</pre>
                  </div>
                </div>
              )}

              {problem && drafted && <div className="error-text small">{problem}</div>}
              {msg && <div className={msg.ok ? "ok-text small" : "error-text small"} role="status">{msg.text}</div>}

              {confirmDiscard && (
                <div className="confirm-row">
                  <span className="muted small">Discard your unsaved changes?</span>
                  <button className="btn danger small-btn" onClick={() => { setDraft(null); setConfirmDiscard(false); setMsg(null); }}>
                    <Icon name="trash" size={13} />Discard
                  </button>
                  <button className="btn ghost small-btn" onClick={() => setConfirmDiscard(false)}>
                    <Icon name="pencil" size={13} />Keep editing
                  </button>
                </div>
              )}

              <div className="form-actions">
                <label className="switch" style={{ marginRight: "auto" }}>
                  <input type="checkbox" checked={draft.enabled} onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })} />
                  <span>{draft.enabled ? "Enabled" : "Disabled"}</span>
                </label>
                <button className="btn ghost" onClick={closeEditor}><Icon name="x" size={14} />Cancel</button>
                <button className="btn primary" onClick={() => void save()} disabled={busy || !!problem} title={shortcutText("Ctrl", "S")}>
                  <Icon name={busy ? "loader" : "check"} size={14} />{busy ? "Saving…" : draft.id ? "Save changes" : "Add skill"}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
