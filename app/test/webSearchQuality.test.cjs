const assert = require("node:assert/strict");
const test = require("node:test");

const { clockAnswer, formatWebAnswer, searchWeb, wantsAutoWebSearch, wantsDirectWebSearch, wantsWebSearch, webSearchQuery } = require("../dist-electron/webSearch.js");
const { SearchIndex } = require("../dist-electron/searchIndex.js");
const { classifyIntent, hasTerm, searchTerms } = require("../dist-electron/searchCore.js");

const publicLookup = async () => [{ address: "93.184.216.34", family: 4 }];
const offline = async () => { throw new Error("offline"); };

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

test("StudioForge Search answers time and date questions from the PC clock", async () => {
  const noon = Date.UTC(2026, 11, 28, 12, 0);
  assert.match(clockAnswer("what time is it in Tokyo", noon).summary, /9:00 PM \(Japan Standard Time\) on Monday, December 28, 2026/);
  const found = await searchWeb("what time is it in Tokyo", { fetchImpl: offline, timeoutMs: 300, now: () => noon, index: new SearchIndex([]) });
  assert.equal(found.source, "Local clock");
  assert.equal(found.used[0], "Local clock");
  assert.equal(found.results[0].provider, "Local clock");
  assert.match(found.summary, /9:00 PM/);
  const clockText = formatWebAnswer(found);
  assert.match(clockText, /The time in Tokyo is 9:00 PM \(Japan Standard Time\) on Monday, December 28, 2026\. \[1\]/);
  assert.doesNotMatch(clockText, /StudioForge Search used|StudioForge Search results for|Sources:/);
  assert.equal(wantsDirectWebSearch("what is today’s date"), true, "a curly apostrophe still routes a date ask");
  assert.equal(wantsAutoWebSearch("what day is it today"), true);
  assert.equal(wantsWebSearch("what is today’s date"), true);
  assert.equal(clockAnswer("what time is it in Xyzzyville", noon), null);
  assert.equal(wantsAutoWebSearch("what time is it in Xyzzyville"), true, "an unknown city falls through to web search");
  assert.equal(wantsDirectWebSearch("what is the time zone of Tokyo"), false);
  assert.match(clockAnswer("what time is it in Tokyo, Japan", noon).summary, /in Tokyo is 9:00 PM \(Japan Standard Time\)/, "a country after a comma must not fall back to local time");
  assert.match(clockAnswer("what time is it in Tokyo (Japan)", noon).summary, /in Tokyo is 9:00 PM/);
  assert.equal(clockAnswer("what time is it in Springfield, Illinois", noon), null, "an unknown comma city falls through to web search");
  assert.match(clockAnswer("what is the time in Washington, D.C.", noon).summary, /in Washington, D\.C\. is 7:00 AM/);
  assert.match(clockAnswer("what time is it in UTC", noon).summary, /in UTC is 12:00 PM/);
});

test("weather asks with a trailing time word still use the live forecast for the city", async () => {
  const fakeFetch = async (url) => {
    const text = String(url);
    if (text.includes("geocoding-api.open-meteo.com")) {
      assert.ok(text.includes("name=London") || text.includes("name=Paris"), `unexpected geocoder query: ${text}`);
      return jsonResponse({ results: [{ name: text.includes("name=London") ? "London" : "Paris", latitude: 51.5, longitude: -0.12 }] });
    }
    if (text.includes("api.open-meteo.com/v1/forecast")) {
      return jsonResponse({
        current: { temperature_2m: 9.4, weather_code: 2, wind_speed_10m: 11 },
        current_units: { temperature_2m: "°C", wind_speed_10m: "km/h" },
        daily: { temperature_2m_max: [11.2], temperature_2m_min: [5.1], precipitation_probability_max: [20] },
      });
    }
    if (text.includes("bing.com")) return new Response("<rss><channel><item><title>London weather</title><link>https://example.com/w</link><description><![CDATA[A cloudy day in London with mild air and a light breeze across the city.]]></description></item></channel></rss>", { status: 200, headers: { "Content-Type": "application/rss+xml" } });
    if (text.includes("duckduckgo")) return new Response("", { status: 202 });
    return new Response("", { status: 404 });
  };
  for (const ask of ["weather in London today", "what is the weather in Paris right now", "weather in Paris this week"]) {
    const found = await searchWeb(ask, { fetchImpl: fakeFetch, timeoutMs: 900, index: new SearchIndex([]) });
    assert.equal(found.source, "Open-Meteo", `${ask} must use the live forecast`);
    assert.match(found.summary, /9\.4°C/);
    assert.match(found.summary, /high 11\.2°C/);
  }
});

test("web search cleanup strips definition wording and keeps intent keywords", () => {
  assert.equal(webSearchQuery("define serendipity"), "serendipity");
  assert.equal(webSearchQuery("what is the definition of gravity"), "gravity");
  assert.equal(webSearchQuery("what does resilient mean?"), "resilient");
  assert.equal(webSearchQuery("meaning of life"), "life");
  assert.deepEqual(searchTerms("what is the tallest mountain"), ["tallest", "mountain"]);
  assert.equal(hasTerm("Mount Everest is the highest mountain above sea level.", "tallest"), true);
  assert.equal(classifyIntent("who invented the telephone"), "person");
  assert.equal(classifyIntent("how tall is mount everest"), "number");
  assert.equal(classifyIntent("how deep is the ocean"), "number");
  assert.equal(classifyIntent("what is the tallest mountain"), "definition");
});

test("StudioForge Search keeps science facts and math local and asks which city for bare weather", async () => {
  assert.notEqual(classifyIntent("what is the temperature of the sun"), "weather");
  assert.equal(classifyIntent("temperature outside"), "weather");
  assert.equal(classifyIntent("weather in London"), "weather");
  const bare = await searchWeb("temperature outside", { fetchImpl: offline, timeoutMs: 300, index: new SearchIndex([]) });
  assert.match(bare.summary, /which city or place/i);
  assert.doesNotMatch(bare.summary, /South Africa/);
  assert.deepEqual(bare.results, []);
  for (const local of ["what is 2+2", "what is 15% of 80?"]) {
    assert.equal(wantsDirectWebSearch(local), false);
    assert.equal(wantsAutoWebSearch(local), false);
    assert.equal(wantsWebSearch(local), false);
  }
});

test("StudioForge Search picks the answer sentence over citations, meta notes, songs and side facts", async () => {
  const rss = (items) => `<rss><channel>${items.map(([title, link, desc]) => `<item><title>${title}</title><link>${link}</link><description><![CDATA[${desc}]]></description></item>`).join("")}</channel></rss>`;
  const makeFetch = (xml, pages = {}) => async (url) => {
    const text = String(url);
    if (text.includes("bing.com/search?format=rss")) return new Response(xml, { status: 200, headers: { "Content-Type": "application/rss+xml" } });
    if (text.includes("en.wikipedia.org/w/api.php")) return jsonResponse({ query: { pages } });
    if (text.includes("api.duckduckgo.com")) return jsonResponse({});
    if (text.includes("html.duckduckgo.com")) return new Response("", { status: 202 });
    return new Response("", { status: 404 });
  };
  const tall = await searchWeb("how tall is mount everest", {
    fetchImpl: makeFetch(rss([
      ["Mount Everest - Wikipedia", "https://example.com/everest-sea", "The closest sea to Mount Everest's summit is the Bay of Bengal, almost 700 km (430 mi) away from the peak."],
      ["How Tall Is Mount Everest? The Official Height Explained", "https://example.com/everest-height", "Mount Everest is 8,848.86 m (about 29,032 ft) tall. Nepal and China announced it together on 8 December 2020."],
    ])),
    timeoutMs: 800, index: new SearchIndex([]), lookupHost: publicLookup,
  });
  assert.match(tall.summary, /8,848\.86/);

  const eiffel = await searchWeb("tell me about the eiffel tower", {
    fetchImpl: makeFetch(rss([
      ["Eiffel Tower - Wikipedia", "https://example.com/eiffel", "I. ^ Eiffel Tower at Emporis. The Eiffel Tower is a lattice tower on the Champ de Mars in Paris, France."],
    ])),
    timeoutMs: 800, index: new SearchIndex([]), lookupHost: publicLookup,
  });
  assert.match(eiffel.summary, /lattice tower/);
  assert.doesNotMatch(eiffel.summary, /\^/);

  const ocean = await searchWeb("how deep is the ocean", {
    fetchImpl: makeFetch(rss([
      ["How Deep Is the Ocean?", "https://example.com/ocean-song", "How Deep Is the Ocean? is a popular song written by Irving Berlin. At 36,070 feet (10,994 meters) below sea level, Challenger Deep in the Pacific Ocean's Mariana Trench is the ocean's deepest known point."],
    ])),
    timeoutMs: 800, index: new SearchIndex([]), lookupHost: publicLookup,
  });
  assert.match(ocean.summary, /Challenger Deep/);
  assert.doesNotMatch(ocean.summary, /Irving Berlin/);

  const tallest = await searchWeb("what is the tallest mountain", {
    fetchImpl: makeFetch(rss([
      ["Tallest mountain - Wikipedia", "https://example.com/tallest", "The superlative, tallest mountain is often used when what is meant is highest mountain. Mount Everest is Earth's highest mountain above sea level, located in the Mahalangur Himal sub-range."],
    ])),
    timeoutMs: 800, index: new SearchIndex([]), lookupHost: publicLookup,
  });
  assert.match(tallest.summary, /Mount Everest/);
  assert.doesNotMatch(tallest.summary, /superlative/);

  const population = await searchWeb("how many people live in france", {
    fetchImpl: makeFetch(rss([
      ["France Population 2026", "https://example.com/france-pop", "France 2026 population is estimated at 66,746,401 people at mid-year. In the 2010s and until 2017, the population of France grew by 1 million people every year."],
    ])),
    timeoutMs: 800, index: new SearchIndex([]), lookupHost: publicLookup,
  });
  assert.match(population.summary, /66,746,401/);
  assert.doesNotMatch(population.summary, /grew by/);

  const capital = await searchWeb("what is the capital of australia", {
    fetchImpl: makeFetch(rss([]), {
      "1": { index: 1, title: "Australian Capital Territory", extract: "The Australian Capital Territory (ACT), known as the Federal Capital Territory until 1938, is an internal territory of Australia. Canberra, the capital city of Australia, is located in the territory.", fullurl: "https://en.wikipedia.org/wiki/Australian_Capital_Territory" },
      "2": { index: 2, title: "Canberra", extract: "Canberra is the capital city of Australia and the largest population centre in the Australian Capital Territory. It was selected as the site for the capital in 1908.", fullurl: "https://en.wikipedia.org/wiki/Canberra" },
    }),
    timeoutMs: 800, index: new SearchIndex([]), lookupHost: publicLookup,
  });
  assert.match(capital.summary, /Canberra is the capital/);
});

test("deep summaries strip pronunciation notes and do not repeat the lead answer", async () => {
  const rss = `<rss><channel><item><title>Australia's capital</title><link>https://example.com/australia-capital</link><description><![CDATA[The capital of Australia is Canberra.]]></description></item></channel></rss>`;
  const fakeFetch = async (url) => {
    const text = String(url);
    if (text.includes("en.wikipedia.org/w/api.php")) {
      return jsonResponse({
        query: {
          pages: {
            "1": { index: 1, title: "Australian Capital Territory", extract: "The Australian Capital Territory (ACT) is an internal territory of Australia. Canberra, the capital city of Australia, is located in the territory.", fullurl: "https://en.wikipedia.org/wiki/Australian_Capital_Territory" },
            "2": { index: 2, title: "Canberra", extract: "Canberra (/ ˈkænbrə / ⓘ KAN-brə; Ngunawal: Kanbarra) is the capital city of Australia and the largest population centre in the Australian Capital Territory. It was selected as the site for the capital in 1908.", fullurl: "https://en.wikipedia.org/wiki/Canberra" },
          },
        },
      });
    }
    if (text.includes("bing.com/search?format=rss")) return new Response(rss, { status: 200, headers: { "Content-Type": "application/rss+xml" } });
    if (text.includes("api.duckduckgo.com")) return jsonResponse({});
    if (text.includes("html.duckduckgo.com")) return new Response("", { status: 202 });
    return new Response("", { status: 404 });
  };
  const found = await searchWeb("what is the capital of australia", { fetchImpl: fakeFetch, timeoutMs: 900, index: new SearchIndex([]), lookupHost: publicLookup });
  assert.match(found.summary, /^Canberra is the capital city of Australia and the largest population centre/);
  assert.doesNotMatch(found.summary, /ˈ|ⓘ|Ngunawal|\//, "IPA and native-name notes are stripped from the lead");
  const answer = formatWebAnswer(found);
  assert.doesNotMatch(answer, /The capital of Australia is Canberra/, "a sentence that only restates the lead is not repeated");
  assert.doesNotMatch(answer, /ˈ|ⓘ|Ngunawal/);
  assert.doesNotMatch(answer, /StudioForge Search results for|Sources:|StudioForge Search used/);
});

test("a general question uses the web instead of a Roblox class and cached pages are labelled Web cache", async () => {
  const light = await searchWeb("how fast is light", { fetchImpl: offline, timeoutMs: 300 });
  assert.notEqual(light.source, "StudioForge Index");
  assert.ok(!light.results.some((item) => /Roblox/.test(item.title)), "the Roblox Light class must not answer a physics question");

  const index = new SearchIndex([]);
  const rss = `<rss><channel><item><title>Paris - Wikipedia</title><link>https://example.com/paris-cache</link><description><![CDATA[Paris is the capital and largest city of France.]]></description></item></channel></rss>`;
  const fetchImpl = async (url) => {
    const text = String(url);
    if (text.includes("bing.com/search?format=rss")) return new Response(rss, { status: 200, headers: { "Content-Type": "application/rss+xml" } });
    if (text.includes("en.wikipedia.org/w/api.php")) return jsonResponse({ query: { pages: {} } });
    if (text.includes("api.duckduckgo.com")) return jsonResponse({});
    if (text.includes("html.duckduckgo.com")) return new Response("", { status: 202 });
    if (text.includes("example.com/paris-cache")) return new Response("<html><body><article><p>Paris is the capital and largest city of France, on the river Seine. The city is a major centre for art, fashion, gastronomy and culture, and it welcomes millions of visitors every year who come to see its museums, monuments and historic streets.</p></article></body></html>", { status: 200, headers: { "Content-Type": "text/html" } });
    return new Response("", { status: 404 });
  };
  await searchWeb("capital of France", { fetchImpl, timeoutMs: 900, index, lookupHost: publicLookup });
  const cached = await searchWeb("capital of France", { fetchImpl: offline, timeoutMs: 300, index });
  assert.equal(cached.source, "Web cache");
  assert.equal(cached.results[0].provider, "Web cache");
  assert.equal(cached.results[0].cached, true);
  const cachedAnswer = formatWebAnswer(cached);
  assert.match(cachedAnswer, /capital and largest city of France/);
  assert.match(cachedAnswer, /\[\[\d+\]\]\(https:\/\/example\.com\/paris-cache\)/);
  assert.doesNotMatch(cachedAnswer, /StudioForge Search used|Sources:|StudioForge Search results for/);
});
