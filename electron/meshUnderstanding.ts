import fs from "node:fs";
import path from "node:path";
import { subjectQuery, type SubjectReference } from "./reference";
import { dictionaryCategory, resolveWorldKnowledge, subjectHead } from "./worldKnowledge";
import { reasonAboutMesh, type MeshReasoning } from "./meshReasoning";

/**
 * The local sculptors are image-to-3D: their geometry stage cannot read a prompt, so a prompt
 * only becomes useful if it is turned into a concrete design brief before the reference image
 * is painted. This module is that brief. It also stores what the user accepts or corrects, so
 * later prompts in the same subject family start from that direction instead of from scratch.
 *
 * This is retrieval-style teaching, not gradient training: the StudioForge weights stay untouched.
 */

export type MeshVerdict = "approved" | "corrected";

export type MeshTrainingExample = {
  id: string;
  prompt: string;
  subject: string;
  category: string;
  verdict: MeshVerdict;
  notes: string;
  look: string[];
  construction: string[];
  createdAt: number;
};

export type MeshStage = { title: string; direction: string };

export type MeshFinish = { metallic: number; roughness: number; note: string };

export type MeshBrief = {
  subject: string;
  category: string;
  identity: string;
  style: string;
  construction: string[];
  look: string[];
  avoid: string[];
  workflow: MeshStage[];
  finish: MeshFinish;
  summary: string;
  referencePrompt: string;
  learned: number;
  reasoning: MeshReasoning;
  quadruped: boolean;
};

export type MeshBriefContext = {
  /** An uploaded image is itself visual evidence, so an unfamiliar name does not have to be guessed. */
  hasUploadedImage?: boolean;
};

type CategorySpec = {
  category: string;
  pattern: RegExp;
  build: string[];
};

const MAX_TRAINING_EXAMPLES = 80;
const MAX_REFERENCE_PROMPT = 1_700;

const STOP_WORDS = new Set([
  "a", "an", "the", "and", "or", "with", "without", "for", "from", "into", "of", "on", "in",
  "to", "as", "at", "by", "that", "this", "it", "is", "are", "be", "very", "some", "made",
  "make", "create", "build", "generate", "model", "sculpt", "please", "using", "style", "styled",
]);

const COLORS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /\b(?:red|scarlet|crimson|maroon)\b/i, label: "red" },
  { pattern: /\b(?:orange|amber|tangerine)\b/i, label: "orange" },
  { pattern: /\b(?:yellow|golden yellow|mustard)\b/i, label: "yellow" },
  { pattern: /\b(?:green|emerald|olive|mint)\b/i, label: "green" },
  { pattern: /\b(?:blue|azure|navy|cyan|teal|turquoise)\b/i, label: "blue" },
  { pattern: /\b(?:purple|violet|lavender|indigo)\b/i, label: "purple" },
  { pattern: /\b(?:pink|magenta|rose)\b/i, label: "pink" },
  { pattern: /\b(?:black|charcoal|obsidian)\b/i, label: "black" },
  { pattern: /\b(?:white|ivory|snow)\b/i, label: "white" },
  { pattern: /\b(?:gray|grey|slate)\b/i, label: "grey" },
  { pattern: /\b(?:gold|golden|gilded)\b/i, label: "gold" },
  { pattern: /\b(?:silver|chrome|steel)\b/i, label: "silver" },
  { pattern: /\b(?:brown|tan|bronze|copper|rust)\b/i, label: "brown" },
];

const MATERIALS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /\bwood(?:en)?\b/i, label: "wood" },
  { pattern: /\bmetal(?:lic)?\b/i, label: "metal" },
  { pattern: /\bstone|granite|marble|rock\b/i, label: "stone" },
  { pattern: /\bceramic|porcelain|clay|terracotta\b/i, label: "ceramic" },
  { pattern: /\b(?:fabric|cloth|linen|cotton|wool|silk|flannel|denim|jeans|shirt|tee|t-shirt|suit|jacket|coat|dress|uniform|hoodie|sweater)\b/i, label: "fabric" },
  { pattern: /\b(?:leather|shoe|shoes|sneaker|sneakers|boot|boots)\b/i, label: "leather" },
  { pattern: /\bfur|furry\b/i, label: "fur" },
  { pattern: /\bscales?|scaly\b/i, label: "scales" },
  { pattern: /\bfeathers?|feathered\b/i, label: "feathers" },
  { pattern: /\bglass|crystal|gemstone|ruby|sapphire|emerald\b/i, label: "glass or crystal" },
  { pattern: /\bneon|glowing|glow\b/i, label: "emissive accents" },
  { pattern: /\bbone|skull\b/i, label: "bone" },
  { pattern: /\bplastic|vinyl\b/i, label: "plastic" },
  { pattern: /\bice|icy|frost\b/i, label: "ice" },
];

const STYLES: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /\blow[- ]?poly|lowpoly\b/i, label: "low-poly game asset" },
  { pattern: /\bblocky|voxel|pixel(?:ated)?\b/i, label: "blocky game asset" },
  { pattern: /\bchibi\b/i, label: "chibi proportions" },
  { pattern: /\bcartoon|toon\b/i, label: "cartoon game asset" },
  { pattern: /\banime\b/i, label: "anime-styled game asset" },
  { pattern: /\bplush|stuffed\b/i, label: "plush toy" },
  { pattern: /\btoy|minifig\b/i, label: "toy-like game asset" },
  { pattern: /\bstylized|stylised\b/i, label: "stylized game asset" },
  { pattern: /\brealistic|photorealistic\b/i, label: "photorealistic reference" },
  { pattern: /\b(?:brainrot|italian brainrot|skibidi|meme|memecore)\b/i, label: "surreal internet-meme 3D asset" },
  { pattern: /\b(?:sigma|chad|based)\b/i, label: "exaggerated meme-character proportions" },
  { pattern: /\by2k|year 2000\b/i, label: "Y2K-era plastic and chrome" },
];

const FEATURES: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /\bwings?\b/i, label: "wings attached firmly to the back or shoulders" },
  { pattern: /\bhorns?\b/i, label: "horns growing from the head, matching left and right" },
  { pattern: /\btail\b/i, label: "one tail connected to the base of the spine" },
  { pattern: /\bfour legs?\b/i, label: "four legs with all feet on the ground" },
  { pattern: /\bsnout|muzzle\b/i, label: "a readable snout and jaw" },
  { pattern: /\bear(s)?\b/i, label: "two ears shaped for the subject, not generic handles" },
  { pattern: /\barmou?r\b/i, label: "armour plates layered over the body" },
  { pattern: /\bcape\b/i, label: "one cape hanging from the shoulders" },
  { pattern: /\bhat|helmet\b/i, label: "headwear seated on the head, not floating above it" },
  { pattern: /\bcrown\b/i, label: "a crown fitted around the head" },
  { pattern: /\bmask\b/i, label: "a mask shaped to the face, not a second face" },
  { pattern: /\bbeard|moustache|mustache\b/i, label: "facial hair attached to the jaw" },
  { pattern: /\bglasses|goggles\b/i, label: "glasses or goggles resting on the face" },
  { pattern: /\bhandle\b/i, label: "one handle connected at both ends" },
  { pattern: /\blid|cover\b/i, label: "a fitted lid or cover" },
  { pattern: /\bchimney\b/i, label: "a chimney rising from the roof" },
  { pattern: /\bwindows?\b/i, label: "recessed windows with visible frames" },
  { pattern: /\bdoors?\b/i, label: "a readable door with its frame" },
  { pattern: /\bwheels?\b/i, label: "four wheels touching the ground" },
  { pattern: /\bsails?\b/i, label: "sails attached to a mast" },
  { pattern: /\bgem|jewel|ruby|sapphire\b/i, label: "a faceted gem inset into the surface" },
  { pattern: /\bglow|glowing|neon\b/i, label: "emissive accents that follow the form" },
  { pattern: /\bplaid|checker(?:ed)?\b/i, label: "a plaid or checked fabric pattern" },
  { pattern: /\bstripes?|striped\b/i, label: "stripes wrapped around the form" },
  { pattern: /\bspots?|spotted\b/i, label: "spots distributed naturally over the surface" },
];

type SubjectProfile = {
  pattern: RegExp;
  name: string;
  identity: string;
  build: string[];
  look: string[];
  defaultColor?: string;
  avoid?: string[];
  quadruped?: boolean;
};

/**
 * A bare noun is still a subject with a known body plan. Without these profiles “pig” becomes
 * a generic creature and the local image-to-3D stage has no reason to build four legs, a disc
 * snout and hooves. These are deliberately small canonical descriptions, not user training.
 */
const SUBJECT_PROFILES: SubjectProfile[] = [
  {
    pattern: /\b(?:pig|piglet|hog|swine)\b/i,
    name: "domestic pig",
    identity: "A domestic pig with a barrel-shaped body, four sturdy legs, cloven hooves, a broad head, a flat disc snout, upright triangular ears and small forward eyes.",
    build: [
      "One connected domestic pig with a barrel-shaped torso, four sturdy legs and all four cloven hooves planted on the ground.",
      "A broad head with a flat disc snout, small forward eyes and upright triangular ears sits on a short, thick neck.",
      "The body is wider than it is tall; the legs are stocky and the whole silhouette reads from the side.",
    ],
    look: ["Sparse bristles over a barrel-shaped body", "Matte hide with slight surface roughness", "Dark forward-facing eyes and a broad snout"],
    defaultColor: "pink",
    avoid: ["extra legs, wings or horns", "a farm scene, mud or a fence"],
    quadruped: true,
  },
  {
    pattern: /\b(?:cow|cattle|bull|ox)\b/i,
    name: "cow",
    identity: "A domestic cow with a broad barrel body, four sturdy legs, cloven hooves, a large square muzzle, wide ears and a tufted tail.",
    build: [
      "One connected cow with a deep barrel torso, four straight legs and all four hooves on the ground.",
      "A broad head with a large square muzzle, wide ears and forward eyes sits on a thick neck.",
      "A tufted tail hangs from the rear; keep the body heavy and the legs clearly separated.",
    ],
    look: ["Short hide with a matte surface", "Large muzzle, wide ears and a heavy body"],
    avoid: ["a farm scene or milking equipment"],
    quadruped: true,
  },
  {
    pattern: /\b(?:horse|pony|stallion|mare)\b/i,
    name: "horse",
    identity: "A horse with a long muscular body, four long legs, hard hooves, a long neck, an elongated head, a flowing mane and a long tail.",
    build: [
      "One connected horse with a long torso, four long legs and all four hooves planted on the ground.",
      "A long neck carries an elongated head with forward eyes and upright ears; the mane follows the neck.",
      "A long tail attaches at the rear and the legs are clearly separated in a standing pose.",
    ],
    look: ["Short coat with a matte finish", "Flowing mane and tail", "Dark hooves and a long muzzle"],
    avoid: ["a rider, saddle or stable scene"],
    quadruped: true,
  },
  {
    pattern: /\b(?:dog|puppy|hound|pup)\b/i,
    name: "dog",
    identity: "A dog with a four-legged body, a broad chest, paws, a muzzle, forward eyes, upright or folded ears and a tail.",
    build: [
      "One connected dog with a broad chest, four legs and all four paws on the ground.",
      "A readable muzzle, nose, forward eyes and two ears sit on the head; the neck joins the shoulders cleanly.",
      "A tail attaches at the rear and the legs are clearly separated, not fused into a blob.",
    ],
    look: ["Short fur with a matte finish", "Readable muzzle, nose and paw pads"],
    avoid: ["a collar, leash or doghouse unless requested"],
    quadruped: true,
  },
  {
    pattern: /\b(?:cat|kitten|feline)\b/i,
    name: "cat",
    identity: "A cat with a lithe four-legged body, a rounded head, triangular ears, forward eyes, whiskers, paws and a long tail.",
    build: [
      "One connected cat with a lithe torso, four legs and all four paws on the ground.",
      "A rounded head with a short muzzle, forward eyes, a small nose and upright triangular ears.",
      "A long tail attaches at the rear; keep the legs slender and clearly separated.",
    ],
    look: ["Short fur with a soft matte finish", "Triangular ears, whiskers and a long tail"],
    avoid: ["a litter box, collar or toy unless requested"],
    quadruped: true,
  },
  {
    pattern: /\b(?:rabbit|bunny|hare)\b/i,
    name: "rabbit",
    identity: "A rabbit with a compact four-legged body, long upright ears, large hind feet, a small muzzle, forward eyes and a short round tail.",
    build: [
      "One connected rabbit with a compact torso, four legs and both large hind feet on the ground.",
      "Two long upright ears rise from the head; the muzzle, nose and forward eyes are readable.",
      "A short round tail attaches at the rear; the hind legs are larger than the front legs.",
    ],
    look: ["Soft fur with a matte finish", "Long upright ears and large hind feet"],
    avoid: ["a hat, basket or meadow scene unless requested"],
    quadruped: true,
  },
  {
    pattern: /\b(?:sheep|ewe|ram|lamb)\b/i,
    name: "sheep",
    identity: "A sheep with a rounded woolly body, four legs, hooves, a small head, horizontal ears and a short tail.",
    build: [
      "One connected sheep with a rounded woolly torso, four legs and all four hooves on the ground.",
      "A small head with a narrow muzzle, forward eyes and two horizontal ears sits on a short neck.",
      "A short tail attaches at the rear; the wool forms one continuous fleece, not separate balls.",
    ],
    look: ["Dense wool fleece with a matte surface", "Small head and horizontal ears"],
    avoid: ["a shepherd, crook or pasture scene"],
    quadruped: true,
  },
  {
    pattern: /\b(?:goat|kid|billy)\b/i,
    name: "goat",
    identity: "A goat with a lean four-legged body, hooves, a raised head, backward-curving ears, a short beard and a short upright tail.",
    build: [
      "One connected goat with a lean torso, four legs and all four hooves on the ground.",
      "A raised head with forward eyes, a narrow muzzle and two backward-curving ears; a short beard hangs from the chin.",
      "A short upright tail attaches at the rear; keep the legs slender and separated.",
    ],
    look: ["Short coat with a matte finish", "Narrow muzzle, beard and upright tail"],
    avoid: ["a farm scene or rope unless requested"],
    quadruped: true,
  },
  {
    pattern: /\b(?:chicken|hen|rooster|cockerel)\b/i,
    name: "chicken",
    identity: "A chicken with an upright body, two scaled legs, a beak, a red comb, a wattle, folded wings and tail feathers.",
    build: [
      "One connected chicken standing on two scaled legs with both feet on the ground.",
      "A small head with a beak, forward eyes, a red comb and a hanging wattle sits on an upright neck.",
      "Folded wings sit against the body and tail feathers rise at the rear; no extra legs.",
    ],
    look: ["Feathers with a matte finish", "Red comb and wattle", "Scaled legs and a pointed beak"],
    avoid: ["a nest, eggs or farm scene"],
  },
  {
    pattern: /\b(?:duck|duckling|mallard)\b/i,
    name: "duck",
    identity: "A duck with a rounded body, two short legs, webbed feet, a broad flat bill, folded wings and a short tail.",
    build: [
      "One connected duck standing on two short legs with both webbed feet on the ground.",
      "A rounded head with a broad flat bill and forward eyes sits on a short neck.",
      "Folded wings lie against the body and a short tail turns up at the rear; no extra legs.",
    ],
    look: ["Smooth feathers with a matte finish", "Broad flat bill and webbed feet"],
    avoid: ["water, a pond or a nest"],
  },
  {
    pattern: /\b(?:penguin|penguins)\b/i,
    name: "penguin",
    identity: "A penguin with an upright body, two short legs, webbed feet, flipper-like wings, a rounded head and a pointed beak.",
    build: [
      "One connected penguin standing upright on two short legs with both feet on the ground.",
      "A rounded head with forward eyes and a pointed beak sits on a short neck.",
      "Flipper-like wings hang at the sides and the tail is short; no extra legs.",
    ],
    look: ["Smooth feathers with a matte finish", "Upright posture, flippers and a pointed beak"],
    avoid: ["ice, water or a colony scene"],
  },
  {
    pattern: /\b(?:shark|great white)\b/i,
    name: "shark",
    identity: "A shark with a long fusiform body, a dorsal fin, two pectoral fins, gill slits, a pointed snout and a crescent tail.",
    build: [
      "One connected shark with a long streamlined body, a pointed snout and a crescent-shaped tail.",
      "A tall dorsal fin rises from the back; two pectoral fins project from the sides and five gill slits sit behind the head.",
      "The mouth is on the underside of the snout; no legs, arms or extra fins.",
    ],
    look: ["Smooth skin with a matte finish", "Dorsal fin, pectoral fins and gill slits"],
    avoid: ["water, an ocean scene or a diver"],
  },
  {
    pattern: /\b(?:frog|toad|tree frog)\b/i,
    name: "frog",
    identity: "A frog with a squat body, four legs, long hind legs, webbed feet, bulging eyes and a wide mouth.",
    build: [
      "One connected frog with a squat torso, four legs and all four feet on the ground.",
      "Two bulging eyes sit high on the head above a wide mouth; the throat is rounded.",
      "The hind legs are longer than the front legs and fold at the knees; the toes are visible.",
    ],
    look: ["Smooth moist skin with a soft sheen", "Bulging eyes and long hind legs"],
    avoid: ["a lily pad, pond or fly"],
    quadruped: true,
  },
  {
    pattern: /\b(?:snake|serpent|python|cobra)\b/i,
    name: "snake",
    identity: "A snake with a long limbless body, a distinct head, a narrow neck, scales and a tapering tail.",
    build: [
      "One connected snake with a long tubular body resting in one readable curve on the ground.",
      "A distinct head with forward eyes, a blunt snout and a narrow neck; the body has no legs or arms.",
      "The body tapers smoothly into a tail; scales follow the length of the form.",
    ],
    look: ["Overlapping scales with a subtle sheen", "Distinct head and a long tapering body"],
    avoid: ["a basket, charmer or desert scene"],
  },
  {
    pattern: /\b(?:turtle|tortoise)\b/i,
    name: "turtle",
    identity: "A turtle with a domed shell, four legs, a small head, a short tail and a segmented plastron.",
    build: [
      "One connected turtle with a domed shell over the body and four legs planted on the ground.",
      "A small head with forward eyes extends from the front of the shell; the neck is visible.",
      "A short tail extends from the rear; the shell has clear segmented plates and no extra limbs.",
    ],
    look: ["Hard shell with visible plates", "Scaled legs and a small head"],
    avoid: ["water, a beach or a rock scene"],
    quadruped: true,
  },
];

/**
 * Four-legged animals the free painter should frame from head to tail. The hand-written
 * profiles above only cover a handful of species; without this broader anatomy gate a fox,
 * wolf or bear falls back to a humanoid “head to shoes” reference and the sculptor guesses.
 */
const QUADRUPED_SUBJECTS = /\b(?:fox|wolf|coyote|jackal|hyena|dog|puppy|hound|cat|kitten|lion|tiger|leopard|cheetah|panther|jaguar|puma|cougar|lynx|bobcat|bear|panda|sloth|koala|horse|pony|stallion|mare|donkey|mule|deer|stag|elk|moose|reindeer|cow|bull|ox|bison|buffalo|yak|pig|boar|sheep|goat|llama|alpaca|camel|giraffe|zebra|elephant|rhino|hippopotamus|hippo|rabbit|bunny|hare|mouse|rat|squirrel|chipmunk|hedgehog|badger|otter|beaver|raccoon|ferret|weasel|stoat|mole|wombat|quokka|marmot|porcupine|armadillo|anteater|tapir|okapi|dragon|unicorn|pegasus|griffin|gryphon|lizard|gecko|iguana|chameleon|komodo|skink|crocodile|alligator|turtle|tortoise|frog|toad|salamander|axolotl|newt|triceratops|stegosaurus|brachiosaurus|ankylosaurus|mammoth)\b/i;

const QUADRUPED_BUILD = [
  "One connected four-legged animal with a clear head, neck, torso, four legs and a tail where the subject has one.",
  "All four feet are planted on the ground; the legs are clearly separated and support the body.",
  "The species' ears, muzzle, eyes and coat pattern belong on the head and body; the face stays on the front.",
];

function isQuadrupedSubject(subject: string): boolean {
  if (!QUADRUPED_SUBJECTS.test(subject)) return false;
  // A horse head, a fox-headed man or a bust is not a full four-legged animal.
  return !/\b(?:head|bust|portrait|mask|helmet|man|woman|person|human|character|headed|biped|bipedal)\b/i.test(subject);
}

function findSubjectProfile(subject: string, category: string): SubjectProfile | null {
  if (category !== "Creature") return null;
  const value = subject.toLowerCase();
  return SUBJECT_PROFILES.find((profile) => profile.pattern.test(value)) ?? null;
}

const CATEGORIES: CategorySpec[] = [
  {
    category: "Character",
    pattern: /\b(?:man|woman|person|human|character|warrior|knight|wizard|witch|ninja|pirate|robot|android|cyborg|astronaut|soldier|king|queen|prince|princess|pigman|pig[- ]?man|pig[- ]?headed|pig[- ]?head|anthropomorphic|influencer)\b/i,
    build: [
      "One connected character: head, neck, torso, two arms, two legs and feet that touch the ground.",
      "Clothing, armour and gear are layers on the body, not separate floating objects.",
      "The face and eyes belong on the front only; the back of the head is solid, not a second face.",
    ],
  },
  {
    category: "Creature",
    pattern: /\b(?:dragon|wyvern|fox|wolf|cat|dog|bear|deer|horse|lion|tiger|rabbit|bird|owl|fish|shark|frog|snake|lizard|axolotl|salamander|creeper|monster|animal|creature|beast|pokemon|mob)\b/i,
    build: [
      "One connected creature: a clear head and neck, torso, limbs and a tail where the subject has one.",
      "Wings, horns and other appendages attach to the body; no floating pieces.",
      "The face and eyes belong on the front only; the back of the body is solid.",
    ],
  },
  {
    category: "Weapon",
    pattern: /\b(?:sword|blade|dagger|knife|axe|spear|lance|halberd|mace|hammer|bow|arrow|staff|wand|shield|gun|firearm|pistol|rifle|shotgun|revolver|blaster)\b/i,
    build: [
      "One connected weapon: grip, guard and blade or head read as a single whole silhouette.",
      "No hand holding it, no display stand, no plaque and no background.",
      "The cutting edge or striking face is distinct from the grip and fittings.",
    ],
  },
  {
    category: "Vessel",
    pattern: /\b(?:mug|cup|pitcher|jug|vase|teapot|kettle|bowl|bottle|jar|can|pot)\b/i,
    build: [
      "One vessel: body, rim, base and a handle where the subject has one.",
      "Keep the opening and interior readable; no liquid or contents unless asked for.",
      "The handle connects at both ends and the vessel sits flat on its base.",
    ],
  },
  {
    category: "Building",
    pattern: /\b(?:house|home|cottage|castle|tower|shop|store|temple|church|barn|hut|cabin|building|windmill|lighthouse)\b/i,
    build: [
      "One intact structure: foundation, walls, roof and openings in believable proportion.",
      "Windows, doors and a chimney are recessed or attached, not pasted on as floating panels.",
      "No ground plane, road or surrounding scenery.",
    ],
  },
  {
    category: "Vehicle",
    pattern: /\b(?:car|truck|van|bus|ship|boat|plane|aircraft|jet|bike|motorcycle|tank|train|rocket|submarine)\b/i,
    build: [
      "One complete vehicle: chassis or hull, cabin, and the wheels, wings or sails the subject needs.",
      "All wheels or landing surfaces line up on one ground plane; no separate scenery.",
      "Keep the front, sides and rear distinct so the silhouette reads from every angle.",
    ],
  },
  {
    category: "Plant",
    pattern: /\b(?:tree|flower|rose|tulip|mushroom|plant|cactus|bush|fern|bonsai)\b/i,
    build: [
      "One connected plant: trunk or stem, leaves or petals, and a root or base.",
      "Leaves and petals attach to the stem; no loose pieces floating around it.",
      "No pot unless the prompt asks for one; no ground or scenery.",
    ],
  },
  {
    category: "Food",
    pattern: /\b(?:cake|burger|hamburger|pizza|donut|doughnut|bread|sandwich|fruit|apple|banana|cookie|cupcake|ice cream)\b/i,
    build: [
      "One connected food item with its recognizable layers, crust or toppings.",
      "Toppings sit on the surface rather than floating above it.",
      "No plate, table or background unless the prompt asks for it.",
    ],
  },
  {
    category: "Accessory",
    pattern: /\b(?:hat|cap|helmet|crown|backpack|bag|necklace|ring|bracelet|glasses|goggles|scarf|boot|shoe|glove|belt)\b/i,
    build: [
      "One wearable accessory with a clear opening, strap or fastening where needed.",
      "The shape follows the body part it is worn on; no body inside it.",
      "Keep the fastening and thickness readable from the side.",
    ],
  },
];

const FALLBACK_BUILD = [
  "One complete connected object with a clear primary body and functional parts.",
  "Every detail attaches to the main form; no floating pieces or separate display base.",
  "Keep the silhouette readable from the front and the side.",
];

/**
 * A working method, not decorative prose: professional modelers establish silhouette and
 * proportion before secondary forms, then materials, then a hard QA pass. Keeping the same
 * five-pass structure across subjects makes the generated brief comparable and teachable.
 */
const WORKFLOWS: Record<string, MeshStage[]> = {
  Character: [
    { title: "Blockout", direction: "Lock the stance, foot contact and overall proportion first; get the silhouette readable before costume or detail." },
    { title: "Primary forms", direction: "Build head, ribcage, pelvis and limb volumes as one connected body with believable weight." },
    { title: "Secondary forms", direction: "Layer clothing, hair, armour and gear with real thickness and clean attachment points." },
    { title: "Materials", direction: "Separate skin, cloth, leather and metal into distinct roughness zones; keep the albedo neutral." },
    { title: "QA", direction: "Check front and side silhouette, face on the front, connected costume pieces and the 20k triangle budget." },
  ],
  Creature: [
    { title: "Blockout", direction: "Establish the spine, four-limb body plan, tail and head mass; plant the feet and make the weight believable." },
    { title: "Primary forms", direction: "Join wings, horns and jaw at clear sockets; keep the main masses readable as one creature." },
    { title: "Secondary forms", direction: "Flow scales, feathers or fur with the form; sharpen claws, teeth and other hard details." },
    { title: "Materials", direction: "Separate hide, horn, claw and eye materials; avoid one flat colour across the whole body." },
    { title: "QA", direction: "Check the 3/4 silhouette, every appendage connected, no face on the back and the triangle budget." },
  ],
  Weapon: [
    { title: "Blockout", direction: "Set overall length, grip-to-blade ratio and centre of mass before any ornament." },
    { title: "Primary forms", direction: "Build blade or head, guard and grip as one connected, balanced silhouette." },
    { title: "Secondary forms", direction: "Bevel the cutting edge and add wraps, rivets and inset gems with visible thickness." },
    { title: "Materials", direction: "Separate polished metal, leather grip and gem; keep edge highlights crisp and the albedo clean." },
    { title: "QA", direction: "Check balance, no hand or display stand, a clean side silhouette and the triangle budget." },
  ],
  Vessel: [
    { title: "Blockout", direction: "Set height, belly width, rim and base radius; make sure it sits flat." },
    { title: "Primary forms", direction: "Build the hollow body, neck, lip and handle as one connected vessel." },
    { title: "Secondary forms", direction: "Add wall thickness, handle attachment, lid and restrained surface relief." },
    { title: "Materials", direction: "Separate glaze, clay, metal and contents; keep reflections plausible rather than mirror-like." },
    { title: "QA", direction: "Check the rim and interior read, the handle is connected, and no liquid appears unless asked for." },
  ],
  Building: [
    { title: "Blockout", direction: "Mass the footprint, wall height and roof pitch before trim or decoration." },
    { title: "Primary forms", direction: "Cut door and window openings; keep frames, sills and roof structure attached to the mass." },
    { title: "Secondary forms", direction: "Add trim, chimney, steps and surface breakup with believable thickness." },
    { title: "Materials", direction: "Separate wall, roof, glass and wood; keep window reflections controlled." },
    { title: "QA", direction: "Check every side closes, openings read, no ground plane or scenery, and the triangle budget." },
  ],
  Vehicle: [
    { title: "Blockout", direction: "Package the chassis, cabin and wheels; set ground contact and wheelbase." },
    { title: "Primary forms", direction: "Build the hull or cab, fenders and moving parts as one coherent vehicle." },
    { title: "Secondary forms", direction: "Add lights, grille, mirrors, seams and wheels with correct spacing and thickness." },
    { title: "Materials", direction: "Separate paint, glass, rubber and metal; keep glass and paint responses distinct." },
    { title: "QA", direction: "Check the front and side silhouette, aligned wheels, no scenery and the triangle budget." },
  ],
  Plant: [
    { title: "Blockout", direction: "Block the trunk or stem taper and the overall canopy silhouette." },
    { title: "Primary forms", direction: "Attach primary branches, leaves or petals with natural spacing and a stable base." },
    { title: "Secondary forms", direction: "Vary leaf scale and direction; add bark, vein and edge detail without noise." },
    { title: "Materials", direction: "Separate bark, leaf, flower and fruit; vary colour naturally instead of one flat green." },
    { title: "QA", direction: "Check for floating leaves, a stable root or pot, a readable silhouette and the triangle budget." },
  ],
  Food: [
    { title: "Blockout", direction: "Block the main mass and layer stack before adding toppings." },
    { title: "Primary forms", direction: "Build crust, layers and filling as one connected food item." },
    { title: "Secondary forms", direction: "Add toppings, crumbs and surface breakup so every detail makes contact." },
    { title: "Materials", direction: "Separate baked, creamy, glossy and fresh surfaces; keep grease and highlights controlled." },
    { title: "QA", direction: "Check the layers read, toppings sit on the surface, no plate or table, and the triangle budget." },
  ],
  Accessory: [
    { title: "Blockout", direction: "Set the worn opening, thickness and contact point before decoration." },
    { title: "Primary forms", direction: "Build the main shell, strap and fastening as one wearable form." },
    { title: "Secondary forms", direction: "Add stitching, hardware, padding and edge thickness; keep the opening clear." },
    { title: "Materials", direction: "Separate leather, fabric, metal and gem; keep soft and hard highlights distinct." },
    { title: "QA", direction: "Check it fits the body part, contains no body, is readable from the side and respects UGC limits." },
  ],
  Prop: [
    { title: "Blockout", direction: "Block the primary mass and silhouette from three angles before detail." },
    { title: "Primary forms", direction: "Build functional parts and attachment points as one connected object." },
    { title: "Secondary forms", direction: "Add bevels, panels, seams and wear at contact edges; keep the shapes intentional." },
    { title: "Materials", direction: "Separate the main material from accents; keep the albedo neutral and readable." },
    { title: "QA", direction: "Check silhouette, no floating parts, no display stand and the triangle budget." },
  ],
};

function clean(value: unknown, limit = 500): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, limit) : "";
}

function unique(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const key = value.toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(value);
  }
  return out;
}

function tokens(value: string): Set<string> {
  return new Set(
    value
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((token) => token.length > 1 && !STOP_WORDS.has(token)),
  );
}

/**
 * “A dragon without wings” must not add wings just because the feature word is present.
 * Only the clause immediately before a match counts, so “not a horse, and wings” stays positive.
 */
function isNegated(source: string, pattern: RegExp): boolean {
  const probe = new RegExp(pattern.source, pattern.flags.replace(/g/g, ""));
  const match = probe.exec(source);
  if (!match || match.index === undefined) return false;
  const before = source.slice(0, match.index);
  const clause = before.split(/[.!?;,]/).pop() ?? before;
  const lastAnd = clause.split(/\band\b/i).pop() ?? clause;
  return /\b(?:without|no|not|never|remove|omit|exclude|lack(?:s|ing)?|free from|free of)\b/i.test(lastAnd) &&
    !/\b(?:but|except)\b/i.test(lastAnd);
}

/**
 * Material response is part of the model, not a paint-only concern. The own model gives one
 * primitive, so use one deliberate compromise finish rather than leaving every sculpt at the
 * default semi-matte value. This is the same information a modeler would put in a PBR sheet.
 */
function finishFor(colors: string[], materials: string[], category: string): MeshFinish {
  const has = (value: string) => materials.includes(value);
  const organic = materials.some((material) => ["fur", "scales", "feathers", "fabric", "leather"].includes(material));
  const metal = has("metal") || ((colors.includes("gold") || colors.includes("silver")) && !organic);
  const glass = has("glass or crystal");
  const wood = has("wood");
  const soft = materials.some((material) => ["fabric", "leather", "fur", "feathers"].includes(material));
  const stone = has("stone") || has("ceramic");
  if (metal && (soft || wood)) {
    return { metallic: 0.3, roughness: 0.52, note: "Mixed hard and soft materials; keep metal highlights tight and cloth or fur matte." };
  }
  if (metal) {
    return { metallic: 0.78, roughness: 0.3, note: "Polished metal with tight highlights; darken crevices without flattening the albedo." };
  }
  if (glass) {
    return { metallic: 0.08, roughness: 0.16, note: "Glass or crystal with a low-roughness surface; keep the colour in the base texture." };
  }
  if (wood) {
    return { metallic: 0.02, roughness: 0.74, note: "Satin wood with readable grain; avoid varnish glare across the whole surface." };
  }
  if (soft) {
    return { metallic: 0, roughness: 0.9, note: "Dry fabric, leather or fur; keep the surface matte so form reads from the silhouette." };
  }
  if (stone) {
    return { metallic: 0, roughness: 0.84, note: "Matte stone or ceramic; preserve small chips and edge wear." };
  }
  if (category === "Character" || category === "Creature") {
    return { metallic: 0.02, roughness: 0.82, note: "Skin or hide with a natural semi-matte response; avoid a plastic sheen." };
  }
  return { metallic: 0.04, roughness: 0.78, note: "Neutral semi-matte finish; keep the albedo clean and let form carry the read." };
}

function categoryFor(prompt: string, source: string): CategorySpec {
  // The subject phrase decides the category first. “A quokka wearing a hat” is a creature,
  // not an accessory, and “a knight with a sword” is a character, not a weapon. A Wikipedia
  // extract can mention "a fictional character" or "used by a human" without being the subject.
  const head = subjectHead(prompt);
  // The dictionary checks the head noun from the end, so "monster truck" is a vehicle
  // and "dragon sword" is a weapon. Running the broad keyword patterns first let the
  // modifier win: "monster" became a creature and the truck disappeared from the plan.
  const nounCategory = dictionaryCategory(prompt);
  if (nounCategory) {
    const base = CATEGORIES.find((spec) => spec.category === nounCategory);
    return { category: nounCategory, pattern: /$^/, build: base?.build ?? FALLBACK_BUILD };
  }
  const direct = CATEGORIES.find((spec) => spec.pattern.test(head));
  if (direct) return direct;

  const fullPrompt = CATEGORIES.find((spec) => spec.pattern.test(prompt));
  if (fullPrompt) return fullPrompt;

  return CATEGORIES.find((spec) => spec.pattern.test(source)) ?? {
    category: "Prop",
    pattern: /$^/,
    build: FALLBACK_BUILD,
  };
}

function specialIdentity(source: string, prompt: string): { subject: string; category: string; identity: string; build: string[]; look?: string[]; avoid?: string[] } | null {
  // A named character is not a generic species. John Pork has a specific silhouette and outfit;
  // collapsing the name to “pig-headed man” loses the thing the user asked to model.
  if (/\b(?:jhon|john)\s+pork\b/i.test(source)) {
    return {
      subject: "John Pork",
      category: "Character",
      identity: "John Pork, the internet pig-man character: a realistic anthropomorphic pig head with blue eyes on a human male body, wearing a red flannel shirt over a grey T-shirt, blue jeans and grey shoes.",
      build: [
        "One connected standing man with a full human body, two arms, two legs and feet on the ground.",
        "A realistic pig head with blue eyes and a relaxed smile sits on the human neck; the snout and ears are part of the head.",
        "A red flannel shirt over a grey T-shirt, blue jeans and grey shoes are layers on the body.",
        "A smartphone is held in one hand and stays connected to the grip.",
      ],
      look: ["Red flannel shirt", "Grey T-shirt", "Blue jeans", "Grey shoes"],
    };
  }
  if (/\bpig[- ]?headed\b|\bpig[- ]?head\b|\b(?:pigman|pig[- ]?man)\b|\banthropomorphic pig\b/i.test(source)) {
    return {
      subject: "pig-headed man",
      category: "Character",
      identity: "A single human man with a realistic pig head: pig snout, pig ears and a human male body. It is not a person wearing a mask, not a costume, and not a human with small pig ears.",
      build: [
        "One connected standing man with a full human body, two arms, two legs and feet on the ground.",
        "The pig head sits on a human neck; the snout and ears are part of the head.",
        "Clothing and gear named in the prompt are layers on the body; do not add a default outfit.",
        "The face and eyes belong on the front only; the back of the head is solid.",
      ],
    };
  }
  if (/\brobot|android|cyborg|mech\b/i.test(source)) {
    return {
      subject: subjectQuery(prompt) || "robot",
      category: "Character",
      identity: "One integrated mechanical character with visible joints and hard-surface panels. Do not add human skin or a human face.",
      build: [
        "One connected mechanical body with a head, torso, two arms and two legs.",
        "Panels, joints and sensors attach to the frame; no floating parts.",
        "Keep the mechanical face on the front and the back of the head solid.",
      ],
    };
  }
  if (/\b(?:gun|firearm|pistol|rifle|shotgun|revolver|blaster|smg|sniper|carbine)\b/i.test(prompt)) {
    return {
      subject: subjectQuery(prompt) || "gun",
      category: "Weapon",
      identity: "One complete firearm: a receiver, barrel, grip, trigger guard, magazine and sights form a single readable silhouette. No hand, holster or background.",
      build: [
        "Build one connected firearm: the receiver forms the body, the barrel runs forward and the grip drops from the rear.",
        "Loop the trigger guard under the receiver, seat the magazine into the grip or receiver, and put the sights on top.",
        "Keep the muzzle open and the silhouette readable from the side; everything attaches to the receiver.",
      ],
      look: ["Gunmetal receiver", "Matte grip", "Dark muzzle and sights"],
    };
  }
  return null;
}

function appearanceSnippet(reference: SubjectReference | null): string {
  const text = clean(reference?.description || reference?.extract || "", 700);
  if (!text) return "";
  const sentences = text.split(/(?<=[.!?])\s+/).filter(Boolean);
  const appearance = sentences.find((sentence) => /\b(colou?r|red|blue|green|gold|silver|black|white|brown|metal|wood|stone|fur|scale|wear|dress|armou?r|pattern|texture)\b/i.test(sentence));
  return clean(appearance || sentences[0] || "", 210);
}

function relevantTraining(
  prompt: string,
  subject: string,
  examples: MeshTrainingExample[],
): MeshTrainingExample[] {
  if (!examples.length) return [];
  const wanted = tokens(`${prompt} ${subject}`);
  if (!wanted.size) return [];
  return examples
    .map((example) => {
      const candidate = tokens(`${example.prompt} ${example.subject}`);
      let shared = 0;
      for (const token of wanted) if (candidate.has(token)) shared += 1;
      const subjectMatch = example.subject.toLowerCase() === subject.toLowerCase();
      const score = subjectMatch ? 1 : shared / Math.max(1, wanted.size);
      return { example, score };
    })
    .filter(({ score }) => score >= 0.28)
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      // A correction is a stronger signal than an approval when both match equally.
      if (a.example.verdict !== b.example.verdict) return a.example.verdict === "corrected" ? -1 : 1;
      return b.example.createdAt - a.example.createdAt;
    })
    .slice(0, 2)
    .map(({ example }) => example);
}

function learnedDirection(examples: MeshTrainingExample[]): string {
  return examples
    .map((example) => {
      if (example.verdict === "corrected") {
        return example.notes ? `Correction: ${example.notes}` : "";
      }
      const look = example.look.slice(0, 2).join("; ");
      const build = example.construction[0] ?? "";
      return [look ? `Approved look: ${look}` : "", build ? `Keep: ${build}` : ""].filter(Boolean).join(" ");
    })
    .filter(Boolean)
    .join(" ")
    .slice(0, 300);
}

/**
 * Turns a prompt and any researched reference into a concrete subject, construction and look.
 * The resulting `referencePrompt` is deliberately short enough to travel in an image URL.
 */
/**
 * The 3D tool takes a description, not a request. "make me a cool sword" describes a sword, and a
 * leading verb otherwise leaks into the subject the brief and the reference painter work from.
 */
export function cleanMeshPrompt(raw: string): string {
  const text = raw.replace(/\s+/g, " ").trim();
  const stripped = text
    .replace(/^(?:please|hey|ok(?:ay)?)[,\s]+/i, "")
    .replace(/^(?:can you|could you|would you|i want you to|i need you to)\s+/i, "")
    .replace(/^(?:make|create|generate|build|model|design|sculpt|give me)\s+(?:me\s+)?(?:a|an|the)?\s*/i, "")
    .replace(/\s+please\.?$/i, "")
    .replace(/\?+$/, "")
    .trim();
  return stripped || text;
}

export function buildMeshBrief(
  prompt: string,
  reference: SubjectReference | null = null,
  examples: MeshTrainingExample[] = [],
  context: MeshBriefContext = {},
): MeshBrief {
  const text = clean(prompt, 800) || "unnamed object";
  const special = specialIdentity(`${text} ${reference?.title ?? ""}`, text);
  // Culture and event knowledge is bundled with the app. It is resolved before the flexible
  // dictionary category, and before research, so “Skibidi Toilet” cannot become “toilet”.
  const known = special ?? resolveWorldKnowledge(`${text} ${reference?.title ?? ""}`);
  const head = subjectHead(text);
  const groundedCategory = !!known || !!reference || CATEGORIES.some((candidate) => candidate.pattern.test(head)) || !!dictionaryCategory(text);
  const source = `${text} ${reference?.title ?? ""} ${reference?.extract ?? ""} ${reference?.description ?? ""} ${known?.identity ?? ""}`;
  const baseSpec = known ? CATEGORIES.find((candidate) => candidate.category === known.category) : undefined;
  const spec = known
    ? { category: known.category, build: known.build?.length ? known.build : baseSpec?.build ?? FALLBACK_BUILD }
    : categoryFor(text, source);
  const rawSubject = known?.subject || subjectQuery(text) || "object";
  // The painter treats a leading article as part of the subject, which produced prompts such
  // as “A full-body a horse”. Keep the subject a bare noun phrase all the way through.
  const subject = rawSubject.replace(/^(?:a|an|the)\s+/i, "").trim() || "object";
  const category = known?.category ?? spec.category;
  const profile = findSubjectProfile(subject, category);
  // A head, bust or mask is not the full animal, even when its species has four legs.
  const headOnly = /\b(?:head|bust|portrait|mask|helmet)\b/i.test(subject);
  const quadruped = !headOnly && (profile?.quadruped === true || (category === "Creature" && isQuadrupedSubject(subject)));
  const identity = known?.identity || (!headOnly && profile?.identity) || (quadruped
    ? `One complete ${subject} with a four-legged animal body: a clear head and neck, a torso, four legs with feet on the ground, and a tail where the subject has one.`
    : `One complete ${subject}, built as the subject itself rather than a generic stand-in.`);
  const workflow = WORKFLOWS[category] ?? WORKFLOWS.Prop;

  const relevant = relevantTraining(text, subject, examples);
  const learned = learnedDirection(relevant);
  const learnedBuild = relevant
    .filter((example) => example.verdict === "corrected" && example.notes)
    .map((example) => `Correction to apply: ${example.notes}`);
  const learnedLook = relevant
    .filter((example) => example.verdict === "approved")
    .flatMap((example) => example.look.slice(0, 2));
  const excludedFeatureSpecs = FEATURES.filter((feature) => feature.pattern.test(source) && isNegated(source, feature.pattern));
  const negatedFeatures = excludedFeatureSpecs.map((feature) => feature.label);
  const negatedColors = COLORS.filter((color) => color.pattern.test(source) && isNegated(source, color.pattern)).map((color) => `${color.label} colour`);
  const negatedMaterials = MATERIALS.filter((material) => material.pattern.test(source) && isNegated(source, material.pattern)).map((material) => `${material.label} surface`);
  const excluded = unique([...negatedFeatures, ...negatedColors, ...negatedMaterials]);
  // The generic category line can mention wings or horns. Remove those words when the user
  // explicitly excluded them, otherwise the construction plan contradicts the exclusion.
  const profileBuild = headOnly ? undefined : profile?.build;
  const baseBuild = (profileBuild ?? (quadruped ? QUADRUPED_BUILD : spec.build ?? FALLBACK_BUILD))
    .map((line) => excludedFeatureSpecs
      .reduce((current, feature) => current.replace(feature.pattern, ""), line)
      .replace(/\s{2,}/g, " ")
      .replace(/\s+,/g, ",")
      .replace(/^[,\s]+/, "")
      .replace(/,\s*\./g, ".")
      .trim())
    .filter(Boolean);
  const construction = unique([
    ...baseBuild,
    ...FEATURES.filter((feature) => feature.pattern.test(source) && !isNegated(source, feature.pattern)).map((feature) => feature.label),
    ...learnedBuild,
  ]).slice(0, 6);
  const promptColors = unique(COLORS.filter((color) => color.pattern.test(source) && !isNegated(source, color.pattern)).map((color) => color.label));
  const profileColor = profile?.defaultColor && !isNegated(source, new RegExp(`\\b${profile.defaultColor}\\b`, "i")) ? profile.defaultColor : "";
  const colors = promptColors.length ? promptColors : profileColor ? [profileColor] : [];
  const materials = unique(MATERIALS.filter((material) => material.pattern.test(source) && !isNegated(source, material.pattern)).map((material) => material.label));
  const style = STYLES.find((candidate) => candidate.pattern.test(source) && !isNegated(source, candidate.pattern))?.label ?? "clean stylized game asset";
  const appearance = appearanceSnippet(reference);
  const look = unique([
    ...(known?.look ?? []),
    ...(profile?.look ?? []),
    "Neutral studio albedo; form and material read without dramatic shadows",
    ...colors.map((color) => `${color} as the dominant colour`),
    ...materials.map((material) => `${material} surface`),
    ...learnedLook,
    appearance ? `Reference detail: ${appearance}` : "",
    "Readable surface detail and physically plausible materials",
  ]).slice(0, 6);
  const finish = finishFor(colors, materials, category);

  const avoid = unique([
    ...(known?.avoid ?? []),
    ...(profile?.avoid ?? []),
    ...excluded,
    "multiple views, a character sheet, a collage or side-by-side panels",
    "text, logos, watermarks or labels",
    "a busy background or surrounding scenery",
    "dramatic lighting, a hard cast shadow or a coloured rim light",
    "floating pieces or a separate display stand",
    category === "Character" || category === "Creature"
      ? "a bust, a costume, or a second face on the back of the head"
      : category === "Weapon"
        ? "a hand holding it, a display stand, a plaque or a background"
        : "an unrelated object standing in for the subject",
  ]);

  const fullBody = !headOnly && (category === "Character" || category === "Creature");
  const reasoning = reasonAboutMesh({
    prompt: text,
    subject,
    category,
    known: !!known,
    canonical: !!profile,
    canonicalName: profile?.name,
    groundedCategory,
    reference,
    hasUploadedImage: context.hasUploadedImage === true,
    style,
    hasColor: colors.length > 0,
    inferredColor: promptColors.length ? "" : profileColor,
    fullBody,
    excluded,
  });
  const subjectLine = known?.look?.length ? `Character reference: ${known.look.join(", ")}.` : "";
  const framing = fullBody
    ? quadruped
      ? "Full body animal from head to hooves, all four legs clearly separated and visible, hooves or paws on the ground, neutral standing pose, side three-quarter view with the tail in frame, not a close-up portrait."
      : category === "Creature"
        ? "Full body animal from head to tail, whole animal visible, neutral standing pose, side three-quarter view, not a close-up portrait."
        : "Full body from head to toe, feet and limbs visible, neutral standing pose, three-quarter front view, not a close-up portrait."
    : "The whole object in frame, clear front three-quarter view, complete silhouette with nothing cropped.";
  const learnedLine = learned ? `Saved direction for similar subjects: ${learned}` : "";
  const frameLead = fullBody
    ? quadruped
      ? "Full body animal reference from head to hooves, all four legs clearly separated, entire animal visible, wide framing, not a portrait and not a bust."
      : category === "Creature"
        ? "Full body animal reference from head to tail, whole animal visible, wide framing, not a portrait and not a bust."
        : "Full body character reference from head to shoes, entire figure visible, wide framing, not a portrait and not a bust."
    : "Whole object reference, complete silhouette, not cropped.";
  const referencePrompt = [
    frameLead,
    `A single complete ${subject} (${category.toLowerCase()}).`,
    subjectLine,
    identity,
    ...construction,
    excluded.length ? `Do not include: ${excluded.join(", ")}.` : "",
    `Look: ${look.join("; ")}. Style: ${style}.`,
    framing,
    "Studio presentation: even soft key and fill, no hard cast shadow, no rim light, no floor, matte neutral grey background, albedo-friendly colour, orthographic three-quarter view.",
    "One subject only, no collage, no text, no watermark, no logo, no extra views.",
    learnedLine,
  ]
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ")
    .slice(0, MAX_REFERENCE_PROMPT);

  const summary = [subject, category, colors[0] ? `${colors[0]} palette` : "", style].filter(Boolean).join(" · ");

  return {
    subject,
    category,
    identity,
    style,
    construction,
    look,
    avoid,
    workflow,
    finish,
    summary,
    referencePrompt,
    learned: relevant.length,
    reasoning,
    quadruped,
  };
}

function isTrainingExample(value: unknown): value is MeshTrainingExample {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<MeshTrainingExample>;
  return (
    typeof item.id === "string" &&
    typeof item.prompt === "string" &&
    typeof item.subject === "string" &&
    typeof item.category === "string" &&
    (item.verdict === "approved" || item.verdict === "corrected") &&
    typeof item.notes === "string" &&
    Array.isArray(item.look) &&
    item.look.every((entry) => typeof entry === "string") &&
    Array.isArray(item.construction) &&
    item.construction.every((entry) => typeof entry === "string") &&
    typeof item.createdAt === "number"
  );
}

export function readMeshTraining(file: string): MeshTrainingExample[] {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isTrainingExample).slice(0, MAX_TRAINING_EXAMPLES);
  } catch {
    return [];
  }
}

/** Appends one deliberate approval or correction, newest first, with a bounded local store. */
export function appendMeshTraining(file: string, example: MeshTrainingExample): MeshTrainingExample[] {
  const next: MeshTrainingExample = {
    id: clean(example.id, 80),
    prompt: clean(example.prompt, 800),
    subject: clean(example.subject, 120),
    category: clean(example.category, 40),
    verdict: example.verdict === "corrected" ? "corrected" : "approved",
    notes: clean(example.notes, 400),
    look: example.look.map((entry) => clean(entry, 180)).filter(Boolean).slice(0, 6),
    construction: example.construction.map((entry) => clean(entry, 220)).filter(Boolean).slice(0, 6),
    createdAt: Number.isFinite(example.createdAt) ? example.createdAt : Date.now(),
  };
  if (!next.id || !next.prompt || !next.subject) throw new Error("The mesh teaching example is incomplete.");
  if (next.verdict === "corrected" && !next.notes) throw new Error("Add a correction before teaching this mesh.");

  const existing = readMeshTraining(file).filter(
    (entry) => !(entry.prompt === next.prompt && entry.verdict === next.verdict && entry.notes === next.notes),
  );
  const saved = [next, ...existing].slice(0, MAX_TRAINING_EXAMPLES);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(saved, null, 2)}\n`, "utf8");
  return saved;
}

export { MAX_TRAINING_EXAMPLES };
