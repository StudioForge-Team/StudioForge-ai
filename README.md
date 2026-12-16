<div align="center">

<img src="app/assets/banner.svg" alt="StudioForge — AI game maker for Roblox Studio" width="100%" />

<br />

[![Windows](https://img.shields.io/badge/Windows-10%20%7C%2011-0078D4?logo=windows&logoColor=white)](#windows)
[![macOS](https://img.shields.io/badge/macOS-Apple%20Silicon%20%7C%20Intel-000000?logo=apple&logoColor=white)](#macos)
[![Electron](https://img.shields.io/badge/Electron-45-47848F?logo=electron&logoColor=white)](#built-with)
[![Version](https://img.shields.io/badge/version-0.1.27-6b8cff)](#release-details)
[![Status](https://img.shields.io/badge/status-active-2ea043)](#)

**The AI game maker for Roblox Studio.**<br />
Describe the game, system, interface, or asset you want. StudioForge plans it, writes the Luau, builds it inside Studio, generates assets locally, and checks its own work.

[**Secure build steps**](#free-owner-key-models-app-owner)
&nbsp;·&nbsp;
[Release notes](https://github.com/StudioForge-Team/studioforge-ai/releases/latest)
&nbsp;·&nbsp;
[Report an issue](https://github.com/StudioForge-Team/studioforge-ai/issues)

</div>

> **Security notice:** the Windows installer and portable zip in the current release are a keyless build with no owner keys. The shared relay is not configured yet, so the Z.ai, NVIDIA and Google owner-key models are not included. The old macOS builds and older Windows zips are owner-key builds; do not publish them. See [Free owner-key models](#free-owner-key-models-app-owner).

---

## More than a modeler

StudioForge is a game-making agent that works alongside Roblox Studio through its MCP bridge. It can read your place and scripts, edit code, run Luau, build interfaces, arrange scenes, start playtests, and inspect the result — then keep going until the work matches the brief.

The 3D modeler and image/sound tools are part of the kit. **Forge 3D** is StudioForge's own local 3D model; it does not use Qwen Coder or another downloaded chat model. In chat, the assistant model is **Forge V1.0**. It is an app-level model with its own id, voice, memory and thinking levels, carried by one declared local engine, **Qwen2.5 Coder 1.5B**. Forge does not fall back to another route: a reply that the route does not identify as that engine is discarded. Forge V1.0 keeps 5M tokens of local chat memory, while its local engine reads up to 16K tokens per request. It has its own voice and a local chat trainer: finished chats teach coding, planning, speech and building patterns through a small local retrieval model, whichever model wrote the reply. This is knowledge training, not new neural weights. Add Roblox place files, toolbox models or a `.sfpack` game pack in **Settings → Add-ons → Forge 3D**; those teach the 3D model. Forge V1.0 chat is not an add-on: it learns from finished chats automatically, and a fresh install selects it as the default model. The **Trainer** view trains both data sets with one shared 3D U-Net: turn the 3D modeler and Forge 3D targets on or off independently. When both are on, each batch is split 50/50, so neither data set takes more resources. The optional SDXS reference-texture painter and the bundled 3D trainer are Windows-only; the rest of the assistant is built for the whole game.

## Trainer and Forge game packs

The **Trainer** view (formerly the 3D model trainer) has two switches:

- **3D modeler** trains on the general scene library.
- **Forge 3D** is the Roblox-scene training target for the 3D model; add those scenes in Add-ons.
- **Forge V1.0 chat** learns coding, planning, speech and building patterns from your finished chats, whichever model wrote the reply. Its memory trainer runs automatically; there is no Train button, and it does not read game files. The reply still uses the free route.

Both targets feed the same model. When both are on, the trainer balances every batch 50/50 and reports held-out scores for each target separately. A pass still installs weights only when the combined score improves and the text-only score does not fall below the checkpoint it started from.

For a large collection, pack the game files into one `.sfpack` archive instead of copying thousands of loose files:

```bash
cd app
npm run build:electron
npm run forge:pack -- pack /path/to/games forge-games.sfpack
npm run forge:pack -- list forge-games.sfpack
npm run forge:pack -- unpack forge-games.sfpack /path/to/new-folder
npm run forge:pack -- --self-test
```

To rebuild the chat index from a terminal without starting the app or the 3D trainer, run `npm run forge:chat:train` in `app/`.

The pack stores ordinary `.rbxl`, `.rbxlx`, `.rbxm` and `.rbxmx` files with gzip compression, SHA-256 checksums and safe relative paths. Add-ons can import a `.sfpack` directly. The archive is a container, not a bundled data set: this repository does not ship 10,000 Roblox games. Use uncopylocked places or toolbox models you have the right to train on.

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

StudioForge connects through Studio's official MCP bridge. It can read the game tree, scripts, and console; write code; run Luau; start playtests; and capture the viewport. Place-changing tools can require approval, and blocked Roblox AI tools are never offered. Account session tokens are encrypted with the OS keychain (DPAPI on Windows, Keychain on macOS), and the app sends no telemetry. StudioForge asks you for no model API key. A public build can use the owner-run shared relay; provider keys stay on the relay and are never in the app. A personal direct build embeds the owner key and must not be published.

Custom skills and ten workspace themes, including donation presets and monthly leaderboard category rewards, let you tune the assistant to your workflow.

## Install

**Windows downloads are keyless builds.** They contain no owner keys and no relay address. The keyless free models work; the shared-relay models need the steps in [Free owner-key models](#free-owner-key-models-app-owner). Forge V1.0 chat needs the local engine files in `%LOCALAPPDATA%\StudioForge\local-engine`; they are not bundled in these downloads. The old macOS builds and older Windows zips are owner-key builds; do not publish them.

### Windows

1. Download [StudioForge.Installer.exe](https://github.com/StudioForge-Team/studioforge-ai/releases/download/studioforge/StudioForge.Installer.exe) or the portable zip from the [latest release](https://github.com/StudioForge-Team/studioforge-ai/releases/tag/studioforge). The portable zip unpacks to `win-unpacked\StudioForge AI.exe`; no installation is needed.
2. Run the installer and launch **StudioForge AI** from the Start menu or desktop shortcut.
3. Open Roblox Studio, enable the MCP bridge, and connect from StudioForge.

The installer is unsigned, so Windows may show a SmartScreen prompt on first run. Choose
**More info → Run anyway**.

### macOS

Pick the build for your Mac; both download directly.

1. The secure macOS build is not posted yet. Do not use the old release disk images; build the relay version locally.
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
SDXS reference painter is a Windows download, and Forge 3D local training is Windows x64
only. The local mesh builder, procedural texture painter, image and sound generators work on
macOS. The Studio bridge, Luau editing, playtests, interface building and cloud saves also work
on macOS.

### Requirements

- Windows 10 or 11 (64-bit), or macOS on Apple Silicon or Intel
- Roblox Studio with the MCP bridge enabled
- StudioForge asks you for no model API key. Chats run on keyless providers such as Pollinations, LLM7, Kilo, OVHcloud, BlockRun and AI Horde, or local models. A build with the shared relay also adds the free Z.ai models. There is no key field in the app.

### Free owner-key models (app owner)

The good free Z.ai models are `glm-4.7-flash` (text) and `glm-4.6v-flash` (vision). The older `glm-4.5-flash` is retired and is not shipped.

#### Secure public build (recommended)

The public build must not contain a Z.ai, NVIDIA or Google key. Use the shared relay: the key stays in the relay's Cloudflare secret, and the installer contains only the relay URL and a public app token.

1. Deploy the relay in `relay-worker/`. Set `ZAI_API_KEY` with `npx wrangler secret put ZAI_API_KEY`. Add optional `CEREBRAS_API_KEY` or `OPENROUTER_API_KEY` for the extra free keyed models (Cerebras and OpenRouter). Set `RELAY_TOKEN` to a long random value.
2. Copy `app/relay.example.json` to `app/relay.local.json`, then put the Worker URL and the same token in it.
3. Run `cd app && npm run relay:build`. This removes any local owner key module from the build.
4. Run `npm run package`. Do not run `npm run keys:free` for this build.
5. Check that the installer has no `freeKeys.local.js` and no owner key before you upload it.

The relay token is public. It is a gate, not a secret; rotate it if abused. The provider keys are Cloudflare secrets. The relay applies rate limits; add a Cloudflare rate-limit rule. All users share the free upstream quotas.

GitHub Actions (`ci.yml`) runs the typecheck and test suite on Windows, macOS and Linux. `windows-release.yml` builds the relay-configured app, checks the Forge game-pack round trip, and unpacks its own release ZIP before uploading it. Neither workflow builds the NSIS installer: a GitHub-hosted Windows runner does not have the portable Python/PyTorch runtime and the private u2netp, scenes and own-unet assets. Build the secure installer locally on a Windows PC with those assets, then upload that installer.

#### Local direct build (personal, not public)

For a personal build, the owner can put the Z.ai key in the git-ignored `app/free-keys.local.json`, run `npm run keys:free`, and then `npm run package`. The key is XOR-obfuscated and decoded only in the main process. This stops casual extraction, but a determined user can recover it. Do not publish this build. The direct build accepts the two good Z.ai models and the direct Z.ai base URL. `STUDIOFORGE_ZAI_KEY` can override it for a development run.

#### NVIDIA NIM (optional owner key)

The direct build also accepts an NVIDIA NIM key. Add `"nvidia"` to the same `app/free-keys.local.json` and run `npm run keys:free`. `STUDIOFORGE_NVIDIA_KEY` can override it for a development run. The key reaches seven free endpoints: MiniMax M3.1 Flash, GLM 5.3 Flash, Inkling 2 Mini, Nemotron 3.5 Super, Nemotron 3 Ultra, Step 5 Preview and Mistral Large 4. MiniMax M3.1 Flash is the default, but NVIDIA caps that route at 262K; GLM 5.3 Flash offers 1M on the same route. The keyless BlockRun copy of MiniMax has 1M, but the configured NVIDIA route wins the duplicate and the BlockRun copy is hidden. Inkling 2 Mini answered a tool probe in under a second and publishes a 1M window; its image input is not advertised because the live image probe returned HTTP 503. Kimi K3.1 Pro is listed as a free endpoint, but it did not answer a tool probe in 75 seconds, so the app leaves it out. The shared relay does not proxy NVIDIA, so a public build must leave this key out.

#### Google AI Studio (optional owner key)

The direct build also accepts a Google AI Studio key. Add `"google"` to the same `app/free-keys.local.json` and run `npm run keys:free`. `STUDIOFORGE_GOOGLE_KEY` can override it for a development run. The key reaches Gemini 4 Hydrogen and Gemini 3.8 Flash: a 1M context, image input, reasoning and tools. Google's free tier has daily and per-minute limits and may review prompts. The shared relay can serve the same models by using Gemini's OpenAI-compatible endpoint; the public build must leave the direct Google key out.

## Release details

- **Version:** 0.1.27
- **Windows installer:** `StudioForge.Installer.exe` (352,921,266 bytes) — keyless build with no owner keys and no relay address
- **SHA-256 (Windows installer):** `b684dffada981a0dd19e1bbed3eddea3ad7f1680314f0081f760d47e752baeff`
- **Windows portable:** `StudioForge-0.1.27-win-x64-portable.zip` (433,506,567 bytes) — keyless build with no owner keys and no relay address; unzip and run `win-unpacked\StudioForge AI.exe`; no installation
- **SHA-256 (Windows portable):** `555e0585537b5bb84a7e2abc840dc49648164b5b78f1f802948f2c363a04d2a8`
- **macOS:** `StudioForge-0.1.27-arm64.dmg` (198,434,749 bytes) and `StudioForge-0.1.27-x64.dmg` (202,489,118 bytes), plus matching `.zip` files (193,892,782 and 197,943,475 bytes) for the updater — **old owner-key build; do not publish**
- **Checksums:** [SHA256SUMS.txt](SHA256SUMS.txt) covers the Windows installer, portable zip and `latest.yml`; `latest.yml` and
  `latest-mac.yml` carry sha512 hashes for every file they list.
- **Both platforms:** the Windows installer and portable zip are attached to the
  [latest release](https://github.com/StudioForge-Team/studioforge-ai/releases/tag/studioforge). The old macOS builds and older Windows zips are owner-key builds; do not publish them.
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
