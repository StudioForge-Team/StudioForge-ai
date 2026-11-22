/** Copies text using the app's own clipboard bridge first, then the browser APIs. */
export async function copyText(text: string): Promise<boolean> {
  // Electron's main process owns the real clipboard, so this path also works when the
  // page's clipboard permission is refused (packaged app, no user gesture, etc.).
  try {
    if (window.sf?.clipboard) return await window.sf.clipboard.write(text);
  } catch {
    // Fall through to the browser paths.
  }
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Clipboard permission can be denied; the legacy path still works in Electron.
  }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.top = "-1000px";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  } catch {
    return false;
  }
}
