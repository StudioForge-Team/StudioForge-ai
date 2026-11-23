<div align="center">

<img src="assets/banner.svg" alt="StudioForge — AI game maker for Roblox Studio" width="100%" />

<br />

[![Windows](https://img.shields.io/badge/Windows-10%20%7C%2011-0078D4?logo=windows&logoColor=white)](#requirements)
[![Electron](https://img.shields.io/badge/Electron-45-47848F?logo=electron&logoColor=white)](#built-with)
[![Version](https://img.shields.io/badge/version-0.1.15-6b8cff)](#release-details)
[![Status](https://img.shields.io/badge/status-active-2ea043)](#)

**The AI game maker for Roblox Studio.**<br />
Describe the game, system, interface, or asset you want. StudioForge plans it, writes the Luau, builds it inside Studio, generates assets locally, and checks its own work.

[**Download for Windows**](https://github.com/j9smilesss-spec/studioforge-ai/releases/latest/download/StudioForge.Installer.exe)
&nbsp;·&nbsp;
[Release notes](https://github.com/j9smilesss-spec/studioforge-ai/releases/latest)
&nbsp;·&nbsp;
[Report an issue](https://github.com/j9smilesss-spec/studioforge-ai/issues)

</div>

---

## More than a modeler

StudioForge is a game-making agent that works alongside Roblox Studio through its MCP bridge. It can read your place and scripts, edit code, run Luau, build interfaces, arrange scenes, start playtests, and inspect the result — then keep going until the work matches the brief.

The 3D modeler, texture and sound tools, and local training are part of the kit. The rest of the assistant is built for the whole game.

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
      <img src="assets/fox-render.jpg" alt="A StudioForge-style red fox 3D asset render" />
      <br />
      <sub><strong>Text to mesh.</strong> Local 3D generation with a live orbit preview.</sub>
    </td>
    <td width="50%" align="center">
      <img src="assets/teapot-render.jpg" alt="A StudioForge-style copper teapot 3D asset render with a dragon spout" />
      <br />
      <sub><strong>Reference-driven props.</strong> Upload and label front, right, back, and left views.</sub>
    </td>
  </tr>
  <tr>
    <td colspan="2" align="center">
      <img src="assets/contribution-popup.png" alt="StudioForge training opt-in dialog" width="82%" />
      <br />
      <sub><strong>Training on your terms.</strong> Local-only, small resource share, and off whenever you want.</sub>
    </td>
  </tr>
</table>

<p align="center"><sub>Representative StudioForge-style 3D renders. The training dialog is from the app.</sub></p>

## Studio-aware by design

StudioForge connects through Studio's official MCP bridge. It can read the game tree, scripts, and console; write code; run Luau; start playtests; and capture the viewport. Place-changing tools can require approval, and blocked Roblox AI tools are never offered. Provider keys are encrypted with Windows DPAPI, and the app sends no telemetry.

Custom skills and four workspace themes let you tune the assistant to your workflow.

## Install

1. Download [**StudioForge.Installer.exe**](https://github.com/j9smilesss-spec/studioforge-ai/releases/latest/download/StudioForge.Installer.exe).
2. Run the installer and launch **StudioForge AI** from the Start menu or desktop shortcut.
3. Open Roblox Studio, enable the MCP bridge, and connect from StudioForge.

The installer is unsigned, so Windows may show a SmartScreen prompt on first run.

### Requirements

- Windows 10 or 11, 64-bit
- Roblox Studio with the MCP bridge enabled
- A model-provider API key, entered in StudioForge Settings and encrypted locally

## Release details

- **Version:** 0.1.15
- **Installer:** `StudioForge.Installer.exe` (1,087,055,108 bytes)
- **SHA-256:** `b22222c28da9fdfd41664fd869ad86c224cd0844d24237f3bd762cb218829c6f`
- **Checksums:** [SHA256SUMS.txt](SHA256SUMS.txt)
- **License:** [Proprietary](LICENSE)

## Built with

Electron, React, TypeScript, and the Model Context Protocol. The Studio integration runs through a local bridge; asset generation and training run on this PC.

The installer is self-contained: the 3D model, texture model, portable runtime, and training cache are included. No separate model download or cloud 3D service is required.

The source lives on the [`main` branch](https://github.com/j9smilesss-spec/studioforge-ai/tree/main).

## Honourable mentions

- **StudioForge-AI** — product, release, and testing.
- **codebuff-team** — build tooling and development support.

---

<div align="center">
  <sub>StudioForge · Built for Roblox creators · © 2026 StudioForge</sub>
</div>
