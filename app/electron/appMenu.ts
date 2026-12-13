/**
 * Standard application menu for StudioForge. The menu bar stays hidden on Windows and Linux,
 * but its roles still register the usual edit keys: Ctrl+Z, Ctrl+Y, Ctrl+X, Ctrl+C, Ctrl+V,
 * Ctrl+A and Delete. Without this menu Electron has no edit accelerators at all.
 */
import type { MenuItemConstructorOptions } from "electron";

type MenuApi<T> = {
  buildFromTemplate: (template: MenuItemConstructorOptions[]) => T;
  setApplicationMenu: (menu: T) => void;
};

/** Build and install the menu with the caller's Electron Menu API (injectable for tests). */
export function installAppMenu<T>(
  api: MenuApi<T>,
  platform: NodeJS.Platform = process.platform,
  appName = "StudioForge AI",
): T {
  const menu = api.buildFromTemplate(appMenuTemplate(platform, appName));
  api.setApplicationMenu(menu);
  return menu;
}

export function appMenuTemplate(
  platform: NodeJS.Platform = process.platform,
  appName = "StudioForge AI",
): MenuItemConstructorOptions[] {
  const isMac = platform === "darwin";
  const template: MenuItemConstructorOptions[] = [];

  if (isMac) {
    template.push({
      label: appName,
      submenu: [
        { role: "about" },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { role: "quit" },
      ],
    });
  }

  const edit: MenuItemConstructorOptions[] = [
    { role: "undo" },
    { role: "redo" },
    // Windows redo defaults to Ctrl+Y. Register the other common chord too; it stays hidden
    // because the menu bar is hidden and one Redo row is enough when Alt shows the menu.
    // Linux already uses Shift+Ctrl+Z as the redo role default, so only Windows needs this.
    ...(platform === "win32" ? [{ role: "redo" as const, accelerator: "Shift+CmdOrCtrl+Z", visible: false }] : []),
    { type: "separator" },
    { role: "cut" },
    { role: "copy" },
    { role: "paste" },
    ...(isMac ? [{ role: "pasteAndMatchStyle" as const }] : []),
    { role: "delete" },
    { type: "separator" },
    { role: "selectAll" },
  ];
  template.push({ label: "Edit", submenu: edit });

  template.push({
    label: "View",
    submenu: [
      { role: "resetZoom" },
      { role: "zoomIn" },
      { role: "zoomOut" },
      { type: "separator" },
      { role: "togglefullscreen" },
    ],
  });

  return template;
}
