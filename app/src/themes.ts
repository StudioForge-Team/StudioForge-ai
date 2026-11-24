export const DEFAULT_THEME_ID = "studioforge-default" as const;
export const OG_THEME_ID = "studioforge-og" as const;
export const CLASSIC_THEME_ID = "studioforge-classic" as const;
export const CLASSIC_GOLD_THEME_ID = "studioforge-classic-gold" as const;
export const AURORA_THEME_ID = "studioforge-aurora" as const;
export const EMBER_THEME_ID = "studioforge-ember" as const;
export const NEBULA_THEME_ID = "studioforge-nebula" as const;
export const AURUM_THEME_ID = "studioforge-aurum" as const;
export const LAUREL_THEME_ID = "studioforge-laurel" as const;
export const ARGENT_THEME_ID = "studioforge-argent" as const;
export const BRONZE_THEME_ID = "studioforge-bronze" as const;

export type ThemeId =
  | typeof DEFAULT_THEME_ID
  | typeof OG_THEME_ID
  | typeof CLASSIC_THEME_ID
  | typeof CLASSIC_GOLD_THEME_ID
  | typeof AURORA_THEME_ID
  | typeof EMBER_THEME_ID
  | typeof NEBULA_THEME_ID
  | typeof AURUM_THEME_ID
  | typeof LAUREL_THEME_ID
  | typeof ARGENT_THEME_ID
  | typeof BRONZE_THEME_ID;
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
  | { source: "account"; ownedNote: string; lockedNote: string }
   /** Unlocked with a signed donation code; `minTotal` is the cumulative donation in USD. */
  | { source: "sponsor"; minTotal: number; ownedNote: string; lockedNote: string }
  /** Earned by finishing in the top three of a monthly donations leaderboard. */
  | { source: "leaderboard"; place: 1 | 2 | 3; ownedNote: string; lockedNote: string };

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
  {
    id: EMBER_THEME_ID,
    name: "Ember",
    description: "Copper light and rose heat over warm charcoal. Donation preset.",
    family: "studioforge",
    appearances: ["dark", "light"],
    preview: {
      dark: { bg: "#120a08", panel: "#1a0f0b", border: "#4a2a1d", muted: "#c2a292", accent: "#ff9d5c", accentAlt: "#ff5f7e" },
      light: { bg: "#fff7f1", panel: "#fffdfa", border: "#ecd8c8", muted: "#7a6157", accent: "#c2410c", accentAlt: "#d6336c" },
    },
    acquisition: {
      source: "sponsor",
      minTotal: 1,
      ownedNote: "Unlocked by your donation. Thank you.",
      lockedNote: "Donate any amount to unlock.",
    },
  },
  {
    id: NEBULA_THEME_ID,
    name: "Nebula",
    description: "Deep-space indigo with cyan and violet nebula light. $50 donation preset.",
    family: "studioforge",
    appearances: ["dark", "light"],
    preview: {
      dark: { bg: "#070512", panel: "#0d0a1c", border: "#2a2350", muted: "#a49cc9", accent: "#7dd3fc", accentAlt: "#c084fc" },
      light: { bg: "#f6f4ff", panel: "#ffffff", border: "#ded7f5", muted: "#6a628c", accent: "#4338ca", accentAlt: "#9333ea" },
    },
    acquisition: {
      source: "sponsor",
      minTotal: 50,
      ownedNote: "Unlocked by your $50+ donation. Thank you.",
      lockedNote: "Donate $50 or more in total to unlock.",
    },
  },
  {
    id: AURUM_THEME_ID,
    name: "Aurum",
    description: "Black glass, gold hairlines and a slow gold sheen. $100 donation preset.",
    family: "studioforge",
    appearances: ["dark", "light"],
    preview: {
      dark: { bg: "#080706", panel: "#12100c", border: "#4c3c1e", muted: "#b9a888", accent: "#f3c969", accentAlt: "#b98a2e" },
      light: { bg: "#fbf7ee", panel: "#fffdf7", border: "#e4d6b6", muted: "#6f6047", accent: "#8a5f16", accentAlt: "#b98a2e" },
    },
    acquisition: {
      source: "sponsor",
      minTotal: 100,
      ownedNote: "Unlocked by your $100+ donation. Thank you.",
      lockedNote: "Donate $100 or more in total to unlock.",
    },
  },
  {
    id: LAUREL_THEME_ID,
    name: "Laurel",
    description: "Champion green with champagne gold. Monthly donations #1.",
    family: "studioforge",
    appearances: ["dark", "light"],
    preview: {
      dark: { bg: "#07100b", panel: "#0c1810", border: "#24402c", muted: "#9db9a4", accent: "#e8c173", accentAlt: "#7ad69b" },
      light: { bg: "#f5faf4", panel: "#ffffff", border: "#d5e5d3", muted: "#5c6f5e", accent: "#3f7d52", accentAlt: "#a67c24" },
    },
    acquisition: {
      source: "leaderboard",
      place: 1,
      ownedNote: "Awarded for finishing #1 on a monthly donations leaderboard.",
      lockedNote: "Finish #1 on a monthly donations leaderboard to earn this.",
    },
  },
  {
    id: ARGENT_THEME_ID,
    name: "Argent",
    description: "Silver-blue graphite. Monthly donations #2.",
    family: "studioforge",
    appearances: ["dark", "light"],
    preview: {
      dark: { bg: "#080b11", panel: "#0f141c", border: "#2a3442", muted: "#9aa7b7", accent: "#cbd5e1", accentAlt: "#93c5fd" },
      light: { bg: "#f5f7fa", panel: "#ffffff", border: "#d9e0e8", muted: "#5b6675", accent: "#64748b", accentAlt: "#2563eb" },
    },
    acquisition: {
      source: "leaderboard",
      place: 2,
      ownedNote: "Awarded for finishing #2 on a monthly donations leaderboard.",
      lockedNote: "Finish #2 on a monthly donations leaderboard to earn this.",
    },
  },
  {
    id: BRONZE_THEME_ID,
    name: "Bronze",
    description: "Copper and espresso. Monthly donations #3.",
    family: "studioforge",
    appearances: ["dark", "light"],
    preview: {
      dark: { bg: "#120c08", panel: "#1a120c", border: "#4a2f1c", muted: "#c0a184", accent: "#e0a06a", accentAlt: "#b87333" },
      light: { bg: "#fdf6ef", panel: "#fffdf9", border: "#e7d3bd", muted: "#7a6452", accent: "#9a5b25", accentAlt: "#b87333" },
    },
    acquisition: {
      source: "leaderboard",
      place: 3,
      ownedNote: "Awarded for finishing #3 on a monthly donations leaderboard.",
      lockedNote: "Finish #3 on a monthly donations leaderboard to earn this.",
    },
  },
];

export function leaderboardThemeForPlace(place: number): ThemeId | null {
  if (place === 1) return LAUREL_THEME_ID;
  if (place === 2) return ARGENT_THEME_ID;
  if (place === 3) return BRONZE_THEME_ID;
  return null;
}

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
