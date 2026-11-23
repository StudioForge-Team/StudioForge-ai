export const DEFAULT_THEME_ID = "studioforge-default" as const;
export const OG_THEME_ID = "studioforge-og" as const;
export const CLASSIC_THEME_ID = "studioforge-classic" as const;
export const CLASSIC_GOLD_THEME_ID = "studioforge-classic-gold" as const;
export const AURORA_THEME_ID = "studioforge-aurora" as const;

export type ThemeId =
  | typeof DEFAULT_THEME_ID
  | typeof OG_THEME_ID
  | typeof CLASSIC_THEME_ID
  | typeof CLASSIC_GOLD_THEME_ID
  | typeof AURORA_THEME_ID;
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
 * How a preset is owned. Included presets ship with every install; redeemable presets are
 * locked until claimed on this PC; contribution presets are earned by helping train the model.
 */
export type ThemeAcquisition =
  | { source: "included"; ownedNote: string; lockedNote: string }
  | { source: "redeemable"; ownedNote: string; lockedNote: string }
  | { source: "contribution"; ownedNote: string; lockedNote: string }
  | { source: "account"; ownedNote: string; lockedNote: string };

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
 * original preset. The Classic family carries the silver-and-blue Roblox look; Gold is the
 * contributor variant. Theme selection lives with the shell preferences.
 */
export const THEMES: readonly ThemeDefinition[] = [
  {
    id: DEFAULT_THEME_ID,
    name: "StudioForge Default",
    description: "Blue-violet depth and crisp surfaces.",
    family: "studioforge",
    appearances: ["dark", "light"],
    preview: {
      dark: { bg: "#05070d", panel: "#0a0f1a", border: "#223049", muted: "#93a4bf", accent: "#62a8ff", accentAlt: "#8b7cff" },
      light: { bg: "#f6f8fd", panel: "#ffffff", border: "#d6e1f1", muted: "#5b6a83", accent: "#2563eb", accentAlt: "#7c3aed" },
    },
    acquisition: {
      source: "included",
      ownedNote: "Included with StudioForge.",
      lockedNote: "Included with StudioForge.",
    },
  },
  {
    id: OG_THEME_ID,
    name: "OG",
    description: "The original StudioForge look.",
    family: "studioforge",
    appearances: ["dark", "light"],
    preview: {
      dark: { bg: "#0a0b0f", panel: "#101218", border: "#20242e", muted: "#8a92a6", accent: "#6b8cff" },
      light: { bg: "#f5f7fb", panel: "#ffffff", border: "#dde2ec", muted: "#5e6a80", accent: "#3a67dd" },
    },
    acquisition: {
      source: "included",
      ownedNote: "Included since the first release.",
      lockedNote: "Included with StudioForge.",
    },
  },
  {
    id: CLASSIC_THEME_ID,
    name: "The Classic",
    description: "Classic Roblox silver and blue.",
    family: "classic",
    appearances: ["dark", "light"],
    preview: {
      light: { bg: "#dde3e9", panel: "#f6f8fa", border: "#9aa7b6", muted: "#576575", accent: "#2b5f9f", accentAlt: "#6d9e3a" },
      dark: { bg: "#0f1821", panel: "#16222e", border: "#3b5570", muted: "#9fb0c3", accent: "#79afe4", accentAlt: "#92c962" },
    },
    acquisition: {
      source: "redeemable",
      ownedNote: "Redeemed in StudioForge when it was first released.",
      lockedNote: "Click to redeem on StudioForge.",
    },
  },
  {
    id: CLASSIC_GOLD_THEME_ID,
    name: "Gold",
    description: "Brushed gold, parchment and espresso.",
    family: "classic",
    appearances: ["dark", "light"],
    preview: {
      light: { bg: "#f0eadd", panel: "#fdfaf3", border: "#c8b28a", muted: "#6a5e4a", accent: "#8a5f16", accentAlt: "#c2963d" },
      dark: { bg: "#0f0d09", panel: "#18140e", border: "#4b3a23", muted: "#b9aa8e", accent: "#e8c173", accentAlt: "#c89d49" },
    },
    acquisition: {
      source: "contribution",
      ownedNote: "Earned by training the 3D AI.",
      lockedNote: "Enable “Help train the 3D AI?” to unlock.",
    },
  },
  {
    id: AURORA_THEME_ID,
    name: "Aurora",
    description: "Polar night: turquoise ribbons over black glass, magenta at the edges.",
    family: "studioforge",
    appearances: ["dark", "light"],
    preview: {
      dark: { bg: "#04080a", panel: "#081215", border: "#1b3a3d", muted: "#8fb3ae", accent: "#2ee6c8", accentAlt: "#ff5cc8" },
      light: { bg: "#f2fbf8", panel: "#ffffff", border: "#c9e6df", muted: "#557a72", accent: "#0f9b7a", accentAlt: "#b62e9a" },
    },
    acquisition: {
      source: "account",
      ownedNote: "Redeemed with your StudioForge account.",
      lockedNote: "Sign in to your StudioForge account to redeem.",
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
