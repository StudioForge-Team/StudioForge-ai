<div align="center">

<img src="app/assets/banner.svg" alt="StudioForge — AI game maker for Roblox Studio" width="100%" />

<br />

[![Windows](https://img.shields.io/badge/Windows-10%20%7C%2011-0078D4?logo=windows&logoColor=white)](#windows)
[![macOS](https://img.shields.io/badge/macOS-Apple%20Silicon%20%7C%20Intel-000000?logo=apple&logoColor=white)](#macos)
[![Electron](https://img.shields.io/badge/Electron-45-47848F?logo=electron&logoColor=white)](#built-with)
[![Version](https://img.shields.io/badge/version-0.1.30-6b8cff)](#release-details)
[![License](https://img.shields.io/badge/license-proprietary-555)](LICENSE)

**The AI game maker for Roblox Studio.**<br />
Describe the game, system, interface, world, or asset you want. StudioForge plans it, writes the Luau, builds it inside Studio, generates assets locally, and checks its own work.

[**Download**](https://github.com/StudioForge-Team/StudioForge-ai/releases/tag/studioforge)
&nbsp;·&nbsp;
[Release notes](CHANGELOG.md)
&nbsp;·&nbsp;
[Contributing](CONTRIBUTING.md)
&nbsp;·&nbsp;
[Report an issue](https://github.com/StudioForge-Team/StudioForge-ai/issues)
&nbsp;·&nbsp;
[Security](SECURITY.md)

</div>

> **Security notice:** current Windows and macOS downloads are keyless builds. They contain no owner API keys and no relay address. Old owner-key builds were removed from the rolling release.

---

## What is StudioForge?

StudioForge is a desktop game-making agent that works alongside Roblox Studio through Studio's official MCP bridge. It can read your place and scripts, edit code, run Luau, build interfaces, arrange scenes, start playtests, inspect the viewport, and keep going until the work matches the brief.

The 3D modeler and image, sound, and texture tools are part of the kit. **Forge 3D** is StudioForge's own local 3D model, trained and run on your PC. In chat, the assistant model is **Forge V1.0**: an app-level model with its own id, voice, memory, and thinking levels, carried by one declared local engine. Forge V1.0 learns from your finished chats through local retrieval memory, whichever model wrote the reply. It does not train on game files. A separate free teacher model refines each redacted chat turn into a lesson. Forge chat recall uses recent turns to understand follow-ups, searches related words and phrases from long chats, and checks its fenced Luau code for syntax and higher-level Roblox mistakes (missing helpers, `pcall`, server/client ownership and unsafe patterns), with one automatic correction pass before the answer is shown. That pass also catches a prose-only answer to a coding request, Luau outside a code fence, an unfinished answer and missing script placement. The local engine uses a GPU when one is available, with CPU fallback, and Forge chat requests use steady code sampling settings. Built-in debugging and code-review playbooks add structured help for broken scripts and audits.

## Highlights

- **Roblox Studio integration.** Read the game tree, scripts, and console; write Luau; run code in Edit, Client, or Server mode; manage instances; start playtests; capture screenshots; simulate input; use the debugger; and audit the scene.
- **Game building.** Plan and build gameplay systems, level layouts, HUDs, menus, shops, inventories, dialogue, leaderboards, and settings screens with responsive sizing and interaction states. The always-sent rules include a compact block of verified Roblox game data built from the app's own benchmark and Luau runtime checks: the full-game layout, API names, remotes, leaderstats, HUD labels and saved values for checkpoint obby, tycoon, simulator and round arena. A request to make a game is an order to build: in Build mode with Studio connected, the model builds it in Studio with tools, and the app pushes it back if it stops at steps or a plan. It gives steps only when you ask for steps or a plan, pick Plan mode, say not to build, or Studio is not connected.
- **Forge 3D.** Local text-to-mesh and image-to-mesh generation on Windows x64. Import 32³ or 64³ model checkpoints, pin a model or follow automatic updates, and switch models without a restart.
- **Local trainer.** Two independent targets in the **Trainer** view: **Forge 3D** trains the 3D model on Roblox place files, toolbox models, and `.sfpack` packs; **Forge chat** builds local chat memory from finished chats only, with a separate teacher model refining each chat lesson. Training is opt-in, runs at a small resource share, and can be turned off at any time.
- **Shared model updates.** Packaged builds check the public trained-data release for a better model, verify its SHA-256 hashes, and install it without a restart.
- **Customization.** Custom skills, workspace themes, donation presets, monthly leaderboard rewards, light and dark appearances, and an accessible Settings panel.
- **Local-first privacy.** No telemetry. Account session tokens are encrypted with the OS keychain (DPAPI on Windows, Keychain on macOS). Chats use keyless providers or local models; the app has no API key field.

<div align="center">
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
      <sub><strong>Reference-driven props.</strong> Add front, right, back, and left views.</sub>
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
</div>

<p align="center"><sub>Representative StudioForge-style 3D renders. The training dialog is from the app.</sub></p>

## Install

### Windows

1. Download [StudioForge.Installer.exe](https://github.com/StudioForge-Team/StudioForge-ai/releases/download/studioforge/StudioForge.Installer.exe), or the portable zip from the [latest release](https://github.com/StudioForge-Team/StudioForge-ai/releases/tag/studioforge). The portable zip unpacks to `win-unpacked\StudioForge AI.exe`; no installation is needed.
2. Run the installer and launch **StudioForge AI** from the Start menu or desktop shortcut.
3. Open Roblox Studio, enable the MCP bridge, and connect from StudioForge.

The installer is unsigned, so Windows may show a SmartScreen prompt on first run. Choose **More info → Run anyway**.

The Windows installer includes Forge 3D, the SDXS reference painter, the portable Python trainer runtime, and the training cache. No cloud 3D service is required.

### macOS

1. Download the `.dmg` for your Mac from the [latest release](https://github.com/StudioForge-Team/StudioForge-ai/releases/tag/studioforge): `arm64` for Apple Silicon or `x64` for Intel.
2. Open the `.dmg` and drag **StudioForge AI** into **Applications**.
3. macOS blocks the first launch because the build is not signed or notarized. In Finder, right-click (or Control-click) **StudioForge AI**, choose **Open**, then confirm **Open**. You only need to do this once per install.
4. Open Roblox Studio, enable the MCP bridge, and connect from StudioForge.

**Updates on macOS.** Without an Apple Developer ID certificate and notarization, Squirrel.Mac cannot apply an update. Download the new `.dmg` and replace the app in Applications; your chats, settings, and cloud saves stay in place. Auto-update starts working once the build is signed and notarized.

**What the macOS build leaves out.** Local training needs the bundled Windows Python runtime. **StudioForge Contribute** ships only inside the Windows installer, and Forge 3D local training and the SDXS reference painter are Windows-only. The local mesh builder, procedural texture painter, image and sound generators, Studio bridge, Luau editing, playtests, interface building, cloud saves, and chat work on macOS.

### Requirements

- Windows 10 or 11 (64-bit), or macOS on Apple Silicon or Intel
- Roblox Studio with the MCP bridge enabled
- Node.js 22 or newer only for development builds

StudioForge asks for no model API key. Chats use keyless providers such as Pollinations, LLM7, Kilo, OVHcloud, BlockRun, and AI Horde, or local models. Forge V1.0 chat needs local engine files in `%LOCALAPPDATA%\StudioForge\local-engine`: put `llama-server.exe` in the `llama` subfolder and `qwen2.5-coder-1.5b-instruct-q4_k_m.gguf` in the main folder. They are not bundled in these downloads.

### Models and privacy

- **Keyless by default.** Public builds contain no owner keys and no shared relay address. A maintainer can deploy the relay in `relay-worker/` and build with relay configuration; provider keys stay in Cloudflare secrets and never enter the app. See [KEY_SYSTEMS.md](KEY_SYSTEMS.md) for the provider notes.
- **Trained-data releases.** The publisher strips prompts, paths, and timestamps from model updates. Training data, prompts, and checkpoints stay on your PC, except redacted chat turns sent to the chat teacher when Best keyless AI is selected.
- **Training targets.** Forge 3D and Forge chat train separate local models. Forge chat learns only from your finished chats; built-in patterns never enter its index or prompt. It does not train on Roblox game files. Separately, the always-sent Roblox rules include built-in verified game data (facts from the app's own benchmark checks and Luau-verified sample games). It is plain reference data, not a training pack or lesson, and contains no third-party text, code or assets. Forge 3D reads Roblox place files on this PC only; they are never sent to the teacher. Every user can set the chat teacher to **Best keyless AI** (Nemotron 3 Ultra 550B through a free online route; secrets are redacted first) or **Local AI** (Qwen2.5 Coder 1.5B on this PC; no chat text leaves the PC). Local AI uses the Trainer's training budget, CPU threads and GPU memory settings, plus the local engine files named above. Raw lessons stay local if the teacher is unavailable. The Trainer shows the teacher state and waiting lesson count, and has **Retry now** to skip the retry wait. When Local AI files are missing, **Open local-engine folder** opens the folder and names the files to add. Chat lessons are stored in one compact gzip journal (`corpus.jsonl.gz`); the search index is built in memory, so no duplicate index file is kept on disk. Old uncopylocked-game journals (`games.jsonl` and `games.jsonl.gz`) and their import manifest are removed from the chat-training folder. Local AI keeps complete code blocks when the small teacher drops them or shrinks them to a stub.

## Game packs

Forge 3D can learn from a large set of Roblox files packed into one `.sfpack` archive:

```bash
cd app
npm run build:electron
npm run forge:pack -- pack /path/to/games forge-games.sfpack
npm run forge:pack -- list forge-games.sfpack
npm run forge:pack -- unpack forge-games.sfpack /path/to/new-folder
npm run forge:pack -- --self-test
```

The archive stores `.rbxl`, `.rbxlx`, `.rbxm`, and `.rbxmx` files with gzip compression, SHA-256 checksums, and safe relative paths. It is a container, not a bundled data set. Use uncopylocked places or toolbox models you have the right to train on. Forge 3D reads these files; Forge chat trains from finished chats only and does not read game files.

## Development

All commands run from `app/`.

```bash
cd app
npm ci
npm run dev            # development app
npm run typecheck      # Electron and renderer TypeScript
npm test               # Node test suite
npm run build          # typecheck, Electron build, renderer build
npm run package        # Windows x64 installer and win-unpacked build
```

The test suite discovers every `app/test/*.test.{cjs,mjs,js}` file automatically. It needs Python 3 with `numpy` and `torch` for the trainer reference checks. The Windows package also needs the local trainer runtime under `app/trainer/runtime/` and the bundled model assets. `app/.npmrc` sets `legacy-peer-deps=true` so `npm ci` works on npm 10 with the current TypeScript peer ranges.

### Repository layout

| Path | Contents |
| --- | --- |
| `app/electron/` | Electron main process, IPC, model store, trainer bridge, and local AI services |
| `app/src/` | React renderer UI, chat, 3D modeler, trainer views, themes, and styles |
| `app/test/` | Node test suite covering models, generators, UI, safety, and packaging helpers |
| `app/trainer/` | Python trainer, evaluation, and export scripts |
| `app/scripts/` | Build, packaging, release, Forge game pack, and trained-data publishing tools |
| `relay-worker/` | Cloudflare Worker for the optional shared relay |
| `.github/workflows/` | CI and macOS/Windows release workflows |

### Checks and releases

CI runs typecheck and tests on Linux, and builds on macOS and Windows. Tag pushes (`vX.Y.Z`) start the macOS release workflow, which builds unsigned keyless `.dmg` and `.zip` files and attaches them to the rolling `studioforge` release. The Windows app build is verified the same way; the NSIS installer is built locally on Windows and attached to the same release. The release is not complete until both platforms and `latest.yml`, `latest-mac.yml`, and `SHA256SUMS.txt` are on the rolling release.

## Release details

- **Version:** 0.1.30
- **Windows installer:** `StudioForge.Installer.exe` (354,976,956 bytes) — keyless build with no owner keys and no relay address
- **SHA-256 (Windows installer):** `8fccfe816741980b501d6a8cb9a730954503c87161d0ab1de35893a802841267`
- **Windows portable:** `StudioForge-0.1.30-win-x64-portable.zip` (435,364,749 bytes) — keyless build with no owner keys and no relay address; unzip and run `win-unpacked\StudioForge AI.exe`; no installation
- **SHA-256 (Windows portable):** `762ffb2c6597642978816ccba5ec557e8c778d96ee07f156d5bed620d62dc7b2`
- **Windows app bundle:** `StudioForge-0.1.30-windows-app.zip` (63,252,377 bytes) — built app bundle for inspection, not an installer; it does not include the bundled models or trainer runtime
- **SHA-256 (Windows app bundle):** `1bc6b5a6eaf39e17e82203596a7b3875e194e89a8e5dc2ebfe2aa299bd3aaab3`
- **macOS:** `StudioForge-0.1.30-arm64.dmg` (200,514,416 bytes) and `StudioForge-0.1.30-x64.dmg` (204,561,510 bytes), plus matching update zips `StudioForge-0.1.30-arm64.zip` (195,896,770 bytes) and `StudioForge-0.1.30-x64.zip` (199,947,463 bytes) — unsigned keyless builds
- **SHA-256 (macOS):** arm64 DMG `21c22fdb69ee9501fd4e721892d7cb662ce06a13b7a5417e7391b3b88b5afb67`; arm64 ZIP `77474d8181d8f4a767a180177c8c1548de80971bb17f193846bbea2ee6b59476`; x64 DMG `9c6b5b125ed2ccdd31b045c2e0d50566c4034245c5b9fa31a2b0e23ab160c68e`; x64 ZIP `2cf8df6cc8560bdd5754ee1c5fa0be3290d91fa64544c51aece12490164718d1`
- **Checksums:** [SHA256SUMS.txt](SHA256SUMS.txt) covers the Windows installer, portable zip, app bundle zip, macOS DMGs and update zips, `latest.yml`, and `latest-mac.yml`; the two `latest` manifests also carry SHA-512 hashes for every file they list.
- **Updates:** Windows builds check the release feed and install an update only when you choose **Restart**. On macOS, download the new `.dmg` until the build is signed and notarized.
- **Changelog:** [CHANGELOG.md](CHANGELOG.md)
- **License:** [Proprietary](LICENSE)

## Donations and themes

StudioForge is free, local, and ad-free. If it saves you time, you can [donate on GitHub](https://github.com/sponsors/StudioForge-Team). Donations pay for code signing, notarization, and hosting.

Donations unlock three presets: **Ember** for any amount, **Nebula** at $50 total, and **Aurum** at $100 total. After donating you receive a signed code; paste it in the **Donations** section for local verification. Each code works once, with no account and no network call. The **Leaderboards** section tracks local donation and training boards; each month's top three donors earn **Patron** and top three training contributors earn **Artisan**. Both are awarded when the month closes and stay owned.

## Built with

Electron 45, React, TypeScript, Node.js, Python, and the Model Context Protocol. The Studio integration runs through a local bridge; asset generation runs on this PC, and the packaged trainer is Windows-only.

## Honourable mentions

- **Codebuff** — helped track down and fix technical bugs.
- **ChatGPT** — helped with ideas.

---

<div align="center">
  <sub>Built by <a href="https://github.com/StudioForge-Team">StudioForge-Team</a></sub><br />
  <sub>StudioForge · Built for Roblox creators · © 2026 StudioForge</sub>
</div>
