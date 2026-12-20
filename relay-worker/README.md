# StudioForge shared relay

This Worker is the secure boundary for the keyed free models. The provider keys live only in
Cloudflare secrets. The Windows app ships one public relay token, never a provider key.

## What it serves

| App model ID | Upstream | Context | Capabilities |
| --- | --- | --- | --- |
| `glm-4.7-flash` | Z.ai | 200K | text, tools, reasoning |
| `glm-4.6v-flash` | Z.ai | 128K | text, tools, reasoning, vision |
| `gpt-oss-120b` | Cerebras | 131K | text, tools, reasoning |
| `qwen-3-235b-a22b-instruct-2507` | Cerebras | 262K | text, tools |
| `deepseek/deepseek-r1:free` | OpenRouter | 164K | text, tools, reasoning |
| `qwen/qwen3-235b-a22b:free` | OpenRouter | 262K | text, tools |
| `meta-llama/llama-4-maverick:free` | OpenRouter | 1M | text, tools, vision |

`/models` returns only the rows whose provider secret is set. Z.ai is required. Cerebras and
OpenRouter are optional; their models appear when their keys exist. No paid model is included.

## Deploy

Requirements: Node 22, a Cloudflare account, and a Z.ai API key.

```bash
cd relay-worker
npx wrangler login
npx wrangler secret put ZAI_API_KEY
# Optional extra free keyed models:
npx wrangler secret put CEREBRAS_API_KEY
npx wrangler secret put OPENROUTER_API_KEY
# Change [vars] RELAY_TOKEN in wrangler.toml first, or set it as a secret:
npx wrangler secret put RELAY_TOKEN
npx wrangler deploy
```

Wrangler prints the public URL, for example
`https://studioforge-relay.<account>.workers.dev`. A custom domain is optional.

Set a long random `RELAY_TOKEN` as a Worker secret before deploy. Use the same value in the app
build and the GitHub repository variable. The Worker refuses to serve without it.

## Test

```bash
export RELAY_TOKEN=the-same-value
curl -s https://studioforge-relay.<account>.workers.dev/models \
  -H "x-studioforge-relay: $RELAY_TOKEN"

curl -s https://studioforge-relay.<account>.workers.dev/chat/completions \
  -H "Authorization: Bearer $RELAY_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"model":"glm-4.7-flash","messages":[{"role":"user","content":"Reply with OK."}],"max_tokens":8}'
```

## Connect the app

Create `app/relay.local.json` (it is git-ignored):

```json
{
  "url": "https://studioforge-relay.<account>.workers.dev",
  "token": "the-same-value"
}
```

Then build without the Z.ai key:

```bash
cd app
npm run relay:build
npm run package
```

The Z.ai provider points at the relay, and the app's shared relay provider lists the Worker's
models. Do not run `npm run keys:free` for this public build. The relay token is not a provider
key; it is safe to ship, but rotate it if it is abused.

For the GitHub workflow, set these repository variables:

- `STUDIOFORGE_RELAY_URL` — the Worker URL.
- `STUDIOFORGE_RELAY_TOKEN` — the same relay token.

Never add `ZAI_API_KEY`, `CEREBRAS_API_KEY` or `OPENROUTER_API_KEY` to GitHub.

## Rate limits and security

- The app token is a gate, not a secret. It ships inside the installer. Rotate it and rebuild if it
  leaks.
- The provider keys are Cloudflare secrets. Never put them in `wrangler.toml`, GitHub, the app, or
  a log.
- `wrangler.toml` defines the `RATE_LIMITER` binding (60 requests a minute per IP, namespace
  `1001`). The Worker calls it and returns a clear 429 with `Retry-After`. The limit takes effect
  after the next `wrangler deploy`. You can also add a Cloudflare Rate Limiting rule for the
  Worker as a second layer.
- The request body limit is 2 MB. The relay accepts only the listed models and paths.
- Upstream error bodies are passed through only after the provider key is redacted.
- The free upstream quotas are shared by every user. A small user base is the intended use.
- A build with the relay has no Z.ai key in the app package. The local owner-key build still embeds
  an obfuscated key and is not safe for a public download.

## Windows GitHub build

The `windows-release.yml` workflow builds the app with the relay and uploads the app build. It
cannot create the NSIS installer on a GitHub-hosted runner: the installer needs the Windows portable
Python + PyTorch runtime (`app/trainer/runtime`) and the private u2netp, scenes cache and own-unet
assets, which are not in this repository. The workflow states this limitation.

Build the secure installer locally on a Windows PC that has those assets:

```bash
cd app
npm run relay:build
npm run package
```

Use the same relay URL and token. Do not publish the local owner-key installer.
