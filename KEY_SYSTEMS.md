# Key systems to get next

Last checked: 11 December 2026. Free tiers change often; the provider page is the source of truth.

The assistant's own label is **Forge V1.0**. The product name stays **StudioForge AI**.

## Get these first

### 1. Google AI Studio — best all-round free tier
- **Key page:** https://aistudio.google.com/apikey
- **Free models:** Gemini 4 Hydrogen, Gemini 3.8 Flash, Gemini 3.6 Flash, Gemma 4.
- **No card.** Create an API key with one click.
- **Limits:** shown per project in AI Studio and reset daily.
- **Privacy:** free-tier prompts may be reviewed and used to improve Google products. Do not send private game code if that is not acceptable.
- **Why it is good:** strong coding and vision models, a large context window, and the simplest signup here.
- **In this app:** add `"google"` to `app/free-keys.local.json`, then run `npm run keys:free`. A public build can serve Gemini through the shared relay.
- **OpenAI-compatible base URL:** `https://generativelanguage.googleapis.com/v1beta/openai/`

### 2. NVIDIA NIM — biggest free catalog
- **Key page:** https://build.nvidia.com/ — open a model marked **Free Endpoint**, then choose **Generate API Key**.
- **Free models:** 36+ endpoints, including MiniMax M3.1 Flash, GLM 5.3 Flash, Inkling 2 Mini, Nemotron 3.5 Super, Step 5 Preview and Mistral Large 4.
- **Not in the app:** Kimi K3.1 Pro is a free endpoint but did not answer a tool probe in 75 seconds. DeepSeek V4 is not in the hosted model list this key sees.
- **No card.**
- **Limits:** up to about 40 requests/minute per key, depending on the model.
- **Restriction:** free endpoints are for prototyping, research and testing, not production. Prompts may be recorded.
- **Why it is good:** lets the app try several strong open models without a paid account.
- **In this app:** add `"nvidia"` to `app/free-keys.local.json`, then run `npm run keys:free`.
- **OpenAI-compatible base URL:** `https://integrate.api.nvidia.com/v1`

### 3. Groq — best speed, with a cut coming
- **Key page:** https://console.groq.com/keys
- **Free models:** `openai/gpt-oss-120b`, `openai/gpt-oss-20b`, `qwen/qwen3.8-27b`.
- **No card.**
- **Limits today:** about 30 requests/minute and 1,000 requests/day per model, 8,000 tokens/minute and 200,000 tokens/day.
- **From 14 December 2026:** Groq announced 10 requests/minute and 100 requests/day for every free model, counted across the whole organisation. Use it for short, fast sessions.
- **Why it is good:** very fast replies made for agent loops and tool calls.
- **OpenAI-compatible base URL:** `https://api.groq.com/openai/v1`

### 4. Cloudflare Workers AI — useful daily quota
- **Key page:** https://dash.cloudflare.com/profile/api-tokens — choose **Create Token**, then the **Workers AI** template. Copy the **Account ID** from the dashboard.
- **Free models:** Llama 3.3 70B, `gpt-oss-120b`, Qwen3, Kimi K2.5 and more.
- **No card.**
- **Limits:** 10,000 Neurons per day, shared across the account.
- **Why it is good:** a real daily allowance that does not use the main chat quota.
- **OpenAI-compatible endpoint:** `https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/v1`

### 5. Cohere — good writing and reasoning
- **Key page:** https://dashboard.cohere.com/api-keys
- **Free models:** Command A+, Command A Reasoning, and the rest of the Cohere catalog through a trial key.
- **No card.**
- **Limits:** about 1,000 API calls/month and 20 requests/minute.
- **Restriction:** trial keys are for evaluation, not commercial production. Prompts are not used for training.
- **Why it is good:** careful long-form answers and a training opt-out.
- **OpenAI-compatible base URL:** `https://api.cohere.ai/compatibility/v1`

## Already in the app
| Provider | Key page | State |
| --- | --- | --- |
| Z.ai | https://z.ai/manage-apikey/apikey-list | `glm-4.7-flash` and `glm-4.6v-flash` |
| NVIDIA NIM | https://build.nvidia.com/ | Seven free endpoints: MiniMax M3.1 Flash, GLM 5.3 Flash, Inkling 2 Mini, Nemotron 3.5 Super, Nemotron 3 Ultra, Step 5 Preview and Mistral Large 4. |
| Google AI Studio | https://aistudio.google.com/apikey | `gemini-4-hydrogen` and `gemini-3.8-flash`; the shared relay can also serve Gemini. |
| OpenRouter | https://openrouter.ai/keys | Free `:free` roster rotates (19 models at the last check); 20 RPM / 50 RPD, or 1,000 RPD after a one-time USD 10 credit purchase. Check the live list. |
| Cerebras | https://cloud.cerebras.ai/ | $5 trial credit for 30 days; a card is required |

## Before you put these in the app
- These are personal test keys. Do not embed one key in an installer, a Git commit, or a shared build.
- For other users, use BYOK (each user pastes their own key) or a relay that keeps the key on the server and enforces a rate limit.
- NVIDIA and Cohere free keys are evaluation-only. Do not ship them as the production route.
- Google and NVIDIA may review free-tier prompts. Say so before game code is sent.
- Groq and Cloudflare limits apply to the whole account, so a second key does not add quota.

## Do not add
- **GitHub Models** — retired on 30 July 2026.
- **Mistral** — key creation now requires billing.
- **Hugging Face** — free accounts no longer get monthly inference credits.
- **SambaNova** — free tier is evaluation-only at 20 requests/day.
- **Fireworks** — paid only; no genuine free key tier.

Mistral's own key now needs billing, but Mistral Large 4 is in the app through the NVIDIA free endpoint.

## Key safety
- Never paste a key into chat, a Git commit, or a screenshot.
- The app should store the key locally and redact it from logs.
- These five need no credit card. Do not add billing details for a free test.
