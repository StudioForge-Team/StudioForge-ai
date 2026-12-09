<div align="center">

<img src="app/assets/banner.svg" alt="StudioForge — AI game maker for Roblox Studio" width="100%" />

<br />

[![Windows](https://img.shields.io/badge/Windows-10%20%7C%2011-0078D4?logo=windows&logoColor=white)](#windows)
[![macOS](https://img.shields.io/badge/macOS-Apple%20Silicon%20%7C%20Intel-000000?logo=apple&logoColor=white)](#macos)
[![Electron](https://img.shields.io/badge/Electron-45-47848F?logo=electron&logoColor=white)](#built-with)
[![Version](https://img.shields.io/badge/version-0.1.26-6b8cff)](#release-details)
[![Status](https://img.shields.io/badge/status-active-2ea043)](#)

**The AI game maker for Roblox Studio.**<br />
Describe the game, system, interface, or asset you want. StudioForge plans it, writes the Luau, builds it inside Studio, generates assets locally, and checks its own work.

[**Download for Windows**](https://github.com/StudioForge-Team/studioforge-ai/releases/latest/download/StudioForge.Installer.exe)
&nbsp;·&nbsp;
[**Download for macOS**](https://github.com/StudioForge-Team/studioforge-ai/releases/latest/download/StudioForge-0.1.26-arm64.dmg)
&nbsp;·&nbsp;
[Release notes](https://github.com/StudioForge-Team/studioforge-ai/releases/latest)
&nbsp;·&nbsp;
[Report an issue](https://github.com/StudioForge-Team/studioforge-ai/issues)

</div>

---

## More than a modeler

StudioForge is a game-making agent that works alongside Roblox Studio through its MCP bridge. It can read your place and scripts, edit code, run Luau, build interfaces, arrange scenes, start playtests, and inspect the result — then keep going until the work matches the brief.

The 3D modeler and image/sound tools are part of the kit. The optional SDXS reference-texture painter, the built-in Local AI server and local training are Windows-only; the rest of the assistant is built for the whole game.

## Game maker capabilities

- **Gameplay and Luau.** Search the game tree, find scripts by name or contents, edit modules, and run Luau in Edit, Client, or Server mode to build and test mechanics.
- **Worlds and scenes.** Inspect instances, insert Creator Store assets, and use Luau or script edits to build and arrange levels.
- **Interfaces.** Generate HUDs, menus, shops, inventories, settings screens, dialogue, leaderboards, and panels with responsive sizing, interaction states, and device-size testing.
- **Playtesting and debugging.** Start and stop playtests, read Studio's console, capture the viewport, simulate mouse and keyboard input, use the Luau debugger, write and run unit tests, profile frame time, and audit the scene.
- **Asset studio.** Generate a Roblox-ready mesh from text or labeled front, right, back, and left reference views, bake surfaces, create image assets, design sounds, and rig characters — all locally.
- **Skills and training.** Add your own skills, opt into local 3D training, or run a focused prompt-training pass. Models and training data stay on your PC.
- **Studio-aware safety.** Place-changing tools can require your approval, writes are checked by reading them back, and Roblox's generative AI tools are never used.

## From prompt to playable

1. **Describe the outcome.** A feature, a fix, a scene, a UI, or a whole game loop. Chat asks a focused question only when it needs one.
2. **StudioForge reads the place.** It searches the game tree, opens the relevant scripts, and checks Studio output before changing anything.
3. **It builds.** It edits scripts, runs Luau, creates interfaces, places assets, and generates local meshes, textures, images, or sounds when needed.
4. **It verifies.** It reads changes back, starts a playtest, inspects output and the viewport, and fixes what it finds.

## What you can ask for

- “Build a round-based sword fighting game with a lobby, shop, and leaderboard.”
- “Make a tycoon loop with droppers, upgrades, and a cash HUD.”
- “Design a settings menu that works on phone, desktop, and gamepad.”
- “Add a dialogue system and a quest tracker to this place.”
- “Find out why the shop errors on mobile and fix it.”
- “Generate a low-poly pirate ship with a matching texture.”

## 3D asset showcase

The asset studio is one part of StudioForge, not the whole product. These are representative StudioForge-style renders of what the local modeler can produce.

<table>
  <tr>
    <td width="50%" align="center">
      <img src="app/assets/fox-render.jpg" alt="A StudioForge-style red fox 3D asset render" />
      <br />
      <sub><strong>Text to mesh.</strong> Local 3D generation with a live orbit preview.</sub>
    </td>
    <td width="50%" align="center">
      <img src="app/assets/teapot-render.jpg" alt="A StudioForge-style copper teapot 3D asset render with a dragon spout" />
      <br />
      <sub><strong>Reference-driven props.</strong> Upload and label front, right, back, and left views.</sub>
    </td>
  </tr>
  <tr>
    <td colspan="2" align="center">
      <img src="app/assets/contribution-popup.png" alt="StudioForge training opt-in dialog" width="82%" />
      <br />
      <sub><strong>Training on your terms.</strong> Local-only, small resource share, and off whenever you want.</sub>
    </td>
  </tr>
</table>

<p align="center"><sub>Representative StudioForge-style 3D renders. The training dialog is from the app.</sub></p>

## Studio-aware by design

StudioForge connects through Studio's official MCP bridge. It can read the game tree, scripts, and console; write code; run Luau; start playtests; and capture the viewport. Place-changing tools can require approval, and blocked Roblox AI tools are never offered. Provider keys and session tokens are encrypted with the OS keychain (DPAPI on Windows, Keychain on macOS), and the app sends no telemetry.

Custom skills and ten workspace themes, including donation presets and monthly leaderboard category rewards, let you tune the assistant to your workflow.

## Install

Download the build for your platform — every link below goes straight to the file.

### Windows

1. Download [**StudioForge.Installer.exe**](https://github.com/StudioForge-Team/studioforge-ai/releases/latest/download/StudioForge.Installer.exe).
2. Run the installer and launch **StudioForge AI** from the Start menu or desktop shortcut.
3. Open Roblox Studio, enable the MCP bridge, and connect from StudioForge.

The installer is unsigned, so Windows may show a SmartScreen prompt on first run. Choose
**More info → Run anyway**.

### macOS

Pick the build for your Mac; both download directly.

1. Download the build for your Mac: [**Apple Silicon**](https://github.com/StudioForge-Team/studioforge-ai/releases/latest/download/StudioForge-0.1.26-arm64.dmg) or [**Intel**](https://github.com/StudioForge-Team/studioforge-ai/releases/latest/download/StudioForge-0.1.26-x64.dmg).
2. Open the `.dmg` and drag **StudioForge AI** into **Applications**.
3. macOS blocks the first launch because the build is not signed or notarized. In Finder,
   right-click (or Control-click) **StudioForge AI**, choose **Open**, then confirm **Open**.
   You only need to do this once per install.
4. Open Roblox Studio, enable the MCP bridge, and connect from StudioForge.

**Updates on macOS.** Without an Apple Developer ID certificate and notarization, Squirrel.Mac
refuses to apply an update. A new version means downloading the new `.dmg` and replacing the app
in Applications; your chats, settings and cloud saves stay in place. Auto-update starts working
once the build is signed and notarized.

**What the macOS build leaves out.** Local training needs the bundled Windows Python runtime, the
**StudioForge Contribute** training helper ships only inside the Windows installer, the optional
SDXS reference painter is a Windows download, and the built-in Local AI server is Windows x64
only. The local mesh builder, procedural texture painter, image and sound generators work on
macOS. The Studio bridge, Luau editing, playtests, interface building and cloud saves also work
on macOS.

### Requirements

- Windows 10 or 11 (64-bit), or macOS on Apple Silicon or Intel
- Roblox Studio with the MCP bridge enabled
- No model API key is used anywhere in StudioForge. Chats run on keyless providers or local models; the optional shared relay keeps its owner key on the relay, never in the app — see [relay/README.md](relay/README.md).

## Release details

- **Version:** 0.1.26
- **Windows installer:** `StudioForge.Installer.exe` (351,288,771 bytes)
- **SHA-256 (Windows):** `d0c8117f910ed106794980e425301e6cbae67f5bb7b005107d323639157ab1ce`
- **Windows portable:** `StudioForge-0.1.26-win-x64-portable.zip` (434,256,262 bytes) — unzip and run `win-unpacked\StudioForge AI.exe`; no installation
- **macOS:** `StudioForge-0.1.26-arm64.dmg` (198,448,078 bytes) and `StudioForge-0.1.26-x64.dmg` (202,491,213 bytes), plus matching `.zip` files (193,891,732 and 197,942,425 bytes) for the updater
- **Checksums:** [SHA256SUMS.txt](SHA256SUMS.txt) covers the Windows installer, portable zip and `latest.yml`; `latest.yml` and
  `latest-mac.yml` carry sha512 hashes for every file they list
- **Both platforms:** the Windows installer and the macOS disk images are attached to the
  [latest release](https://github.com/StudioForge-Team/studioforge-ai/releases/tag/studioforge)
- **Update 1 notes:** [app/docs/update-1.md](app/docs/update-1.md)
- **Updates:** these builds install updates from a new release; they do not check automatically.
  Install the newer installer or `.dmg` over the current app, and your chats, settings and cloud
  saves stay in place.
- **License:** [Proprietary](LICENSE)

## Donations

StudioForge is free, local and ad-free. If it saves you time, you can
[donate on GitHub](https://github.com/sponsors/StudioForge-Team). Donations pay for code signing,
notarization and hosting.

Donations also unlock three presets: **Ember** for any amount, **Nebula** at $50 total and **Aurum**
at $100 total. After donating you receive a signed code; paste it in the **Donations** section and it
is checked on your PC — no account and no network call. Each code can be redeemed once; a new code
after a larger donation unlocks the higher presets too. The **Leaderboards** section tracks the local
donations and training boards. Each month its top three donors earn **Patron**, and its top three
training contributors earn **Artisan**; both are awarded automatically when the month closes and
stay owned. Nothing else is locked behind donations.

## Built with

Electron, React, TypeScript, and the Model Context Protocol. The Studio integration runs through a local bridge; asset generation runs on this PC, and the packaged trainer is Windows-only.

The Windows installer includes the 3D model, portable runtime, and training cache. The optional 0.9 GB SDXS reference painter is downloaded once from Settings, so the installer stays small; no cloud 3D service is required.

The source lives in [`app/`](https://github.com/StudioForge-Team/studioforge-ai/tree/main/app).

## Honourable mentions

- **Codebuff** — helped track down and fix technical bugs.
- **ChatGpt** — helped with ideas.
- W to them

---

<div align="center">
  <sub>Built by <a href="https://github.com/StudioForge-Team">StudioForge-Team</a></sub><br />
  <sub>StudioForge · Built for Roblox creators · © 2026 StudioForge</sub>
</div>
