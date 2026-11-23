# StudioForge AI

Electron desktop app: an AI assistant that drives Roblox Studio through an MCP bridge.
The main process owns the chat turn loop, the model providers and every Studio tool; the
renderer is a React UI that only streams events over IPC.

## Standing rules for this project

- Do not build, edit or clean up the Roblox game. The deliverable here is StudioForge AI itself.
- Only touch Roblox Studio when the user explicitly asks for Studio work in that turn.
- Never generate content with Roblox's own AI (Studio AI material/mesh tools, Assistant).
  Asset tools on this machine are local and offline-first on purpose.

## Release naming and update log

- This release is **StudioForge**. Do not use a version number in the installer filename or the
  release-log label. The next release becomes **The Next Update** only after the user names it.
- The installer artifact is `release/StudioForge Installer.exe`.
- Keep one bundled release-log entry, for StudioForge. Do not add another update-log entry until
  the user names the next update.
- The GitHub landing page lives on the `installer` branch. Keep it in sync with the installer and
  release whenever the product page or download changes.
- The release page is frozen after shipping: do not rewrite its release title, date, tags or app
  highlights unless the user explicitly asks. It shows only the release and its highlights, not
  updater activity, and has a Release history button for older entries.
- After packaging a new installer, remove the older installers from `release/` and old local
  test installers from `artifacts/`.

## Commands

| Task | Command |
| --- | --- |
| Typecheck both projects | `npm run typecheck` |
| Full test suite | `npm test` (compiles `electron/` first) |
| One test file | `npm run build:electron && node --test tests/toolLoopGuard.test.mjs` |
| Build renderer + main | `npm run build` |
| Dev app | `npm run dev` |
| Package installer | `npm run package` |
| Typecheck, test, package, install over the local copy, reopen | `npm run ship` |

Tests are plain `node:test` files in `tests/*.mjs` that import the compiled `dist-electron/*.js`,
so run `build:electron` before a focused test run. `npm test` already does.

## Layout

- `electron/main.ts` — app entry, IPC, and `runTurn`: the streaming tool loop, approvals,
  write recovery, turn ending.
- `electron/chatStream.ts` — provider SSE parsing, tool-call assembly, truncation detection.
- `electron/toolLoopGuard.ts` — loop limits, stall/failure correction, write-recovery state,
  and the prompts sent when a reply is cut off or ends without doing the work.
- `electron/studioTools.ts` — Studio tool catalog plus argument and scene-path normalization.
- `electron/roblox.ts` — MCP client for Roblox Studio (`callStudioTool`, target selection).
- `electron/uiBuilder.ts`, `uiPlaybook.ts`, `training.ts`, `devicePass.ts`, `skills.ts` — prompt
  packs and generators injected per turn.
- `electron/mesh*.ts`, `rigTool.ts`, `image*.ts`, `sound*.ts` — local asset generation tools.
- `src/` — React renderer (`App.tsx`, `glb.ts`); `tests/` — node:test suites.

## Invariants

- A Studio write is not "done" until it has been read back; a read-back is not a playtest, and
  the reply must say which one it is.
- Never retry a write blindly. `WriteRecoveryGuard` records uncertain writes and every later
  write is blocked until a read inspects the result.
- A turn must not end on a description of work it did not do. Cut-off replies after a write
  continue with tools, not prose (`continuationPrompt`).
- Tool output is bounded (`clampToolOutput`); ask for focused sections instead of dumping trees.
- Keep dependencies and the lockfile as they are unless a feature genuinely needs one.

## Changing a rule

Add a bullet under "Standing rules". Write instructions that say what to do, not just what to
avoid, and keep this file short enough to read at the start of every session.
