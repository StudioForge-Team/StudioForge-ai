const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const { clockAnswer, formatWebAnswer, searchWeb, wantsAutoWebSearch, wantsDirectWebSearch, wantsWebSearch, webSearchQuery } = require("../dist-electron/webSearch.js");
const { SearchIndex } = require("../dist-electron/searchIndex.js");
const { classifyIntent, hasTerm, searchTerms } = require("../dist-electron/searchCore.js");
const { forgeChatWantsCode, reviewForgeChatReply } = require("../dist-electron/forgeChatReply.js");

const publicLookup = async () => [{ address: "93.184.216.34", family: 4 }];

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

test("Forge V1.0 sends only live or explicit lookups straight to web search", () => {
  for (const direct of [
    "search the web for the capital of France",
    "look up the capital of France",
    "google the tallest mountain",
    "what is the weather in Paris?",
    "latest Minecraft update news",
    "tell me the latest Roblox news",
    "who won the 1998 world cup?",
    "what is the stock price of Apple?",
    "who is the president of the United States?",
    "what's new with Python 3.14?",
    "show me the Roblox documentation for DataStoreService",
    "search Roblox docs for RemoteEvent",
  ]) {
    assert.equal(wantsDirectWebSearch(direct), true, `${direct} should use the direct StudioForge Search branch`);
  }
  for (const local of [
    "what is the capital of France?",
    "who was Albert Einstein?",
    "tell me about the ocean",
    "why is the sky blue?",
    "what is the population of France?",
    "what is the temperature of the Sun?",
    "what is the Eiffel Tower?",
    "what is a black hole?",
    "what is the tallest mountain?",
    "how does photosynthesis work?",
    "what is 15% of 80?",
    "what is a RemoteEvent in Roblox?",
    "how do I make a kill brick",
    "who are you?",
  ]) {
    assert.equal(wantsDirectWebSearch(local), false, `${local} should reach Forge V1.0 local knowledge first`);
  }
  for (const casual of ["how are you?", "what's new?", "tell me a joke", "how smart are you?"]) {
    assert.equal(wantsDirectWebSearch(casual), false, `${casual} is not a web lookup`);
  }
});

test("Forge V1.0 routes real web lookups and keeps code and logic questions local", () => {
  assert.equal(wantsWebSearch("search the web for latest Roblox news"), true);
  assert.equal(wantsWebSearch("search Roblox docs for RemoteEvent"), true, "explicit docs lookups reach the bundled index");
  assert.equal(wantsWebSearch("show me the Roblox documentation for DataStoreService"), true);
  assert.equal(wantsWebSearch("look up the capital of France"), true);
  assert.equal(wantsWebSearch("What is the capital of France?"), true);
  assert.equal(wantsWebSearch("latest Minecraft update news"), true);
  assert.equal(wantsWebSearch("tell me the latest Roblox news"), true);
  assert.equal(wantsWebSearch("check the latest Roblox news"), true);
  assert.equal(wantsWebSearch("how do I make a kill brick"), false);
  assert.equal(wantsWebSearch("write a Lua function that adds two numbers"), false);
  assert.equal(wantsWebSearch("how do I use HttpService to search the web in Roblox?"), false);
  assert.equal(wantsWebSearch("what is a RemoteEvent in Roblox?"), false);
  assert.equal(wantsWebSearch("how many coins does a player need if they have 2 and need 5?"), false);
  assert.equal(wantsWebSearch("What is 5 + 5?"), false);
  assert.equal(wantsWebSearch("who are you?"), false);
  assert.equal(wantsWebSearch("Can you search the web?"), false, "a capability question is not a lookup");
  assert.equal(wantsWebSearch("search the web"), false, "a search with no query is not sent out");
  assert.equal(wantsWebSearch("what is StudioForge?"), false);
  for (const casual of [
    "how you doin", "how you doin?", "how's it going?", "hey how you doin?", "you good?", "what's up?",
    "what's new?", "whats good", "u good?", "morning", "how is your day going?",
    "how are you doing buddy?", "hey how you doin buddy?", "how do you feel?", "how was your day?",
    "morning! how are you?", "how's tricks?", "what's happening?",
    "how's your day been going?", "how's it been going?", "how has it been going?",
    "how you been doing?", "how have you been doing?", "how're you?", "how're you doing?",
    "howya doin", "hru", "how is your day going so far?", "how have things been?",
    "how goes your day?", "how's everything with you?", "what are you up to?",
    "what's up with you?", "what's new with you?", "what's going on with you?",
    "hello how you doin? what can you do?",
  ]) {
    assert.equal(wantsWebSearch(casual), false, `${casual} is small talk, not a web lookup`);
  }
  assert.equal(wantsWebSearch("what's new with Python 3.14?"), true, "a real lookup question still searches");
  assert.equal(webSearchQuery("search the web for the capital of France"), "capital of France");
  assert.equal(webSearchQuery("look up the latest Roblox news"), "latest Roblox news");
  assert.equal(webSearchQuery("What is the capital of France?"), "capital of France");
  assert.equal(webSearchQuery("What is a RemoteEvent in Roblox?"), "RemoteEvent in Roblox");
  assert.equal(webSearchQuery("check the latest Roblox news"), "Roblox news");
  assert.equal(webSearchQuery("tell me the latest news"), "latest news");
  assert.equal(webSearchQuery("search Roblox docs for RemoteEvent"), "RemoteEvent");
  assert.equal(webSearchQuery("show me the Roblox documentation for DataStoreService"), "DataStoreService");
});

test("StudioForge Search combines live sources, cites them and formats the answer", async () => {
  const requested = [];
  const fakeFetch = async (url) => {
    const text = String(url);
    requested.push(text);
    if (text.includes("en.wikipedia.org/w/api.php")) {
      return jsonResponse({
        query: {
          pages: {
            "1": {
              index: 1,
              title: "Paris",
              extract: "Paris is the capital and largest city of France. It sits on the river Seine.",
              fullurl: "https://en.wikipedia.org/wiki/Paris",
            },
          },
        },
      });
    }
    if (text.includes("api.duckduckgo.com")) {
      return jsonResponse({ Heading: "Paris", AbstractText: "", AbstractURL: "" });
    }
    if (text.includes("html.duckduckgo.com")) {
      return new Response(
        '<a class="result__a" href="https://example.com/paris">Paris guide</a><a class="result__snippet">Paris is the capital of France and a travel centre.</a>',
        { status: 200, headers: { "Content-Type": "text/html" } },
      );
    }
    return new Response("not found", { status: 404 });
  };
  const stages = [];
  const found = await searchWeb("What is the capital of France?", {
    fetchImpl: fakeFetch,
    timeoutMs: 1_000,
    index: new SearchIndex([]),
    lookupHost: publicLookup,
    onProgress: ({ stage }) => stages.push(stage),
  });
  assert.equal(found.query, "capital of France");
  assert.equal(found.intent, "definition");
  assert.equal(found.source, "Mixed");
  assert.ok(found.used.includes("Wikipedia"));
  assert.ok(found.used.includes("DuckDuckGo"));
  assert.match(found.summary, /capital and largest city of France/);
  assert.match(found.summary, /\[1\]/);
  assert.equal(found.citations[0].url, "https://en.wikipedia.org/wiki/Paris");
  assert.ok(found.results.some((item) => item.url === "https://en.wikipedia.org/wiki/Paris"));
  assert.ok(found.results.some((item) => /Paris guide/.test(item.title)));
  const answer = formatWebAnswer(found);
  assert.match(answer, /StudioForge Search results for "capital of France"/);
  assert.match(answer, /Sources:/);
  assert.match(answer, /https:\/\/en\.wikipedia\.org\/wiki\/Paris/);
  assert.match(answer, /StudioForge Search used .*Wikipedia/);
  assert.ok(requested.some((url) => url.includes("bing.com/search?format=rss")));
  assert.ok(requested.some((url) => url.includes("html.duckduckgo.com")));
  assert.ok(requested.some((url) => url.includes("api.duckduckgo.com")));
  assert.deepEqual(stages, ["index", "web", "reading", "done"]);
  assert.equal(found.pagesRead, 1, "the Wikipedia extract counts as one read source");
});

test("live-shaped Bing News RSS answers a news query with fresh stories and source names", async () => {
  const newsXml = `<rss><channel>
    <item><title><![CDATA[Roblox Giftsplosion Returns With Free Avatar Items]]></title><link>http://www.bing.com/news/apiclick.aspx?ref=FexRss&amp;url=https%3a%2f%2fexample.com%2froblox-gifts&amp;c=1</link><description><![CDATA[Roblox players can claim free avatar items until the end of December.]]></description><News:Source>Example News</News:Source><pubDate>Sat, 19 Dec 2026 12:00:00 GMT</pubDate></item>
    <item><title>Roblox Joins Esports Nations Cup</title><link>https://example.com/roblox-esports</link><description>Roblox joins the inaugural Esports Nations Cup with a 1v1 FPS game.</description><News:Source>Game Wire</News:Source></item>
  </channel></rss>`;
  const genericXml = `<rss><channel>
    <item><title>Fox News - Breaking News Updates</title><link>https://example.com/fox</link><description>Latest news headlines from the US and the world.</description></item>
  </channel></rss>`;
  const fakeFetch = async (url) => {
    const text = String(url);
    if (text.includes("bing.com/news/search?format=RSS")) {
      return new Response(newsXml, { status: 200, headers: { "Content-Type": "application/rss+xml" } });
    }
    if (text.includes("bing.com/search?format=rss")) {
      return new Response(genericXml, { status: 200, headers: { "Content-Type": "application/rss+xml" } });
    }
    if (text.includes("en.wikipedia.org")) {
      return jsonResponse({
        query: {
          pages: {
            "1": { index: 1, title: "Child safety on Roblox", extract: "The safety of children on Roblox is a topic of public debate.", fullurl: "https://en.wikipedia.org/wiki/Child_safety_on_Roblox" },
          },
        },
      });
    }
    if (text.includes("html.duckduckgo.com")) return new Response("challenge", { status: 202 });
    if (text.includes("api.duckduckgo.com")) return jsonResponse({});
    return new Response("", { status: 404 });
  };
  const found = await searchWeb("latest Roblox news", { fetchImpl: fakeFetch, timeoutMs: 1_000, index: new SearchIndex([]) });
  assert.equal(found.query, "latest Roblox news");
  assert.equal(found.intent, "news");
  assert.equal(found.source, "Bing");
  assert.equal(found.pagesRead, 0);
  assert.ok(found.results.some((item) => /Giftsplosion/.test(item.title)));
  assert.ok(found.results.some((item) => item.url === "https://example.com/roblox-gifts"), "Bing click redirects are unwrapped");
  assert.ok(!found.results.some((item) => /Fox News/.test(item.title)), "irrelevant web RSS rows are filtered out");
  assert.ok(!found.results.some((item) => /Wikipedia/.test(item.title)), "fresh news does not mix in an encyclopedia page");
  assert.match(found.summary, /Roblox players/);
  assert.equal(found.results[0].siteName, "Example News");
  assert.match(found.results[0].publishedAt, /19 Dec 2026/);
  assert.match(found.bullets.join("\n"), /Game Wire/);
  const answer = formatWebAnswer(found);
  assert.match(answer, /Top stories:/);
  assert.match(answer, /Example News/);
  assert.match(answer, /StudioForge Search used Bing\./);
  assert.doesNotMatch(answer, /Wikipedia|DuckDuckGo/);
});

test("Irrelevant search rows are dropped instead of being shown as an answer", async () => {
  const spamXml = `<rss><channel>
    <item><title>Adatum | Ciberseguridad e IA</title><link>http://example.com/adatum</link><description>Adatum helps companies design a modern security posture.</description></item>
  </channel></rss>`;
  const fakeFetch = async (url) => {
    const text = String(url);
    if (text.includes("bing.com/search?format=rss")) {
      return new Response(spamXml, { status: 200, headers: { "Content-Type": "application/rss+xml" } });
    }
    if (text.includes("en.wikipedia.org")) {
      return jsonResponse({
        query: {
          pages: {
            "1": { index: 1, title: "Roblox", extract: "Roblox is an online game platform and game creation system developed by Roblox Corporation.", fullurl: "https://en.wikipedia.org/wiki/Roblox" },
          },
        },
      });
    }
    if (text.includes("html.duckduckgo.com")) return new Response("challenge", { status: 202 });
    if (text.includes("api.duckduckgo.com")) return jsonResponse({});
    return new Response("", { status: 404 });
  };
  const found = await searchWeb("Who is the CEO of Roblox?", { fetchImpl: fakeFetch, timeoutMs: 1_000, index: new SearchIndex([]) });
  assert.equal(found.query, "CEO of Roblox");
  assert.equal(found.summary, "");
  assert.deepEqual(found.results, []);
  assert.equal(found.source, "None");
  const answer = formatWebAnswer(found);
  assert.doesNotMatch(answer, /Adatum/);
  assert.match(answer, /could not find a clear web result/i);
});

test("weather questions use a real Open-Meteo forecast with today's high, low and rain chance", async () => {
  const fakeFetch = async (url) => {
    const text = String(url);
    if (text.includes("geocoding-api.open-meteo.com")) {
      return jsonResponse({ results: [{ name: "New York", admin1: "New York", country: "United States", latitude: 40.71, longitude: -74.01 }] });
    }
    if (text.includes("api.open-meteo.com/v1/forecast")) {
      return jsonResponse({
        current: { temperature_2m: 12.5, apparent_temperature: 10.1, weather_code: 0, wind_speed_10m: 8.2 },
        current_units: { temperature_2m: "°C", wind_speed_10m: "km/h" },
        daily: { temperature_2m_max: [15.4], temperature_2m_min: [6.8], precipitation_probability_max: [30] },
        daily_units: { temperature_2m_max: "°C" },
      });
    }
    if (text.includes("bing.com")) return new Response("", { status: 404 });
    if (text.includes("duckduckgo")) return new Response("", { status: 202 });
    return new Response("", { status: 404 });
  };
  const found = await searchWeb("What is the weather in New York?", { fetchImpl: fakeFetch, timeoutMs: 1_000, index: new SearchIndex([]) });
  assert.equal(found.query, "weather in New York");
  assert.equal(found.intent, "weather");
  assert.equal(found.source, "Open-Meteo");
  assert.match(found.summary, /12\.5°C/);
  assert.match(found.summary, /clear sky/);
  assert.match(found.summary, /high 15\.4°C/);
  assert.match(found.summary, /30% chance of rain/);
  assert.match(found.summary, /\[1\]/);
  const answer = formatWebAnswer(found);
  assert.match(answer, /StudioForge Search used Open-Meteo\./);
});

test("searchWeb keeps one bounded deadline when weather sources are slow", async () => {
  const slowFetch = async (url) => {
    const text = String(url);
    if (text.includes("geocoding-api.open-meteo.com")) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      return jsonResponse({ results: [{ name: "Paris", latitude: 48.85, longitude: 2.35 }] });
    }
    if (text.includes("api.open-meteo.com/v1/forecast")) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      return jsonResponse({ current: { temperature_2m: 10, weather_code: 0 } });
    }
    throw new Error("offline");
  };
  const started = Date.now();
  const found = await searchWeb("What is the weather in Paris?", { fetchImpl: slowFetch, timeoutMs: 400, index: new SearchIndex([]) });
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 700, `weather lookups must share one deadline (took ${elapsed}ms)`);
  assert.equal(found.source, "None");
});

test("weather without a place asks which place to check instead of guessing", async () => {
  const offline = async () => { throw new Error("offline"); };
  const found = await searchWeb("What is the weather?", { fetchImpl: offline, timeoutMs: 300, index: new SearchIndex([]) });
  assert.match(found.summary, /which city or place/i);
  assert.deepEqual(found.results, []);
  assert.match(formatWebAnswer(found), /which city or place/i);
});

test("StudioForge Search answers Roblox questions from its bundled index without a network", async () => {
  const offline = async () => { throw new Error("offline"); };
  const found = await searchWeb("What is a RemoteEvent in Roblox?", { fetchImpl: offline, timeoutMs: 400 });
  assert.equal(found.source, "StudioForge Index");
  assert.deepEqual(found.used, ["StudioForge Index"]);
  assert.equal(found.pagesRead, 0);
  assert.match(found.summary, /one-way communication across the client-server boundary/);
  assert.match(found.summary, /\[1\]/);
  assert.ok(found.results.length >= 1);
  assert.equal(found.results[0].fromIndex, true);
  assert.equal(found.results[0].url, "https://create.roblox.com/docs/reference/engine/classes/RemoteEvent");
  const answer = formatWebAnswer(found);
  assert.match(answer, /StudioForge Search results for "RemoteEvent in Roblox"/);
  assert.match(answer, /RemoteEvent — Roblox Creator Docs: https:\/\/create\.roblox\.com\/docs\/reference\/engine\/classes\/RemoteEvent/);
  assert.match(answer, /StudioForge Search used StudioForge Index\./);
});

test("an explicit docs lookup uses the bundled index without a network", async () => {
  const offline = async () => { throw new Error("offline"); };
  const found = await searchWeb("search Roblox docs for RemoteEvent", { fetchImpl: offline, timeoutMs: 300 });
  assert.equal(found.query, "RemoteEvent");
  assert.equal(found.source, "StudioForge Index");
  assert.match(found.summary, /client-server boundary/);
});

test("own index cleans Roblox API signature prose before answering", async () => {
  const offline = async () => { throw new Error("offline"); };
  const docs = [{
    title: "RemoteEvent",
    url: "https://create.roblox.com/docs/reference/engine/classes/RemoteEvent",
    source: "Roblox Creator Docs",
    summary: "An object which facilitates asynchronous, one-way communication across the client-server boundary.",
    text: "Returns: () Method: RemoteEvent:FireServer Signature: RemoteEvent:FireServer(arguments: Tuple): () Fires the OnServerEvent event on the server from one client. RemoteEvent connects scripts on the client and server.",
  }];
  const index = new SearchIndex(docs);
  const found = await searchWeb("How does RemoteEvent FireServer work in Roblox?", { fetchImpl: offline, timeoutMs: 300, index });
  assert.match(found.summary, /RemoteEvent:FireServer fires the OnServerEvent event/);
  assert.doesNotMatch(found.summary, /Returns:|Signature:|Method:/);
});

test("StudioForge Search reads a result page, cites it and keeps it in a private cache", async (t) => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "sf-search-cache-"));
  t.after(() => fs.rmSync(cacheDir, { recursive: true, force: true }));
  const blogXml = `<rss><channel>
    <item><title>Paris guide</title><link>https://example.org/paris-guide</link><description>Paris is the capital of France.</description></item>
  </channel></rss>`;
  const fakeFetch = async (url) => {
    const text = String(url);
    if (text.includes("bing.com/search?format=rss")) {
      return new Response(blogXml, { status: 200, headers: { "Content-Type": "application/rss+xml" } });
    }
    if (text === "https://example.org/paris-guide") {
      return new Response(
        "<html><head><title>Paris Guide</title><meta name=\"description\" content=\"A guide to Paris\"></head><body><nav>Home About</nav><article><h1>Paris Guide</h1><p>Paris is the capital of France and its largest city, home to world-famous museums and historic streets.</p><p>The capital of France has many museums along the River Seine, and visitors often walk beside the river at sunset.</p><script>alert('bad')</script></article></body></html>",
        { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } },
      );
    }
    if (text.includes("en.wikipedia.org")) return jsonResponse({ query: { pages: {} } });
    if (text.includes("html.duckduckgo.com")) return new Response("challenge", { status: 202 });
    if (text.includes("api.duckduckgo.com")) return jsonResponse({});
    return new Response("", { status: 404 });
  };
  const stages = [];
  const index = new SearchIndex([], { cacheDir });
  const found = await searchWeb("What is the capital of France?", {
    fetchImpl: fakeFetch,
    timeoutMs: 1_000,
    index,
    lookupHost: publicLookup,
    onProgress: ({ stage }) => stages.push(stage),
  });
  assert.ok(stages.includes("reading"));
  assert.ok(found.pagesRead >= 1);
  assert.match(found.summary, /largest city/);
  assert.match(found.summary, /\[1\]/);
  assert.equal(found.citations[0].url, "https://example.org/paris-guide");
  assert.equal(found.results[0].url, "https://example.org/paris-guide");
  assert.equal(found.source, "Bing");
  assert.doesNotMatch(found.summary, /alert\(/);
  const answer = formatWebAnswer(found);
  assert.match(answer, /Sources:/);
  assert.match(answer, /https:\/\/example\.org\/paris-guide/);
  const cacheFile = path.join(cacheDir, "forge-search-cache.json");
  assert.ok(fs.existsSync(cacheFile), "the read page is saved in the local cache");
  const saved = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
  assert.ok(saved.docs.some((doc) => doc.url === "https://example.org/paris-guide"));
  const cachedIndex = new SearchIndex([], { cacheDir });
  assert.equal(cachedIndex.size(), 1);
  const cached = cachedIndex.search("Paris museums");
  assert.equal(cached[0].url, "https://example.org/paris-guide");
});

test("Roblox DevForum search uses title search, reads the topic JSON and strips code blocks", async () => {
  let devSearchUrl = "";
  const fakeFetch = async (url) => {
    const text = String(url);
    if (text.includes("devforum.roblox.com/search.json")) {
      devSearchUrl = text;
      return jsonResponse({
        topics: [{ id: 777, title: "Kill brick help", created_at: "2026-12-01T00:00:00.000Z" }],
        posts: [{ topic_id: 777, blurb: "How do I make a kill brick that kills players?" }],
      });
    }
    if (text === "https://devforum.roblox.com/t/777.json") {
      return jsonResponse({
        title: "Kill brick help",
        created_at: "2026-12-01T00:00:00.000Z",
        post_stream: {
          posts: [{
            cooked: "<p>A kill brick is a part that kills players when they touch it.</p><pre><code>local part = script.Parent</code></pre><p>Use the Touched event to detect players.</p>",
          }],
        },
      });
    }
    if (text.includes("bing.com")) return new Response("", { status: 404 });
    if (text.includes("en.wikipedia.org")) return jsonResponse({ query: { pages: {} } });
    if (text.includes("html.duckduckgo.com")) return new Response("", { status: 202 });
    if (text.includes("api.duckduckgo.com")) return jsonResponse({});
    return new Response("", { status: 404 });
  };
  const found = await searchWeb("kill brick Roblox", { fetchImpl: fakeFetch, timeoutMs: 1_000, index: new SearchIndex([]), lookupHost: publicLookup });
  assert.match(decodeURIComponent(devSearchUrl), /kill brick in:title/);
  assert.equal(found.source, "Roblox DevForum");
  assert.ok(found.pagesRead >= 1);
  assert.match(found.summary, /A kill brick is a part that kills players when they touch it\./);
  assert.doesNotMatch(found.summary + found.bullets.join(" "), /script\.Parent/);
  assert.equal(found.results[0].url, "https://devforum.roblox.com/t/777");
  assert.match(formatWebAnswer(found), /StudioForge Search used Roblox DevForum\./);
});

test("MDN connector keeps official Fetch API docs and drops unrelated WebAssembly results", async () => {
  let mdnUrl = "";
  const fakeFetch = async (url) => {
    const text = String(url);
    if (text.includes("developer.mozilla.org/api/v1/search")) {
      mdnUrl = text;
      return jsonResponse({
        documents: [
          { title: "Fetch API - Web APIs | MDN", mdn_url: "/en-US/docs/Web/API/Fetch_API", summary: "The Fetch API provides an interface for fetching resources across the network." },
          { title: "Using the Fetch API - Web APIs | MDN", mdn_url: "/en-US/docs/Web/API/Fetch_API/Using_Fetch", summary: "The Fetch API provides a JavaScript interface for making HTTP requests and processing responses." },
          { title: "Using the WebAssembly JavaScript API", mdn_url: "/en-US/docs/WebAssembly/Guides/Using_the_JavaScript_API", summary: "This article teaches JavaScript API features for WebAssembly modules." },
        ],
      });
    }
    if (text.includes("bing.com")) return new Response("", { status: 404 });
    if (text.includes("en.wikipedia.org")) return jsonResponse({ query: { pages: {} } });
    if (text.includes("html.duckduckgo.com")) return new Response("", { status: 202 });
    if (text.includes("api.duckduckgo.com")) return jsonResponse({});
    return new Response("", { status: 404 });
  };
  const found = await searchWeb("JavaScript fetch API", { fetchImpl: fakeFetch, timeoutMs: 1_000, index: new SearchIndex([]), lookupHost: publicLookup });
  assert.ok(mdnUrl.includes("locale=en-US"));
  assert.equal(found.source, "MDN");
  assert.ok(found.results.every((item) => !/WebAssembly/.test(item.title)));
  assert.match(found.summary, /Fetch API/);
  assert.match(formatWebAnswer(found), /StudioForge Search used MDN\./);
});

test("web search failure is reported honestly, without made-up facts", async () => {
  const offline = async () => { throw new Error("offline"); };
  const found = await searchWeb("latest news", { fetchImpl: offline, timeoutMs: 200, index: new SearchIndex([]) });
  assert.deepEqual(found.results, []);
  assert.equal(found.summary, "");
  const answer = formatWebAnswer(found);
  assert.match(answer, /could not find a clear web result/i);
  assert.match(answer, /internet connection/i);
});

test("a plain logic question is not forced to include a script", () => {
  assert.equal(forgeChatWantsCode("A player has 2 coins and needs 5 coins. How many more do they need?"), false);
  assert.equal(forgeChatWantsCode("If Sam has 4 apples and gives 1 away, how many are left?"), false);
  assert.equal(forgeChatWantsCode("What is the difference between a Script and a LocalScript?"), false);
  assert.equal(forgeChatWantsCode("how do I make a kill brick"), true, "coding requests still need a script");
  const plain = "First, subtract 2 from 5. That leaves 3 coins. Answer: 3 coins.";
  assert.deepEqual(
    reviewForgeChatReply(plain, {
      request: "A player has 2 coins and needs 5 coins. How many more do they need?",
      codeExpected: true,
    }).errors,
    [],
    "a logic answer without code passes the reply check",
  );
});

