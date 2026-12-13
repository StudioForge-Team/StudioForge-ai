const test = require("node:test");
const assert = require("node:assert/strict");

const { appMenuTemplate, installAppMenu } = require("../dist-electron/appMenu");

function menu(platform) {
  const template = appMenuTemplate(platform, "StudioForge AI");
  const edit = template.find((item) => item.label === "Edit");
  const view = template.find((item) => item.label === "View");
  return { template, edit, view };
}

test("the hidden app menu registers every standard edit shortcut", () => {
  const { edit } = menu("win32");
  const roles = edit.submenu.filter((item) => item.role).map((item) => item.role);
  for (const role of ["undo", "redo", "cut", "copy", "paste", "delete", "selectAll"]) {
    assert.ok(roles.includes(role), `the Edit menu is missing the ${role} role`);
  }
  assert.ok(
    edit.submenu.some((item) => item.role === "redo" && item.accelerator === "Shift+CmdOrCtrl+Z" && item.visible === false),
    "Ctrl+Shift+Z must redo as well as Ctrl+Y",
  );
});

test("the application menu is installed, not just built", () => {
  let installed = null;
  const fake = {
    buildFromTemplate: (template) => ({ template }),
    setApplicationMenu: (menu) => { installed = menu; },
  };
  const menu = installAppMenu(fake, "win32", "StudioForge AI");
  assert.equal(menu, installed, "installAppMenu must hand the built menu to Electron");
  const edit = installed.template.find((item) => item.label === "Edit");
  assert.ok(edit, "the installed menu keeps the Edit section");
});

test("Linux does not duplicate the redo chord it already owns", () => {
  const { edit } = menu("linux");
  assert.equal(
    edit.submenu.some((item) => item.role === "redo" && item.visible === false),
    false,
    "Linux already uses Shift+Ctrl+Z for the redo role default",
  );
});

test("the view menu keeps zoom and fullscreen shortcuts", () => {
  const { view } = menu("win32");
  const roles = view.submenu.filter((item) => item.role).map((item) => item.role);
  for (const role of ["resetZoom", "zoomIn", "zoomOut", "togglefullscreen"]) {
    assert.ok(roles.includes(role), `the View menu is missing the ${role} role`);
  }
});

test("macOS gets the application menu and paste-and-match-style", () => {
  const { template, edit } = menu("darwin");
  assert.equal(template[0].label, "StudioForge AI");
  assert.ok(edit.submenu.some((item) => item.role === "pasteAndMatchStyle"));
});
