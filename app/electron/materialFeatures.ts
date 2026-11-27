/**
 * Stable text/part features for the trained material model.
 *
 * The encoder gives the network three views of a prompt: a learned 256-word vocabulary (one
 * slot per word, shipped beside the weights), hashed buckets for words the vocabulary has never
 * seen, and character trigrams so misspellings and novel compounds land near their neighbours
 * instead of on an empty one-hot. Part code, surface family, seed and a dozen intent flags
 * follow in fixed blocks.
 *
 * The layout is a contract between `scripts/train-material-model.cjs` and this runtime module.
 * Only the vocabulary is data: the trainer counts the corpus, ships the 256 most common words,
 * and every other word falls through to the hashed blocks. That removes the heavy collisions of
 * the old 64-bucket encoder, where every common word shared a dimension with a dozen others.
 */
import type { SurfaceFamily } from "./generatedMaterial";
import { MATERIAL_VOCAB } from "./materialModelWeights";

export const MATERIAL_FEATURE_COUNT = 512;
export const MATERIAL_VOCAB_SIZE = 256;

const VOCAB_START = 0;
const OOV_START = VOCAB_START + MATERIAL_VOCAB_SIZE;
const OOV_BUCKETS = 96;
const TRIGRAM_START = OOV_START + OOV_BUCKETS;
const TRIGRAM_BUCKETS = 96;
/** Prompt-word and trigram blocks; the part/seed blocks that follow are structural, not text. */
export const MATERIAL_TEXT_FEATURE_COUNT = TRIGRAM_START + TRIGRAM_BUCKETS;

const CODE_START = MATERIAL_TEXT_FEATURE_COUNT;
const CODE_SLOTS = 32;
const FAMILY_START = CODE_START + CODE_SLOTS;
const SEED_START = FAMILY_START + 12;
const SEED_BUCKETS = 8;
const FLAG_START = SEED_START + SEED_BUCKETS;
const FLAG_SLOTS = 12;

const FAMILIES: SurfaceFamily[] = [
  "plain", "wood", "stone", "metal", "cloth", "leaf", "roof", "membrane", "scale", "fur", "lava", "marble",
];

/** Word and character hashes stay stable across builds, so old prompts mean the same thing. */
function hashText(value: string, seed = 0x811c9dc5): number {
  let hash = seed >>> 0;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/** Lowercase alphanumeric tokens; punctuation and separators carry no material meaning. */
export function materialPromptWords(prompt: string): string[] {
  return prompt.toLowerCase().match(/[a-z0-9]+/g) ?? [];
}

/**
 * The 256 words the corpus uses most. Ties break on the word itself so the vocabulary is
 * identical on every machine and a rebuild produces the same checkpoint.
 */
export function materialVocabFromCorpus(prompts: readonly string[]): string[] {
  const counts = new Map<string, number>();
  for (const prompt of prompts) {
    for (const word of materialPromptWords(prompt)) {
      if (word.length < 2 || /^\d+$/.test(word)) continue;
      counts.set(word, (counts.get(word) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .slice(0, MATERIAL_VOCAB_SIZE)
    .map(([word]) => word);
}

export function buildMaterialVocabIndex(words: readonly string[]): Map<string, number> {
  const index = new Map<string, number>();
  for (const word of words) {
    if (index.size >= MATERIAL_VOCAB_SIZE) break;
    if (!index.has(word)) index.set(word, index.size);
  }
  return index;
}

let bundledVocab: Map<string, number> | null = null;

function bundledVocabIndex(): Map<string, number> {
  if (!bundledVocab) {
    bundledVocab = buildMaterialVocabIndex(Array.isArray(MATERIAL_VOCAB) ? MATERIAL_VOCAB : []);
  }
  return bundledVocab;
}

const COLOR = /\b(red|orange|amber|yellow|green|blue|navy|purple|violet|pink|magenta|brown|black|white|grey|gray|gold|golden|silver|bronze|brass|copper|teal|cyan|beige|tan|cream|ivory)\b/;
const FINISH = /\b(polished|glossy|gloss|shiny|smooth|sleek|brushed|satin|matte|flat|clean|pristine|lacquered|enamel|painted)\b/;
const AGED = /\b(rough|weathered|aged|distressed|rusty|rusted|worn|chipped|corroded|oxidized|oxidised|battered|ancient|cracked)\b/;
const MATERIAL = /\b(wood|wooden|timber|oak|walnut|pine|cedar|ash|birch|maple|teak|mahogany|ebony|stone|rock|granite|marble|slate|basalt|brick|concrete|cement|plaster|metal|steel|iron|brass|bronze|copper|chrome|silver|gold|aluminium|aluminum|cloth|fabric|linen|cotton|wool|silk|denim|canvas|leather|fur|glass|ceramic|porcelain|plastic|rubber|clay|resin)\b/;
const HEAT = /\b(lava|magma|molten|ember|inferno|volcanic|fire|flame|glow|glowing)\b/;
const METAL = /\b(metal|metallic|steel|iron|brass|bronze|copper|chrome|silver|gold|rusted|rusty|gear|engine|robot|mech)\b/;
const STONE = /\b(stone|rock|boulder|granite|marble|slate|basalt|concrete|brick|masonry|temple|castle|ruin|statue|well)\b/;
const WOOD = /\b(wood|wooden|timber|plank|crate|barrel|chair|table|bench|chest|door|oak|walnut|pine|cedar|birch|maple|teak)\b/;
const CLOTH = /\b(cloth|fabric|linen|cotton|wool|silk|denim|canvas|leather|cape|flag|banner|tent|sail|curtain|rug|scarf|robe)\b/;
const NATURE = /\b(tree|leaf|leaves|bush|shrub|plant|fern|vine|flower|moss|palm|cactus|fur|feather|scale|dragon)\b/;
const CONSTRUCTION = /\b(wall|roof|shingle|thatch|tile|window|door|fence|bridge|tower|column|brick|concrete|plaster)\b/;

const FLAGS: Array<{ pattern: RegExp; value: number }> = [
  { pattern: COLOR, value: 1 },
  { pattern: FINISH, value: 1 },
  { pattern: AGED, value: 1 },
  { pattern: MATERIAL, value: 1 },
  { pattern: HEAT, value: 1 },
  { pattern: METAL, value: 1 },
  { pattern: STONE, value: 1 },
  { pattern: WOOD, value: 1 },
  { pattern: CLOTH, value: 1 },
  { pattern: NATURE, value: 1 },
  { pattern: CONSTRUCTION, value: 1 },
];

/**
 * Encode one prompt/part/seed triple. `vocab` is the learned word index; the runtime passes the
 * bundled index and the trainer passes the corpus index it is about to ship.
 */
export function materialFeaturesWithVocab(
  prompt: string,
  family: SurfaceFamily,
  code: number,
  seed: number,
  vocab: ReadonlyMap<string, number>,
): Float32Array {
  const features = new Float32Array(MATERIAL_FEATURE_COUNT);
  const text = prompt.toLowerCase();
  const words = materialPromptWords(text);

  for (const word of words) {
    if (word.length >= 2 && !/^\d+$/.test(word)) {
      const slot = vocab.get(word);
      if (slot !== undefined && slot < MATERIAL_VOCAB_SIZE) {
        features[VOCAB_START + slot] = Math.min(1.5, features[VOCAB_START + slot] + (features[VOCAB_START + slot] > 0 ? 0.25 : 1));
      } else {
        const bucket = hashText(word) % OOV_BUCKETS;
        features[OOV_START + bucket] = Math.min(1.6, features[OOV_START + bucket] + 0.9);
      }
    }
  }

  // Character trigrams over the normalised sentence. Boundary spaces let "oak" and " oak " read
  // as the same token, and shared affixes keep unseen words near the words they resemble.
  const compact = ` ${words.join(" ")} `;
  if (compact.length > 2) {
    for (let index = 0; index + 2 < compact.length; index += 1) {
      const trigram = compact.slice(index, index + 3);
      const bucket = TRIGRAM_START + (hashText(trigram, 0x9e3779b9) % TRIGRAM_BUCKETS);
      features[bucket] = Math.min(1, features[bucket] + 0.18);
    }
  }

  // The trainer covers 0–24. Anything else falls back to the unclassified body slot instead of
  // landing on an input dimension no checkpoint ever learned.
  const requestedSlot = Number.isFinite(code) ? Math.floor(code) : 0;
  const codeSlot = requestedSlot >= 0 && requestedSlot <= 24 ? requestedSlot : 0;
  features[CODE_START + Math.min(CODE_SLOTS - 1, codeSlot)] = 1;

  const familyIndex = FAMILIES.indexOf(family);
  features[FAMILY_START + (familyIndex >= 0 ? familyIndex : 0)] = 1;

  // Eight seed buckets give the teacher's per-build jitter a distribution the trainer can cover
  // while still varying the finish build to build.
  features[SEED_START + ((seed >>> 0) % SEED_BUCKETS)] = 1;

  for (let index = 0; index < FLAGS.length; index += 1) {
    if (FLAGS[index].pattern.test(text)) features[FLAG_START + index] = FLAGS[index].value;
  }
  // A gentle length signal: long, heavily qualified prompts should not read like bare nouns.
  features[FLAG_START + FLAG_SLOTS - 1] = Math.min(1, words.length / 24);
  return features;
}

/** Runtime entry point; uses the vocabulary shipped with the installed weights. */
export function materialFeatures(
  prompt: string,
  family: SurfaceFamily,
  code: number,
  seed: number,
): Float32Array {
  return materialFeaturesWithVocab(prompt, family, code, seed, bundledVocabIndex());
}
