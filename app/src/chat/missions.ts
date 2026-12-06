import type { IconName } from "../icons";

export type ChatMission = {
  icon: IconName;
  kicker: string;
  title: string;
  detail: string;
  prompt: string;
};

/** Curated first missions: specific enough to send as-is, varied enough to show the chat's range. */
export const CHAT_MISSIONS: ChatMission[] = [
  {
    icon: "activity",
    kicker: "Debug",
    title: "Find why my game errors",
    detail: "Trace the console, fix the script, then re-run the check.",
    prompt: "Find why my game errors. Read Roblox Studio's console, open the script that threw, inspect the surrounding code, then fix the cause. Re-run the check and tell me exactly what changed.",
  },
  {
    icon: "layers",
    kicker: "Build",
    title: "Build a shop UI for phones",
    detail: "Touch-ready layout, checked at phone and desktop sizes.",
    prompt: "Build a shop UI that works on phones. Inspect my existing interface and theme first, then create a touch-sized shop with clear prices, purchase confirmation and empty/error states. Check it at phone and desktop sizes.",
  },
  {
    icon: "shield",
    kicker: "Audit",
    title: "Review my DataStore code",
    detail: "Check save, retry and failure paths before players lose progress.",
    prompt: "Review my DataStore code for data loss. Find the save/load paths, check retries, session locking and failure handling, and report the risks before changing anything. Then fix the highest-risk issue.",
  },
  {
    icon: "cube",
    kicker: "Create",
    title: "Make a low-poly sword",
    detail: "Generate a textured Roblox mesh and place it in Workspace.",
    prompt: "Create a low-poly sword prop for my game. Match the game's palette, generate a Roblox-ready textured mesh locally, preview it, and insert it into Workspace when it looks right.",
  },
];
