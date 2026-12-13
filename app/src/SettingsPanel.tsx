import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { ForgeCard } from "./ForgeCard";
import { LocalReferenceCard } from "./LocalReferenceCard";
import { ModelImportCard } from "./ModelImportCard";
import { ThemesCard } from "./ThemesCard";
import { UninstallCard } from "./UninstallCard";
import { UpdateCard } from "./UpdateCard";
import { Icon } from "./icons";
import { FORGE_3D_NAME } from "../electron/modelBrand";
import type { ThemeId } from "./themes";

type AiToolState = { allowed: boolean; available: boolean; saving: boolean };

const sf = window.sf;

function errorText(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err ?? "");
  return text.replace(/^Error invoking remote method '[^']+': (Error: )?/, "").trim() || "The add-on could not finish that step.";
}

/** Settings, themes, add-ons and uninstall controls in one dialog. */
export function SettingsPanel({ onClose, onChanged, accountSignedIn, theme, themeId, ownedThemes, onThemeChange, onThemeRedeem, onAppearanceChange }: {
  onClose: () => void;
  accountSignedIn: boolean;
  onChanged: () => void;
  theme: "dark" | "light";
  themeId: ThemeId;
  ownedThemes: readonly ThemeId[];
  onThemeChange: (themeId: ThemeId) => void;
  onThemeRedeem: (themeId: ThemeId) => void;
  onAppearanceChange: (appearance: "dark" | "light") => void;
}) {
  const [tab, setTab] = useState<"settings" | "themes" | "addons" | "uninstall">("settings");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [aiTool, setAiTool] = useState<AiToolState | null>(null);
  const [tips, setTips] = useState<boolean | null>(null);
  // Nested dialogs capture Escape themselves; Settings must not close underneath them.
  const [releaseLogOpen, setReleaseLogOpen] = useState(false);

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

  const refreshAiTool = async () => {
    const prefs = await sf.settings.get() as { allowAiMeshTool?: boolean; aiMeshToolAvailable?: boolean };
    setAiTool({
      allowed: prefs.allowAiMeshTool === true,
      available: prefs.aiMeshToolAvailable === true,
      saving: false,
    });
  };

  useEffect(() => {
    void refreshAiTool().catch(() => setAiTool({ allowed: false, available: false, saving: false }));
    void refreshTips().catch(() => setTips(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || releaseLogOpen) return;
      e.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose, releaseLogOpen]);

  const title = tab === "settings" ? "Settings" : tab === "themes" ? "Themes" : tab === "addons" ? "Add-ons" : "Uninstall";
  const subtitle = tab === "settings"
    ? "Forge V1.0 is the default chat model. Forge 3D and the optional tools are below."
    : tab === "themes"
      ? "Choose a preset. Dark and light are appearances of the selected theme."
      : tab === "addons"
        ? `Optional extras. ${FORGE_3D_NAME} is the app's own local model.`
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
      <div className="menu skills-menu settings-menu" role="dialog" aria-label="Settings" onClick={(e) => e.stopPropagation()}>
        <div className="menu-head">
          <div>
            <div className="menu-title">{title}</div>
            <div className="muted menu-sub">{subtitle}</div>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>

        <div className="settings-tabs" role="tablist" aria-label="Settings sections" style={{ display: "flex", flexWrap: "wrap", gap: 8, padding: "0 20px 12px" }}>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "settings"}
            className={`btn small-btn ${tab === "settings" ? "primary" : "ghost"}`}
            onClick={() => setTab("settings")}
          >
            <Icon name="settings" size={13} />Settings
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "themes"}
            className={`btn small-btn ${tab === "themes" ? "primary" : "ghost"}`}
            onClick={() => setTab("themes")}
          >
            <Icon name="sliders" size={13} />Themes
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "addons"}
            className={`btn small-btn ${tab === "addons" ? "primary" : "ghost"}`}
            onClick={() => setTab("addons")}
          >
            <Icon name="layers" size={13} />Add-ons
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "uninstall"}
            className={`btn small-btn ${tab === "uninstall" ? "danger" : "ghost"}`}
            onClick={() => setTab("uninstall")}
          >
            <Icon name="trash" size={13} />Uninstall
          </button>
        </div>

        <div className="skills-body">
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

          {tab === "addons" && (
            <div>
              <div className="section-head"><Icon name="layers" size={14} />Add-ons</div>
              <ForgeCard onChanged={onChanged} />
              <LocalReferenceCard />
            </div>
          )}

          {tab === "settings" && (
            <div>
              <div className="section-head"><Icon name="cube" size={14} />{FORGE_3D_NAME}</div>
              <ModelImportCard onChanged={onChanged} />

              <div className="section-head"><Icon name="download" size={14} />App updates</div>
              <UpdateCard onDialogChange={setReleaseLogOpen} />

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
                      Lets chat build a .glb with the trained 3D model on this PC: it reads the description, uses the learned surface and colours plus a subject plan, and meshes it here. No connection, no download, no GPU. Saves to Downloads, and chat can import the model into the open place.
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
