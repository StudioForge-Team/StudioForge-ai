const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const {
  canonicalKey,
  classifyIntent,
  cleanText,
  countMatches,
  extractHtmlPage,
  fetchPage,
  hasTerm,
  isPrivateAddress,
  isSafeHttpUrl,
  markdownToPage,
  searchTerms,
  splitSentences,
} = require("../dist-electron/searchCore.js");
const { SearchIndex } = require("../dist-electron/searchIndex.js");

const HTML = (value, status = 200, headers = {}) => new Response(value, { status, headers });
const publicLookup = async () => [{ address: "93.184.216.34", family: 4 }];

test("URL safety blocks local, private, odd-port and non-HTTP targets", () => {
  for (const unsafe of [
    "http://localhost/",
    "http://127.0.0.1/secret",
    "http://10.0.0.5/",
    "http://172.16.0.1/",
    "http://192.168.1.2/",
    "http://169.254.169.254/latest/meta-data/",
    "http://[::1]/",
    "http://0.0.0.0/",
    "http://100.64.0.1/",
    "file:///C:/Windows/win.ini",
    "ftp://example.com/file",
    "javascript:alert(1)",
    "http://user:pass@example.com/",
    "http://example.com:8080/",
    "http://intranet/",
    "http://printer.local/",
  ]) {
    assert.equal(isSafeHttpUrl(unsafe), false, unsafe);
  }
  for (const safe of [
    "https://create.roblox.com/docs/reference/engine/classes/Part",
    "https://en.wikipedia.org/wiki/Paris",
    "http://example.org/page",
  ]) {
    assert.equal(isSafeHttpUrl(safe), true, safe);
  }
  for (const privateAddress of ["127.0.0.1", "10.1.2.3", "172.20.0.1", "192.168.0.5", "169.254.169.254", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "::ffff:192.168.1.9"]) {
    assert.equal(isPrivateAddress(privateAddress), true, privateAddress);
  }
  assert.equal(isPrivateAddress("93.184.216.34"), false);
  assert.equal(isPrivateAddress("2606:2800:220:1:248:1893:25c8:1946"), false);
});

test("fetchPage checks every redirect and caps body size", async () => {
  const calls = [];
  const blocked = async (url) => {
    calls.push(String(url));
    return HTML("", 302, { Location: "http://127.0.0.1/admin" });
  };
  const blockedResult = await fetchPage("https://example.org/start", { fetchImpl: blocked, timeoutMs: 300, lookup: publicLookup });
  assert.equal(blockedResult, null);
  assert.deepEqual(calls, ["https://example.org/start"], "the private redirect target is never fetched");

  const hopCalls = [];
  const safeRedirect = async (url) => {
    hopCalls.push(String(url));
    if (String(url) === "https://example.org/start") return HTML("", 302, { Location: "https://example.org/final" });
    return HTML("final page text", 200, { "Content-Type": "text/html" });
  };
  const redirected = await fetchPage("https://example.org/start", { fetchImpl: safeRedirect, timeoutMs: 300, lookup: publicLookup });
  assert.equal(redirected.status, 200);
  assert.equal(redirected.url, "https://example.org/final");
  assert.equal(redirected.text, "final page text");
  assert.equal(hopCalls.length, 2);

  const tooBig = await fetchPage("https://example.org/big", {
    fetchImpl: async () => HTML("x".repeat(50), 200, { "Content-Length": "999999" }),
    timeoutMs: 300,
    maxBytes: 100,
    lookup: publicLookup,
  });
  assert.equal(tooBig.text, "");

  const stream = new ReadableStream({
    start(controller) {
      const chunk = new TextEncoder().encode("abcdefghij");
      for (let index = 0; index < 20; index += 1) controller.enqueue(chunk);
      controller.close();
    },
  });
  const capped = await fetchPage("https://example.org/stream", {
    fetchImpl: async () => new Response(stream, { status: 200, headers: { "Content-Type": "text/html" } }),
    timeoutMs: 300,
    maxBytes: 25,
    lookup: publicLookup,
  });
  assert.equal(capped.text.length, 25, "a body without Content-Length is streamed and capped");
});

test("fetchPage rejects hostnames that resolve to private addresses", async () => {
  let fetched = false;
  const neverFetch = async () => {
    fetched = true;
    return HTML("secret");
  };
  const loopback = await fetchPage("https://rebind.example/page", {
    fetchImpl: neverFetch,
    timeoutMs: 300,
    lookup: async () => [{ address: "127.0.0.1", family: 4 }],
  });
  assert.equal(loopback, null);
  assert.equal(fetched, false, "a DNS result on loopback is blocked before the request");
  const mapped = await fetchPage("https://rebind.example/page", {
    fetchImpl: neverFetch,
    timeoutMs: 300,
    lookup: async () => [{ address: "::ffff:192.168.1.9", family: 6 }],
  });
  assert.equal(mapped, null);
  const noDns = await fetchPage("https://rebind.example/page", {
    fetchImpl: neverFetch,
    timeoutMs: 300,
    lookup: async () => { throw new Error("dns failed"); },
  });
  assert.equal(noDns, null);
  assert.equal(fetched, false);
});

test("fetchPage shares one timeout budget across redirect hops", async () => {
  let hops = 0;
  const slowRedirect = async (_url, init) => {
    hops += 1;
    if (hops === 1) {
      await new Promise((resolve) => setTimeout(resolve, 90));
      return HTML("", 302, { Location: "https://example.org/next" });
    }
    await new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, 600);
      init.signal?.addEventListener("abort", () => {
        clearTimeout(timer);
        reject(new Error("aborted"));
      }, { once: true });
      if (init.signal?.aborted) {
        clearTimeout(timer);
        reject(new Error("aborted"));
      }
    });
    return HTML("too late");
  };
  const started = Date.now();
  const result = await fetchPage("https://example.org/start", { fetchImpl: slowRedirect, timeoutMs: 150, lookup: publicLookup });
  const elapsed = Date.now() - started;
  assert.equal(result, null);
  assert.ok(elapsed < 340, `redirect hops must share one budget (took ${elapsed}ms)`);
  assert.ok(hops <= 2, `no extra hops after the deadline (hops: ${hops})`);
});

test("HTML and Markdown extraction keeps clean prose and drops boilerplate", () => {
  const page = extractHtmlPage(
    `<html><head><title>Paris Guide</title><meta property="og:site_name" content="Travel Notes"><meta name="description" content="A guide"><meta property="article:published_time" content="2026-12-01"><script>evil()</script></head><body><nav>Menu Home Contact</nav><article><h2>Paris</h2><p>Paris is the capital of France.</p><p>It sits on the River Seine and has many museums.</p><pre>local code = true</pre><p>We use cookies. Accept all cookies to continue.</p></article></body></html>`,
    "https://example.org/paris-guide",
  );
  assert.equal(page.title, "Paris Guide");
  assert.equal(page.siteName, "Travel Notes");
  assert.equal(page.publishedAt, "2026-12-01");
  assert.match(page.text, /Paris is the capital of France/);
  assert.match(page.text, /many museums/);
  assert.doesNotMatch(page.text, /evil|local code|Menu Home|cookie/);

  const md = markdownToPage(
    `---\nname: RemoteEvent\nsummary: An object that communicates across the client-server boundary.\nlast_updated: 2026-11-20\n---\n# RemoteEvent\n\nUse [RemoteEvent](https://create.roblox.com/docs) to send messages.\n\`\`\`lua\nlocal x = 1\n\`\`\`\n- It does not yield the script.\n`,
    "https://create.roblox.com/docs/reference/engine/classes/RemoteEvent",
  );
  assert.equal(md.title, "RemoteEvent");
  assert.equal(md.siteName, "Roblox Creator Docs");
  assert.match(md.text, /Use RemoteEvent to send messages\./);
  assert.match(md.text, /It does not yield the script\./);
  assert.doesNotMatch(md.text, /local x|https:\/\/create/);
});

test("query terms, stem matching and intent rules handle common wording", () => {
  assert.deepEqual(searchTerms("What is the latest Roblox news?"), ["roblox"]);
  assert.deepEqual(searchTerms("How does RemoteEvent FireServer work in Roblox?"), ["remoteevent", "fireserver", "roblox"]);
  assert.equal(hasTerm("A brick that kills players", "kill"), true);
  assert.equal(hasTerm("DataStoreService saves data", "datastore"), true);
  assert.equal(hasTerm("President François Mitterrand", "france"), false, "stems must start at a word boundary");
  assert.equal(hasTerm("Argentina won the cup", "won"), true);
  assert.equal(hasTerm("world championship", "won"), false);
  assert.equal(classifyIntent("What is a RemoteEvent in Roblox?"), "definition");
  assert.equal(classifyIntent("Who won the 2022 World Cup?"), "person");
  assert.equal(classifyIntent("latest Roblox news"), "news");
  assert.equal(classifyIntent("What is the weather in New York?"), "weather");
  assert.equal(classifyIntent("How does FireServer work?"), "howto");
  assert.equal(cleanText("The capital of France is <b>Paris</b> . [ 1 ]"), "The capital of France is Paris.");
  assert.equal(cleanText("<script>x</script>Hello &amp; welcome"), "x Hello & welcome");
  assert.equal(canonicalKey("https://www.example.org/page/?utm_source=x&b=2&a=1"), canonicalKey("https://example.org/page?a=1&b=2"));
  assert.equal(canonicalKey("https://devforum.roblox.com/t/some-slug/777"), "devforum.roblox.com/t/777");
  assert.ok(countMatches("Paris is the capital of France", ["capital", "france"]) === 2);
  assert.ok(splitSentences("First sentence here is long enough. Second sentence here is also long enough!").length === 2);
});

test("SearchIndex ranks titles, summaries, body text and trusted sources", () => {
  const docs = [
    {
      title: "RemoteEvent",
      url: "https://create.roblox.com/docs/reference/engine/classes/RemoteEvent",
      source: "Roblox Creator Docs",
      summary: "An object which facilitates asynchronous, one-way communication across the client-server boundary.",
      text: "RemoteEvent sends messages between client and server. Scripts firing a RemoteEvent do not yield.",
    },
    {
      title: "DataStoreService",
      url: "https://create.roblox.com/docs/reference/engine/classes/DataStoreService",
      source: "Roblox Creator Docs",
      summary: "A service that stores persistent player data.",
      text: "Use DataStoreService to save player progress across sessions. Data stores have limits.",
    },
    {
      title: "Part",
      url: "https://create.roblox.com/docs/reference/engine/classes/Part",
      source: "Roblox Creator Docs",
      summary: "A physical brick you can place in the world.",
      text: "Part is a building block. Set Anchored to keep a Part still.",
    },
    {
      title: "Lua 5.4: String Manipulation",
      url: "https://www.lua.org/manual/5.4/manual.html#6.4",
      source: "Lua 5.4 Reference Manual",
      summary: "Functions for string operations.",
      text: "The string library provides generic functions for string manipulation such as find and format.",
    },
  ];
  const index = new SearchIndex(docs);
  const remote = index.search("What is a RemoteEvent in Roblox?");
  assert.equal(remote[0].url, docs[0].url);
  assert.equal(remote[0].fromIndex, true);
  assert.equal(remote[0].provider, "StudioForge Index");
  assert.equal(remote[0].siteName, "Roblox Creator Docs");
  assert.match(remote[0].snippet, /RemoteEvent|communication/);

  const datastore = index.search("DataStoreService save data");
  assert.equal(datastore[0].url, docs[1].url);
  assert.match(datastore[0].snippet, /DataStore|data/i);

  assert.deepEqual(index.search("the and of"), []);
  assert.deepEqual(index.search("CEO Roblox"), [], "two-term queries need both terms");
  assert.ok(index.search("Lua string format")[0].url.includes("lua.org"));
});

test("SearchIndex keeps a bounded, private page cache with a time limit", () => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "sf-index-cache-"));
  try {
    let clock = 1_000_000;
    const index = new SearchIndex([], { cacheDir, now: () => clock });
    index.addPage({
      title: "Paris Guide",
      url: "https://example.org/paris-guide",
      source: "Example",
      summary: "Paris is the capital of France.",
      text: "Paris is the capital of France and its largest city. The River Seine runs through Paris with many museums nearby.",
    });
    index.addPage({
      title: "Blocked",
      url: "http://127.0.0.1/private",
      source: "Local",
      summary: "Should not be cached.",
      text: "This local page must never enter the cache or index at all because it is private.",
    });
    assert.equal(index.size(), 1);
    const reloaded = new SearchIndex([], { cacheDir, now: () => clock });
    assert.equal(reloaded.size(), 1);
    assert.equal(reloaded.search("Paris museums")[0].url, "https://example.org/paris-guide");

    const expired = new SearchIndex([], { cacheDir, now: () => clock + 8 * 24 * 3_600_000 });
    assert.equal(expired.size(), 0, "entries older than the cache limit are dropped");
  } finally {
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});
