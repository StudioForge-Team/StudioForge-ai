# Key systems and provider notes

Last checked: 17 December 2026. Free tiers change often; each provider page is the source of truth.

The assistant's own label is **Forge V1.0**. The product name stays **StudioForge AI**.

## Current model access

StudioForge public builds are **keyless**:

- The app has no API key field. Public downloads contain no owner API keys and no shared relay address.
- Chat uses keyless hosted providers such as Pollinations, LLM7, Kilo, OVHcloud, BlockRun, and AI Horde. Public endpoints and their limits can change without notice.
- Fresh installs start on **Forge V1.0**, the app's own model, which runs only on StudioForge's own student model trained on this PC from random weights: a local Python server on `127.0.0.1:11435` with the `forge-own-v1` model id. **Qwen2.5 Coder 1.5B** on `127.0.0.1:11436` is only the training teacher for lessons; it never answers Forge V1.0 chat. No Forge V1.0 chat request goes to a free remote route. The own-model trainer updates only Forge V1.0's student checkpoint; the AI teacher is read-only and is never trained. The own-model server sends the student's short plan first as `reasoning_content` (the app's thinking view), then a Luau script, step-by-step logic answer or plain explanation as the visible reply. A local reasoning layer (`trainer/forge_reasoner.py`) with a tested 47-recipe Roblox pattern library (`trainer/forge_patterns.py`) reads all real chat turns plus the `## Forge V1.0 local lessons` and `## Earlier chat memory` blocks, detects the request intent and parts, resolves follow-ups, solves multi-step word problems, answers history questions from real turns, debugs the last script in context, and composes explanations or combined coding answers from local chat lessons, the bundled 559-lesson memory (`resources/forge-lessons.json`) and the 187-page search index (`resources/forge-search-index.json`). A deterministic native tool bridge (`trainer/forge_tools.py`) lets Forge V1.0 call the tools offered for the turn: the local 3D model, image, sound and rig builders; insert, UI and recipe-install (`execute_luau`) actions; and Studio commands when Studio is connected: place state, console, game tree and script reads, instance inspection, Creator Store asset search and insert, page fetch, playtest start/stop and screenshot. It returns real OpenAI `tool_calls` (stream or non-stream), then answers from the real tool results and never claims a change a tool did not make; how-to questions do not start tool actions. Questions about StudioForge's own features (3D models, images, sounds, rigging, insert, UI, search, training, model choice, Plan mode) get direct answers from `app_feature_answer` with the real tool names and options. It keeps a student draft only when it is coherent and relevant; otherwise it replaces it or says plainly that local knowledge does not cover the request. No remote LLM is called. Forge V1.0 chat also searches the web in the app with **StudioForge Search**: a bundled local index of Roblox Creator Docs and Lua manual excerpts, passage ranking, an SSRF-safe page reader, numbered citations, and a private seven-day page cache, plus live keyless sources (Bing Web and News RSS, Google News RSS when available, Wikipedia, DuckDuckGo, Open-Meteo weather, Roblox DevForum and MDN). It sends only the search phrase over plain HTTP, never Forge chat text to a remote LLM. A saved Ollama or LM Studio selection, or a Forge profile from before the local-engine revision, moves once to Forge V1.0 on the own-model server with an in-app notice.
- Other chat models use free remote routes. The Ollama provider and the LM Studio provider are removed. A chat route gate lets Forge V1.0 reach only its configured local engine URL and refuses retired local providers, local-network addresses and plain HTTP model routes for every other provider. The llama.cpp engine files with Qwen (not bundled in public downloads) serve only the **Local AI** teacher during training lessons; the Windows build bundles the own student model starter checkpoint and its server. The chat teacher starts on Local AI, so fresh installs send no chat text to a free teacher; **Best keyless AI** (Nemotron 3.5 Super VL through a free online route, redacted text only) is an opt-in choice.
- Forge chat always learns from every finished chat, whichever model wrote the reply. Raw lessons are saved and indexed at once, even when automatic training passes or the Forge chat target are off. The Forge chat target gates only Chat teacher refinement and automatic training passes.
- Forge V1.0 recalls its local lessons (up to 12,000 characters per request) and older-chat memory, and the own-model server's reasoner reads the full conversation, local lessons, bundled lesson memory (727 lessons, including everyday general-knowledge lessons and word meanings) and bundled docs to answer. It keeps the topic for short follow-ups (why?, explain more, simpler, give me an example, how do you know?), does arithmetic typed in words and short text summaries, and replies kindly to feelings such as "i'm sad" or "i'm stressed". Lessons, older-chat memory and Forge V1.0 prompts stay on this PC; Forge V1.0 runs only on StudioForge's own student model. The model picker shows Forge V1.0 as a local AI row with a 16K request window, and the free remote models stay listed separately.
- **Forge 3D** runs locally with bundled or trained model weights on Windows x64.
- Trained model updates are published separately with verified manifests. See `app/scripts/publish-trained-data.mjs`.
- Maintainers can deploy the optional relay in `relay-worker/` for a shared relay. Provider keys belong in Cloudflare secrets and never enter the app, Git, or an installer.

## Optional relay provider notes

These notes are for maintainers who choose an upstream provider for the shared relay. They are not setup steps for users; users never paste a provider key into StudioForge.

| Provider | Key page | Notes |
| --- | --- | --- |
| Google AI Studio | https://aistudio.google.com/apikey | Free tier with a large context window. Free-tier prompts may be reviewed and used to improve Google products. |
| NVIDIA NIM | https://build.nvidia.com/ | Large free endpoint catalog. Free endpoints are for prototyping, research and testing; prompts may be recorded. |
| Groq | https://console.groq.com/keys | Fast replies for agent loops. Free daily and per-minute limits apply to the whole account. |
| Cloudflare Workers AI | https://dash.cloudflare.com/profile/api-tokens | Daily free allowance. Create a token with the Workers AI template and copy the Account ID. |
| Cohere | https://dashboard.cohere.com/api-keys | Trial keys are for evaluation, not commercial production. Prompts are not used for training. |

## Relay configuration for maintainers

- Keep upstream provider keys in Cloudflare secrets for `relay-worker/`. Never embed a key in an installer, a Git commit, a screenshot, or a public build.
- A maintainer build can use the shared relay when `STUDIOFORGE_RELAY_URL` and `STUDIOFORGE_RELAY_TOKEN` are set. The token is the app's relay token, not a provider key.
- Without relay configuration, `npm run relay:ensure` writes an empty relay module so the build stays keyless.
- Respect provider terms: NVIDIA and Cohere free keys are evaluation-only; Google and NVIDIA may review free-tier prompts; Groq and Cloudflare limits apply to the whole account.
- Do not add billing details for a free test.

## Before adding a provider

- Check the provider page for current models, limits and privacy terms.
- Confirm the provider works through the OpenAI-compatible relay path in `relay-worker/` before adding it to the app.
- Keep the keyless provider list aligned between `app/electron/keylessProviders.ts` and the renderer presets.

## Do not add

- **GitHub Models** — retired on 30 July 2026.
- **Mistral** — key creation now requires billing.
- **Hugging Face** — free accounts no longer get monthly inference credits.
- **SambaNova** — free tier is evaluation-only at 20 requests/day.
- **Fireworks** — paid only; no genuine free key tier.

Mistral Large 4 can still be reached through the NVIDIA free endpoint if the relay uses it.

## Key safety

- Never paste a key into chat, a Git commit, or a screenshot.
- Keep relay provider keys in Cloudflare secrets and redact them from logs.
- The app has no API key field, so user builds and releases never need provider keys.
