import type { CSSProperties } from "react";
import { Icon } from "./icons";
import { DEFAULT_THEME_ID, THEMES, type ThemeAppearance, type ThemeId } from "./themes";

/**
 * Settings → Themes. Each preset shows its own palette in the gallery; dark and light remain
 * appearances of the selected preset rather than separate themes.
 */
export function ThemesCard({
  themeId,
  appearance,
  onThemeChange,
  onAppearanceChange,
}: {
  themeId: ThemeId;
  appearance: ThemeAppearance;
  onThemeChange: (themeId: ThemeId) => void;
  onAppearanceChange: (appearance: ThemeAppearance) => void;
}) {
  return (
    <div className="theme-picker">
      <div className="theme-picker-head">
        <div className="theme-picker-title">
          <Icon name="sliders" size={17} />
          <h3>Select a preset</h3>
        </div>
        <div className="theme-mode-switch" role="group" aria-label="Theme appearance">
          <button
            type="button"
            className={appearance === "dark" ? "on" : ""}
            aria-pressed={appearance === "dark"}
            onClick={() => onAppearanceChange("dark")}
          >
            <Icon name="moon" size={13} />
            Dark
          </button>
          <button
            type="button"
            className={appearance === "light" ? "on" : ""}
            aria-pressed={appearance === "light"}
            onClick={() => onAppearanceChange("light")}
          >
            <Icon name="sun" size={13} />
            Light
          </button>
        </div>
      </div>

      <div className="theme-preset-grid">
        {THEMES.map((theme) => {
          const active = theme.id === themeId;
          const preview = theme.preview[appearance];
          const previewStyle = {
            "--preview-bg": preview.bg,
            "--preview-panel": preview.panel,
            "--preview-border": preview.border,
            "--preview-muted": preview.muted,
            "--preview-accent": preview.accent,
            "--preview-accent-alt": preview.accentAlt ?? preview.accent,
          } as CSSProperties;

          return (
            <button
              key={theme.id}
              type="button"
              className={`theme-preset ${active ? "active" : ""}`}
              aria-pressed={active}
              aria-label={`Use ${theme.name}`}
              onClick={() => onThemeChange(theme.id)}
              style={previewStyle}
            >
              <span className="theme-preset-art" aria-hidden="true">
                <span className="theme-art-dots"><i /><i /><i /><i /></span>
                <span className="theme-art-window">
                  <span className="theme-art-tabs"><i /><i /></span>
                  <span className="theme-art-body">
                    <span className="theme-art-list"><i /><i /><i /></span>
                    <span className="theme-art-copy"><i /><i /><i /></span>
                  </span>
                  <span className="theme-art-composer"><b /></span>
                </span>
              </span>
              <span className="theme-preset-meta">
                <span className="theme-preset-name">{theme.name}</span>
                {active && <span className="theme-preset-check" aria-hidden="true">✓</span>}
              </span>
            </button>
          );
        })}
      </div>

      <div className="theme-picker-foot">
        <span className="chip free">{THEMES.find((theme) => theme.id === DEFAULT_THEME_ID)?.name ?? "StudioForge Default"} is default</span>
        <span className="muted small">{THEMES.length} presets installed. Dark and light are appearances of the selected preset.</span>
      </div>
    </div>
  );
}
