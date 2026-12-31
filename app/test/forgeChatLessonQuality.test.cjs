const assert = require("node:assert/strict");
const test = require("node:test");

const { chatLessonQualityIssue, isForgeChatSocialQuestion } = require("../dist-electron/forgeChatLessonQuality.js");
const { wantsAutoWebSearch } = require("../dist-electron/webSearch.js");

const CITED = "Paris is the capital of France and its largest city. [1]\n\nSources:\n- https://example.com/paris";
const SCRIPT =
  'Place this server Script in ServerScriptService.\n\n```lua\nlocal Players = game:GetService("Players")\nPlayers.PlayerAdded:Connect(function(player)\n    print(player.Name)\nend)\n```';
const ROUND_PHASES =
  "Waiting is when players join the lobby, Countdown resets and prepares them, Playing runs the match, and Results shows the winner.";

test("social matcher catches small talk but not real questions that contain you", () => {
  for (const line of [
    "hi",
    "thanks a lot",
    "dang",
    "dang it",
    "how smart are you",
    "how are you?",
    "how are you doing buddy?",
    "how's it going?",
    "what's up?",
    "who are you",
    "what are you?",
    "what do you do",
    "what can you do",
    "what game are you in",
    "tell me a joke",
  ]) {
    assert.equal(isForgeChatSocialQuestion(line), true, `small talk: ${line}`);
  }
  for (const line of [
    "how are you supposed to make a shop",
    "how are you meant to connect a RemoteEvent",
    "what are you supposed to put in ServerScriptService",
    "what are you looking for in the Output window",
    "how do you work with DataStore",
    "where do you run the script",
    "what are you doing when the player leaves",
    "who are you making the game for",
    "how do I make a shop",
  ]) {
    assert.equal(isForgeChatSocialQuestion(line), false, `real question: ${line}`);
  }
});

test("chat lesson gate keeps good turns and drops junk turns", () => {
  assert.equal(chatLessonQualityIssue("how are you supposed to make a shop", SCRIPT, "coding"), "");
  assert.equal(chatLessonQualityIssue("how do I make a coin", SCRIPT, "coding"), "");
  assert.equal(chatLessonQualityIssue("how do I make a long counter script", SCRIPT, "coding"), "");
  assert.equal(chatLessonQualityIssue("how smart are you", "I am Forge V1.0, a small local model that StudioForge trained on this PC.", "speech"), "");
  assert.equal(chatLessonQualityIssue("dang", "Alright. Tell me what to build, fix or explain next.", "speech"), "");
  assert.equal(chatLessonQualityIssue("hi", "Hi! How can I help you today?", "speech"), "");
  assert.equal(
    chatLessonQualityIssue("what can you do?", "I write Luau and Roblox code, explain ideas in plain language, and solve short logic and number questions. I can also search the web from chat.", "speech"),
    "",
    "the own model's capability reply is still a good speech lesson",
  );
  assert.notEqual(
    chatLessonQualityIssue("thanks", "A table is a named wait before a player can use the same action again. The server records a ready time or the last value.", "speech"),
    "",
    "a topic dump from the own model is not a speech lesson",
  );
  assert.notEqual(
    chatLessonQualityIssue("good morning", "A SpawnLocation is a Part where players appear when they join or respawn. Roblox picks an enabled SpawnLocation in the place.", "speech"),
    "",
    "a casual reply with study jargon is not a speech lesson",
  );
  assert.equal(chatLessonQualityIssue("what is a variable", "A variable is a named place that stores a value, such as a number or text. In Lua you create one with local.", "explain"), "");

  assert.notEqual(
    chatLessonQualityIssue("how smart are you", "SMART is a mnemonic acronym used to establish criteria for goals. [1]", "speech"),
    "",
    "a web dump for a self question is not a lesson",
  );
  assert.notEqual(chatLessonQualityIssue("dang", SCRIPT, "coding"), "", "code for a reaction is not a lesson");
  assert.notEqual(
    chatLessonQualityIssue("say exactly: hi", "```lua\nlocal part = Instance.new(\"Part\")\npart.Touched:Connect(function() end)\n```", "coding"),
    "",
    "unrelated code for a non-code ask is not a lesson",
  );
  assert.notEqual(chatLessonQualityIssue("what game are you in", ROUND_PHASES, "explain"), "", "the open place changes every session");
  assert.notEqual(chatLessonQualityIssue("what have you learned", "Here is what I remember from our chats: - Your name is Alex.", "speech"), "", "memory answers change every chat");
  assert.notEqual(
    chatLessonQualityIssue("how do I make a widget", "I do not have a local lesson that builds \"widget\" yet, so I will not invent code that may not work.", "coding"),
    "",
    "an honest gap reply is not a lesson",
  );
  assert.notEqual(chatLessonQualityIssue("how do I make a coin", CITED, "coding"), "", "a cited web answer is not a build lesson");
});

test("cited web answers stay saveable for general lookups", () => {
  for (const ask of ["capital of France", "tell me about the Eiffel Tower", "explain how volcanoes work", "facts about Jupiter", "search what man oh man means"]) {
    assert.equal(chatLessonQualityIssue(ask, CITED, "explain"), "", `cited answer for: ${ask}`);
  }
});

test("auto web search runs for unseen factual asks and never for small talk, self or build asks", () => {
  for (const ask of [
    "why is the sky blue",
    "why is the sky blue?",
    "capital of France",
    "what is the Eiffel Tower",
    "tell me about the Eiffel Tower",
    "explain how volcanoes work",
    "facts about Jupiter",
    "history of the Eiffel Tower",
    "where is Mount Everest",
    "when was Roblox founded",
    "what is the tallest mountain",
    "how big is Roblox",
    "how many people live in France",
    "who is the CEO of Roblox",
    "latest Roblox news",
    "ocean",
    "search the web for latest Roblox news",
    "who won the 1998 world cup",
    "how do you say thank you in French",
    "translate hello to Spanish",
  ]) {
    assert.equal(wantsAutoWebSearch(ask), true, `should search: ${ask}`);
  }
  for (const ask of [
    "how smart are you",
    "dang",
    "dang it",
    "tell me a joke",
    "what game are you in",
    "who are you",
    "hi",
    "thanks a lot",
    "how do I make a lobby?",
    "how do I make a widget",
    "make a simulator game pls",
    "make a coin model",
    "fix my script",
    "how do I make a shop",
    "why is my script not working?",
    "I want to make an obby",
    "my game is called Blox Hunt",
    "tell me a story",
    "write a haiku about rain",
    "write a poem about the ocean",
    "give me 10 game name ideas",
    "give me a cool username",
    "describe a boss enemy",
    "write a dialogue for a shopkeeper NPC",
    "how are you different from ChatGPT",
    "are you as smart as ChatGPT",
    "how many parameters do you have",
    "you suck",
    "i love you",
    "do you like pizza",
    "what's your favorite color",
    "tell me something interesting",
    "study tips",
    "how do I learn to code",
    "how many minutes in 3 hours",
    "what is the square root of 144",
    "reverse the word hello",
    "make this uppercase: hello world",
    "write hello world in Python",
    "why is my game slow",
    "youre dumb",
    "that answer is wrong",
    "thanks, you're the best",
    "i love you too",
    "do you have a favorite game",
    "are you smarter than me",
    "can you make this uppercase: abc",
    "what is sqrt(16)",
    "how many cm in 1 m",
    "100 f to c",
  ]) {
    assert.equal(wantsAutoWebSearch(ask), false, `should stay in chat: ${ask}`);
  }
});
