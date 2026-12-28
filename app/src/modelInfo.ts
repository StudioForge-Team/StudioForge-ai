// Facts taken from each shipped free provider's own published docs and live catalogue.
// A model with no entry shows its provider and capabilities rather than a guess.

import type { ModelFacts } from "./chat/modelChoices";

export const MODEL_INFO: Record<string, Record<string, ModelFacts>> = {
  forge: {
    "forge-ai-v1.0": {
      strengths: "Forge V1.0 with its own voice, 5M local chat memory, a local trainer for finished chats and a local reasoner that combines its lesson memory, bundled docs and full chat history; replies run on StudioForge's own model trained on this PC, with multi_edit for Studio scripts and web_search for the internet",
    },
  },
  pollinations: {
    "openai-fast": {
      strengths: "GPT-6 Luna through Pollinations' free keyless endpoint",
    },
  },
  llm7: {
    "gemma4:31b": {
      strengths: "Gemma 4 31B with a 256K context, image input, and free anonymous access",
    },
    "gpt-oss:20b": {
      strengths: "Fast open-weight reasoning and coding model with a 128K context window",
    },
  },
  aihorde: {
    "Qwen/Qwen4-35B-A3B": {
      strengths: "Qwen4 35B with a 160K context and tools, through AI Horde's public volunteer queue; prompts are not private",
    },
    "Qwen/Qwen3.8-Flash-Next": {
      strengths: "Qwen3.8 Flash Next with a 65K context and tools, through AI Horde's public volunteer queue; prompts are not private",
    },
  },
  ovh: {
    "DeepSeek-V4.1-Flash-1017": {
      strengths: "Top-tier DeepSeek V4.1 with a 1M context, free through OVHcloud",
    },
    "Qwen3.8-27B": {
      strengths: "Qwen3.8 27B with a 262K context and 86% on SWE-bench Verified",
    },
    "Qwen3.6-27B": {
      strengths: "Newer dense 27B Qwen with a 262K context; beats Qwen3.5 397B on agentic coding",
    },
    "qwen3.6-35b-a3b": {
      strengths: "Light 35B MoE with 3B active weights, a 262K context and strong agentic coding",
    },
    "Qwen3.5-397B-A17B": {
      strengths: "397B Qwen3.5 flagship with a 262K context, free through OVHcloud",
    },
    "gpt-oss-120b": {
      strengths: "OpenAI's 120B open-weight coding and reasoning model with a 131K context, free through OVHcloud",
    },
  },
  blockrun: {
    "stepfun/step-5-preview": {
      strengths: "StepFun's Step 5 Preview with a 1M context, image input, strong coding and agent tools",
      quickStart: true,
    },
    "thinkingmachines/inkling-2-small": {
      strengths: "Thinking Machines' 594B sparse model with a 1M context, image input and strong repository coding",
    },
    "nvidia/minimax-m3.1-flash": {
      strengths: "MiniMax M3.1 Flash with a 1M context and strong agentic coding",
      quickStart: true,
    },
    "nvidia/nemotron-3.5-bolt": {
      strengths: "Fast 74B Nemotron 3.5 Bolt with a 131K context, image input and agent tools",
      quickStart: true,
    },
  },
  zai: {
    "glm-4.7-flash": {
      strengths: "GLM 4.7 Flash, a fast free model for coding and tools",
    },
    "glm-4.6v-flash": {
      strengths: "GLM 4.6V Flash with image input, free through Z.ai",
    },
  },
  nvidia: {
    "z-ai/glm-5.3-flash": {
      strengths: "GLM 5.3 Flash with a 1M context, image input and strong coding, free through NVIDIA",
    },
    "minimaxai/minimax-m3.1-flash": {
      strengths: "MiniMax M3.1 Flash with image input, agentic coding and a 262K context",
    },
    "thinkingmachines/inkling-2-mini": {
      strengths: "Inkling 2 Mini: 26B, a 1M context and strong agentic coding, free through NVIDIA",
    },
    "nvidia/nemotron-3.5-super-vl-120b-a12b": {
      strengths: "Nemotron 3.5 Super: 120B, image input and a 262K context, free through NVIDIA",
    },
    "nvidia/nemotron-3-ultra-550b-a55b": {
      strengths: "Nemotron 3 Ultra: 550B frontier reasoning with a 1M context, free through NVIDIA",
    },
    "stepfun-ai/step-5-preview": {
      strengths: "Step 5 Preview with a 1M context and image input, free through NVIDIA",
    },
    "mistralai/mistral-large-4-1t-a52b": {
      strengths: "Mistral Large 4 with image input, native tool calls and a 262K context, free through NVIDIA",
    },
  },
  google: {
    "gemini-4-hydrogen": {
      strengths: "Gemini 4 Hydrogen with a 1M context, image input and strong agentic reasoning, free through Google AI Studio",
    },
    "gemini-3.8-flash": {
      strengths: "Gemini 3.8 Flash with a 1M context, image input and fast agentic coding, free through Google AI Studio",
    },
  },
  relay: {
    "glm-4.7-flash": {
      strengths: "GLM 4.7 Flash through the shared relay; fast free coding and tools",
    },
    "glm-4.6v-flash": {
      strengths: "GLM 4.6V Flash with image input, through the shared relay",
    },
    "gpt-oss-120b": {
      strengths: "OpenAI's 120B open-weight model with a 131K context, through the shared relay",
    },
    "qwen-3-235b-a22b-instruct-2507": {
      strengths: "Qwen3 235B with a 262K context, through the shared relay",
    },
    "deepseek/deepseek-r1:free": {
      strengths: "DeepSeek R1 reasoning model, through the shared relay",
    },
    "qwen/qwen3-235b-a22b:free": {
      strengths: "Qwen3 235B with a 262K context, through the shared relay",
    },
    "meta-llama/llama-4-maverick:free": {
      strengths: "Llama 4 Maverick with a 1M context and image input, through the shared relay",
    },
    "gemini-4-hydrogen": {
      strengths: "Gemini 4 Hydrogen with a 1M context, image input and strong agentic reasoning, through the shared relay",
    },
    "gemini-3.8-flash": {
      strengths: "Gemini 3.8 Flash with a 1M context and image input, through the shared relay",
    },
  },
  kilo: {
    "reflection/beam-contributor": {
      strengths: "Reflection's 501B Beam 1.0 with a 1M context, strong at coding and agent tools",
    },
    "nvidia/nemotron-3-ultra-550b-a55b:free": {
      strengths: "NVIDIA's largest free Nemotron with a 1M context, below the newer 3.5 Super",
    },
    "nvidia/nemotron-3.5-super-vl:free": {
      strengths: "NVIDIA's top 3.5 reasoning model: 120B, 1M context and image input; free through Kilo, prompts may be used for training",
    },
    "meta/muse-ember-1.1:free": {
      strengths: "Muse Ember 1.1 with a 1M context and image, audio and video input",
    },
    "nvidia/nemotron-3.5-lightning:free": {
      strengths: "NVIDIA's fast Nemotron 3.5 model with a 1M context",
    },
    "google/gemma-4-31b-it:free": {
      strengths: "Gemma 4 31B with a 262K context and image and video input",
    },
  },
};

/** The model the app picks automatically for a provider, when that model is available. */
export const RECOMMENDED: Record<string, string> = {
  pollinations: "openai-fast",
  aihorde: "Qwen/Qwen4-35B-A3B",
  llm7: "gpt-oss:20b",
  kilo: "nvidia/nemotron-3.5-super-vl:free",
  blockrun: "stepfun/step-5-preview",
  ovh: "DeepSeek-V4.1-Flash-1017",
  relay: "glm-4.7-flash",
  zai: "glm-4.7-flash",
  nvidia: "minimaxai/minimax-m3.1-flash",
  google: "gemini-4-hydrogen",
};

export function infoFor(providerId: string, modelId: string): ModelFacts | undefined {
  return MODEL_INFO[providerId]?.[modelId];
}
