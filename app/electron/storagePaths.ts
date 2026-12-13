import os from "node:os";
import path from "node:path";

/**
 * Private working storage for training files and model exports.
 *
 * Keeping these under the platform's application-data folder leaves Downloads for the user's own
 * files. The app still watches Downloads for files shared from another PC, but it never creates its
 * folders there.
 */
export const studioForgeRoot = (
  platform: NodeJS.Platform = process.platform,
  home: string = os.homedir(),
): string => {
  if (platform === "darwin") {
    return path.join(home, "Library", "Application Support", "StudioForge");
  }
  return path.join(process.env.LOCALAPPDATA || path.join(home, "AppData", "Local"), "StudioForge");
};

export const trainerDir = (): string => path.join(studioForgeRoot(), "trainer");
export const importsDir = (): string => path.join(studioForgeRoot(), "imports");
export const trainingDataDir = (): string => path.join(studioForgeRoot(), "data");
export const contributeDir = (): string => path.join(studioForgeRoot(), "contribute");
export const forgeDir = (): string => path.join(studioForgeRoot(), "forge");
export const downloadsDir = (): string => path.join(os.homedir(), "Downloads");
