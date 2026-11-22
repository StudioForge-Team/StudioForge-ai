export const DEFAULT_THEME_ID = "studioforge-default" as const;
export const OG_THEME_ID = "studioforge-og" as const;
export const CLASSIC_THEME_ID = "studioforge-classic" as const;

export type ThemeId = typeof DEFAULT_THEME_ID | typeof OG_THEME_ID | typeof CLASSIC_THEME_ID;
export type ThemeAppearance = "dark" | "light";

export type ThemePreview = {
  bg: string;
  panel: string;
  border: string;
  muted: string;
  accent: string;
  accentAlt?: string;
};

export type ThemeDefinition = {
  id: ThemeId;
  name: string;
  description: string;
  appearances: readonly ThemeAppearance[];
  preview: Record<ThemeAppearance, ThemePreview>;
};

/**
 * StudioForge Default is the advanced look and the default for fresh installs. OG remains the
 * original preset, selectable from the gallery. Theme selection lives with the shell preferences.
 */
export const THEMES: readonly ThemeDefinition[] = [
  {
    id: DEFAULT_THEME_ID,
    name: "StudioForge Default",
    description: "A layered, atmospheric take on StudioForge with blue-violet depth, crisp surfaces, and a focused composer.",
    appearances: ["dark", "light"],
    preview: {
      dark: { bg: "#05070d", panel: "#0a0f1a", border: "#223049", muted: "#93a4bf", accent: "#62a8ff", accentAlt: "#8b7cff" },
      light: { bg: "#f6f8fd", panel: "#ffffff", border: "#d6e1f1", muted: "#5b6a83", accent: "#2563eb", accentAlt: "#7c3aed" },
    },
  },
  {
    id: OG_THEME_ID,
    name: "OG",
    description: "The original StudioForge look, with dark and light appearances.",
    appearances: ["dark", "light"],
    preview: {
      dark: { bg: "#0a0b0f", panel: "#101218", border: "#20242e", muted: "#8a92a6", accent: "#6b8cff" },
      light: { bg: "#f5f7fb", panel: "#ffffff", border: "#dde2ec", muted: "#5e6a80", accent: "#3a67dd" },
    },
  },
  {
    id: CLASSIC_THEME_ID,
    name: "The Classic",
    description: "A silver-and-blue trip back to classic Roblox, with beveled buttons, blocky corners and a Play-green primary.",
    appearances: ["dark", "light"],
    preview: {
      light: { bg: "#dfe4ea", panel: "#f4f6f8", border: "#a6b1bf", muted: "#596574", accent: "#2f6fb5", accentAlt: "#6aa63c" },
      dark: { bg: "#141b25", panel: "#1b2531", border: "#3b4d63", muted: "#9fadc0", accent: "#6ea8e0", accentAlt: "#8ccb5e" },
    },
  },
];

export function isThemeId(value: unknown): value is ThemeId {
  return typeof value === "string" && THEMES.some((theme) => theme.id === value);
}
