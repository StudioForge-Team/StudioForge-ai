export const DEFAULT_THEME_ID = "studioforge-default" as const;
export const OG_THEME_ID = "studioforge-og" as const;
export const CLASSIC_THEME_ID = "studioforge-classic" as const;
export const CLASSIC_GOLD_THEME_ID = "studioforge-classic-gold" as const;

export type ThemeId =
  | typeof DEFAULT_THEME_ID
  | typeof OG_THEME_ID
  | typeof CLASSIC_THEME_ID
  | typeof CLASSIC_GOLD_THEME_ID;
export type ThemeAppearance = "dark" | "light";
/** Themes that share a component style but use their own palette. */
export type ThemeFamily = "studioforge" | "classic";

export type ThemePreview = {
  bg: string;
  panel: string;
  border: string;
  muted: string;
  accent: string;
  accentAlt?: string;
};

/**
 * How a preset is owned. Included presets ship with every install; contribution presets
 * are earned locally by helping train the 3D model and stay unlocked afterwards.
 */
export type ThemeAcquisition =
  | { source: "included"; ownedNote: string; lockedNote: string }
  | { source: "contribution"; ownedNote: string; lockedNote: string };

export type ThemeDefinition = {
  id: ThemeId;
  name: string;
  description: string;
  family: ThemeFamily;
  appearances: readonly ThemeAppearance[];
  preview: Record<ThemeAppearance, ThemePreview>;
  acquisition: ThemeAcquisition;
};

/**
 * StudioForge Default is the advanced look and the default for fresh installs. OG remains the
 * original preset. The Classic family carries the silver-and-blue Roblox look; Classic Gold is
 * the contributor variant. Theme selection lives with the shell preferences.
 */
export const THEMES: readonly ThemeDefinition[] = [
  {
    id: DEFAULT_THEME_ID,
    name: "StudioForge Default",
    description: "A layered, atmospheric take on StudioForge with blue-violet depth, crisp surfaces, and a focused composer.",
    family: "studioforge",
    appearances: ["dark", "light"],
    preview: {
      dark: { bg: "#05070d", panel: "#0a0f1a", border: "#223049", muted: "#93a4bf", accent: "#62a8ff", accentAlt: "#8b7cff" },
      light: { bg: "#f6f8fd", panel: "#ffffff", border: "#d6e1f1", muted: "#5b6a83", accent: "#2563eb", accentAlt: "#7c3aed" },
    },
    acquisition: {
      source: "included",
      ownedNote: "Included with StudioForge — the default for a fresh install.",
      lockedNote: "Included with StudioForge.",
    },
  },
  {
    id: OG_THEME_ID,
    name: "OG",
    description: "The original StudioForge look, with dark and light appearances.",
    family: "studioforge",
    appearances: ["dark", "light"],
    preview: {
      dark: { bg: "#0a0b0f", panel: "#101218", border: "#20242e", muted: "#8a92a6", accent: "#6b8cff" },
      light: { bg: "#f5f7fb", panel: "#ffffff", border: "#dde2ec", muted: "#5e6a80", accent: "#3a67dd" },
    },
    acquisition: {
      source: "included",
      ownedNote: "Included — you have had this since the first StudioForge release.",
      lockedNote: "Included with StudioForge.",
    },
  },
  {
    id: CLASSIC_THEME_ID,
    name: "The Classic",
    description: "Classic Roblox in both lights: silver panels and blue chrome by day, deep navy by night, with beveled buttons and Play-green primaries.",
    family: "classic",
    appearances: ["dark", "light"],
    preview: {
      light: { bg: "#dde3e9", panel: "#f6f8fa", border: "#9aa7b6", muted: "#576575", accent: "#2b5f9f", accentAlt: "#6d9e3a" },
      dark: { bg: "#0f1821", panel: "#16222e", border: "#3b5570", muted: "#9fb0c3", accent: "#79afe4", accentAlt: "#92c962" },
    },
    acquisition: {
      source: "included",
      ownedNote: "Included in 0.1.11 — you got it when The Classic shipped.",
      lockedNote: "Included with StudioForge.",
    },
  },
  {
    id: CLASSIC_GOLD_THEME_ID,
    name: "Classic Gold",
    description: "The Classic with brass trim and evergreen accents — a contributor's preset for helping the local 3D model learn.",
    family: "classic",
    appearances: ["dark", "light"],
    preview: {
      light: { bg: "#e9e3d5", panel: "#fbf8ef", border: "#a99a7e", muted: "#655b49", accent: "#8a641f", accentAlt: "#3f7a4e" },
      dark: { bg: "#14120d", panel: "#1d1a13", border: "#4d422e", muted: "#b3a78f", accent: "#e0b85f", accentAlt: "#8fc47a" },
    },
    acquisition: {
      source: "contribution",
      ownedNote: "Unlocked by helping train the 3D model on this PC.",
      lockedNote: "Locked — open Training monitor and turn on “Help train the 3D AI?” to unlock it.",
    },
  },
];

export function isThemeId(value: unknown): value is ThemeId {
  return typeof value === "string" && THEMES.some((theme) => theme.id === value);
}

export function themeById(id: ThemeId): ThemeDefinition {
  return THEMES.find((theme) => theme.id === id) ?? THEMES[0];
}

/** Included presets are owned on install; earned presets need their local unlock. */
export function defaultOwnedThemeIds(): ThemeId[] {
  return THEMES.filter((theme) => theme.acquisition.source === "included").map((theme) => theme.id);
}
