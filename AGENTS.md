# AGENTS.md — StudioForge AI agent memory

> **Read this first.** It records the owner's vocabulary, exactly what each "popup" means,
> what the Downloads admin page is, how the app responds to it, and how to build, test and
> change it without guessing.
>
> Current as of **2026-11-24**. If a request uses one of the phrases below, use the canonical
> meaning here. Only ask when the phrase is genuinely ambiguous after checking this file.

## 1. The owner's dictionary

| What the owner says | What it actually means | What to do |
| --- | --- | --- |
| "my admin thing in downloads" / "the admin thing" | Usually `C:\Users\J9smi\Downloads\studioforge-popup-admin.html`, the popup controller. In a backend/email context it may mean `studioforge-online-check.html`, the service checker. | For popups, use the popup admin. Do not confuse it with the service checker. |
| "the three popups" / "them" / "the ones I said" | The sign-in prompt, the contribution prompt, and the update window. | Never add a fourth popup to the controls unless asked. |
| "sign-in popup" / "the popup that takes you to the sign-in thing" / "the popup you thought was a popup" | The **"Save your progress"** account prompt: the account card in Settings and the `SaveProgressDialog` it opens. It includes the email-code/password intro when signed out. It is not the signed-in account view and not an automatic launch modal. | The switch hides/shows the **account card**. The **Show sign-in** button opens the actual dialog. |
| "contribution" / "the 3D AI one" / "help train" | The occasional **"Help train the 3D AI?"** modal (`ContributionPrompt`). | The switch suppresses scheduled asks. **Show prompt** forces it open. |
| "the updating one" / "update popup" / "update window" | The launcher-style **UpdateBanner** overlay (available / downloading / ready / installing). It is **not** the "App updates" card in Settings. | The switch hides the overlay. **Show update** opens a safe preview. |
| "toggle them" / "turn them off" | Flip the three local on/off flags from the HTML page. | Switches use `studioforge-admin://set?...`. |
| "show it" / "trigger it" / "test it" | Force one popup open right now, even if its switch is off. | Use the Show buttons; they bypass the flags for testing. |
| "build another for triggers/testing" | Build the external HTML control page, not an admin screen inside the app. | Keep the UI in Downloads. |
| "don't build it into the app" | No Admin tab, no in-app popup control panel. The app only needs the protocol listener and flags. | Do not add an AdminPanel/Settings tab for this. |
| "in downloads" | `C:\Users\J9smi\Downloads`. | Do not put the admin HTML in the repo unless asked. |

Other files in Downloads are unrelated unless the owner says otherwise: `Admin Tred.png`,
`minecraft_fixed - Copy.html`, `New Text Document (4).html`, and the game installers are not
StudioForge admin tools.

## 2. The three popups, exactly

### 2.1 Sign-in prompt

- **UI name:** "Save your progress".
- **Source:** `app/src/AccountCard.tsx` renders the Settings card and owns the
  `SaveProgressDialog` (`app/src/SaveProgressDialog.tsx`).
- **Normal behavior:** It is a discoverable card in **Settings → Account**, not an automatic
  modal. The card button opens the dialog. Signed out, the dialog shows "Email me a sign-in
  code" and "Use an email and password". Signed in, the same dialog shows account status,
  save controls and sign-out.
- **Admin flag:** `showSignInPrompt` (default `true`). Off hides the account card. It does not
  prevent the dialog from being opened by the admin Show trigger.
- **Show trigger:** App switches to Settings and opens the `SaveProgressDialog`.
- **Caveat:** The owner's account is signed in, so **Show sign-in** shows the account view, not
  the signed-out email form. Do not sign out just to test the intro unless the owner asks.
- **Caveat:** Switching the sign-in flag off while the dialog is already open does not close the
  dialog; it only hides the card. This is intentional so an in-progress sign-in is not interrupted.

### 2.2 Contribution prompt

- **UI name:** "Help train the 3D AI?".
- **Source:** `app/src/ContributionPrompt.tsx`.
- **Normal behavior:** An optional modal that becomes eligible around 45–75 minutes after
  launch, waits for a quiet focused moment, and appears at most once every 14 days. It never
  changes contribution settings by itself.
- **Admin flag:** `showContributionPrompt` (default `true`). Off suppresses scheduled asks and
  closes an open prompt.
- **Existing secondary control:** `showTips` (Settings → Popups → Helpful tips) also suppresses
  this prompt. Either flag being off is enough. Turning the admin switch on does not override
  **Helpful tips** being off.
- **Show trigger:** App switches to chat and forces the prompt open, bypassing timing, quiet
  checks and the admin flag. It does not enable real contribution.

### 2.3 Update window

- **UI name:** the launcher-style "Downloading Update" / "Update Ready" window.
- **Source:** `app/src/UpdateBanner.tsx`.
- **Normal behavior:** Shows the real updater status for available, downloading, ready or
  installing phases. It is separate from **Settings → App updates** (`UpdateCard`), which still
  works when the overlay is hidden.
- **Admin flag:** `showUpdatePopup` (default `true`). Off hides the real overlay. Updates can
  still be checked from Settings.
- **Show trigger:** Opens a **safe preview** at 42% downloading. It has a **Close preview**
  button and cannot install anything. The Release button still opens the normal release log,
  which is safe.
- **Caveat:** Switching the update flag off hides the real window and closes the preview. It
  does not cancel a real download.

### 2.4 Donation prompt and support area

`SponsorPrompt` (`app/src/Sponsor.tsx`) is a small corner card, not a modal, and it is **not** one
of the three admin-controlled popups. It registers one launch per session, waits until the third
launch and roughly 22–30 minutes into a session, then shows only while chat is idle, the window is
focused and no other dialog is open. "Maybe later" suppresses it for 45 days; "Don't ask again" is
permanent. The quiet permanent surface is `SponsorCard` at the bottom of Settings → Settings, with
one optional card and no counters.

Both use `SPONSOR_URL` from `app/src/sponsorConfig.ts`
(`https://github.com/sponsors/StudioForge-Team`). Styling lives in `app/src/sponsor.css`.
`.github/FUNDING.yml` adds the repo Sponsor button.

**Status:** the GitHub Sponsors profile is not enrolled yet; until the owner completes GitHub's
bank/tax enrollment, that URL redirects to the organisation profile.

**Donations and leaderboards:** the saved total lives in `sf.sponsor.total.v1`, with a local receipt
ledger in `sf.donation.history.v1` and monthly awards in `sf.donation.awards.v1`. `DonationsPanel`
(sidebar → Donations) shows the total, month amount, history and code redemption; `LeaderboardsPanel`
(sidebar → Leaderboards) hosts the contribution board, the training name editor and the local
most-donated board. A `donation-status.json` file is written under the contribute folder (and read
from Downloads when shared) to feed that board without a server. Category presets (Patron for
donations, Artisan for training) are monthly: the boards are read once, on the first check after a
month closes, and the top three then unlock that board's preset permanently; a rank held mid-month
awards nothing. The last recorded month lives in `sf.leaderboard.period.v1` and the rule in
`pendingMonthClose` (`app/electron/leaderboardPeriod.ts`). This is per-PC ranking: without a server
it only sees status files copied onto the machine.

**Owner presets:** `app/electron/ownerAccess.ts` grants the owner account every preset by
matching a SHA-256 of the signed-in email. It is an overlay in `App.tsx`; never write all themes
into the normal local ownership record or cloud save, or other accounts would inherit them.

**Donation themes:** Ember (any amount), Nebula ($50 total) and Aurum ($100 total) live in
`app/src/themes.ts` and are styled by `app/src/theme-sponsor.css`. Codes are signed offline with
ECDSA P-256 and verified in the renderer with WebCrypto, so they need no account, network or
GitHub API. Each code id is remembered in `sf.sponsor.redeemed.v1` after it is used, so the same
code is rejected on that PC; this is per-install enforcement (clearing site data resets it), and a
fresh code for a higher total still upgrades the tier:

```bash
npm run sponsor:keygen                                  # once; writes app/.sponsor-key.json (gitignored, back it up)
npm run sponsor:code -- --github <user> --total 50     # after a donation; prints SF1....
```

`sponsor:keygen` prints the public key for `SPONSOR_PUBLIC_KEY` in `app/src/sponsorAccess.ts`.
Losing the private key only prevents minting new codes for the shipped public key; codes already
issued keep working. `npm test` covers code round-trip, tampering and wrong-key rejection.

## 3. The Downloads popup admin

**Path:** `C:\Users\J9smi\Downloads\studioforge-popup-admin.html`

This is the owner's "admin thing" for popups. It is a single self-contained HTML file. It uses
only local `studioforge-admin://` links: no network, no account, no server.

### 3.1 How the owner uses it

1. Double-click the file in Downloads.
2. If Windows/Chrome/Edge asks **"Open StudioForge AI?"**, choose **Open**.
3. Flip a switch to enable/disable that popup, or press **Show** to display it for testing.
4. **Turn all on** restores all three flags.
5. The app can be open or closed. If closed, a link launches it; if open, the same link focuses
   the existing window.

### 3.2 Controls and commands

| Control | Command | Effect |
| --- | --- | --- |
| Sign-in switch on | `studioforge-admin://set?popup=signin&enabled=1` | Shows the account card again. |
| Sign-in switch off | `studioforge-admin://set?popup=signin&enabled=0` | Hides the "Save your progress" card. |
| Show sign-in | `studioforge-admin://show?popup=signin` | Opens Settings and the account/sign-in dialog. |
| Contribution switch on | `studioforge-admin://set?popup=contribution&enabled=1` | Re-allows scheduled contribution asks. |
| Contribution switch off | `studioforge-admin://set?popup=contribution&enabled=0` | Suppresses/closes the contribution prompt. |
| Show prompt | `studioforge-admin://show?popup=contribution` | Forces the "Help train the 3D AI?" modal open. |
| Update switch on | `studioforge-admin://set?popup=update&enabled=1` | Re-allows the real update overlay. |
| Update switch off | `studioforge-admin://set?popup=update&enabled=0` | Hides the real overlay and any preview. |
| Show update | `studioforge-admin://show?popup=update` | Opens the safe 42% preview; use **Close preview**. |

The page remembers its switch positions in `localStorage` under `sf.popupAdmin.v1`. The **app**
stores the real flags; the page does not read them back. If the app flags are changed another
way, the page can be stale — re-set the switches in the page if needed.

### 3.3 What it is not

- It is **not** `studioforge-online-check.html`. That older page checks Supabase auth, email
  delivery and the `save_chats` / `save_state` tables. It is a diagnostics page, not the popup
  controller.
- It is **not** an in-app admin panel. The app deliberately has no Admin tab or popup-control
  screen. Do not add one.
- It is **not** a remote/cloud control. The flags are local to this PC.

## 4. How the app implements the admin page

### 4.1 End-to-end flow

1. The HTML anchor is clicked.
2. Windows resolves `studioforge-admin://` through
   `HKCU\Software\Classes\studioforge-admin\shell\open\command`.
3. The registered executable starts with the URL as an argument, or the running app receives it
   through Electron's `second-instance` event.
4. `app/electron/main.ts` validates the URL with `parseAdminCommand`.
5. The main process sends an `admin:command` IPC message to the renderer, focusing/restoring the
   window first. A command arriving during startup is queued until `did-finish-load`.
6. `app/electron/preload.ts` queues commands until React subscribes, then delivers them through
   `window.sf.admin.onCommand`.
7. `app/src/App.tsx` either:
   - increments the relevant Show signal, or
   - calls `window.sf.settings.setPopup` and dispatches `sf:popup-flags` so open surfaces react.

### 4.2 Protocol grammar

Only these forms are accepted. Case matters.

```text
studioforge-admin://show?popup=signin
studioforge-admin://show?popup=contribution
studioforge-admin://show?popup=update
studioforge-admin://set?popup=signin&enabled=0
studioforge-admin://set?popup=signin&enabled=1
studioforge-admin://set?popup=contribution&enabled=0
studioforge-admin://set?popup=contribution&enabled=1
studioforge-admin://set?popup=update&enabled=0
studioforge-admin://set?popup=update&enabled=1
```

Unknown actions, popup names, or `enabled` values are ignored. There is no arbitrary command or
file access.

### 4.3 Settings and flags

| UI name | `Stored` field | Default | `settings:get` key |
| --- | --- | --- | --- |
| Sign-in | `showSignInPrompt` | on | `showSignInPrompt` |
| Contribution | `showContributionPrompt` | on | `showContributionPrompt` |
| Update | `showUpdatePopup` | on | `showUpdatePopup` |

They are **local settings only**. They are not part of the Supabase cloud-save payload. The
cloud save still syncs only `askBeforeEdits`, `allowAiMeshTool`, `showTips` and `displayName`.
If the owner ever asks for cross-PC popup flags, that is a new change: add them to
`CloudSettings`, `sanitizeSettings`, the `registerSupabaseSaveIpc` get/apply hooks, and test a
two-account sync. Do not silently add cloud sync.

### 4.4 Files touched by this feature

| File | Role |
| --- | --- |
| `app/electron/main.ts` | Protocol registration/parser, command delivery, second-instance/open-url handling, flag fields, `settings:get`, `settings:setPopup`. |
| `app/electron/preload.ts` | `AdminCommand` type, command queue, `window.sf.admin.onCommand`, `settings.setPopup`. |
| `app/src/App.tsx` | Receives commands, sets view/signals, dispatches flag changes. Passes signals to components. |
| `app/src/SettingsPanel.tsx` | Fetches/hides the account card, listens for sign-in flag changes, passes the Show signal. |
| `app/src/AccountCard.tsx` | `hidden` and `forceOpen` props; keeps the dialog rendered even when the card is hidden. |
| `app/src/ContributionPrompt.tsx` | `forceOpenSignal`, admin flag check, close on flag-off event. |
| `app/src/UpdateBanner.tsx` | `previewSignal`, safe `PREVIEW_UPDATE`, real-window flag check, **Close preview**. |
| `app/src/SaveProgressDialog.tsx` | Sign-in intro: 2×2 benefit cards, **Use a password** ghost button, trust line; subtitle is value copy, not email-code-only copy. |
| `app/src/popup-polish.css` | Visual layer for all three popups (theme-aware, loaded last from `main.tsx`). Put new popup styling here, not in `redesign.css`. |
| `Downloads/studioforge-popup-admin.html` | The control surface (outside the repo). |

## 5. Owner playbook

### 5.1 "Turn a popup off/on"

Use the matching switch in the HTML. Confirm the app is the new build. The switch does not need
the app to be running; the link will start it.

### 5.2 "Show me the popup"

Use **Show** in the HTML. It bypasses the switch on purpose. This is the testing path.

- Sign-in: opens Settings + account dialog.
- Contribution: goes to chat and opens the modal.
- Update: opens the fake 42% preview; press **Close preview** to dismiss.

### 5.3 "Test from a script/terminal"

Windows handler test:

```powershell
powershell -NoProfile -Command 'Start-Process "studioforge-admin://show?popup=update"'
powershell -NoProfile -Command 'Start-Process "studioforge-admin://set?popup=contribution&enabled=0"'
```

Registry check:

```powershell
powershell -NoProfile -Command 'Get-ItemProperty "HKCU:\Software\Classes\studioforge-admin\shell\open\command"'
```

Expected value shape:

```text
"C:\studioforge-ai\app\release\win-unpacked\StudioForge AI.exe" "%1"
```

Cold-start test (proves the initial URL is not lost):

```bash
cd "C:\studioforge-ai\app\release\win-unpacked"
"./StudioForge AI.exe" --remote-debugging-port=9333 "studioforge-admin://show?popup=update"
```

Then `http://127.0.0.1:9333/json/list` should have the page, and the update preview should be
open. Close the test app afterward; do not leave remote debugging running.

### 5.4 "If a Show button does nothing"

1. The app on the machine may be the old build. Run the new unpacked build once:
   `C:\studioforge-ai\app\release\win-unpacked\StudioForge AI.exe`.
2. Check the registry command above. If it points at a deleted path, run the current build once
   or reinstall.
3. If Windows asks which app should open the link, choose StudioForge AI.
4. If the app was already running old code, fully close it and start the new build.
5. If the URL was edited by hand, match the grammar exactly; unknown names are ignored.

### 5.5 "Add another popup"

1. Add the name to the `AdminPopup` union and validation in `app/electron/main.ts`.
2. Add a local flag field, include it in `settings:get`, and map it in `settings:setPopup`.
3. Add a Show signal in `App.tsx`, pass it to the component, and make the component force-open
   safely (preview only if the real action is destructive).
4. Add a row + commands to the Downloads HTML.
5. Run `npm run typecheck`, `npm test`, `npm run build:renderer`, then package and unpack the
   Windows build (the standing requirement).

### 5.6 "Change the admin page wording/layout"

Edit `C:\Users\J9smi\Downloads\studioforge-popup-admin.html` directly; there is no build step.
Keep the command strings in sync with section 4.2.

## 6. Build, package and install

All commands run from `C:\studioforge-ai\app`.

```bash
npm run typecheck      # electron + renderer TypeScript
npm test               # path safety, mesh names, external links, moderation
npm run build:renderer # Vite production renderer
npm run package        # full checks + electron-builder; heavy, ~1.1 GB installer
```

**Standing owner rule (2026-11-24): always package and unpack after source changes.**
`npm run package` must produce both the installer and `release/win-unpacked`; if the unpacked
folder is missing or stale, run the directory target too (`npx electron-builder --win --x64 --dir`).
Do this without waiting to be asked.

Current artifacts:

- Unpacked new build: `C:\studioforge-ai\app\release\win-unpacked\StudioForge AI.exe`
- Installer: `C:\studioforge-ai\app\release\StudioForge.Installer.exe` (~1.1 GiB, unsigned)

The build is unsigned. Windows SmartScreen may warn. The protocol registration is per-user
(HKCU); no administrator rights are needed. The current registry points at the unpacked build.
If the owner installs the new installer, launch the installed app once so it registers the
installed path instead. If the unpacked build is deleted, the protocol path becomes stale until
the installed app is run once.

Packaging and unpacking are standing requirements, not optional. Do not publish/deploy or push
unless the owner asks; commit only when the owner asks ("put on git"). The latest verified package
was built for the account-moderation and leaderboard-layout changes.

Publishing always covers both platforms: see the macOS rule in section 9. A release is not
finished until the macOS workflow has attached its assets and the Windows installer, `latest.yml`
and `SHA256SUMS.txt` have been replaced on the rolling `studioforge` release.

## 7. Verification already performed

As of 2026-11-24:

- `npm run typecheck` — pass.
- `npm test` — 3/3 pass.
- `npm run build:renderer` — pass.
- `npm run package` — exit 0; installer rebuilt.
- All three `show` commands opened the correct popup.
- All three `set` commands persisted the flags; `settings.get()` showed the expected values.
- Show buttons worked while the matching switch was off (the testing bypass).
- Contribution prompt closed when toggled off.
- Sign-in card disappeared when toggled off; Show still opened the dialog.
- Update real window stayed hidden when off; Show still opened the preview; **Close preview** worked.
- Cold start with the URL as an argument delivered the command after the renderer loaded.
- Registry key contained the unpacked executable.
- The HTML page was rendered in the Preview browser and showed all three rows/controls.
- Popup design pass (2026-11-24): all three popups visually checked in the packaged app in light and dark — sign-in (2×2 cards), contribution (icon cards + Optional pill), update at 42% downloading. Update **ready** state was not visually re-checked.
- `npm run package` — exit 0 after closing the unpacked test app; `release\StudioForge.Installer.exe` contains the final copy.

Not automated: clicking the browser's native **"Open StudioForge AI?"** confirmation dialog. The
underlying Windows protocol handler was tested directly with `Start-Process` and cold start.

The app/test processes were closed and temporary CDP probe scripts were removed after testing.

## 8. Earlier work and local artifacts

- Commit `87b4488` — **"Fix overlay stacking and light-mode hover colors"** — was committed and
  pushed to `origin/main`. Preserve those light-mode hover and overlay fixes.
- The installer was rebuilt after that; it remains unsigned.
- Popup captures and a self-contained gallery live in `app/renders/popups/`:
  - `13-signin-intro-light.png` — signed-out "Save your progress" intro.
  - `14-contribution-light.png` — "Help train the 3D AI?" prompt.
  - `15-update-downloading-light.png` — update window at 42%.
  - `16-update-ready-light.png` — update window ready to install.
  - `system-prompts.html` — self-contained gallery; `system-prompts-gallery-v4.png`.
- These captures are local review artifacts, not runtime UI. Some contain the owner's account
  email. **Do not publish or commit them** without explicit permission.
- The current popup-admin changes are uncommitted in the working tree:
  `electron/main.ts`, `electron/preload.ts`, `src/AccountCard.tsx`, `src/App.tsx`,
  `src/ContributionPrompt.tsx`, `src/SettingsPanel.tsx`, `src/UpdateBanner.tsx`.
  The HTML lives outside the repo in Downloads.
- The old `studioforge-online-check.html` remains a service/email/save diagnostics page; it is
  unrelated to popup toggles.

## 9. Owner preferences and do-nots

- **Do not build the popup admin into the app.** The owner wants the HTML file in Downloads.
- **Do not read or use `app/auth-mailer.env`.** Never print or commit its contents.
- Keep the owner's account email out of committed files, screenshots, and public output.
- Do not sign out the account, start real contribution training, install a real update, or
  otherwise alter real data just to test a popup. Use the preview/Show paths.
- No Codebuff/AI attribution footer in commits unless the owner changes that preference.
- Do not commit generated screenshots, galleries, release builds, or temporary CDP scripts
  unless asked.
- **Always package and unpack after source changes.** The owner made this a standing rule on
  2026-11-24. Do not publish or deploy unless asked.
- Keep `AGENTS.md` local: it contains development-only context and is not committed.
- Do not publish, push, deploy or rebuild the installer unless the owner asks, except for the
  package/unpack rule above.
- **Always update the macOS build whenever you publish or package a release.** The owner said
  "also update the mac one also, always remember that". macOS cannot be cross-built on Windows,
  so the release flow is: bump the version, tag `vX.Y.Z`, push the branch and tag (this starts
  `.github/workflows/macos-release.yml`, which builds x64 + arm64 and uploads the `.dmg`, `.zip`
  and `latest-mac.yml` to the rolling `studioforge` release with `--clobber`). Then rebuild the
  Windows installer at that same version and upload it, `latest.yml` and `SHA256SUMS.txt` to the
  same release. Finally record the new macOS asset sizes and the Windows size/checksum in
  `README.md` and `SHA256SUMS.txt`.
- Preserve the existing project conventions and the light-mode/overlay fixes from `87b4488`.
- If the owner says "the admin thing", default to the popup admin HTML for popup work and to
  `studioforge-online-check.html` only for backend/service checks. If still unclear, ask which.

## 10. Quick cheat sheet

```text
Popup admin HTML:  C:\Users\J9smi\Downloads\studioforge-popup-admin.html
Protocol:          studioforge-admin://
Sign-in flag:      showSignInPrompt      (hide "Save your progress" card)
Contribution flag: showContributionPrompt (also gated by showTips / Helpful tips)
Update flag:       showUpdatePopup       (hide launcher overlay)
New build:         C:\studioforge-ai\app\release\win-unpacked\StudioForge AI.exe
Installer:         C:\studioforge-ai\app\release\StudioForge.Installer.exe
Registry:          HKCU\Software\Classes\studioforge-admin\shell\open\command
Page storage key:  sf.popupAdmin.v1
```

When in doubt: read the dictionary, use the HTML for controls, keep the app-side work to the
protocol/flags, and verify with the typecheck/tests/build commands above.
