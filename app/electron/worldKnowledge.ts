/**
 * Local visual knowledge for the mesh brief. This is deliberately a small, high-confidence
 * pack, not an attempt to bake a language model into the app: a 3D brief needs a subject,
 * silhouette, materials and a few distinctive parts. Anything outside this pack is looked up
 * automatically by reference.ts and then remembered on this PC.
 *
 * This is the difference between "some character" and the thing the user named. A dictionary
 * word list alone cannot supply that; these entries map culture and events to modelable forms.
 */

export type KnowledgeCategory =
  | "Character"
  | "Creature"
  | "Weapon"
  | "Vessel"
  | "Building"
  | "Vehicle"
  | "Plant"
  | "Food"
  | "Accessory"
  | "Prop";

export type WorldKnowledgeEntry = {
  subject: string;
  aliases: string[];
  category: KnowledgeCategory;
  identity: string;
  build?: string[];
  look?: string[];
  avoid?: string[];
  kind: "internet" | "event";
};

const STOP_WORDS = new Set([
  "a", "an", "the", "and", "or", "of", "to", "in", "on", "at", "by", "for", "with", "from",
  "as", "is", "are", "was", "were", "be", "been", "being", "that", "this", "these", "those",
  "my", "your", "his", "her", "its", "our", "their", "me", "you", "it", "we", "they",
]);

/** Splits off the subject before a costume, prop or style clause. */
const SUBJECT_BREAK = /\b(?:with|wearing|holding|carrying|featuring|that|which|made of|built from|in the style of|as a|in a|in an|in the|on a|on an|on the)\b/i;

function normalize(value: string): string {
  return value
    .toLowerCase()
    .replace(/['’]s\b/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function words(value: string): string[] {
  return normalize(value).split(" ").filter(Boolean);
}

function withinOneEdit(left: string, right: string): boolean {
  if (left === right) return true;
  if (left.length < 4 || right.length < 4 || Math.abs(left.length - right.length) > 1) return false;
  if (left.length === right.length) {
    const differing: number[] = [];
    for (let index = 0; index < left.length; index += 1) {
      if (left[index] !== right[index]) differing.push(index);
      if (differing.length > 2) return false;
    }
    if (differing.length === 2 && differing[0] + 1 === differing[1]) {
      const swapped = [...left];
      [swapped[differing[0]], swapped[differing[1]]] = [swapped[differing[1]], swapped[differing[0]]];
      return swapped.join("") === right;
    }
  }
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < left.length && j < right.length) {
    if (left[i] === right[j]) {
      i += 1;
      j += 1;
      continue;
    }
    edits += 1;
    if (edits > 1) return false;
    if (left.length > right.length) i += 1;
    else if (left.length < right.length) j += 1;
    else {
      i += 1;
      j += 1;
    }
  }
  return edits + (left.length - i) + (right.length - j) <= 1;
}

/** Matches a name, allowing one typo per word ("jhon pork" -> "john pork"). */
function aliasMatches(prompt: string, alias: string): boolean {
  const requested = words(prompt);
  const wanted = words(alias);
  if (!requested.length || !wanted.length) return false;
  if (wanted.length === 1) {
    return requested.some((word) => word === wanted[0] || withinOneEdit(word, wanted[0]));
  }
  for (let start = 0; start <= requested.length - wanted.length; start += 1) {
    let matched = 0;
    for (let index = 0; index < wanted.length; index += 1) {
      const actual = requested[start + index];
      if (actual === wanted[index] || withinOneEdit(actual, wanted[index])) matched += 1;
    }
    if (matched === wanted.length) return true;
  }
  return false;
}

/** Longest alias wins, so "minecraft creeper" beats the broader "creeper". */
export function resolveWorldKnowledge(prompt: string): WorldKnowledgeEntry | null {
  let best: { entry: WorldKnowledgeEntry; score: number } | null = null;
  for (const entry of WORLD_KNOWLEDGE) {
    for (const alias of entry.aliases) {
      if (!aliasMatches(prompt, alias)) continue;
      const score = normalize(alias).length;
      if (!best || score > best.score) best = { entry, score };
    }
  }
  return best?.entry ?? null;
}

function singular(word: string): string {
  if (word.endsWith("ies") && word.length > 4) return `${word.slice(0, -3)}y`;
  if (/(?:ses|xes|zes|ches|shes)$/.test(word)) return word.slice(0, -2);
  if (word.endsWith("s") && !word.endsWith("ss") && word.length > 3) return word.slice(0, -1);
  return word;
}

/** The subject phrase before a costume, prop or style clause is what gets classified. */
export function subjectHead(prompt: string): string {
  return prompt.split(SUBJECT_BREAK)[0] ?? prompt;
}

function subjectWords(prompt: string): string[] {
  return words(subjectHead(prompt)).filter((word) => !STOP_WORDS.has(word));
}

const DICTIONARY_GROUPS: Array<{ category: KnowledgeCategory; words: string[] }> = [
  {
    category: "Character",
    words: [
      "barista", "chef", "cook", "doctor", "nurse", "teacher", "student", "detective", "scientist",
      "engineer", "mechanic", "pilot", "captain", "sailor", "farmer", "fisherman", "blacksmith",
      "merchant", "king", "queen", "prince", "princess", "emperor", "pharaoh", "gladiator", "samurai",
      "viking", "cowboy", "ninja", "monk", "priest", "wizard", "witch", "elf", "dwarf", "orc", "goblin",
      "fairy", "angel", "demon", "vampire", "werewolf", "zombie", "skeleton", "ghost", "mummy", "clown",
      "jester", "superhero", "villain", "alien", "astronaut", "cyborg", "influencer", "streamer",
      "rapper", "singer", "dancer", "athlete", "boxer", "wrestler", "pirate", "knight", "soldier",
      "guard", "police", "firefighter", "barber", "artist", "writer", "waiter", "waitress", "baker",
    ],
  },
  {
    category: "Creature",
    words: [
      "quokka", "capybara", "otter", "seal", "penguin", "panda", "koala", "sloth", "raccoon", "squirrel",
      "hedgehog", "hippo", "rhino", "elephant", "giraffe", "zebra", "kangaroo", "camel", "llama",
      "alpaca", "goat", "sheep", "cow", "pig", "chicken", "duck", "goose", "turkey", "peacock", "parrot",
      "dolphin", "whale", "octopus", "squid", "crab", "lobster", "shrimp", "jellyfish", "starfish",
      "snail", "spider", "scorpion", "bee", "ant", "butterfly", "moth", "dragonfly", "beetle", "turtle",
      "tortoise", "crocodile", "alligator", "cobra", "python", "chameleon", "gecko", "toad", "newt",
      "dinosaur", "trex", "triceratops", "pterodactyl", "mammoth", "unicorn", "griffin", "phoenix",
      "hydra", "kraken", "yeti", "bigfoot", "mothman", "bunny", "hamster", "ferret", "flamingo",
      "pelican", "seagull", "raven", "crow", "eagle", "hawk", "falcon", "vulture", "ostrich", "koi",
      "goldfish", "salmon", "trout", "pufferfish", "seahorse", "clownfish", "anglerfish", "stingray", "eel",
    ],
  },
  {
    category: "Weapon",
    words: [
      "sword", "blade", "dagger", "knife", "axe", "spear", "lance", "halberd", "mace", "hammer", "bow",
      "arrow", "staff", "wand", "shield", "crossbow", "katana", "scythe", "trident", "club", "whip",
      "gun", "firearm", "revolver", "blaster", "pistol", "rifle", "shotgun", "cannon", "bomb", "grenade", "missile", "launcher", "cutlass",
    ],
  },
  {
    category: "Vessel",
    words: [
      "mug", "cup", "pitcher", "jug", "vase", "teapot", "kettle", "bowl", "bottle", "jar", "can", "pot",
      "plate", "pan", "tray", "flask", "goblet", "chalice", "bucket", "basket", "urn",
    ],
  },
  {
    category: "Building",
    words: [
      "house", "home", "cottage", "castle", "tower", "shop", "store", "temple", "church", "barn", "hut",
      "cabin", "windmill", "lighthouse", "skyscraper", "bridge", "fortress", "shrine", "pyramid",
      "stadium", "arena", "factory", "warehouse", "shed", "gazebo", "fountain", "well", "gate", "fence",
      "arch", "monument", "statue", "ruin", "tomb", "cathedral", "mosque", "synagogue", "pagoda", "palace",
      "mansion", "apartment", "hotel", "school", "hospital", "library", "museum", "theater", "cinema",
      "restaurant", "cafe", "garage", "hangar", "bunker", "prison", "bank", "office", "station",
    ],
  },
  {
    category: "Vehicle",
    words: [
      "car", "truck", "van", "bus", "ship", "boat", "plane", "aircraft", "jet", "bike", "motorcycle",
      "tank", "train", "rocket", "submarine", "ambulance", "taxi", "tractor", "bulldozer", "excavator",
      "crane", "forklift", "scooter", "skateboard", "hoverboard", "helicopter", "biplane", "balloon",
      "blimp", "canoe", "kayak", "raft", "sailboat", "yacht", "tram", "subway", "monorail", "spaceship",
      "ufo", "mech", "carriage", "wagon", "sled", "sleigh", "hovercraft",
    ],
  },
  {
    category: "Plant",
    words: [
      "tree", "flower", "rose", "tulip", "mushroom", "plant", "cactus", "bush", "fern", "bonsai", "palm",
      "bamboo", "succulent", "ivy", "vine", "oak", "pine", "maple", "sunflower", "daisy", "orchid",
      "lotus", "lavender", "rosemary", "basil", "mint", "wheat", "seaweed", "kelp", "moss", "lichen",
      "dandelion", "clover", "poppy", "lily", "tulip", "pumpkin",
    ],
  },
  {
    category: "Food",
    words: [
      "cake", "burger", "hamburger", "pizza", "donut", "doughnut", "bread", "sandwich", "fruit", "apple",
      "banana", "cookie", "cupcake", "sushi", "ramen", "taco", "burrito", "fries", "hotdog", "popcorn",
      "pretzel", "waffle", "pancake", "pie", "chocolate", "candy", "lollipop", "popsicle", "smoothie",
      "coffee", "tea", "soda", "juice", "milk", "cheese", "egg", "bacon", "toast", "salad", "soup",
      "stew", "rice", "noodles", "dumpling", "samosa", "curry", "steak", "oyster", "caviar", "truffle",
      "honey", "syrup", "jam", "butter", "yogurt", "cereal", "granola", "marshmallow", "brownie", "muffin",
    ],
  },
  {
    category: "Accessory",
    words: [
      "hat", "cap", "helmet", "crown", "backpack", "bag", "necklace", "ring", "bracelet", "glasses",
      "goggles", "scarf", "boot", "shoe", "glove", "belt", "watch", "earring", "pendant", "tiara", "mask",
      "armor", "armour", "cloak", "robe", "jacket", "coat", "dress", "shirt", "hoodie", "sweater",
    ],
  },
  {
    category: "Prop",
    words: [
      "chair", "table", "desk", "bed", "sofa", "couch", "bookshelf", "bookcase", "lamp", "clock", "mirror",
      "rug", "cabinet", "drawer", "wardrobe", "stool", "bench", "shelf", "chest", "crate", "barrel", "box",
      "drill", "wrench", "screwdriver", "saw", "shovel", "pickaxe", "crowbar", "flashlight", "rope",
      "lock", "key", "toolbox", "ladder", "wheelbarrow", "anvil", "vice", "chainsaw", "lawnmower",
      "paintbrush", "palette", "easel", "tripod", "phone", "laptop", "computer", "monitor", "keyboard",
      "mouse", "television", "radio", "speaker", "headphones", "console", "controller", "tablet",
      "smartwatch", "printer", "scanner", "projector", "microphone", "camera", "drone", "ball", "trophy",
      "medal", "book", "pencil", "pen", "brush", "broom", "mop", "umbrella", "candle", "lantern", "torch",
      "campfire", "sign", "poster", "coin", "gem", "crystal", "skull", "bone", "rock", "boulder", "meteor",
      "asteroid", "planet", "moon", "sun", "cloud", "rainbow", "mountain", "volcano", "island",
      "waterfall", "river", "lake", "log", "stump", "branch", "gift", "balloon", "kite", "frisbee", "dice",
      "puzzle", "doll", "action figure", "tool", "machine", "engine", "generator", "battery", "antenna",
    ],
  },
];

/**
 * Nouns the first pack does not name. The point is coverage: a Roblox noob, a barista, a
 * saxophone and a cheetah should each build as themselves, not as the fallback crate. Ordered by
 * category so a synonym never lands in the wrong archetype.
 */
const EXTRA_GROUPS: Array<{ category: KnowledgeCategory; words: string[] }> = [
  {
    category: "Character",
    words: [
      "noob", "roblox", "robloxian", "avatar", "guest", "npc", "minifig", "minifigure", "baconhair",
      "toon", "mascot", "hero", "heroine", "actor", "actress", "musician", "gamer", "programmer",
      "developer", "postman", "mailman", "librarian", "judge", "lawyer", "plumber", "carpenter",
      "electrician", "mayor", "general", "admiral", "explorer", "hunter", "ranger", "scout", "guide",
      "goalkeeper", "quarterback", "referee", "coach", "trainer", "vendor", "cashier", "janitor",
      "butler", "maid", "nanny", "bouncer", "bartender", "sommelier", "barrister", "surgeon", "dentist",
      "pharmacist", "veterinarian", "architect", "journalist", "photographer", "director", "producer",
      "pilot", "stewardess", "conductor", "inspector", "spy", "assassin", "thief", "rogue", "bard",
      "paladin", "cleric", "druid", "necromancer", "shaman", "chieftain", "emperor", "empress", "duke",
      "duchess", "baron", "sultan", "pharaoh", "czar", "tsar", "chieftain", "warlord", "commander",
    ],
  },
  {
    category: "Creature",
    words: [
      "anteater", "armadillo", "badger", "beaver", "bison", "buffalo", "bull", "cheetah", "chipmunk",
      "condor", "cougar", "coyote", "crane", "dalmatian", "dingo", "donkey", "dove", "emu", "fawn",
      "finch", "gazelle", "gibbon", "grasshopper", "grizzly", "gull", "hare", "heron", "hornet",
      "hummingbird", "hyena", "ibex", "iguana", "jackal", "jaguar", "kestrel", "kingfisher", "kitten",
      "ladybug", "lamb", "lemur", "leopard", "lynx", "macaw", "magpie", "mamba", "manatee", "mantis",
      "marmot", "meerkat", "mole", "mongoose", "mule", "narwhal", "ocelot", "opossum", "orangutan",
      "orca", "osprey", "owl", "ox", "panther", "parakeet", "pheasant", "pigeon", "piranha", "platypus",
      "pony", "poodle", "porcupine", "possum", "prawn", "puffin", "puma", "quail", "ram", "rat",
      "rattlesnake", "reindeer", "robin", "rooster", "salamander", "serval", "shark", "shrew", "skunk",
      "snake", "sparrow", "starling", "stoat", "stork", "swan", "tapir", "termite", "tiger", "toucan",
      "tuna", "wallaby", "walrus", "warthog", "wasp", "weasel", "wolf", "wolverine", "wombat",
      "woodpecker", "worm", "yak", "caiman", "cuttlefish", "krill", "urchin", "anemone", "coral",
    ],
  },
  {
    category: "Vehicle",
    words: [
      "hoverbike", "jetpack", "segway", "snowmobile", "jetski", "catamaran", "gondola", "barge", "tugboat",
      "freighter", "cruiser", "destroyer", "frigate", "galleon", "stagecoach", "rickshaw", "chariot",
      "steamroller", "snowplow", "ambulance", "caravan", "trailer", "camper", "limousine", "convertible",
      "hatchback", "pickup", "suv", "sedan", "coupe", "tanker", "ferry", "steamboat", "clipper", "dinghy",
    ],
  },
  {
    category: "Building",
    words: [
      "silo", "chapel", "monastery", "abbey", "observatory", "watermill", "boathouse", "treehouse", "igloo",
      "yurt", "teepee", "tipi", "diner", "bakery", "pharmacy", "bookshop", "townhall", "courthouse",
      "firehouse", "guardhouse", "watchtower", "lighthouse", "brewery", "winery", "stable", "coop",
      "greenhouse", "conservatory", "pavilion", "mausoleum", "obelisk", "aqueduct", "viaduct", "dam",
    ],
  },
  {
    category: "Weapon",
    words: [
      "saber", "rapier", "scimitar", "flail", "morningstar", "warhammer", "longbow", "slingshot", "blowgun",
      "harpoon", "javelin", "pike", "glaive", "nunchaku", "bazooka", "minigun", "sniper", "cutlass", "sabre",
    ],
  },
  {
    category: "Vessel",
    words: [
      "teacup", "coffeepot", "canteen", "thermos", "tureen", "tankard", "flagon", "carafe", "decanter",
      "amphora", "cauldron", "wok", "skillet", "saucepan", "crock", "gourd", "calabash",
    ],
  },
  {
    category: "Plant",
    words: [
      "acacia", "baobab", "birch", "cedar", "cherry", "cypress", "dogwood", "elm", "eucalyptus", "fig",
      "fir", "hemlock", "holly", "juniper", "magnolia", "olive", "poplar", "redwood", "sequoia", "spruce",
      "sycamore", "willow", "carnation", "chrysanthemum", "daffodil", "dahlia", "geranium", "hibiscus",
      "hydrangea", "iris", "jasmine", "lilac", "marigold", "peony", "petunia", "violet", "crocus",
      "bluebell", "snowdrop", "thistle", "agave", "aloe", "snapdragon", "wisteria", "azalea", "camellia",
    ],
  },
  {
    category: "Food",
    words: [
      "bagel", "biscuit", "cannoli", "croissant", "eclair", "falafel", "gyro", "kebab", "lasagna", "macaron",
      "meatball", "nachos", "omelet", "omelette", "paella", "pasta", "pudding", "quiche", "risotto", "scone",
      "sorbet", "spaghetti", "tamale", "tiramisu", "tofu", "tortilla", "wonton", "zucchini", "avocado",
      "bacon", "sausage", "meatloaf", "casserole", "gumbo", "chowder", "baguette", "pretzel", "waffle",
    ],
  },
  {
    category: "Accessory",
    words: [
      "apron", "bandana", "beret", "bowtie", "earmuffs", "fedora", "mittens", "monocle", "sandals", "sash",
      "sombrero", "sunglasses", "tie", "turban", "visor", "wristband", "armband", "headband", "sneakers",
      "boots", "slippers", "poncho", "kimono", "tuxedo", "uniform", "vest", "jumpsuit", "leggings",
    ],
  },
  {
    category: "Prop",
    words: [
      "guitar", "bass", "violin", "cello", "viola", "harp", "piano", "drum", "trumpet", "trombone",
      "saxophone", "flute", "clarinet", "oboe", "bassoon", "horn", "tuba", "banjo", "ukulele", "mandolin",
      "accordion", "harmonica", "xylophone", "maracas", "tambourine", "sitar", "lute", "bagpipes",
      "basketball", "football", "tennis", "baseball", "racket", "puck", "bowling", "dumbbell", "barbell",
      "treadmill", "fridge", "refrigerator", "microwave", "oven", "stove", "toaster", "blender",
      "dishwasher", "washing", "dryer", "vacuum", "heater", "router", "modem", "gameboy", "arcade",
      "jukebox", "vending", "atm", "chisel", "file", "level", "clamp", "pliers", "socket", "jack", "winch",
      "pulley", "gear", "spring", "bolt", "screw", "nail", "hinge", "chain", "padlock", "extinguisher",
      "hydrant", "mailbox", "dumpster", "bench", "statue", "totem", "scarecrow", "windmill", "telescope",
      "microscope", "binoculars", "compass", "hourglass", "abacus", "typewriter", "gramophone", "telephone",
      "walkie", "calculator", "joystick", "guitar", "drumkit", "workbench", "forging",
    ],
  },
];

const SUFFIX_GROUPS: Array<{ pattern: RegExp; category: KnowledgeCategory }> = [
  { pattern: /(?:saurus|raptor|ceratops|don|odon)$/i, category: "Creature" },
  { pattern: /(?:fish|bird|shark|whale|dolphin|hound|cat|dog|bear|wolf|fox|deer|horse|rabbit|mouse|rat|bat|frog|toad|snake|lizard|turtle|spider|bee|ant|moth|worm)$/i, category: "Creature" },
  { pattern: /(?:ship|boat|yacht|canoe|kayak|raft|car|truck|bus|van|jet|plane|rocket|train|tram|bike|cycle|tank)$/i, category: "Vehicle" },
  { pattern: /(?:house|home|tower|castle|hall|temple|church|shrine|tower|shed|hut|cabin|barn|factory|station|museum|school|hospital|hotel|store|shop|bridge)$/i, category: "Building" },
  { pattern: /(?:sword|blade|axe|dagger|knife|spear|bow|staff|wand|shield|hammer|mace|club)$/i, category: "Weapon" },
  { pattern: /(?:mug|cup|pot|jar|can|bottle|vase|bowl|kettle|teapot|jug|pitcher)$/i, category: "Vessel" },
  { pattern: /(?:tree|flower|rose|fern|cactus|mushroom|plant|bush|vine|moss|grass|leaf)$/i, category: "Plant" },
  { pattern: /(?:cake|burger|pizza|bread|cookie|tart|pie|soup|stew|salad|sandwich|taco|sushi|noodle|dumpling)$/i, category: "Food" },
  { pattern: /(?:hat|cap|helmet|crown|boot|shoe|glove|scarf|belt|ring|necklace|bracelet|backpack|bag)$/i, category: "Accessory" },
  // Occupations that are not in the lexicon: a zookeeper, a guitarist, a puppeteer. Restricted to
  // endings that do not appear on tools (a toaster is not a character).
  { pattern: /(?:ist|ian|eer|ier|ess|wright|smith|keeper|grapher)$/i, category: "Character" },
  // Instruments and measuring devices: a synthesizer, a barometer, a telescope.
  { pattern: /(?:tron|scope|meter|graph|phone|sizer|synth)$/i, category: "Prop" },
];

/**
 * Classifies a subject from what a description says it is, rather than from its name.
 *
 * This is the part that lets an unknown noun work: the reference lookup already fetches "a
 * quokka is a small macropod…" or "a barista is a person who…", and the first rule that matches
 * the sentence decides the archetype. Without it, anything outside the baked word list became
 * the fallback crate and the trained field painted a face on the lump.
 */
export function classifyDescription(text: string): KnowledgeCategory | null {
  const body = ` ${text.toLowerCase().replace(/[^a-z0-9\s-]+/g, " ").replace(/\s+/g, " ")} `;
  if (body.trim().length < 12) return null;
  const rules: Array<[KnowledgeCategory, RegExp]> = [
    ["Creature", /\b(?:species|subspecies|genus|mammal|bird|fish|reptile|amphibian|insect|arachnid|crustacean|mollusc|mollusk|rodent|marsupial|primate|carnivore|herbivore|omnivore|predator|animal|creature|dinosaur|shark|whale|snake|lizard|frog|toad|butterfly|moth|beetle|spider|dragon|monster|beast)\b/],
    ["Character", /\b(?:character|person|human being|man|woman|boy|girl|actor|actress|singer|musician|athlete|player|hero|villain|warrior|knight|wizard|witch|fictional|mythological|deity|goddess|mascot|avatar|occupation|profession)\b/],
    ["Building", /\b(?:building|structure|house|tower|castle|church|temple|cathedral|mosque|synagogue|skyscraper|monument|bridge|stadium|airport|station|museum|library|school|hospital|hotel|prison|fortress|ruin|landmark|architecture|dwelling|residence)\b/],
    ["Vehicle", /\b(?:vehicle|aircraft|airplane|aeroplane|motorcycle|automobile|car|truck|bus|train|ship|boat|vessel|submarine|helicopter|rocket|spacecraft|locomotive|bicycle|watercraft|airliner)\b/],
    ["Weapon", /\b(?:weapon|firearm|gun|rifle|pistol|sword|knife|dagger|axe|spear|bow|artillery|cannon|bomb|explosive|blade)\b/],
    ["Food", /\b(?:food|dish|dessert|pastry|bread|cheese|meat|fruit|vegetable|drink|beverage|cake|cookie|soup|stew|salad|sandwich|pizza|noodle|rice|snack|cuisine|confection)\b/],
    ["Plant", /\b(?:plant|tree|flower|shrub|herb|grass|fern|moss|fungus|mushroom|cactus|vine|botanical|succulent|conifer|blossom)\b/],
    ["Accessory", /\b(?:clothing|garment|footwear|hat|cap|helmet|boot|shoe|glove|scarf|belt|jewellery|jewelry|necklace|ring|bracelet|bag|backpack|armou?r|costume|apparel|attire)\b/],
    ["Vessel", /\b(?:container|vessel|receptacle|cup|mug|bowl|pot|jar|bottle|vase|kettle|teapot|pitcher|carafe)\b/],
    ["Prop", /\b(?:tool|device|machine|instrument|appliance|furniture|toy|game|object|item|utensil|equipment|gadget|apparatus|implement|contraption|artifact|artefact)\b/],
  ];
  let best: { category: KnowledgeCategory; at: number } | null = null;
  for (const [category, rule] of rules) {
    const match = rule.exec(body);
    if (!match) continue;
    if (!best || match.index < best.at) best = { category, at: match.index };
  }
  return best?.category ?? null;
}

/**
 * A broad visual dictionary fallback. It is intentionally used only after the curated nouns
 * in meshUnderstanding, so a culture/event entry always wins. Unknown words are still kept in
 * the subject by the caller; this only supplies a sensible construction family.
 */
export function dictionaryCategory(prompt: string): KnowledgeCategory | null {
  const candidates = subjectWords(prompt);
  for (let index = candidates.length - 1; index >= 0; index -= 1) {
    const word = candidates[index];
    const stem = singular(word);
    for (const group of [...DICTIONARY_GROUPS, ...EXTRA_GROUPS]) {
      if (group.words.includes(word) || group.words.includes(stem)) return group.category;
    }
  }
  const last = candidates[candidates.length - 1];
  if (!last) return null;
  for (const group of SUFFIX_GROUPS) {
    if (group.pattern.test(last)) return group.category;
  }
  return null;
}

function entry(
  kind: "internet" | "event",
  category: KnowledgeCategory,
  subject: string,
  aliases: string[],
  identity: string,
  look: string[],
  build: string[] = [],
  avoid: string[] = [],
): WorldKnowledgeEntry {
  return { kind, category, subject, aliases, identity, look, build, avoid };
}

const WORLD_KNOWLEDGE: WorldKnowledgeEntry[] = [
  entry("internet", "Character", "John Pork", ["john pork", "jhon pork"], "John Pork, the internet pig-man character: a realistic anthropomorphic pig head with blue eyes on a human male body, wearing a red flannel shirt over a grey T-shirt, blue jeans and grey shoes, and holding a smartphone.", ["Red flannel shirt", "Grey T-shirt", "Blue jeans", "Grey shoes", "Smartphone"], [
    "One connected standing man with a full human body, two arms, two legs and feet on the ground.",
    "A realistic pig head with blue eyes and a relaxed smile sits on the human neck; the snout and ears are part of the head.",
    "A red flannel shirt over a grey T-shirt, blue jeans and grey shoes are layers on the body.",
    "A smartphone is held in one hand and stays connected to the grip.",
  ], ["a mask", "a costume", "a second face on the back of the head"]),
  entry("internet", "Character", "Skibidi Toilet", ["skibidi toilet", "skibidi"], "A surreal internet-meme character: a human head protruding from a white ceramic toilet, with the toilet acting as the body. It is a single connected novelty character, not a bathroom scene.", ["White ceramic toilet body", "Human head with a manic singing expression", "Clean glossy ceramic", "Neutral grey studio backdrop"], [
    "One connected character: a white ceramic toilet bowl forms the lower body, with a human head and neck rising from the open bowl.",
    "A simple human face with wide eyes and a singing mouth sits on the front of the head; the back of the head is solid.",
    "Toilet tank, seat and base attach to the bowl; no bathroom walls, floor or extra props.",
  ], ["a bathroom scene", "a normal toilet with no head", "extra people"]),
  entry("internet", "Character", "Tung Tung Tung Sahur", ["tung tung tung sahur", "tung tung tung"], "An Indonesian internet-meme character: a tall wooden humanoid with a log-like head and body, holding a wooden bat. It looks carved from dark brown wood rather than like a real person.", ["Dark brown carved wood", "Long log-shaped head", "Wooden bat", "Matte timber finish"], [
    "One connected wooden humanoid with a long cylindrical head, narrow torso, two arms and two legs.",
    "A wooden baseball bat is held in one hand and stays connected to the grip.",
    "Carved wood grain, simple facial marks and blocky joints; no clothing unless the prompt adds it.",
  ], ["a real human", "a tree with no character", "extra bats"]),
  entry("internet", "Creature", "Bombardiro Crocodilo", ["bombardiro crocodilo", "bombardiro"], "An Italian-brainrot meme creature: a green crocodile-headed military bomber aircraft hybrid, with a long crocodile snout and a plane fuselage with wings.", ["Military olive green", "Crocodile scales on the head", "Metal aircraft panels", "Matte military finish"], [
    "One connected flying creature: a bomber fuselage forms the body, with broad wings, a tail and a crocodile head at the front.",
    "The crocodile snout, teeth and eyes attach to the nose; the wings and tail attach to the fuselage.",
    "No pilot, cockpit figure, bombs, scenery or separate vehicles.",
  ], ["a normal crocodile", "a normal plane", "a pilot"]),
  entry("internet", "Creature", "Tralalero Tralala", ["tralalero tralala", "tralalero"], "An Italian-brainrot meme creature: a blue shark with three human legs, wearing white sneakers. It is a surreal single creature, not a normal shark.", ["Bright blue shark skin", "Three human legs", "White sneakers", "Smooth semi-matte finish"], [
    "One connected blue shark body with a dorsal fin, tail and three human-style legs.",
    "The three legs attach under the body and end in white sneakers touching the ground.",
    "Keep the shark head and mouth readable; no surfer, ocean or extra props.",
  ], ["a normal shark", "a surfer", "ocean scenery"]),
  entry("internet", "Creature", "Doge", ["doge", "shiba inu meme"], "The Doge internet meme: a Shiba Inu dog with tan fur, a white muzzle and chest, pointed ears and a sideways glance. Model the dog itself, not a coin or a poster.", ["Tan Shiba Inu fur", "White muzzle and chest", "Pointed ears", "Curled tail"], [
    "One connected Shiba Inu with a rounded head, pointed ears, compact body, four legs and a curled tail.",
    "The white muzzle and chest contrast with the tan coat; the eyes look slightly to one side.",
    "No speech text, coin, meme caption or background.",
  ], ["a coin", "a poster", "a caption"]),
  entry("internet", "Creature", "Cheems", ["cheems", "cheemsburbger"], "The Cheems internet meme: a cream-colored Shiba Inu with a slightly worried, sideways expression. Model the dog, not the caption.", ["Cream Shiba Inu fur", "Worried sideways expression", "Compact dog body"], [
    "One connected cream Shiba Inu with a rounded head, pointed ears, four legs and a curled tail.",
    "The eyes and mouth carry the worried, sideways expression.",
    "No burger, speech text or meme caption unless the prompt asks for it.",
  ], ["a burger unless requested", "a caption", "a poster"]),
  entry("internet", "Character", "Pepe the Frog", ["pepe the frog", "pepe"], "The Pepe internet meme character: a green anthropomorphic frog with large bulging eyes, thick pink lips and a slack, knowing expression.", ["Bright green skin", "Large bulging eyes", "Thick pink lips", "Slack comic expression"], [
    "One connected green frog character standing upright with a round head, two arms, two legs and a broad mouth.",
    "Eyes sit high on the head; the lips are thick and readable from the front.",
    "No clothing unless the prompt adds it; no text or meme caption.",
  ], ["a realistic frog", "a caption", "a costume"]),
  entry("internet", "Character", "Trollface", ["trollface", "troll face"], "The Trollface internet meme: a stylized white face with a huge mischievous grin, narrowed eyes and bold black outlines. It is a graphic meme face, not a realistic human.", ["Flat white face", "Bold black linework", "Wide mischievous grin", "Graphic meme style"], [
    "One connected stylized head with a wide grinning mouth, prominent chin and narrowed eyes.",
    "Bold black outlines and flat white surfaces carry the look; no body or hands.",
    "No text, caption or background.",
  ], ["a realistic human", "a body", "a caption"]),
  entry("internet", "Creature", "Nyan Cat", ["nyan cat", "nyancat"], "The Nyan Cat internet meme: a round grey cat with a pink Pop-Tart body, tiny legs and a rainbow trail. Model the cat and tart body as one connected toy-like character.", ["Grey cat head", "Pink Pop-Tart body", "Rainbow accent", "Toy-like proportions"], [
    "One connected cat with a round grey head, ears, tiny legs and a pink pastry body.",
    "A short rainbow tail or trail attaches at the back; do not build a long flat rainbow sheet.",
    "No text, stars or space background.",
  ], ["a real cat", "a long flat rainbow sheet", "space scenery"]),
  entry("internet", "Character", "Among Us crewmate", ["among us crewmate", "among us", "crewmate"], "An Among Us crewmate: a bean-shaped astronaut in a colored spacesuit with a wide glass visor and a backpack. The default color is red, but use a color named in the prompt.", ["Bean-shaped spacesuit", "Wide glass visor", "Backpack", "Glossy plastic finish"], [
    "One connected bean-shaped astronaut with a rounded body, two short legs and a backpack.",
    "A wide glass visor sits on the front of the head; the back is solid.",
    "No weapons, tasks, ship interior or other crewmates.",
  ], ["a realistic astronaut", "a spaceship interior", "extra crewmates"]),
  entry("internet", "Creature", "Minecraft Creeper", ["minecraft creeper", "creeper"], "A Minecraft Creeper: a blocky green mob with a pixelated camouflage pattern, four short legs and a black face with two square eyes and a frowning mouth.", ["Blocky voxel body", "Mottled green camouflage", "Black square face", "Matte pixelated surfaces"], [
    "One connected blocky creature with a tall box body, four short legs and a cube head.",
    "The face is flat black on the front; the back and sides stay green.",
    "No TNT, explosion, player or scenery.",
  ], ["a realistic monster", "a plant", "TNT"]),
  entry("internet", "Character", "Minecraft Steve", ["minecraft steve", "steve"], "Minecraft Steve: a blocky human with a tan face, brown hair, a cyan short-sleeved shirt, blue jeans and grey shoes. Keep the body cuboid and pixelated.", ["Cuboid proportions", "Cyan shirt", "Blue jeans", "Brown hair and pixelated skin"], [
    "One connected blocky human with a cube head, box torso, two arms and two legs.",
    "Cyan shirt, blue trousers and grey shoes are flat pixel-block layers.",
    "No pickaxe, block world or scenery unless the prompt asks for it.",
  ], ["a realistic human", "a voxel landscape", "a pickaxe unless requested"]),
  entry("internet", "Character", "Roblox Noob", ["roblox noob", "bacon hair", "bacon hair noob"], "A classic Roblox Noob: a blocky avatar with a yellow head and arms, a blue torso, green legs and a simple smile. The silhouette is made of rounded rectangular Roblox parts.", ["Yellow head and arms", "Blue torso", "Green legs", "Classic Roblox block proportions"], [
    "One connected blocky avatar with a cylindrical head, box torso, two arms and two legs.",
    "Yellow head and arms, blue torso, green legs and a simple face on the front.",
    "No accessories, weapons or game scenery unless the prompt asks for them.",
  ], ["a realistic human", "a detailed modern avatar", "a game scene"]),
  entry("internet", "Character", "Huggy Wuggy", ["huggy wuggy", "huggy"], "Huggy Wuggy: a tall blue furry monster with long thin arms and legs, a wide red mouth, sharp teeth and large round eyes.", ["Bright blue fur", "Long thin limbs", "Wide red mouth", "Large round eyes"], [
    "One connected tall creature with a round head, narrow torso, very long arms and long legs.",
    "The mouth is wide, red and toothy; eyes are large and forward-facing.",
    "No environment, door or second character.",
  ], ["a teddy bear", "a doorway", "extra characters"]),
  entry("internet", "Character", "Freddy Fazbear", ["freddy fazbear", "freddy", "fnaf freddy"], "Freddy Fazbear: a brown animatronic bear with a top hat, black bow tie, microphone and segmented robot joints. Keep the friendly stage-performer silhouette.", ["Brown animatronic fur", "Black top hat and bow tie", "Segmented joints", "Held microphone"], [
    "One connected animatronic bear with a round head, ears, bulky torso, two arms and two legs.",
    "Top hat and bow tie sit on the head and chest; a microphone is held in one hand.",
    "No stage, pizzeria or other animatronics.",
  ], ["a real bear", "a pizzeria", "extra animatronics"]),
  entry("internet", "Character", "Sans", ["sans undertale", "sans"], "Sans from Undertale: a short skeleton with a round skull, a permanent grin, a blue hoodie, black shorts and pink slippers. One eye can glow blue.", ["White skeleton", "Blue hoodie", "Black shorts", "Pink slippers and blue eye glow"], [
    "One connected short skeleton with a round skull, ribcage, two arms and two legs.",
    "Blue hoodie, black shorts and pink slippers are simple clothing layers.",
    "One eye socket has a small blue glow; no bones floating apart.",
  ], ["floating bones", "a tall skeleton", "a battle scene"]),
  entry("internet", "Building", "The Backrooms", ["the backrooms", "backrooms"], "The Backrooms internet legend: a seemingly endless yellow-wallpaper office corridor with damp carpet and buzzing fluorescent ceiling lights. Build one eerie corridor segment, not a whole maze.", ["Mustard-yellow wallpaper", "Damp brown carpet", "Fluorescent ceiling lights", "Empty liminal corridor"], [
    "One connected corridor segment with yellow patterned walls, a low ceiling, carpeted floor and a far doorway.",
    "Fluorescent light panels sit in the ceiling and cast an even, slightly sickly glow.",
    "No monsters or furniture unless the prompt asks for them; keep the space empty and liminal.",
  ], ["a monster", "a whole maze", "furniture unless requested"]),
  entry("internet", "Character", "Siren Head", ["siren head", "sirenhead"], "Siren Head: a very tall, emaciated humanoid with rusted metal sirens instead of a head and extremely long arms and legs.", ["Rusted metal sirens", "Skeletal humanoid body", "Extremely long limbs", "Weathered industrial finish"], [
    "One connected tall figure with a thin torso, long limbs and two metal sirens mounted on the neck.",
    "The sirens have visible horns and weathered metal surfaces; the body is skeletal and rusted.",
    "No forest, fog or victims; keep the figure isolated.",
  ], ["a normal person", "a forest", "extra heads"]),
  entry("internet", "Character", "Shrek", ["shrek"], "Shrek: a large green ogre with a broad head, trumpet-shaped ears, a wide nose, a brown vest, a white shirt and a brown belt.", ["Green ogre skin", "Trumpet ears", "Brown vest and white shirt", "Heavy rounded proportions"], [
    "One connected large ogre with a heavy torso, thick arms and legs and a broad head.",
    "Trumpet ears, a wide nose and a small smile sit on the front of the head.",
    "Brown vest, white shirt and belt are layers over the body; no swamp or donkey.",
  ], ["a human", "a swamp", "a donkey"]),
  entry("internet", "Character", "SpongeBob SquarePants", ["spongebob squarepants", "spongebob", "sponge bob"], "SpongeBob SquarePants: a yellow rectangular sea sponge with round holes, large blue eyes, buck teeth, a white shirt, red tie and brown square pants.", ["Yellow sponge body", "Large blue eyes and buck teeth", "White shirt and red tie", "Brown square pants"], [
    "One connected rectangular sponge body with a readable face on the front and porous holes on the sides.",
    "Thin arms and legs attach to the body; white shirt, red tie and brown pants are simple layers.",
    "No pineapple house, jellyfish or underwater scenery.",
  ], ["a real sponge", "an underwater scene", "a pineapple house"]),
  entry("internet", "Character", "Patrick Star", ["patrick star", "patrick"], "Patrick Star: a pink starfish character with a wide head, small eyes, a smiling mouth and green shorts decorated with purple flowers.", ["Pink starfish skin", "Green floral shorts", "Round friendly face", "Soft matte finish"], [
    "One connected pink starfish body with a broad head, two arms, two legs and a pointed top.",
    "Green shorts with purple flowers sit around the waist.",
    "No rock, underwater scenery or other characters.",
  ], ["a real starfish", "underwater scenery", "another character"]),
  entry("internet", "Character", "Homer Simpson", ["homer simpson", "homer"], "Homer Simpson: a yellow-skinned bald cartoon man with a round muzzle, two hairs on top, a white short-sleeved shirt, blue trousers and brown shoes.", ["Yellow skin", "Bald head with two hairs", "White shirt and blue trousers", "Cartoon proportions"], [
    "One connected cartoon man with a large round head, heavy torso, two arms and two legs.",
    "Yellow skin, white shirt and blue trousers are simple flat layers.",
    "No donut, sofa or living-room scenery unless the prompt asks for it.",
  ], ["a realistic human", "a living room", "a donut unless requested"]),
  entry("internet", "Character", "Peter Griffin", ["peter griffin"], "Peter Griffin: a heavy-set cartoon man with a round face, glasses, brown hair, a white shirt, green trousers and brown shoes.", ["Round cartoon body", "Glasses", "White shirt and green trousers", "Brown shoes"], [
    "One connected cartoon man with a large round body, round head, two arms and two legs.",
    "Glasses sit on the face; white shirt and green trousers are simple layers.",
    "No house, TV or cutaway characters.",
  ], ["a realistic human", "a living room", "other characters"]),
  entry("internet", "Character", "Rick Sanchez", ["rick sanchez"], "Rick Sanchez: a lanky scientist with spiky blue hair, a unibrow, a white lab coat, a blue shirt and brown trousers, holding a portal gun.", ["Spiky blue hair", "White lab coat", "Unibrow", "Portal gun"], [
    "One connected tall cartoon man with a narrow head, spiky hair, two arms and two legs.",
    "White lab coat over a blue shirt; brown trousers and shoes.",
    "A portal gun is held in one hand and stays connected to the grip; no portal or scenery.",
  ], ["a realistic scientist", "a portal", "a garage"]),
  entry("internet", "Character", "Goku", ["goku", "son goku"], "Goku from Dragon Ball: a muscular anime warrior with spiky black hair, an orange gi, a blue undershirt, blue wristbands and dark boots.", ["Spiky black hair", "Orange gi", "Blue undershirt", "Dark boots"], [
    "One connected muscular anime character with a spiky head, broad torso, two arms and two legs.",
    "Orange gi and blue undershirt are layers; wristbands and boots have visible thickness.",
    "No energy blast, aura or floating rocks unless asked for.",
  ], ["a realistic bodybuilder", "an energy blast", "floating rocks"]),
  entry("internet", "Character", "Naruto Uzumaki", ["naruto uzumaki", "naruto"], "Naruto Uzumaki: a young ninja with spiky blond hair, whisker marks, a black and orange jumpsuit, a metal headband and sandals.", ["Spiky blond hair", "Orange and black jumpsuit", "Metal headband", "Whisker marks"], [
    "One connected ninja character with a spiky head, two arms and two legs.",
    "Orange and black jumpsuit, metal headband and sandals are separate layers.",
    "No kunai, giant fox or village scenery unless asked for.",
  ], ["a realistic teenager", "a giant fox", "a village"]),
  entry("internet", "Character", "Monkey D. Luffy", ["monkey d luffy", "luffy"], "Monkey D. Luffy: a lean anime pirate with a straw hat, black hair, a red open vest, blue shorts, sandals and a scar under one eye.", ["Straw hat", "Red open vest", "Blue shorts", "Sandals"], [
    "One connected lean pirate with a round head, two arms and two legs.",
    "A straw hat sits on the head; red vest and blue shorts are simple layers.",
    "No ship, crew or sea scenery unless asked for.",
  ], ["a realistic pirate", "a ship", "a crew"]),
  entry("internet", "Creature", "Pikachu", ["pikachu"], "Pikachu: a small yellow mouse-like creature with long black-tipped ears, red cheek pouches, a zigzag tail and small arms and legs.", ["Yellow fur", "Red cheeks", "Black-tipped ears", "Zigzag tail"], [
    "One connected small creature with a round head, compact body, two arms, two legs and a lightning-bolt tail.",
    "The tail attaches at the base of the spine; ears are long and upright with black tips.",
    "No Poké Ball, trainer or scenery.",
  ], ["a realistic mouse", "a Poké Ball", "a trainer"]),
  entry("internet", "Character", "Sonic the Hedgehog", ["sonic the hedgehog", "sonic"], "Sonic the Hedgehog: a blue anthropomorphic hedgehog with swept-back spikes, a tan muzzle, white gloves, red shoes and a confident stance.", ["Bright blue fur", "Swept-back spikes", "Red shoes and white gloves", "Tan muzzle"], [
    "One connected blue hedgehog character with a round head, swept spikes, two arms and two legs.",
    "Tan muzzle and belly, white gloves and red shoes are distinct parts.",
    "No rings, loop or Green Hill scenery.",
  ], ["a realistic hedgehog", "a loop", "rings"]),
  entry("internet", "Character", "Mario", ["mario"], "Mario: a short cartoon plumber with a red cap, red shirt, blue overalls, white gloves, brown shoes and a thick black mustache.", ["Red cap and shirt", "Blue overalls", "Thick mustache", "Brown shoes"], [
    "One connected short cartoon man with a round head, stocky torso, two arms and two legs.",
    "Red cap and shirt, blue overalls, white gloves and brown shoes are layers.",
    "No mushroom, pipe or level scenery unless asked for.",
  ], ["a realistic plumber", "a pipe", "a mushroom"]),

  entry("event", "Vehicle", "RMS Titanic", ["titanic", "rms titanic"], "RMS Titanic: the White Star Line ocean liner with a long black hull, white upper superstructure and four buff-colored funnels. Model the ship itself, not a sinking scene or an iceberg.", ["Black lower hull", "White upper decks", "Four buff funnels", "Raked bow and stern"], [
    "One complete ocean liner with a long hull, raised bow and stern, superstructure, four funnels and small masts.",
    "Rows of windows and portholes are recessed into the hull; the funnels stand upright and evenly spaced.",
    "No iceberg, ocean, passengers or sinking damage unless the prompt asks for a damaged variant.",
  ], ["an iceberg", "an ocean scene", "a sinking diorama"]),
  entry("event", "Character", "Apollo 11 astronaut", ["moon landing", "apollo 11", "apollo astronaut"], "An Apollo-era NASA astronaut in a white pressure suit with a gold visor, life-support backpack, hose connections and grey gloves and boots.", ["White pressure suit", "Gold reflective visor", "Life-support backpack", "Grey gloves and boots"], [
    "One connected astronaut with a helmet, bulky suit, backpack, two arms and two legs.",
    "The gold visor sits on the front of the helmet; the backpack attaches to the back.",
    "No lunar module, flag or moonscape unless the prompt asks for a scene.",
  ], ["a modern spacesuit", "a moonscape", "a flag"]),
  entry("event", "Building", "Chernobyl reactor", ["chernobyl", "chernobyl reactor"], "The Chernobyl nuclear power plant: a massive grey Soviet industrial building with blocky reactor halls, tall ventilation stacks and weathered concrete. Model one recognizable reactor building, not a disaster scene.", ["Weathered grey concrete", "Blocky Soviet industrial forms", "Tall ventilation stack", "Rusted metal details"], [
    "One connected industrial building with a long reactor hall, lower turbine hall and a tall ventilation stack.",
    "Small windows, pipes and roof vents add scale; the concrete edges are chipped and stained.",
    "No radiation cloud, soldiers or surrounding wasteland unless the prompt asks for a diorama.",
  ], ["a nuclear explosion", "a wasteland", "a generic factory"]),
  entry("event", "Weapon", "Guillotine", ["guillotine", "french revolution"], "A French Revolution guillotine: a tall timber frame with an angled blade, a sliding carriage and a wooden neck restraint. Model the machine itself, not an execution scene.", ["Dark timber frame", "Angled steel blade", "Rope and pulley", "Weathered wood"], [
    "One connected machine with two upright posts, a crossbeam, a raised angled blade and a sliding carriage.",
    "The blade, rope and pulley are visibly connected; the wooden frame stands on a stable base.",
    "No person, basket, crowd or blood.",
  ], ["a person", "blood", "a crowd"]),
  entry("event", "Prop", "Industrial steam engine", ["steam engine", "industrial revolution"], "A stationary Industrial Revolution steam engine: a heavy cast-iron boiler, a large flywheel, a piston and connecting rods. Model it as a compact machine, not a factory interior.", ["Cast iron", "Brass fittings", "Large spoked flywheel", "Blackened metal and warm wood"], [
    "One connected machine with a horizontal boiler, piston, connecting rod and a large upright flywheel.",
    "Pipes, valves and a firebox attach to the boiler; the flywheel sits on a stable base.",
    "No factory building, smoke cloud or workers.",
  ], ["a factory interior", "a train", "smoke"]),
  entry("event", "Prop", "Gold Rush pan", ["gold rush", "gold pan"], "A Gold Rush gold pan: a shallow wide metal pan filled with gravel and a few bright gold nuggets. Model the pan and its contents as one small display object.", ["Worn steel pan", "Brown gravel", "Bright gold nuggets", "Rimmed shallow bowl"], [
    "One connected shallow metal pan with a wide rim and a small pouring lip.",
    "Gravel sits inside the pan; several gold nuggets rest on top and stay in contact with the gravel.",
    "No miner, river or pickaxe unless the prompt asks for them.",
  ], ["a miner", "a river", "a pile of coins"]),
  entry("event", "Character", "Wild West cowboy", ["wild west", "cowboy"], "A Wild West cowboy: a weathered frontier rider with a wide-brimmed hat, bandana, leather vest, chaps, boots and a holstered revolver.", ["Wide-brimmed hat", "Bandana", "Leather vest and chaps", "Worn boots and revolver"], [
    "One connected standing cowboy with a hat, head, torso, two arms and two legs.",
    "Vest, bandana, belt, chaps and boots are layers with visible thickness.",
    "No horse, saloon or desert scenery unless the prompt asks for a scene.",
  ], ["a modern soldier", "a horse", "a saloon"]),
  entry("event", "Vehicle", "Viking longship", ["viking longship", "longship", "viking ship"], "A Viking longship: a narrow wooden clinker-built hull with a carved dragon-head prow, a square striped sail, a mast and rows of oars.", ["Weathered oak hull", "Carved dragon-head prow", "Square striped sail", "Rows of oars"], [
    "One complete longship with a long shallow hull, raised prow and stern, a central mast and a square sail.",
    "Oars line both sides and connect to the hull; the dragon head is carved onto the prow.",
    "No crew, sea or village unless the prompt asks for a scene.",
  ], ["a modern yacht", "a crew", "an ocean scene"]),
  entry("event", "Building", "Great Sphinx of Giza", ["great sphinx", "sphinx", "ancient egypt"], "The Great Sphinx of Giza: a massive weathered limestone monument with a human head, a nemes headcloth and a lion's body lying on a stone base.", ["Weathered limestone", "Human head with nemes headcloth", "Lion body and paws", "Sand-worn surface"], [
    "One connected monument with a human head, headcloth, lion torso, front paws and hindquarters.",
    "The body lies along a low stone base; the paws extend forward and touch the base.",
    "No pyramids, sand dunes or tourists unless the prompt asks for a scene.",
  ], ["a living lion", "pyramids", "tourists"]),
  entry("event", "Building", "Stonehenge", ["stonehenge"], "Stonehenge: a prehistoric stone circle of massive upright sarsen stones with horizontal lintels, arranged in a rough ring on a flat grassy base.", ["Grey weathered sarsen stone", "Massive upright posts", "Horizontal lintels", "Moss and lichen"], [
    "One connected stone circle with several upright megaliths and horizontal lintels spanning the tallest pairs.",
    "The stones stand on a low circular earthwork; the lintels sit directly on the uprights.",
    "No visitors, roads or surrounding landscape unless the prompt asks for a diorama.",
  ], ["a castle", "a modern building", "visitors"]),
  entry("event", "Character", "Grey alien", ["area 51", "storm area 51", "grey alien"], "A classic Area 51 grey alien: a small slender humanoid with smooth grey skin, a large teardrop-shaped head, huge black almond eyes and a narrow body.", ["Smooth grey skin", "Large teardrop head", "Huge black almond eyes", "Slender body"], [
    "One connected small humanoid with a large head, thin neck, narrow torso, two long arms and two legs.",
    "The black almond eyes dominate the front of the face; the mouth is a small slit.",
    "No spaceship, military base or desert scenery unless the prompt asks for a scene.",
  ], ["a human in a mask", "a spaceship", "a military base"]),
  entry("event", "Prop", "Y2K computer", ["y2k", "year 2000"], "A Y2K-era desktop computer: a chunky beige CRT monitor, a beige tower, a beige keyboard and a ball mouse. The look is late-1990s office technology, not a modern thin laptop.", ["Chunky beige plastic", "Deep CRT monitor", "Translucent accents", "Warm grey finish"], [
    "One connected desktop setup with a boxy CRT monitor on a stand, a tower beside it, a keyboard and a mouse.",
    "The monitor screen is dark grey glass; the tower has a CD drive and floppy slot.",
    "No desk, office or cables spreading across the floor unless the prompt asks for them.",
  ], ["a modern laptop", "a flat screen", "an office scene"]),
  entry("event", "Prop", "COVID-19 virion", ["covid 19", "covid", "coronavirus"], "A COVID-19 virion: a spherical virus particle with a grey envelope and a ring of club-shaped spike proteins projecting from the surface. This is a scientific diagram-like model, not a character.", ["Grey spherical envelope", "Red spike proteins", "Radial symmetry", "Scientific model finish"], [
    "One connected sphere with a regular ring of spike proteins projecting outward from the surface.",
    "Spikes have a narrow stem and a wider club-shaped head; keep them evenly distributed.",
    "No human cells, lungs, text labels or medical scenery.",
  ], ["a human", "a cell", "a medical diagram background"]),
  entry("event", "Vehicle", "Titan submersible", ["titan submersible", "oceangate titan"], "The Titan submersible: a white cylindrical deep-sea vessel with a rounded front viewport, a black rear frame and small thrusters. Model the vehicle itself, not a wreck or an underwater scene.", ["White cylindrical hull", "Large front viewport", "Black rear frame", "Small thrusters"], [
    "One connected submersible with a long white pressure hull, a rounded front viewport and a boxy rear frame.",
    "Thrusters and skids attach to the frame; the viewport is a dark glass circle on the front.",
    "No ocean, wreckage, support ship or people.",
  ], ["a submarine with a sail", "a wreck", "an ocean scene"]),
  entry("event", "Vehicle", "Ever Given", ["ever given", "suez canal ship"], "The Ever Given: a massive golden-brown container ship with a white bridge tower, stacked shipping containers and a blue hull. Model the ship, not the canal blockage scene.", ["Golden-brown containers", "White bridge tower", "Blue hull", "Long cargo deck"], [
    "One complete container ship with a long hull, a tall white bridge near the stern and dense stacks of containers.",
    "Containers form a blocky grid on deck; the bow and stern are clearly readable.",
    "No canal, tugboats, excavator or sandbanks.",
  ], ["a canal scene", "tugboats", "an excavator"]),
];

/** A compact list for settings/diagnostics without exposing the whole pack. */
export const WORLD_KNOWLEDGE_COUNT = WORLD_KNOWLEDGE.length;
