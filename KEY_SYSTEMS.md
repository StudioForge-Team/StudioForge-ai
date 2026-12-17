# Key systems and provider notes

Last checked: 17 December 2026. Free tiers change often; each provider page is the source of truth.

The assistant's own label is **Forge V1.0**. The product name stays **StudioForge AI**.

## Current model access

StudioForge public builds are **keyless**:

- The app has no API key field. Public downloads contain no owner API keys and no shared relay address.
- Chat uses keyless hosted providers such as Pollinations, LLM7, Kilo, OVHcloud, BlockRun, and AI Horde. Public endpoints and their limits can change without notice.
- **Forge V1.0** chat uses local engine files on the PC when present; those engine files are not bundled in public downloads.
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
