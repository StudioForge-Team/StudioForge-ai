// StudioForge is free-only by design. These are the providers that work without a paid plan or
// card: keyless remote gateways, free API-key tiers and models running on this PC.
export type ProviderPreset = {
  id: string;
  name: string;
  description: string;
  baseUrl: string;
  /** Listed as a recommended pick in the picker. */
  recommended?: boolean;
  /** Answers without any key, so the app must not ask for one. */
  keyless?: boolean;
  /** Free API key required; the user creates it on the provider's site. */
  requiresKey?: boolean;
  /** Where the user creates the free API key. */
  keyUrl?: string;
  /** Label shown next to the key field. */
  keyLabel?: string;
  /** Hidden until its built-in add-on is installed from Settings. */
  requiresInstall?: boolean;
};

export const PROVIDERS: ProviderPreset[] = [
  {
    id: "pollinations",
    name: "Pollinations (free)",
    description: "Free keyless chat. No account or card; availability is checked when the model menu opens.",
    baseUrl: "https://text.pollinations.ai/openai",
    keyless: true,
    recommended: true,
  },
  {
    id: "llm7",
    name: "LLM7 (free)",
    description: "Free keyless gateway with several open chat models; shared anonymous capacity.",
    baseUrl: "https://api.llm7.io/v1",
    keyless: true,
  },
  {
    id: "groq",
    name: "Groq (free key)",
    description: "Fast open models with a free API key and daily limits. No card required.",
    baseUrl: "https://api.groq.com/openai/v1",
    requiresKey: true,
    keyUrl: "https://console.groq.com/keys",
    keyLabel: "Groq API key",
  },
  {
    id: "gemini",
    name: "Google Gemini (free key)",
    description: "Gemini's free API tier from Google AI Studio. No billing required.",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    requiresKey: true,
    keyUrl: "https://aistudio.google.com/apikey",
    keyLabel: "Gemini API key",
  },
  {
    id: "nvidia",
    name: "NVIDIA NIM (free key)",
    description: "Free hosted NIM endpoints for open models. Rate-limited, with no card required.",
    baseUrl: "https://integrate.api.nvidia.com/v1",
    requiresKey: true,
    keyUrl: "https://build.nvidia.com/settings/api-keys",
    keyLabel: "NVIDIA API key",
  },
  {
    id: "ollama",
    name: "Ollama (local, free)",
    description: "Models already installed on this PC through Ollama. Nothing leaves the computer.",
    baseUrl: "http://127.0.0.1:11434/v1",
    keyless: true,
  },
  {
    id: "lmstudio",
    name: "LM Studio (local, free)",
    description: "Models served by LM Studio on this PC. Nothing leaves the computer.",
    baseUrl: "http://127.0.0.1:1234/v1",
    keyless: true,
  },
  {
    id: "localai",
    name: "Local AI (built-in, free)",
    description: "The model you install from Settings. Runs on this PC with no account or API key.",
    baseUrl: "http://127.0.0.1:11435/v1",
    keyless: true,
    requiresInstall: true,
  },
];
