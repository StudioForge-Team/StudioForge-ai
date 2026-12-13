# StudioForge shared relay

A tiny OpenAI-compatible relay that gives StudioForge users good free-tier models without asking
them for a key. The **owner** keeps one (or more) free-tier upstream key on the relay. The desktop
client only knows the relay URL; it never receives or stores an upstream key.

The relay is a separate Node/TypeScript service. Its source and built output are not part of the
desktop bundle, and no key belongs in this repository, a client build, or a chat message.

## Turn it on

Build and run from the repository root:

```bash
cd relay
npm run build
```

Set the owner key in the relay process environment. For one upstream:

```bash
# macOS/Linux
RELAY_UPSTREAM_URL="https://api.groq.com/openai/v1" \
RELAY_UPSTREAM_KEY="<owner free-tier key>" \
RELAY_MODELS="openai/gpt-oss-120b,openai/gpt-oss-20b" \
RELAY_PORT=8787 \
npm start
```

```powershell
# Windows PowerShell (current terminal only)
$env:RELAY_UPSTREAM_URL = "https://api.groq.com/openai/v1"
$env:RELAY_UPSTREAM_KEY = "<owner free-tier key>"
$env:RELAY_MODELS = "openai/gpt-oss-120b,openai/gpt-oss-20b"
$env:RELAY_PORT = "8787"
npm start
```

Then start StudioForge with the relay URL. The relay provider appears in **Models** as
**Shared relay (free)** and needs no key:

```bash
# macOS/Linux
STUDIOFORGE_RELAY_URL="http://127.0.0.1:8787" npm run dev
```

```powershell
$env:STUDIOFORGE_RELAY_URL = "http://127.0.0.1:8787"
npm run dev
```

For a packaged build, set `STUDIOFORGE_RELAY_URL` in the environment that launches the app, or bake
the URL into `app/electron/relayProvider.ts` (`BUILT_IN_RELAY_URL`). If the URL is unset, the relay
provider is hidden and the existing keyless providers (Pollinations / LLM7 / Kilo / local) remain in
the picker. If a saved relay is unreachable, the desktop tries the existing keyless Pollinations route
for that first reply and says so in the chat; it does not silently switch a personal-key model.

`openai/gpt-oss-120b` / `openai/gpt-oss-20b` are Groq ids. NVIDIA NIM, Gemini's OpenAI-compatible
endpoint and OpenRouter work by changing these three values, not code:

| Provider | `RELAY_UPSTREAM_URL` | Example model id |
| --- | --- | --- |
| Groq | `https://api.groq.com/openai/v1` | `openai/gpt-oss-120b` |
| NVIDIA NIM | `https://integrate.api.nvidia.com/v1` | `openai/gpt-oss-20b` |
| Gemini | `https://generativelanguage.googleapis.com/v1beta/openai` | `gemini-2.5-flash` |
| OpenRouter | `https://openrouter.ai/api/v1` | `openai/gpt-oss-20b:free` |

The model ids in `RELAY_MODELS` are the ids the **upstream** expects. The relay returns those same
ids to the desktop.

## Several upstreams at once

Use `RELAY_UPSTREAMS` instead of the single-upstream variables. Each entry names its key's
environment variable and can give a model a unique relay id and a different upstream id:

```json
[
  {
    "name": "nvidia",
    "baseUrl": "https://integrate.api.nvidia.com/v1",
    "apiKeyEnv": "NVIDIA_OWNER_KEY",
    "models": [
      { "id": "nvidia/gpt-oss-120b", "model": "openai/gpt-oss-120b", "name": "GPT-OSS 120B" },
      { "id": "nvidia/nemotron", "model": "nvidia/nemotron-3-super-120b-a12b" }
    ]
  },
  {
    "name": "groq",
    "baseUrl": "https://api.groq.com/openai/v1",
    "apiKeyEnv": "GROQ_OWNER_KEY",
    "models": ["openai/gpt-oss-20b"]
  }
]
```

Set `NVIDIA_OWNER_KEY`, `GROQ_OWNER_KEY`, and `RELAY_UPSTREAMS` (the JSON above) in the relay
environment. If `apiKeyEnv` is omitted, that entry reads `RELAY_UPSTREAM_KEY`. Duplicate relay model
ids are rejected at startup; use the `id` override to keep them unique.

## Limits and privacy

- Per-client-IP limits: `RELAY_RPM` (requests/minute, default 20), `RELAY_TPM`
  (tokens/minute, default 20000), and optional `RELAY_RPD` (requests/day, default unlimited).
- Token accounting reserves the prompt estimate plus `max_tokens` before forwarding, so a slow
  stream cannot overspend the shared budget.
- Limits return HTTP **429** with `Retry-After` and a JSON `retry_after`. StudioForge shows its
  normal **Busy ·** state and suggests another model.
- Set `RELAY_TRUST_PROXY=1` only behind a trusted reverse proxy, so `X-Forwarded-For` is used for
  the client IP. Without it, the socket address is used.
- Upstream keys are read only from the listed environment variables. Client `Authorization`,
  cookies and other headers are not forwarded. The relay never returns a key in a model list,
  completion, error, health response or log.
- The relay only maps configured model ids; it does not proxy arbitrary URLs or models.
- Start with `RELAY_HOST=127.0.0.1` for local use. A public deployment should use a TLS reverse
  proxy and appropriate per-IP / per-install limits.

## Endpoints

- `GET /v1/models` — configured shared models, free pricing and capabilities.
- `POST /v1/chat/completions` — JSON or SSE, depending on `stream: true`.
- `GET /health` — configuration counts and current limit values, no keys.

## Verify locally

No network, paid service or real key is needed for the checks:

```bash
cd app && npm run build:electron
cd ../relay && npm test        # relay unit tests against a stubbed upstream
cd ../relay && npm run verify  # relay + desktop provider layer end to end
```

The end-to-end check starts a stub OpenAI-compatible upstream, runs the relay with a dummy owner
key in its environment, and verifies the model list, non-streaming and streaming replies, a 429
with retry-after, the unreachable-relay fallback decision, and that no client request or response
contains the owner key.
