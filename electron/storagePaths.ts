import os from "node:os";
import path from "node:path";

/**
 * Private working storage for training files and model exports.
 *
 * Keeping these under LocalAppData leaves Downloads for the user's own files. The app still
 * watches Downloads for files shared from another PC, but it never creates its folders there.
 */
export const studioForgeRoot = (): string =>
  path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "StudioForge");

export const trainerDir = (): string => path.join(studioForgeRoot(), "trainer");
export const importsDir = (): string => path.join(studioForgeRoot(), "imports");
export const trainingDataDir = (): string => path.join(studioForgeRoot(), "data");
export const contributeDir = (): string => path.join(studioForgeRoot(), "contribute");
export const downloadsDir = (): string => path.join(os.homedir(), "Downloads");
