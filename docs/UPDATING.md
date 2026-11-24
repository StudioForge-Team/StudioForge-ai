# Updating StudioForge AI

Two commands on Windows. Everything else on this page is detail for when something goes wrong.

The Windows installer is always `StudioForge.Installer.exe`; a version bump does not change the
artifact name. The installed application is still StudioForge AI.

The macOS build is produced by `.github/workflows/macos-release.yml` and installed from the
`.dmg`; see the README for its unsigned first-launch and manual-update steps. The Windows-only
`npm run ship` loop below does not apply on a Mac.

```bash
npm run bump     # optional: move the internal version so two builds are told apart
npm run ship     # typecheck + tests + package + install over this PC's copy + reopen
```

On Windows, `npm run ship` runs, in order: `typecheck` → `test` → `electron-builder` (writes
`release/StudioForge.Installer.exe`) → `node scripts/install.mjs`, which stops the installed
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
app. Anything that touches Roblox itself needs a real Studio: on Windows, `npm run ship`; on macOS,
`npm start` builds and opens the app.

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

## Publishing a trained model to other users

Local contribution training never uploads anything. The packaged contribution pass is
Windows-only; the publisher below can also be run from a Mac with an explicit `--model` path. To
deliberately send a trained model to every install, a maintainer runs:

```bash
npm run publish:model                              # dry run against main
npm run publish:model -- --write                   # commit own-model.json + manifest.json to main
npm run publish:model -- --release                 # dry run against the live Release
npm run publish:model -- --release --write         # replace the live Release assets
npm run publish:watch:install                      # Windows: start automatically at login
```

It reads the newest local model by default (`--model <path>` overrides it), validates the weights,
strips prompts, paths and timestamps from the metadata, and refuses a candidate that is not at least
500 steps newer or measurably better on held-out IoU. The public text model and silhouette field are
left alone. `--write` needs `STUDIOFORGE_PUBLISH_TOKEN`/`GITHUB_TOKEN` with Contents write access, or
a github.com credential in git's credential helper.

The automatic publisher (`scripts/auto-publish-trained-data.mjs`) watches only the trainer's and
contribution loop's own output. Every improved export replaces `own-model.json` and `manifest.json`
on the live GitHub Release; the text model and silhouette field stay as they are. Using the Release
instead of a new commit per pass keeps the data feed current without growing Git history. Installs
check that Release first and install the newest model on their next launch. It runs only on a
machine that has GitHub write credentials; ordinary installs never upload, they only sync.
`publish:watch:remove` removes the login shortcut; the watcher itself uses a named-pipe lock so two
copies on one PC cannot publish at once.

### Multiple trainers at once

Each PC that should publish needs repo write access, a checkout of this project, Node, and:

```bash
npm run publish:watch:install
```

The publisher takes a repo-side lock (`studioforge-publish-lock`) before reading the live release.
If two trainers finish together, the second waits, then compares against the first trainer's model
instead of overwriting it. Only a candidate that still passes the quality gate is published. If a
publisher crashes, the lock expires after fifteen minutes. Ordinary installs do not take the lock or
publish. `npm run publish:watch` runs the watcher in the foreground for diagnostics.

## Things worth knowing before you ship

- **The Windows installer is unsigned.** Windows SmartScreen will warn on first run. Nothing in
  the code claims otherwise.
- **The macOS build is unsigned.** Gatekeeper blocks the first launch until the user right-clicks
  the app and chooses Open. Squirrel.Mac also refuses to apply an unsigned update, so macOS
  updates are the manual `.dmg` replacement described in the README.
- **No keys travel with the build.** API keys are entered in the app and encrypted with the OS
  keychain (Windows DPAPI, macOS Keychain). On Windows the settings file is
  `%APPDATA%\StudioForge AI\settings.json`; on macOS it is
  `~/Library/Application Support/StudioForge AI/settings.json`. The packaged app.asar contains no
  credentials. A shared key is only shared as a passphrase-locked code from the Sharing panel.
- **Silent installs from Git Bash need care (Windows).** Git Bash rewrites a bare `/S` into a path, which makes
  the installer open its welcome page and wait. `scripts/install.mjs` avoids this by passing the
  switch through Node; if you ever run the installer by hand, use
  `MSYS2_ARG_CONV_EXCL="*" MSYS_NO_PATHCONV=1 "./release/StudioForge.Installer.exe" /S`.
- **Verify a Windows update actually landed** by checking the payload's timestamp:
  `ls -la "$LOCALAPPDATA/Programs/StudioForge AI/resources/app.asar"`.
- **Studio behaviour can only be verified in Studio.** The suite covers the MCP protocol against
  `tests/fixtures/fake-studio.mjs`; the live check needs Roblox Studio open with its MCP server on.
