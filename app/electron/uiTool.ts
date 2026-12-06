import { UI_KINDS, UI_STYLES, buildUiCode, type UiBuildOptions } from "./uiBuilder";

/** A complete ScreenGui, authored by the app rather than hand-written by the model. */
export const AI_UI_TOOL_NAME = "build_ui";

export const AI_UI_TOOL_DEF = {
  type: "function" as const,
  function: {
    name: AI_UI_TOOL_NAME,
    description:
      "Create and insert a polished, responsive Roblox ScreenGui into StarterGui. Use this instead of writing raw UI code when the user asks for a HUD, menu, shop, inventory, settings screen, dialogue, leaderboard or generic panel. The app owns the visual system: a real title-screen menu, icon-led headers, theme tokens, clean/bold art direction, category tabs, safe insets, 44px touch targets, responsive cards, scrolling lists, item icons, rarity colours, equipped badges, item progress bars, top-three leaderboard medals, hover/press/gamepad focus rings, selection restore, de-duplicated actions, working toggles and sliders, readable disabled variants for unavailable actions, and demo feedback. Supply the player's content, items and honest action names, and mark genuinely unavailable actions with disabled plus a short disabledReason; do not write Luau for the layout. The result is inserted into Studio, so this is a write and follows the approval setting. Demo values are local and must be connected to server-authoritative systems before they affect the game. Replace every sample label and action with the request's real content before calling the screen finished.",
    parameters: {
      type: "object",
      properties: {
        kind: {
          type: "string",
          enum: UI_KINDS,
          description:
            "hud = in-game vitals/hotbar; menu = title/start menu; shop = buy list; inventory = item grid; settings = toggles and sliders; dialog = speaker box with choices; leaderboard = ranked list; panel = generic info/action panel.",
        },
        title: {
          type: "string",
          description: "The screen title or speaker name. Keep it under 64 characters.",
        },
        subtitle: {
          type: "string",
          description: "A short supporting line under the title. Under 140 characters.",
        },
        message: {
          type: "string",
          description: "Optional body copy, objective or dialogue text (under 600 characters). Useful for dialog, panel and menu.",
        },
        accent: {
          type: "string",
          description: "Optional six-digit hex accent colour, e.g. #5B8CFF. Defaults to a clear blue.",
        },
        theme: {
          type: "string",
          enum: ["dark", "light"],
          description: "Surface theme. Defaults to dark.",
        },
        style: {
          type: "string",
          enum: UI_STYLES,
          description: "Art direction. clean = restrained, product-like; bold = larger radii, thicker accent outlines, gradient panels/cards and a slightly stronger hover for playful, big-budget game front-ends. Defaults to clean.",
        },
        tabs: {
          type: "array",
          description: "Optional category bar for shop, inventory, settings, leaderboard or panel (up to 5 labels). Assign each item to one with item.tab. Q/E and gamepad bumpers switch tabs in the demo. A title screen, dialogue and HUD ignore tabs.",
          items: { type: "string" },
        },
        disabledActions: {
          type: "array",
          description: "Optional dialogue choice or footer action labels that are visible but currently unavailable, e.g. a gated exit or an invite that needs a linked account. They render with the disabled fill, border and ink and cannot be clicked or focused.",
          items: { type: "string" },
        },
        items: {
          type: "array",
          description: "Up to 12 rows or cards. For shop: label, detail, value (price). For inventory: label, detail, value (status); use rarity or begin detail with Common, Rare, Epic or Legendary; use value 'Equipped' for a check badge. Settings: control toggle/slider and value ('On', 'Off' or '65%'). Leaderboard: label, detail, value (score); the top three ranks get medals. HUD: label and value percent. Menu: items become compact info rows under the message. Use icon for a 1–2 character glyph when it genuinely helps recognition; use progress for a 0–100 meter.",
          items: {
            type: "object",
            properties: {
              label: { type: "string", description: "Item, stat, setting or player name." },
              detail: { type: "string", description: "Short supporting text." },
              value: { type: "string", description: "Price, score, status or percent." },
              icon: { type: "string", description: "Optional 1–2 character glyph, e.g. ⚔, ✦, ★. The first letter is used when omitted." },
              rarity: {
                type: "string",
                enum: ["common", "uncommon", "rare", "epic", "legendary"],
                description: "Optional explicit rarity; otherwise read from the start of detail.",
              },
              progress: {
                type: "number",
                description: "Optional 0–100 progress meter for a quest, pass, stock or objective row.",
              },
              tab: {
                type: "string",
                description: "Category label from tabs. Items with no match appear on the first tab.",
              },
              disabled: {
                type: "boolean",
                description: "Use when the item's action is genuinely unavailable: unaffordable, locked, sold out or not applicable. The action renders disabled and is removed from gamepad focus. Do not use it to hide a working action.",
              },
              disabledReason: {
                type: "string",
                description: "Short reason shown on a disabled action, e.g. 'Not enough' or 'Locked'. Under 24 characters.",
              },
              control: {
                type: "string",
                enum: ["none", "toggle", "slider", "button"],
                description: "Settings only. Defaults to toggle for settings rows.",
              },
            },
            required: ["label"],
          },
        },
        actions: {
          type: "array",
          description:
            "Up to four buttons. For dialog these are the choices; for HUD they are hotbar abilities; elsewhere they are footer actions. Do not invent purchases or rewards; leave the action names honest.",
          items: { type: "string" },
        },
      },
      required: ["kind", "title"],
    },
  },
};

export function prepareUiBuild(args: Record<string, unknown>): ReturnType<typeof buildUiCode> {
  return buildUiCode(args as UiBuildOptions);
}
