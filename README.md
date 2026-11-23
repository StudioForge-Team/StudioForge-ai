<div align="center">

<img src="assets/banner.svg" alt="StudioForge — AI for Roblox Studio" width="100%" />

<br />

[![Windows](https://img.shields.io/badge/Windows-10%20%7C%2011-0078D4?logo=windows&logoColor=white)](#requirements)
[![Electron](https://img.shields.io/badge/Electron-45-47848F?logo=electron&logoColor=white)](#built-with)
[![Version](https://img.shields.io/badge/version-0.1.12-6b8cff)](#release-details)
[![Status](https://img.shields.io/badge/status-active-2ea043)](#)

**An AI assistant for Roblox Studio.**  
Describe what you want. StudioForge builds it, textures it, and helps you place it — without leaving Studio.

[**Download for Windows**](https://github.com/j9smilesss-spec/studioforge-ai/releases/latest/download/StudioForge.Installer.exe)
&nbsp;·&nbsp;
[Release notes](https://github.com/j9smilesss-spec/studioforge-ai/releases/latest)
&nbsp;·&nbsp;
[Report an issue](https://github.com/j9smilesss-spec/studioforge-ai/issues)

</div>

---

## What is StudioForge?

StudioForge is a desktop assistant that works alongside Roblox Studio through its MCP bridge. It can plan a build, call Studio tools, generate local assets, inspect the result, and keep working until the scene matches the brief.

The installer is self-contained: the 3D model, texture model, portable runtime, and training cache are included. There is no separate model download and no cloud 3D service required.

## Highlights

- **Studio-aware chat.** A multi-step turn loop with write approval, read-back verification, and recovery when a Studio call is interrupted.
- **Local 3D generation.** A StudioForge-owned 35,666-step voxel model turns text, image references, or multiple views into a Roblox-ready mesh.
- **Texture and sound tools.** Bake surfaces, design sounds, and preview results locally. Roblox Studio AI is never used.
- **Training that stays yours.** Opt in to local 3D training, choose a resource budget, pause any time, or run a focused prompt-training pass.
- **Four themes.** StudioForge Default, OG, The Classic, and Gold — with visible ownership and unlock notes.
- **Privacy by default.** Provider keys are encrypted with Windows DPAPI. No telemetry is sent by the app.

## 3D asset showcase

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
      <sub><strong>Reference-driven props.</strong> Shape a mesh from one or more views.</sub>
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

- **Version:** 0.1.12
- **Installer:** `StudioForge.Installer.exe` (1,087,049,373 bytes)
- **SHA-256:** `e03a643ef81b431f95ec91990ae1813e016a9281611599644c3b624bfd452131`
- **Checksums:** [SHA256SUMS.txt](SHA256SUMS.txt)
- **License:** [Proprietary](LICENSE)

## Built with

Electron, React, TypeScript, and the Model Context Protocol. The Studio integration runs through a local bridge; asset generation and training run on this PC.

The source lives on the [`main` branch](https://github.com/j9smilesss-spec/studioforge-ai/tree/main).

## Honourable mentions

- **StudioForge-AI** — product, release, and testing.
- **codebuff-team** — build tooling and development support.

---

<div align="center">
  <sub>StudioForge · Built for Roblox creators · © 2026 StudioForge</sub>
</div>
