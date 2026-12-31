import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { ModelImportCard } from "./ModelImportCard";
import { ThemesCard } from "./ThemesCard";
import { UninstallCard } from "./UninstallCard";
import { UpdateCard } from "./UpdateCard";
import { Icon } from "./icons";
import { FORGE_3D_NAME } from "../electron/modelBrand";
import type { ThemeId } from "./themes";

type AiToolState = { allowed: boolean; available: boolean; saving: boolean };
type SettingsTab = "settings" | "themes" | "uninstall";
const TABS: ReadonlyArray<{ id: SettingsTab; label: string; icon: "settings" | "sliders" | "trash" }> = [
  { id: "settings", label: "Settings", icon: "settings" },
  { id: "themes", label: "Themes", icon: "sliders" },
  { id: "uninstall", label: "Uninstall", icon: "trash" },
];
const TAB_ORDER: SettingsTab[] = TABS.map((item) => item.id);

const sf = window.sf;

function errorText(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err ?? "");
  return text.replace(/^Error invoking remote method '[^']+': (Error: )?/, "").trim() || "The tool could not finish that step.";
}

/** Settings, themes and uninstall controls in one dialog. */
export function SettingsPanel({ onClose, onChanged, accountSignedIn, theme, themeId, ownedThemes, onThemeChange, onThemeRedeem, onAppearanceChange }: {
  onClose: () => void;
  onChanged: () => void;
  accountSignedIn: boolean;
  theme: "dark" | "light";
  themeId: ThemeId;
  ownedThemes: readonly ThemeId[];
  onThemeChange: (themeId: ThemeId) => void;
  onThemeRedeem: (themeId: ThemeId) => void;
  onAppearanceChange: (appearance: "dark" | "light") => void;
}) {
  const [tab, setTab] = useState<SettingsTab>("settings");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const tabsRef = useRef<Record<SettingsTab, HTMLButtonElement | null>>({ settings: null, themes: null, uninstall: null });
  const bodyRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const [aiTool, setAiTool] = useState<AiToolState | null>(null);
  const [tips, setTips] = useState<boolean | null>(null);
  const [askBeforeEdits, setAskBeforeEdits] = useState<boolean | null>(null);
  // Nested dialogs capture Escape themselves; Settings must not close underneath them.
  const [releaseLogOpen, setReleaseLogOpen] = useState(false);
  const releaseLogOpenRef = useRef(releaseLogOpen);
  releaseLogOpenRef.current = releaseLogOpen;

  const refreshTips = async () => {
    const prefs = await sf.settings.get() as { showTips?: boolean };
    setTips(prefs.showTips !== false);
  };

  const setTipsEnabled = async (enabled: boolean) => {
    const before = tips;
    setTips(enabled);
    try {
      const result = await sf.settings.setTips({ showTips: enabled });
      setTips(result.showTips !== false);
    } catch {
      setTips(before);
    }
  };

  const refreshGuard = async () => {
    const prefs = await sf.settings.get() as { askBeforeEdits?: boolean };
    setAskBeforeEdits(prefs.askBeforeEdits === true);
  };

  const setAskBeforeEditsEnabled = async (enabled: boolean) => {
    const before = askBeforeEdits;
    setAskBeforeEdits(enabled);
    try {
      const result = await sf.settings.setGuard({ askBeforeEdits: enabled });
      setAskBeforeEdits(result.askBeforeEdits === true);
    } catch (err) {
      setAskBeforeEdits(before);
      setMsg({ ok: false, text: errorText(err) });
    }
  };

  const refreshAiTool = async () => {
    const prefs = await sf.settings.get() as { allowAiMeshTool?: boolean; aiMeshToolAvailable?: boolean };
    setAiTool({
      allowed: prefs.allowAiMeshTool !== false,
      available: prefs.aiMeshToolAvailable === true,
      saving: false,
    });
  };

  useEffect(() => {
    void refreshAiTool().catch(() => setAiTool({ allowed: false, available: false, saving: false }));
    void refreshTips().catch(() => setTips(null));
    void refreshGuard().catch(() => setAskBeforeEdits(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    bodyRef.current?.scrollTo({ top: 0 });
  }, [tab]);

  const moveTab = (key: string) => {
    const index = TAB_ORDER.indexOf(tab);
    let next = index;
    if (key === "ArrowRight") next = (index + 1) % TAB_ORDER.length;
    else if (key === "ArrowLeft") next = (index - 1 + TAB_ORDER.length) % TAB_ORDER.length;
    else if (key === "Home") next = 0;
    else if (key === "End") next = TAB_ORDER.length - 1;
    else return;
    const id = TAB_ORDER[next];
    setTab(id);
    tabsRef.current[id]?.focus();
  };

  const onTabKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowRight", "ArrowLeft", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    moveTab(event.key);
  };

  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = dialogRef.current;
    dialog?.querySelector<HTMLElement>('.settings-tabs [role="tab"][aria-selected="true"]')?.focus({ preventScroll: true });
    const focusables = (): HTMLElement[] => {
      if (!dialog) return [];
      return [...dialog.querySelectorAll<HTMLElement>('button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')]
        .filter((el) => el.getClientRects().length > 0);
    };
    const onKey = (event: KeyboardEvent) => {
      if (releaseLogOpenRef.current) return;
      if (event.key === "Escape") {
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const items = focusables();
      if (items.length === 0) {
        event.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      if (event.shiftKey) {
        if (!active || active === first || !dialog?.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (!active || active === last || !dialog?.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);

  const title = tab === "settings" ? "Settings" : tab === "themes" ? "Themes" : "Uninstall";
  const subtitle = tab === "settings"
    ? `Forge V1.0 is StudioForge's own model, trained from scratch on this PC. Qwen2.5 Coder 1.5B is only the teacher used for training. Forge chat text stays on this PC unless you pick another model or set the chat teacher to Best keyless AI. The starter model is a small local LLM (about 25M parameters). A local reasoning layer reads the full chat, your earlier turns, local lesson memory and bundled docs, checks the draft, and composes a Luau script, logic steps or a plain answer from its 727-lesson memory, bundled world knowledge and the StudioForge Search index. It can call the app's real tools: multi_edit and execute_luau for Studio scripts, Studio UI and playtest actions when Studio is connected, plus local 3D models, images and sounds. It can deep-search the internet in chat with web_search and StudioForge Search: live keyless sources, sharper follow-up queries, page reading, a local page cache and short summarized answers with numbered source links. It can still miss hard tasks; train it more or pick another model for hard tasks. Training updates only Forge V1.0. Qwen is a frozen teacher and is not trained. Other models use free remote routes. ${FORGE_3D_NAME}, updates and tools are below.`
    : tab === "themes"
      ? "Choose a preset. Dark and light are appearances of the selected theme."
      : "Remove StudioForge AI and choose which local data goes with it.";

  const setAiToolEnabled = async (enabled: boolean) => {
    setAiTool((current) => current ? { ...current, allowed: enabled, saving: true } : current);
    try {
      const result = await sf.settings.setAiMeshTool({ allowAiMeshTool: enabled });
      setAiTool((current) => current ? { ...current, allowed: result.allowAiMeshTool === true, saving: false } : current);
    } catch (err) {
      setAiTool((current) => current ? { ...current, saving: false } : current);
      setMsg({ ok: false, text: errorText(err) });
    }
  };

  return createPortal(
    <div className="menu-backdrop" onClick={onClose}>
      <div ref={dialogRef} className="menu skills-menu settings-menu" role="dialog" aria-modal="true" aria-labelledby="settings-dialog-title" onClick={(e) => e.stopPropagation()}>
        <div className="menu-head">
          <div>
            <div className="menu-title" id="settings-dialog-title">{title}</div>
            <div className="muted menu-sub">{subtitle}</div>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>

        <div className="settings-tabs" role="tablist" aria-label="Settings sections" onKeyDown={onTabKey}>
          {TABS.map(({ id, label, icon }) => (
            <button
              key={id}
              ref={(el) => { tabsRef.current[id] = el; }}
              id={`settings-tab-${id}`}
              type="button"
              role="tab"
              aria-selected={tab === id}
              aria-controls="settings-tabpanel"
              tabIndex={tab === id ? 0 : -1}
              className={`btn small-btn ${tab === id ? (id === "uninstall" ? "danger" : "primary") : "ghost"}`}
              onClick={() => setTab(id)}
            >
              <Icon name={icon} size={13} />{label}
            </button>
          ))}
        </div>

        <div className="skills-body" id="settings-tabpanel" role="tabpanel" aria-labelledby={`settings-tab-${tab}`} ref={bodyRef}>
          {tab === "uninstall" && <UninstallCard />}
          {tab === "themes" && (
            <ThemesCard
              themeId={themeId}
              appearance={theme}
              ownedThemes={ownedThemes}
              accountSignedIn={accountSignedIn}
              onThemeChange={onThemeChange}
              onThemeRedeem={onThemeRedeem}
              onAppearanceChange={onAppearanceChange}
            />
          )}

          {tab === "settings" && (
            <div className="settings-stack">
              <div className="section-head"><Icon name="cube" size={14} />{FORGE_3D_NAME}</div>
              <ModelImportCard onChanged={onChanged} />

              <div className="section-head"><Icon name="download" size={14} />App updates</div>
              <UpdateCard onDialogChange={setReleaseLogOpen} />

              <div className="section-head"><Icon name="plug" size={14} />Roblox Studio</div>
              <section className="localai-card" aria-labelledby="studio-guard-title">
                <div className="localai-head">
                  <div className="localai-mark" aria-hidden="true">ST</div>
                  <div className="grow-min">
                    <div className="localai-title-row">
                      <h3 id="studio-guard-title" className="localai-title">Ask before Studio edits</h3>
                      <span className={`chip ${askBeforeEdits ? "free" : ""}`}>{askBeforeEdits ? "On" : "Off"}</span>
                    </div>
                    <p className="localai-sub">
                      When on, every script change, code run, build or asset insert waits for your approval before it changes your place.
                    </p>
                  </div>
                </div>
                <label className={`ai-tool-toggle ${askBeforeEdits === null ? "disabled" : ""}`} style={{ marginTop: 10 }}>
                  <input
                    type="checkbox"
                    checked={askBeforeEdits === true}
                    disabled={askBeforeEdits === null}
                    onChange={(event) => void setAskBeforeEditsEnabled(event.target.checked)}
                  />
                  <span className="ai-tool-switch" aria-hidden="true" />
                  <span className="ai-tool-toggle-copy">
                    <strong>{askBeforeEdits ? "Approval required" : "Edit without asking"}</strong>
                    <small>{askBeforeEdits ? "Studio writes and runs stop at an approval card first." : "Chat can change your place directly, as before."}</small>
                  </span>
                </label>
              </section>

              <div className="section-head"><Icon name="message" size={14} />Popups</div>
              <section className="localai-card" aria-labelledby="tips-title">
                <div className="localai-head">
                  <div className="localai-mark" aria-hidden="true">TIP</div>
                  <div className="grow-min">
                    <div className="localai-title-row">
                      <h3 id="tips-title" className="localai-title">Helpful tips</h3>
                      <span className={`chip ${tips === false ? "" : "free"}`}>{tips === false ? "Off" : "On"}</span>
                    </div>
                    <p className="localai-sub">
                      Occasional, dismissible prompts about local AI and training. They appear at most once every two weeks
                      and stop completely when this is off.
                    </p>
                  </div>
                </div>
                <label className={`ai-tool-toggle ${tips === null ? "disabled" : ""}`} style={{ marginTop: 10 }}>
                  <input
                    type="checkbox"
                    checked={tips !== false}
                    disabled={tips === null}
                    onChange={(event) => void setTipsEnabled(event.target.checked)}
                  />
                  <span className="ai-tool-switch" aria-hidden="true" />
                  <span className="ai-tool-toggle-copy">
                    <strong>{tips === false ? "Popups off" : "Show tips"}</strong>
                    <small>{tips === false ? "No prompts will appear. Turn this on to see them again." : "Tips appear at most once every two weeks."}</small>
                  </span>
                </label>
              </section>

              <div className="section-head"><Icon name="wrench" size={14} />AI tools</div>
              <section className="localai-card ai-tool-card" aria-labelledby="ai-tool-title">
                <div className="localai-head">
                  <div className="localai-mark" aria-hidden="true">3D</div>
                  <div className="grow-min">
                    <div className="localai-title-row">
                      <h3 id="ai-tool-title" className="localai-title">Let chat build 3D models</h3>
                      <span className={`chip ${aiTool ? "free" : ""}`}>
                        {aiTool?.available ? "Ready" : "Blocky ready"}
                      </span>
                    </div>
                    <p className="localai-sub">
                      On by default. Lets chat build a .glb with the trained 3D model on this PC: it reads the description, uses the learned surface and colours plus a subject plan, and meshes it here. No connection, no download, no GPU. Saves to Downloads, and chat can import the model into the open place.
                    </p>
                  </div>
                </div>
                <label className={`ai-tool-toggle ${aiTool ? "" : "disabled"}`}>
                  <input
                    type="checkbox"
                    checked={aiTool?.allowed === true}
                    disabled={!aiTool || aiTool?.saving}
                    onChange={(event) => void setAiToolEnabled(event.target.checked)}
                  />
                  <span className="ai-tool-switch" aria-hidden="true" />
                  <span className="ai-tool-toggle-copy">
                    <strong>{aiTool?.saving ? "Saving…" : aiTool?.allowed ? "Enabled" : "Off"}</strong>
                    <small>The tool only appears in chat while this is enabled.</small>
                  </span>
                </label>
                <p className="localai-sub">
                  Rigging is separate and needs no download. With Studio connected, chat builds segmented MeshParts with
                  real Motor6D joints in Workspace.GeneratedRigs.
                </p>
              </section>

              {msg && <p className={`localai-sub ${msg.ok ? "" : "danger"}`}>{msg.text}</p>}

              <div className="localai-footer muted small">
                {FORGE_3D_NAME} runs on this PC. The online keyless providers work in Models; no paid APIs are required.
              </div>
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
