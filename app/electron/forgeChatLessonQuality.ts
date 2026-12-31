/**
 * Quality gate for chat lessons.
 *
 * Every finished chat turn can become a local lesson: it is searched as a reference for later
 * chats and it is training data for Forge V1.0's own model. A junk turn in that memory makes
 * later replies worse (for example "how smart are you" answered with a web dictionary entry,
 * or "dang" answered with an addition script). These pure helpers reject such turns before
 * they are stored, indexed or trained on. They import nothing from Electron, so the chat
 * memory and the own-model trainer use the same rules.
 */

const STOP = new Set([
  "a", "an", "the", "and", "or", "but", "if", "then", "so", "of", "to", "in", "on", "at", "by",
  "for", "from", "with", "without", "into", "onto", "about", "as", "is", "are", "was", "were",
  "be", "been", "being", "am", "do", "does", "did", "done", "have", "has", "had", "having",
  "i", "me", "my", "mine", "we", "us", "our", "you", "your", "yours", "it", "its", "this",
  "that", "these", "those", "there", "here", "what", "which", "who", "whom", "whose", "when",
  "where", "why", "how", "can", "could", "would", "should", "will", "shall", "may", "might",
  "must", "please", "help", "tell", "show", "give", "make", "made", "create", "build", "write",
  "add", "fix", "use", "using", "used", "need", "needs", "want", "wants", "explain", "describe",
  "define", "also", "just", "some", "any", "very", "really", "more", "most", "much", "many",
  "thing", "things", "something", "anything", "everything", "one", "ones", "like", "get", "gets",
  "got", "put", "set", "let", "lets", "roblox", "game", "games", "script", "scripts", "code",
  "working", "work", "works", "good", "best", "simple", "way", "ways", "exactly", "say", "says",
  "pls", "plz", "hey", "hi", "hello", "ok", "okay", "now", "next",
]);

const ALIASES: Record<string, string> = {
  coins: "coin",
  cash: "coin",
  money: "coin",
  scripts: "script",
  functions: "function",
  buttons: "button",
  parts: "part",
  players: "player",
  tools: "tool",
  guis: "gui",
  models: "model",
  errors: "error",
  saves: "save",
  saving: "save",
  saved: "save",
  running: "run",
};

/** Content words of a short text, lowercased and reduced to base forms. */
export function chatLessonTokens(text: string): string[] {
  const words: string[] = [];
  for (const raw of (text ?? "").toLowerCase().match(/[a-z][a-z0-9_]{1,31}/g) ?? []) {
    const word = ALIASES[raw] ?? raw;
    if (STOP.has(word)) continue;
    words.push(word);
  }
  return [...new Set(words)];
}

/** Short social or self questions: greetings, thanks, reactions, who/what Forge is, the place. */
const SOCIAL_LINE = /^(?:hi|hello|hey|hiya|howdy|yo|sup|wass?up|morning|good\s+(?:morning|afternoon|evening|night)|thanks?(?:\s+(?:a\s+lot|so\s+much|again|man|buddy|mate))?|thank\s+you(?:\s+so\s+much|\s+a\s+lot)?|thx|ty|cheers|np|no\s+problem|you'?re\s+welcome|ok(?:ay)?|cool|nice|great|awesome|lol|lmao|rofl|haha+|hehe+|bruh|dang(?:\s+it)?|damn(?:\s+it)?|wow|whoa|woah|oof|yikes|rip|sheesh|geez|jeez|ugh|meh|welp|huh|hm+|hmm+|oh+|aw+|aww+|yay|yes|yeah|yep|yup|no|nope|nah|bye|goodbye|see\s+(?:ya|you)(?:\s+later)?|later|gotta\s+go|gtg|brb|alright|aight|got\s+it|gotcha|sure(?:\s+thing)?|fine|right|good|true|fair|same|never\s+mind|nvm|i\s+see|understood|agreed|exactly|fair\s+enough|makes\s+sense|sounds\s+good|will\s+do|on\s+it|maybe|probably|i\s+guess|i\s+think\s+so|not\s+sure|no\s+idea|oh\s+no|oh\s+man|no\s+way|let'?s\s+go|good\s+job|well\s+done|nice\s+one|good\s+luck|have\s+fun|hold\s+on|one\s+sec(?:ond)?|wait\s+a\s+(?:sec(?:ond)?|minute|moment)|let\s+me\s+try|i'?ll\s+try|good\s+night)[!.?\s]*$/i;

// Words that may follow a short self or check-in line ("how are you doing buddy?"). Anything else
// after the phrase means it is a real question: "how are you supposed to make a shop" and
// "where do you run the script" are build questions, not small talk.
const SELF_TAIL = "(?:\\s+(?:please|forge|studioforge|right\\s+now|rn|now|currently|today|buddy|friend|mate|bro|dude|man|there|exactly|actually|anyway|then|doing|feeling|holding\\s+up|going|been|so\\s+far|with\\s+you|tricks|happening|new|up|good|ok(?:ay)?|alright)){0,2}[!.? ]*$";
const SELF_OR_PLACE = new RegExp(
  [
    "\\bwho\\s+are\\s+you",
    "\\bwhat\\s+are\\s+you",
    "\\bwhat(?:'s|\\s+is)\\s+your\\s+name",
    "\\bwhat\\s+can\\s+you\\s+do(?:\\s+for\\s+me)?",
    "\\bwhat\\s+do\\s+you\\s+do",
    "\\bwhat\\s+are\\s+your\\s+capabilities",
    "\\bintroduce\\s+yourself",
    "\\btell\\s+me\\s+about\\s+yourself",
    "\\bwhat\\s+(?:are|r)\\s+(?:you|u|ya)\\s+up\\s+to",
    "\\bcan\\s+you\\s+help(?:\\s+me)?",
    "\\bare\\s+you\\s+there|\\byou\\s+there|\\bnice\\s+to\\s+meet\\s+you",
    "\\bwhat\\s+(?:do|have)\\s+you\\s+(?:have\\s+)?(?:at\\s+your\\s+disposal|got|offer)",
    "\\bhow\\s+(?:smart|good|strong|powerful|intelligent|clever|old|big|fast|accurate|reliable|capable|much\\s+do\\s+you\\s+know)\\b[^?.!]{0,24}\\b(?:are|r)\\s+(?:you|u|ya)",
    "\\b(?:are|r)\\s+(?:you|u|ya)\\s+(?:a\\s+|an\\s+|really\\s+|actually\\s+)?(?:ai|bot|robot|human|real|alive|conscious|sentient|smart|good|any\\s+good|better|the\\s+best|strong|powerful|intelligent|dumb|stupid|clever|capable)",
    "\\b(?:do|does)\\s+(?:you|u|ya)\\s+(?:have|got)\\s+(?:feelings|emotions|a\\s+brain|a\\s+name|a\\s+body)",
    "\\bwhat\\s+(?:model|ai|llm|bot|kind\\s+of\\s+model)\\b[^?.!]{0,24}\\b(?:are|r)\\s+(?:you|u|ya)",
    "\\bwhich\\s+(?:model|ai|llm)\\b[^?.!]{0,24}\\b(?:are|r)\\s+(?:you|u|ya)",
    "\\bwho\\s+(?:made|created|built|trained|owns|designed)\\s+(?:you|u|ya)",
    "\\bhow\\s+do\\s+(?:you|u)\\s+work",
    "\\bwhere\\s+(?:do|are)\\s+(?:you|u)\\s+(?:run|live|come\\s+from)",
    "\\bwhat\\s+are\\s+(?:you|u)\\s+made\\s+of",
    "\\bwhat(?:'s|\\s+is)\\s+your\\s+(?:job|purpose)",
    "\\bhow\\s+(?:are|r)\\s+(?:you|u|ya)",
    "\\bhow(?:'s|\\s+is)\\s+(?:it|things|everything|your\\s+day)",
    "\\bhow\\s+you\\s+doin'?g?|\\bhru\\b|\\bhowya\\s+doin",
    "\\bhow\\s+have\\s+(?:you|u|ya)\\s+been|\\bhow\\s+(?:was|were)\\s+your\\s+(?:day|morning|evening|night)",
    "\\bwhat(?:'s|\\s+is)\\s+(?:up|new|good|happening|going\\s+on)",
    "\\bwhat\\s+game\\s+(?:are|r)\\s+(?:you|u|ya)\\s+in",
    "\\bwhat\\s+game\\s+(?:is|are)\\s+(?:this|open|current|it)",
    "\\bwhat\\s+(?:place|map|project|world)\\s+(?:are|is)\\s+(?:you|u|we|this|open|current)",
    "\\btell\\s+(?:me\\s+)?(?:a\\s+|one\\s+|another\\s+)?joke|\\bmake\\s+me\\s+laugh",
  ]
    .map((part) => part + SELF_TAIL)
    .join("|"),
  "i",
);

const SESSION_PLACE = new RegExp(
  [
    "\\bwhat\\s+game\\s+(?:are|r)\\s+(?:you|u|ya)\\s+in\\b",
    "\\bwhat\\s+game\\s+(?:is|are)\\s+(?:this|open|current|it)\\b",
    "\\bwhat\\s+(?:place|map|project|world)\\s+(?:are|is)\\s+(?:you|u|we|this|open|current)\\b",
    "\\bwhich\\s+game\\s+(?:are|is)\\b",
  ].join("|"),
  "i",
);

/** Questions whose answer is dynamic personal memory, never a reusable lesson. */
const MEMORY_QUESTION = new RegExp(
  [
    "\\bwhat\\s+(?:have|did)\\s+you\\s+(?:learned|remembered|remember|recall)\\b",
    "\\bwhat\\s+do\\s+you\\s+(?:remember|recall)\\b",
    "\\bwhat\\s+do\\s+you\\s+know\\s+about\\s+(?:me|us|my)\\b",
    "\\bwhat(?:'s|\\s+is)\\s+my\\s+(?:name|game|project|place|obby|map|character|avatar|age|birthday|goal|plan)\\b",
    "\\bwho\\s+am\\s+i\\b",
    "\\bdo\\s+you\\s+(?:remember|know)\\s+(?:me|my|our)\\b",
    "\\bwhat\\s+did\\s+i\\s+(?:ask|say|want)\\b",
    "\\bsummari[sz]e\\s+(?:our|this|the)\\s+(?:chat|conversation|session)\\b",
  ].join("|"),
  "i",
);

function stripFollowUp(question: string): string {
  const clean = (question ?? "").replace(/\s+/g, " ").trim();
  const match = clean.match(/ Follow-up: (.*)$/i);
  return match ? match[1].trim() : clean;
}

/** True for a short greeting, thanks, reaction, or a question about Forge itself or this place. */
export function isForgeChatSocialQuestion(question: string): boolean {
  const text = stripFollowUp(question);
  if (!text) return false;
  if (SOCIAL_LINE.test(text)) return true;
  if (SELF_OR_PLACE.test(text)) return true;
  if (MEMORY_QUESTION.test(text)) return true;
  // Two to four short social sentences ("hi, how are you? what can you do?").
  const clauses = text
    .split(/(?<=[?!.])\s+|\s+(?:and|then)\s+/i)
    .map((part) => part.replace(/^[ ,!.-]+|[ ,!.-]+$/g, ""))
    .filter(Boolean);
  return clauses.length >= 2 && clauses.length <= 4 && clauses.every((part) => SOCIAL_LINE.test(part) || SELF_OR_PLACE.test(part));
}

const HONEST_GAP = new RegExp(
  [
    "I am not sure about",
    "I do not have a reliable answer",
    "I do not have a reliable script",
    "I do not have a complete working script",
    "I do not have a local lesson",
    "I do not have a local lesson or Roblox/Lua reference entry",
    "My own model did not write a reply to",
    "I am built for Roblox and Luau help, simple logic problems, and questions about our chat",
    "Ask me to search the web for",
    "I do not have a complete script for this request",
    "I could not find a clear step-by-step calculation",
    "Looking up \"[^\"]+\" in StudioForge Search",
    "Tell me what you want to build, explain or solve",
  ].join("|"),
  "i",
);

const WEB_ANSWER = /\[\d+\]|(?:^|\n)\s*(?:Sources|Key points|Top stories):\s|StudioForge Search/i;
const CODE_ANSWER = /```|\b(?:GetService\s*\(|Instance\.new\s*\(|:Connect\s*\(|:FireServer\s*\(|:FireClient\s*\(|task\.(?:spawn|wait)\s*\(|HumanoidRootPart|leaderstats\b)/;
const CODING_DOMAIN = /\b(?:roblox|lua|luau|script|localscript|modulescript|function|loop|part|brick|gui|screengui|hud|button|textbutton|textlabel|frame|remote|remoteevent|datastore|leaderstats|leaderboard|coin|coins|cash|shop|sword|tool|door|player|character|humanoid|inventory|teleport|checkpoint|spawn|obby|tycoon|simulator|arena|touched|fireserver|fireclient|pcall|walkspeed|jump|print|table|tween|tweenservice|cframe|vector3|runservice|lighting|sound|animation|raycast|model|waypoint|npc|wave|enemy|keycard|projectile|flashlight|pet|team|hotbar|sprint|double\s*jump|proximityprompt|textbox|imagebutton|car|vehicle|badge|quest|timer|round|kill\s*brick|platform|conveyor|trampoline|ladder|gate|pet|egg|zone|upgrade|dropper|crop|harvest|fishing|gun|bullet|melee|hitbox|stamina|dash|safezone|safe\s*zone|camera|music|dialog(?:ue)?|shop\s*ui|ui)\b/i;
const CODING_ASK = /\b(?:how\s+(?:do|can|should|would)\s+(?:i|you|we)|write|code|script|program|implement|fix|debug|repair|build|create|make)\b/i;
const SOCIAL_REPLY_MARKERS = /\b(?:hi|hello|hey|hiya|howdy|glad|happy|sorry|thanks|thank|welcome|please|you|your|i'm|i am|i can|i will|i'll|i write|let's|ask|tell|help|build|explain|solve|sure|okay|alright|no problem|no worries|anytime|see you|bye|later|good|great|congrat\w*|understand|fair|hope|yes)\b/gi;
const STUDY_JARGON = /\b(?:lua|luau|roblox|script|localscript|modulescript|spawnlocation|datastore|humanoid|gui|screengui|instance|function|variable|table|server|client|event|debounce|cooldown|tween|tweenservice|cframe|vector3|leaderstats|part|parts|player|players|loop|string|number|value|values|object|objects|class|method|parameter|argument|array|dictionary|syntax|code)\b/i;
const SELF_DESCRIPTION = /\b(?:i write (?:luau and roblox )?code|i can (?:also )?search the web|ask me to search the web for a topic|i am forge|i'm forge)\b/i;

/**
 * Return "" when a finished chat turn is a usable lesson, otherwise the reason to drop it.
 * `kind` is the lesson kind ("coding", "speech", "planning", "building") when known.
 */
export function chatLessonQualityIssue(question: string, answer: string, kind = ""): string {
  const q = (question ?? "").replace(/\s+/g, " ").trim();
  const a = (answer ?? "").trim();
  if (!q) return "";
  if (!a) return "empty answer";
  if (HONEST_GAP.test(a)) return "an honest gap reply is not a lesson";
  const text = stripFollowUp(q);
  const code = CODE_ANSWER.test(a);
  const web = WEB_ANSWER.test(a);
  if (MEMORY_QUESTION.test(text)) return "an answer about saved chat memory changes with every chat";
  if (SESSION_PLACE.test(text)) return "an answer about the open place changes with every session";
  if (isForgeChatSocialQuestion(q)) {
    // A greeting or a question about Forge gets a short spoken answer, never code or a web dump.
    if (code || web || a.length > 420) return "a chat reply about Forge or the user is not a study lesson";
    // The own model writes casual replies, and a small checkpoint can produce a topic dump or
    // broken words. Such text must never be saved as a Voice lesson for training or recall.
    const markers = new Set((a.match(SOCIAL_REPLY_MARKERS) ?? []).map((word) => word.toLowerCase()));
    const replyWords = a.split(/\s+/).filter(Boolean).length;
    if (STUDY_JARGON.test(a) && !SELF_DESCRIPTION.test(a)) return "a casual reply with study jargon is not a speech lesson";
    if (markers.size < (replyWords > 18 ? 2 : 1)) return "the casual reply does not read like a spoken answer";
    // The answer must still be about the question: "what do you have at your disposal" answered
    // with something unrelated is not a lesson. Greetings have no content words, so they pass.
    // Self-introduction questions trust a short chat reply even when it paraphrases the question
    // ("what is your name?" -> "I am Forge V1.0...").
    const selfIntro = /\b(?:who\s+are\s+you|what(?:'s|\s+is)\s+your\s+name|how\s+(?:are|you\s+doin|smart|good|strong|powerful|intelligent|clever|old|capable|reliable|accurate)|what\s+can\s+you\s+do|what\s+do\s+you\s+do|introduce\s+yourself|tell\s+me\s+about\s+yourself|what\s+are\s+you)\b/i.test(text);
    // A greeting, thanks or reaction ("dang" -> "Alright. Tell me what to build...") does not need
    // to repeat the word; any other social line must still be about its subject.
    const socialTerms = selfIntro || SOCIAL_LINE.test(text) ? [] : chatLessonTokens(text);
    if (socialTerms.length) {
      const socialAnswer = new Set(chatLessonTokens(a));
      if (!socialTerms.some((term) => socialAnswer.has(term))) return "the answer is not about the question";
    }
    return "";
  }
  // A cited web answer is fine for a general question ("capital of France", "tell me about the
  // Eiffel Tower"), but a build request gets its code from local lessons, not a cited web dump.
  if (web && CODING_ASK.test(text) && CODING_DOMAIN.test(text)) return "a web answer for a build request";
  if (code && !CODING_DOMAIN.test(text) && !CODING_ASK.test(text)) {
    return "a code answer for a non-coding question";
  }
  // A prose answer must be about the question. A code answer may paraphrase it ("counter"
  // versus `value = value + 1`), and a cited web answer may summarize a source in other words;
  // the code and web rules above already keep those on topic.
  if (kind !== "speech" && !code && !web) {
    const qTerms = chatLessonTokens(text);
    if (qTerms.length) {
      const aTerms = new Set(chatLessonTokens(a));
      if (!qTerms.some((term) => aTerms.has(term))) return "the answer is not about the question";
    }
  }
  return "";
}
