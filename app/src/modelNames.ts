// Model labels. A provider's published name is used when it sends one; otherwise the id is
// formatted into a readable name (vendor prefix dropped, sizes and versions kept intact).
// The raw id is never lost — callers show it underneath when the label differs.

const BRANDS: Record<string, string> = {
  ai: "AI",
  api: "API",
  asr: "ASR",
  aya: "Aya",
  claude: "Claude",
  chatqa: "ChatQA",
  codellama: "Code Llama",
  codegemma: "CodeGemma",
  codestral: "Codestral",
  command: "Command",
  dbrx: "DBRX",
  deepseek: "DeepSeek",
  devstral: "Devstral",
  diffusiongemma: "DiffusionGemma",
  embedqa: "EmbedQA",
  flux: "FLUX",
  fuyu: "Fuyu",
  gemini: "Gemini",
  gemma: "Gemma",
  gemma4: "Gemma 4",
  glm: "GLM",
  gpt: "GPT",
  haiku: "Haiku",
  it: "IT",
  jamba: "Jamba",
  kimi: "Kimi",
  llama: "Llama",
  llama2: "Llama 2",
  llama3: "Llama 3",
  magistral: "Magistral",
  mcp: "MCP",
  minimax: "MiniMax",
  mixtral: "Mixtral",
  moe: "MoE",
  nemoguard: "NemoGuard",
  nemoretriever: "NemoRetriever",
  nemotron: "Nemotron",
  neva: "NEVA",
  nv: "NV",
  nvclip: "NVCLIP",
  ocr: "OCR",
  opus: "Opus",
  oss: "OSS",
  phi: "Phi",
  qa: "QA",
  qwen: "Qwen",
  reason2: "Reason 2",
  recurrentgemma: "RecurrentGemma",
  sonnet: "Sonnet",
  starcoder: "StarCoder",
  starcoder2: "StarCoder 2",
  tts: "TTS",
  ui: "UI",
  vila: "VILA",
  vl: "VL",
  vlm: "VLM",
  xs: "XS",
  yi: "Yi",
};

function titleToken(token: string): string {
  const lower = token.toLowerCase();
  const brand = BRANDS[lower];
  if (brand) return brand;
  // Size and revision tokens keep their compact form: 120b → 120B, a12b → A12B, 8x22b → 8X22B, v3 → V3.
  if (/^(a|e)?\d+(\.\d+)?[bkm]$/.test(lower)) return lower.toUpperCase();
  if (/^\d+x\d+[bkm]$/.test(lower)) return `${lower.slice(0, -1)}${lower.slice(-1).toUpperCase()}`;
  if (/^v\d+(\.\d+)?$/.test(lower)) return lower.toUpperCase();
  if (/^\d+(\.\d+)*$/.test(lower)) return lower;
  // A leading single letter joined to a word (m3.1, o3, r1) is part of the model's name.
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

/** "nvidia/nemotron-3.5-super-vl-120b-a12b" → "Nemotron 3.5 Super VL 120B A12B". */
export function formatModelId(id: string): string {
  const slash = id.indexOf("/");
  const tail = slash >= 0 ? id.slice(slash + 1) : id;
  const parts = tail
    .replace(/[_:]/g, "-")
    .split("-")
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return id;
  return parts.map(titleToken).join(" ");
}

/**
 * A provider's display name without the routing noise: "NVIDIA: Nemotron 3 Ultra (free)" reads
 * as "Nemotron 3 Ultra". The vendor still appears in the row's provider label.
 */
export function cleanModelName(name: string): string {
  return name
    .replace(/\s*\((?:free|paid)\)\s*$/i, "")
    .replace(/^[A-Z][A-Za-z0-9 .&+-]{1,24}:\s+/, "")
    .trim();
}

/** The label to show for a model: the provider's own name when it sends one. */
export function modelLabel(model: { id: string; name?: string }): string {
  return cleanModelName(model.name?.trim() || formatModelId(model.id)) || formatModelId(model.id);
}

/** Label for a model id alone, used where the model list is not loaded. */
export function prettyModel(id: string): string {
  return id ? formatModelId(id) : id;
}
