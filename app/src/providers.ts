// StudioForge is free-only for users. Every provider here answers without asking the user for an
// account, API key or card. A keyed preset uses a free key supplied by the app owner, either in the
// build or on the owner-run relay; the reader never needs their own key. Local runtimes stay on this PC.
import { RELAY_TOKEN, RELAY_URL } from "./relay.local";

const RELAY_READY = Boolean(RELAY_URL && RELAY_TOKEN);

export type ProviderPreset = {
  id: string;
  name: string;
  description: string;
  baseUrl: string;
  /** Listed as a recommended pick in the picker. */
  recommended?: boolean;
  /** Answers without any key from the user, so the app must not ask for one. */
  keyless?: boolean;
  /** Hidden until the build supplies a free key. */
  keyed?: boolean;
  /** Hidden until its built-in add-on is installed from Settings. */
  requiresInstall?: boolean;
  /** Hidden until the owner configures a shared relay URL. */
  requiresRelay?: boolean;
  /** A shared owner-run relay, not a provider the user signs up for. */
  shared?: boolean;
  /** An app-owned model identity that is not a provider catalogue. */
  virtual?: boolean;
};

export const PROVIDERS: ProviderPreset[] = [
  {
    id: "forge",
    name: "Forge V1.0",
    description: "Forge V1.0, the app's own model profile. It adds its own instructions and runs each reply on the local engine on this PC.",
    baseUrl: "http://127.0.0.1:11435/v1",
    keyless: true,
    virtual: true,
  },
  {
    id: "aihorde",
    name: "AI Horde (free)",
    description: "Free public volunteer queue with no account. Prompts are not private; do not send secrets.",
    baseUrl: "https://oai.aihorde.net/v1",
    keyless: true,
  },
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
    id: "kilo",
    name: "Kilo (free)",
    description: "Free models through Kilo's keyless gateway. No account or key.",
    baseUrl: "https://ai-gateway.kilo.ai/api/v1",
    keyless: true,
  },
  {
    id: "ovh",
    name: "OVHcloud (free)",
    description: "Top open models through OVHcloud's anonymous endpoints. No account or key.",
    baseUrl: "https://oai.endpoints.kepler.ai.cloud.ovh.net/v1",
    keyless: true,
  },
  {
    id: "blockrun",
    name: "BlockRun (free)",
    description: "Strong open models through BlockRun's keyless gateway. No account or key.",
    baseUrl: "https://blockrun.ai/api/v1",
    keyless: true,
  },
  {
    id: "relay",
    name: "Shared relay (free)",
    description: "Good free models through the app owner's shared relay. No account or key for you; the owner's key stays on the relay.",
    baseUrl: "",
    keyless: true,
    shared: true,
    requiresRelay: true,
  },
  {
    id: "zai",
    name: "Z.ai (free)",
    description: RELAY_READY
      ? "Free GLM Flash models through the app's shared relay. No account or key for you."
      : "Free GLM Flash models through the app's Z.ai key. No account or key for you.",
    baseUrl: RELAY_READY ? RELAY_URL : "https://api.z.ai/api/paas/v4",
    keyed: true,
  },
  {
    id: "nvidia",
    name: "NVIDIA (free)",
    description: "Free NVIDIA NIM endpoints for strong open models. Uses the app's NVIDIA key; no account or key for you.",
    baseUrl: "https://integrate.api.nvidia.com/v1",
    keyed: true,
  },
  {
    id: "google",
    name: "Google (free)",
    description: "Free Gemini models through the app's Google AI Studio key. No account or key for you.",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    keyed: true,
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
];
