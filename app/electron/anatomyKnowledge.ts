/**
 * Bundled anatomy knowledge for prompts with no researched reference or cached study.
 *
 * This is deliberately a small semantic layer, not a per-subject code patch: concepts map to
 * traits, and descriptive words ("winged", "horned", "six-legged") map to the same traits. A new
 * creature therefore needs a knowledge row, not a change to a recipe.
 */

export type AnatomyTraits = {
  wings: boolean;
  horns: boolean;
};

type Concept = {
  name: string;
  pattern: RegExp;
  traits: Partial<AnatomyTraits>;
};

/**
 * Broad concepts that carry anatomy across prompts. The patterns are word-bounded so a "beetle"
 * is never read as a "bee" and a "dragonfly" is not a dragon.
 */
const CONCEPTS: Concept[] = [
  { name: "dragon", pattern: /\b(?:dragons?|drakes?|wyverns?|wyrms?)\b/i, traits: { wings: true, horns: true } },
  { name: "griffin", pattern: /\b(?:griffins?|gryphons?)\b/i, traits: { wings: true } },
  { name: "pegasus", pattern: /\bpegasus\b/i, traits: { wings: true } },
  { name: "unicorn", pattern: /\bunicorns?\b/i, traits: { horns: true } },
  { name: "phoenix", pattern: /\bphoenix\b/i, traits: { wings: true } },
  { name: "angel", pattern: /\b(?:angels?|seraphs?|cherubs?)\b/i, traits: { wings: true } },
  { name: "demon", pattern: /\b(?:demons?|devils?|imps?|succubi|incubi)\b/i, traits: { horns: true } },
  { name: "bird", pattern: /\b(?:birds?|eagles?|owls?|hawks?|falcons?|ravens?|crows?|parrots?|penguins?|chickens?|ducks?|geese|swans?|peacocks?|ostriches?|vultures?|sparrows?|robins?|finches?|doves?|pigeons?)\b/i, traits: { wings: true } },
  { name: "bat", pattern: /\bbats?\b/i, traits: { wings: true } },
  { name: "insect", pattern: /\b(?:insects?|bugs?|beetles?|bees?|wasps?|hornets?|butterflies|moths?|dragonflies|fireflies|ants?|termites?|crickets?|grasshoppers?|mantises?|mantids?|cicadas?|ladybugs?)\b/i, traits: { wings: true } },
  { name: "spider", pattern: /\b(?:spiders?|scorpions?|tarantulas?)\b/i, traits: {} },
  { name: "fish", pattern: /\b(?:fish|sharks?|whales?|dolphins?|rays?|eels?|salmon|trout|tuna|cod|koi|goldfish)\b/i, traits: {} },
  { name: "reptile", pattern: /\b(?:lizards?|geckos?|iguanas?|chameleons?|crocodiles?|alligators?|turtles?|tortoises?|snakes?|serpents?|cobras?|pythons?|vipers?)\b/i, traits: {} },
  { name: "dinosaur", pattern: /\b(?:dinosaurs?|t-?rex|tyrannosaurus|triceratops|stegosaurus|brachiosaurus|pterodactyls?|pteranodons?|raptors?)\b/i, traits: {} },
  { name: "horse", pattern: /\b(?:horses?|ponies|stallions?|mares?|foals?)\b/i, traits: {} },
];

/**
 * Reads anatomy from the prompt and any researched description. Prompt concepts win; the
 * description is used only for descriptive anatomy words, so an article's passing mention of a
 * "bee" cannot turn a beetle into a bee.
 */
export function readAnatomy(prompt: string, knowledge = ""): AnatomyTraits {
  const text = prompt.toLowerCase();
  const known = knowledge.toLowerCase();
  const traits: AnatomyTraits = {
    wings: /\b(?:winged|wings?|flying|feathered)\b/.test(text)
      || /\b(?:winged|wings?)\b/.test(known),
    horns: /\b(?:horned|horns?|antlers?)\b/.test(text)
      || /\b(?:horned|horns?|antlers?)\b/.test(known),
  };
  for (const concept of CONCEPTS) {
    // Concepts are matched against the prompt only: a studied page can mention unrelated animals.
    if (!concept.pattern.test(text)) continue;
    if (concept.traits.wings) traits.wings = true;
    if (concept.traits.horns) traits.horns = true;
  }
  return traits;
}
