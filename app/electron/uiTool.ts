import { UI_KINDS, buildUiCode, type UiBuildOptions } from "./uiBuilder";

/** A complete ScreenGui, authored by the app rather than hand-written by the model. */
export const AI_UI_TOOL_NAME = "build_ui";

export const AI_UI_TOOL_DEF = {
  type: "function" as const,
  function: {
    name: AI_UI_TOOL_NAME,
    description:
      "Create and insert a polished, responsive Roblox ScreenGui into StarterGui. Use this instead of writing raw UI code when the user asks for a HUD, menu, shop, inventory, settings screen, dialogue, leaderboard or generic panel. The app owns the visual system: rounded surfaces, theme tokens, safe insets, 44px touch targets, responsive sizing, scrolling lists, hover/press/focus states, gamepad selection, working toggles and sliders, and demo button feedback. Supply the content and items; do not write Luau for the layout. The result is inserted into Studio, so this is a write and follows the approval setting. Demo values are local and must be connected to server-authoritative systems before they affect the game.",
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
        items: {
          type: "array",
          description: "Up to 12 rows or cards. For shop: label, detail, value (price). For inventory: label, detail, value (status). Settings: control toggle/slider and value ('On', 'Off' or '65%'). Leaderboard: label, detail, value (score). HUD: label and value percent.",
          items: {
            type: "object",
            properties: {
              label: { type: "string", description: "Item, stat, setting or player name." },
              detail: { type: "string", description: "Short supporting text." },
              value: { type: "string", description: "Price, score, status or percent." },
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
