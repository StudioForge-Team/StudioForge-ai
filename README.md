<div align="center">

<img src="app/assets/banner.svg" alt="StudioForge — AI game maker for Roblox Studio" width="100%" />

<br />

[![Windows](https://img.shields.io/badge/Windows-10%20%7C%2011-0078D4?logo=windows&logoColor=white)](#windows)
[![macOS](https://img.shields.io/badge/macOS-Apple%20Silicon%20%7C%20Intel-000000?logo=apple&logoColor=white)](#macos)
[![Electron](https://img.shields.io/badge/Electron-45-47848F?logo=electron&logoColor=white)](#built-with)
[![Version](https://img.shields.io/badge/version-0.1.42-6b8cff)](#release-details)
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

The 3D modeler and image, sound, and texture tools are part of the kit. **Forge 3D** is StudioForge's own local 3D model, trained and run on your PC. In chat, the assistant is **Forge V1.0**, StudioForge's own model. Forge V1.0 chat runs only on StudioForge's own student model, trained on this PC from random weights in a local Python server, so Forge chat text does not leave this PC. **Qwen2.5 Coder 1.5B** is only the **Local AI teacher** used for training lessons; it never answers Forge V1.0 chat. Other models you pick can still use free remote models. The local Ollama and LM Studio providers are removed, and a saved selection on one of them, or a Forge profile from before the local-engine revision, moves once to Forge V1.0 on the local engine with an in-app notice. A chat route gate lets Forge V1.0 reach only its own local engine and refuses retired local providers, local-network addresses and plain HTTP model routes for every other provider. The local engine requires a per-user key file (`%LOCALAPPDATA%\StudioForge\local-engine.key`), so web pages and programs without the key cannot use it; a program running as your Windows user can read the key file, as the app does. The app refuses to reuse an engine on its ports that does not enforce the key. The llama.cpp engine and its Qwen files on port 11436 serve only the **Local AI** teacher during training; Forge chat uses the own-model server on port 11435. Chat memory always learns from your finished chats whichever model wrote the reply, even while automatic training passes are off, and Forge V1.0 recalls the relevant lessons and older chat when it answers; both stay on this PC. It does not train on game files. The chat teacher (Local AI on this PC by default, or the optional free Best keyless AI) refines each redacted chat turn into a lesson, with coding as the main focus and the shared coding and logic standards applied to code turns. Forge V1.0 also uses a deterministic local tool bridge: when the app offers tools for a turn, it returns real OpenAI tool calls for the local 3D model, image and sound builders, rig and insert actions, responsive UI builds, the 23 tested Studio recipe installers and Studio read/playtest/screenshot commands when Studio is connected, then answers from the real tool results. A how-to question never starts a tool action, and a reply never claims a change that a tool did not make. Every chat reply is checked locally for syntax and higher-level Roblox mistakes in its fenced Luau code (missing helpers, `pcall`, server/client ownership and unsafe patterns), with one automatic correction pass before the answer is shown. That pass also catches a prose-only answer to a coding request, Luau outside a code fence, an unfinished answer and missing script placement. Every model gets shared coding and logic standards: working code instead of steps only when Studio is disconnected (and Studio builds with tools when connected), one complete copyable block per script with its type and parent, server-owned state with one owner per saved value, validated remotes, current APIs and a short test. Logic standards ask for one state phase value, separate Countdown and Playing phases, a single transition owner, full state reset, idempotent rewards, one winner, handling for leaving and late join, and a full-run test. The review also warns when an end flag blocks the next-round call, refuses a `.Removed` event handler (use `Players.PlayerRemoving`), and flags comments that leave validation for later. Built-in debugging, game-logic and code-review playbooks add structured help for broken scripts, logic bugs and audits, and round-based full games attach the logic playbook. The local teacher engine uses a GPU when one is available, with CPU fallback. Every model uses the same Forge voice: natural, short replies in the user's language and tone, plain words, no filler, and no tool calls for a greeting or a thank-you. Forge chat also learns short greetings, thanks and tone examples as speech lessons.

## Highlights

- **Roblox Studio integration.** Read the game tree, scripts, and console; write Luau; run code in Edit, Client, or Server mode; manage instances; start playtests; capture screenshots; simulate input; use the debugger; and audit the scene.
- **Game building.** Plan and build gameplay systems, level layouts, HUDs, menus, shops, inventories, dialogue, leaderboards, and settings screens with responsive sizing and interaction states. The always-sent rules include a compact block of verified Roblox game data built from the app's own benchmark and Luau runtime checks: the full-game layout, API names, remotes, leaderstats, HUD labels and saved values for checkpoint obby, tycoon, simulator and round arena. A request to make a game is an order to build: in Build mode with Studio connected, the model builds it in Studio with tools, and the app pushes it back if it stops at steps or a plan. It gives steps only when you ask for steps or a plan, pick Plan mode, say not to build, or Studio is not connected.
- **Forge 3D.** Local text-to-mesh and image-to-mesh generation on Windows x64. Import 32³ or 64³ model checkpoints, pin a model or follow automatic updates, and switch models without a restart. Every generated mesh edits with words — taller, 30% bigger, red, smoother, mirror it, turn it around — in the Forge 3D panel or from chat, without rebuilding it.
- **Local trainer.** Two independent targets in the **Trainer** view: **Forge 3D** trains the 3D model on Roblox place files, toolbox models, and `.sfpack` packs; **Forge chat** builds local chat memory from finished chats only and always learns from every finished chat; the Forge chat target keeps its Chat teacher on and includes Forge chat in automatic passes. Forge 3D training is opt-in, runs at a small resource share, and can be turned off at any time. Forge V1.0 training can use a GPU when the PC has a Python with a GPU PyTorch build (CUDA, or DirectML for AMD and Intel GPUs on Windows): a one-time speed check keeps the faster device, so auto mode stays on the bundled CPU runtime when the GPU is slower.
- **Shared model updates.** Packaged builds check the public trained-data release for a better model, verify its SHA-256 hashes, and install it without a restart. A check that fails at launch retries after 15 seconds and backs off to the 5-minute poll, and an older fallback manifest never replaces a newer installed one. The publisher stages and verifies each GitHub asset before it replaces the live file, and puts the previous model back if an upload fails.
- **Customization.** Custom skills, workspace themes, donation presets, monthly leaderboard rewards, light and dark appearances, and an accessible Settings panel.
- **Local-first privacy.** No telemetry. Account session tokens are encrypted with the OS keychain (DPAPI on Windows, Keychain on macOS). Forge V1.0 chat and the Local AI teacher run on the local engine on this PC; other chat models use free keyless providers. The app has no API key field.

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

**What the macOS build leaves out.** Local training needs the bundled Windows Python runtime. **StudioForge Contribute** ships only inside the Windows installer, and Forge 3D local training and the SDXS reference painter are Windows-only. The local mesh builder, procedural texture painter, image and sound generators, Studio bridge, Luau editing, playtests, interface building, cloud saves, and free remote chat models work on macOS. Forge V1.0 chat needs the Windows local engine.

### Requirements

- Windows 10 or 11 (64-bit), or macOS on Apple Silicon or Intel
- Roblox Studio with the MCP bridge enabled
- Node.js 22 or newer only for development builds

**GPU training (optional).** Forge V1.0 training runs on the bundled CPU runtime by default. When a Python 3.x on this PC has a GPU PyTorch build (CUDA; or `torch-directml` for AMD and Intel GPUs on Windows), the trainer finds it and times one real training step on the GPU and on the CPU the first time (`SF_GPU_PYTHON` names a specific Python). Auto mode uses the GPU only when it is at least as fast and otherwise stays on the CPU; on the AMD Radeon RX 6400 test PC, DirectML was slower than the bundled CPU runtime. Force a GPU with `--device directml` (or `cuda`, `xpu`, `mps`) or `SF_STUDENT_DEVICE=directml|gpu|auto`, and `--device cpu` forces the CPU. `Train-Student.cmd` and **Train own model** use auto mode. A GPU step that runs out of memory splits into smaller micro-batches, and the checkpoint is always saved on the CPU so it loads on the bundled runtime. Forge V1.0 chat also uses a GPU PyTorch build (CUDA or DirectML) when `trainer/gpu_runtime.py --benchmark-chat` shows short chat generations on the GPU are at least as fast as the bundled CPU runtime, and stays on the CPU otherwise; a failed GPU start or draft falls back to the CPU, and `SF_STUDENT_DEVICE` overrides the choice as for training. Chat threads follow the CPU (every thread up to 10 cores, then two fewer, capped at 32), and own-model training can use up to 16 threads.

StudioForge asks for no model API key. Fresh installs start on **Forge V1.0**, which runs only on StudioForge's own student model on this PC. Windows builds bundle the starter own-model checkpoint (`forge-student.pt`) and the trainer runtime. **Train own model** in the Trainer opens `Train-Student.cmd`, which asks the AI teacher for new lessons and trains the own model from random weights on this PC; the app then uses your checkpoint in `%LOCALAPPDATA%\StudioForge AI\student` before the starter. **Qwen2.5 Coder 1.5B is only the Local AI teacher** for training lessons; it never answers Forge V1.0 chat, and the own-model trainer never trains or changes it (it updates only Forge V1.0's student checkpoint). `train_student.py --teacher local` asks that on-PC Qwen teacher for lessons (start the Local AI engine first); the default trainer teacher is the free keyless AI. The bundled starter own model is a small local LLM (large language model; about 25M parameters, 1,859 word tokens, a 1536-token training window; about 104 MB). It is trained from random weights on this PC's Luau and Roblox course, the teacher-written lesson bank and clean chat lessons, with the earlier 3M starter as its distillation teacher. It first writes a short plan, shown as its thinking, then a Luau script, step-by-step logic answer or plain-language answer with no code. A local reasoning layer (`trainer/forge_reasoner.py`) with a tested 47-recipe Roblox pattern library (`trainer/forge_patterns.py`) reads the full chat and system lesson memory, checks the student draft, solves multi-step word problems, answers arithmetic typed in words ("what's 12 times 8?"), summarizes pasted text, answers history questions from real turns, debugs the last script in context, follows short follow-ups ("why?", "explain more", "simpler", "give me an example", "how do you know?") from the earlier turn, replies kindly to feelings such as "i'm sad" or "i'm stressed", and composes answers from the bundled 819-lesson memory (`resources/forge-lessons.json`: Luau, Roblox, logic, word-usage and everyday general-knowledge lessons) and the 859-page search index instead of showing canned lines or off-topic drafts. It answers in a free-form voice: its thinking and reply talk about the user's topic, not about lessons, a wordbook, an encyclopedia or a planner; an unknown fact gets a plain honest line and an offer to search the web; advice and comparison questions ("should I learn Python or Luau?", "what is the difference between Python and JavaScript?") get a side-by-side with a clear pick; and stories and poems add details that fit the topic. New in 0.1.40: a Roblox mentor layer answers learning, performance, physics and game-design questions ("how do I fix lag in my game?", "how does Roblox physics work?", "what makes a Roblox game fun?", "give me advice for a new Roblox developer") with practical steps; Roblox API answers explain single members ("what does FindFirstChild do?", "what does RemoteEvent.FireServer do?") with their signature and a small example; and reasoning solvers show their work for speed and distance, weekday shifts and simple syllogisms. New in 0.1.42: Roblox datatype answers now come from the bundled Roblox Creator Docs datatype index (`resources/forge-roblox-datatypes.json.gz`, built by `scripts/build-roblox-datatypes.cjs` from the public creator-docs pages): 49 datatypes and 353 members with real signatures, descriptions, documented defaults, doc code samples and member lists, so asks about Random, DateTime, Instance, Axes, Region3, Vector2 and every other documented datatype get real docs text; the hand-written 11-datatype table, its custom examples and its hard-coded bare-name allowlist are gone, and bare member names resolve by a general rule; class-level datatype asks ("what is a CFrame", "what is TweenInfo?") get a docs overview, class definitions ("what is a DataStore?") come from the bundled API and docs indexes, and the hand-written concept table drops from 15 entries to 5 platform concepts. The same release makes chat answers stay on topic and answer more real questions: a coding answer is kept only when the lesson title or stage names the ask (a wall-run ask no longer gets a ladder script; loose matches get an honest gap line that hands off to StudioForge Search), Roblox platform asks (Robux price and meaning, Premium, DevEx, Community Standards, reporting a player, installing Studio, game passes, developer products, a good first script) get real steps, live asks such as the weather or "search for ..." hand off to StudioForge Search, new how-tos give working scripts for respawn systems, admin panels, password and keypad doors, sound buttons, Shift Lock, invisible and glass Parts, Roblox water, disappearing platforms, collectible coins, lightning, jump power, glowing parts and random chance, a complete definition no longer gets a second definition stitched from the docs, and datatype examples use real values (`basePart.Anchored = true`). New in 0.1.41: thinking and replies stay free-form everywhere with no plumbing wording; a script request that uses a datatype member keeps its script answer ("how do I make a part spin using CFrame.Angles?"), and an astronomy "Magnitude" question keeps its own meaning; a proportion solver shows the unit price and a check ("if 3 apples cost $4.50 how much do 7 cost"); advice asks about study, school subjects, skills ("what is the best way to learn guitar?") and procrastination get practical steps; and `train_student.py --model-size large` can start a bigger fresh own model (768 wide, 12 layers, about 86M parameters) while the bundled starter checkpoint stays the same. Thinking levels run from Off to **Ultra** (none, minimal, low, medium, high, xhigh, max, ultra); Ultra is the top level, with more drafts, more test-and-repair tries and a 150-second plan. At Ultra, an optional **Ultracode** switch appears in the model picker: set a custom time (presets 15, 30, 60 or 120 minutes, or any value from 1 to 480 minutes) and the turn keeps working in rounds — it makes the change, checks it (script read-back, Studio Output, place state, one screenshot) and fixes what is wrong. It stops at a clean point: at the deadline, or sooner when its checks are clean. The composer shows `Ultracode · <time>` while it is on, and Ultracode switches itself off when you leave Ultra. Forge V1.0 chat also searches the web with **StudioForge Search**, the app's own search path: a bundled index of 859 Roblox Creator Docs and Lua manual excerpts (692 classes, 42 datatypes and 107 guides; static snapshot built 2026-12-27), a bundled Roblox API reference of 978 classes (`resources/forge-roblox-api.json.gz`), and a 68,055-word English wordbook (`resources/forge-wordbook.json.gz`), local passage ranking, a bounded page reader with numbered citations and a private page cache, plus live keyless sources (Bing Web and News RSS, Wikipedia, DuckDuckGo, Open-Meteo weather, Roblox DevForum and MDN). It passes the trainer's five-case gate (two Lua tasks, one Roblox Script task, one logic question and one plain-answer question), answered all 4 logic questions and all 4 plain-answer questions in the 8-prompt everyday probe check, and got valid answers for 17 of 20 sampled lessons (20 of 20 had a plan). In the 17-prompt code wording check run with `check_student.py --wording-probes`, 16 of 17 answers were valid; the "add two numbers with a function" request still failed. It is still a small model: its own draft can miss new wording, but the local reasoning layer reads the full chat and combines stored knowledge and real chat turns, and a deterministic tool bridge calls the app's 3D, image, sound, rig, UI, insert and Studio tools when the app offers them. It can still miss hard tasks. Use **Train own model** or pick another model for hard tasks. The llama.cpp teacher files are not bundled in these downloads: to use Local AI as the teacher, put `llama-server.exe` in the `llama` subfolder and `qwen2.5-coder-1.5b-instruct-q4_k_m.gguf` in the main folder of `%LOCALAPPDATA%\StudioForge\local-engine`. The app makes a per-user key file at `%LOCALAPPDATA%\StudioForge\local-engine.key` and passes the key to the engine as an environment variable. Web pages and programs without the key cannot use the local engine ports; a program running as your Windows user can read the key file. The app refuses another server on its ports that does not enforce the key. Other models can use free keyless providers such as Pollinations, LLM7, Kilo, OVHcloud, BlockRun, and AI Horde.

### Models and privacy

- **Keyless by default.** Public builds contain no owner keys and no shared relay address. A maintainer can deploy the relay in `relay-worker/` and build with relay configuration; provider keys stay in Cloudflare secrets and never enter the app. See [KEY_SYSTEMS.md](KEY_SYSTEMS.md) for the provider notes.
- **Trained-data releases.** The publisher strips prompts, paths, and timestamps from model updates. Training data, prompts, and checkpoints stay on your PC, except redacted chat turns sent to the chat teacher when Best keyless AI is selected. Forge V1.0 chat runs only on StudioForge's own student model on this PC (the fresh-install default); chat text leaves this PC only when you pick another free remote model or set the chat teacher to Best keyless AI. The local Ollama and LM Studio chat runtimes stay retired: a saved selection on one of them, or a Forge profile from before the local-engine revision, moves once to Forge V1.0 on the local engine, with an in-app notice explaining the change.
- **Training targets.** Forge 3D and Forge chat train separate local models. Forge chat learns only from your finished chats; built-in patterns never enter its learned chat-lesson index or prompt. The read-only bundled lesson memory (`resources/forge-lessons.json`) and StudioForge Search index are fixed reference data used by the local reasoner. It does not train on Roblox game files. Separately, the always-sent Roblox rules include built-in verified game data (facts from the app's own benchmark checks and Luau-verified sample games). It is plain reference data, not a training pack or lesson, and contains no third-party text, code or assets. Forge 3D reads Roblox place files on this PC only; they are never sent to the teacher. The chat teacher starts on **Local AI** (Qwen2.5 Coder 1.5B on this PC; no chat text leaves the PC). Every user can switch it to **Best keyless AI** (Nemotron 3.5 Super VL through a free online route; secrets are redacted first). Local AI uses the Trainer's training budget, CPU threads and GPU memory settings, plus the local engine files named above. Raw lessons stay local if the teacher is unavailable. The Trainer shows the teacher state and waiting lesson count, and has **Retry now** to skip the retry wait. The from-zero teacher/student course in the trainer teaches Luau and Roblox code plus a logic-reasoning stage and a plain-answer stage, with the coding standards, safe remote validation, round-logic, performance (sleep, yields and event-driven work) and server-owned economy stages, and it trains Forge V1.0 in everything else the app does too: StudioForge's own tools in chat (3D models, images, sound, UI, Studio tools and search), Roblox Studio building without code, game design, the wider coding world (Python, JavaScript, HTML, CSS, APIs, JSON, Git, databases and debugging) and everyday school knowledge. The bundled lesson bank `resources/forge-lessons.json` carries the same five areas as plain lessons for the local reasoner and the own-model trainer. Forge V1.0 chat also searches the web in the app with **StudioForge Search**: its bundled index (`resources/forge-search-index.json`, a static snapshot built by `scripts/build-search-index.py`; rerun that script in `app/` to refresh it) ranks local passages first, deep-searches with the first pass plus sharper follow-up queries, reads up to four live pages through an SSRF-safe reader (DNS-checked hosts, checked redirects, streaming byte cap, one absolute deadline), and adds keyless live sources (Bing Web and News RSS, Wikipedia, DuckDuckGo, Open-Meteo weather with today's high, low and rain chance, Roblox DevForum title search and MDN). Replies are a short summary with clickable numbered source links (not a raw result list), and read pages are cached on this PC for seven days; only the search phrase goes over plain HTTP and Forge chat text is not sent to a remote AI. When Local AI files are missing, **Open local-engine folder** opens the folder and names the files to add. Chat lessons are stored in one compact gzip journal (`corpus.jsonl.gz`); the search index is built in memory, so no duplicate index file is kept on disk. Old uncopylocked-game journals (`games.jsonl` and `games.jsonl.gz`) and their import manifest are removed from the chat-training folder. Local AI keeps complete code blocks when the small teacher drops them or shrinks them to a stub.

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

- **Version:** 0.1.42 (Windows builds; macOS builds remain 0.1.30 until the next macOS release build)
- **Website:** [github.com/StudioForge-Team/StudioForge-ai/releases/tag/studioforge](https://github.com/StudioForge-Team/StudioForge-ai/releases/tag/studioforge) — downloads and release notes on GitHub
- **Windows installer:** `StudioForge.Installer.exe` (453,299,932 bytes) — keyless 0.1.42 build with no owner keys and no relay address
- **SHA-256 (Windows installer):** `a354ffb046afcc24826b3c02846e0e1e29e73969cdbba27536954964c01ce7cf`
- **Windows portable:** `StudioForge-0.1.42-win-x64-portable.zip` (532,331,746 bytes) — keyless 0.1.42 build with no owner keys and no relay address; unzip and run `win-unpacked\StudioForge AI.exe`; no installation
- **SHA-256 (Windows portable):** `c705b0dae1fbf8afe4931808ca432afb2eed387aa09d397dbafb74a19f7f85b1`
- **Windows app bundle:** `StudioForge-0.1.42-windows-app.zip` (64,410,439 bytes) — built app code and bundled weights for inspection, not an installer; it does not include the trainer runtime or the 3D asset folders
- **SHA-256 (Windows app bundle):** `997848e5cef00f8a7ae0533728ca2d360d55daa21f0a81a5d7c7a1538c92a76f`
- **macOS (0.1.30):** `StudioForge-0.1.30-arm64.dmg` (200,514,416 bytes) and `StudioForge-0.1.30-x64.dmg` (204,561,510 bytes), plus matching update zips `StudioForge-0.1.30-arm64.zip` (195,896,770 bytes) and `StudioForge-0.1.30-x64.zip` (199,947,463 bytes) — unsigned keyless builds
- **SHA-256 (macOS):** arm64 DMG `21c22fdb69ee9501fd4e721892d7cb662ce06a13b7a5417e7391b3b88b5afb67`; arm64 ZIP `77474d8181d8f4a767a180177c8c1548de80971bb17f193846bbea2ee6b59476`; x64 DMG `9c6b5b125ed2ccdd31b045c2e0d50566c4034245c5b9fa31a2b0e23ab160c68e`; x64 ZIP `2cf8df6cc8560bdd5754ee1c5fa0be3290d91fa64544c51aece12490164718d1`
- **Checksums:** [SHA256SUMS.txt](SHA256SUMS.txt) covers the Windows installer, portable zip, app bundle zip, macOS DMGs and update zips, `latest.yml`, and `latest-mac.yml`; the two `latest` manifests also carry SHA-512 hashes for every file they list.
- **Updates:** The public Windows 0.1.42 builds ship without an update feed, so they do not check automatically: download the new installer or portable zip and install it over the old version. The app's App updates card shows the same note. On macOS, download the new `.dmg` until the build is signed and notarized.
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
