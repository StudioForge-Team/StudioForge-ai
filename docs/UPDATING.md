# Updating StudioForge AI

Two commands. Everything else on this page is detail for when something goes wrong.

```bash
npm run bump     # optional: move the version so two builds are told apart
npm run ship     # typecheck + tests + package + install over this PC's copy + reopen
```

`npm run ship` runs, in order: `typecheck` → `test` → `electron-builder` (writes
`release/StudioForge AI Setup <version>.exe`) → `node scripts/install.mjs`, which stops the installed
copy by full exe path, installs silently, waits for the payload to land, and reopens the app. It
exits non-zero and says which step failed, so a broken change never looks shipped.

## The faster loop while editing

```bash
npm run dev       # Vite watch + Electron, for UI work
npm test          # node:test suite over tests/*.test.mjs, builds the main process first
npm run typecheck
```

Pure logic (tool loop guards, provider mapping, device matrix, sharing) lives in
`electron/*.ts` with a matching file in `tests/`, so most changes can be proven without opening the
app. Anything that touches Roblox itself needs a real Studio: `npm run ship` then use the app.

## Where things live

| Area | File |
| --- | --- |
| Turn loop, tools, approvals, IPC, settings | `electron/main.ts` |
| Studio pairing, reconnects, MCP calls, diagnostics | `electron/roblox.ts` |
| Studio tool set, rules, write approval | `electron/studioTools.ts` |
| Context window behaviour | `electron/contextWindow.ts`, `electron/readBatch.ts` |
| Roblox UI playbook and device matrix | `electron/uiPlaybook.ts`, `electron/devicePass.ts` |
| Studio skills, training packs, captures | `electron/skills.ts`, `electron/training.ts`, `electron/captures.ts` |
| Offline mesh generation, sculpting, textures | `electron/meshGeneratorLocal.ts`, `electron/meshTextures.ts` |
| Renderer (all UI) | `src/` — `App.tsx` is the shell, one panel per file |

## Things worth knowing before you ship

- **The installer is unsigned.** Windows SmartScreen will warn on first run. Nothing in the code
  claims otherwise.
- **No keys travel with the build.** API keys are entered in the app, encrypted with Windows
  DPAPI for the signed-in account, and stored in `%APPDATA%\StudioForge AI\settings.json`. The
  packaged app.asar contains no credentials. A shared key is only shared as a passphrase-locked
  code from the Sharing panel.
- **Silent installs from Git Bash need care.** Git Bash rewrites a bare `/S` into a path, which makes
  the installer open its welcome page and wait. `scripts/install.mjs` avoids this by passing the
  switch through Node; if you ever run the installer by hand, use
  `MSYS2_ARG_CONV_EXCL="*" MSYS_NO_PATHCONV=1 "./release/StudioForge AI Setup <version>.exe" /S`.
- **Verify an update actually landed** by checking the payload's timestamp:
  `ls -la "$LOCALAPPDATA/Programs/StudioForge AI/resources/app.asar"`.
- **Studio behaviour can only be verified in Studio.** The suite covers the MCP protocol against
  `tests/fixtures/fake-studio.mjs`; the live check needs Roblox Studio open with its MCP server on.
