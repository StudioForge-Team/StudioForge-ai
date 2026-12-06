/**
 * Offscreen renderer for the real chat surface.
 *
 * The browser panel captures only its visible pane, so it cannot prove layouts at the widths the
 * app actually runs at. This script mounts the same harness the dev browser uses, drives the
 * mission-console states, captures full-size PNGs, and fails when a layout, hit target, contrast or
 * interaction assertion regresses.
 *
 * Run with: npm run render:chat
 */
const { app, BrowserWindow } = require("electron");
const fs = require("node:fs/promises");
const path = require("node:path");

app.disableHardwareAcceleration();

const OUT = path.join(__dirname, "..", "renders", "chat-harness");
const BASE = process.env.CHAT_HARNESS_URL || "http://127.0.0.1:5179/harness.html";
const THEME_IDS = {
  dark: "studioforge-default",
  light: "studioforge-default",
  classic: "studioforge-classic-gold",
};

const scenarios = [];
for (const width of [1100, 1300, 1600]) {
  for (const theme of ["dark", "light", "classic"]) {
    scenarios.push({
      name: `story-${theme}-${width}`,
      width,
      height: 900,
      state: "story",
      theme,
      appearance: theme === "classic" ? "light" : theme,
      themeId: THEME_IDS[theme],
      setup: "story",
    });
  }
}
for (const width of [1100, 1300, 1600]) {
  for (const theme of ["dark", "light", "classic"]) {
    scenarios.push({
      name: `empty-${theme}-${width}`,
      width,
      height: 900,
      state: "empty",
      theme,
      appearance: theme === "classic" ? "light" : theme,
      themeId: THEME_IDS[theme],
      setup: "empty",
    });
  }
}
// Every interactive state is exercised at every real pane width under every theme, so a narrow-
// only regression cannot hide behind a wide-only pass (or the reverse).
for (const width of [1100, 1300, 1600]) {
  for (const theme of ["dark", "light", "classic"]) {
    for (const setup of ["edit", "context", "find", "draft"]) {
      scenarios.push({
        name: `${setup}-${theme}-${width}`,
        width,
        height: 900,
        state: "story",
        theme,
        appearance: theme === "classic" ? "light" : theme,
        themeId: THEME_IDS[theme],
        setup,
      });
    }
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function page(win, expression) {
  return win.webContents.executeJavaScript(expression, true);
}

async function waitFor(win, expression, label, timeout = 12_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try {
      if (await page(win, `Boolean(${expression})`)) return;
    } catch {
      // The page may still be navigating.
    }
    await sleep(100);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function settle(win) {
  await page(win, "document.fonts?.ready ?? Promise.resolve()");
  await page(
    win,
    `new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))`,
  );
  await sleep(220);
}

const setInput = (selector, value) => `(() => {
  const el = document.querySelector(${JSON.stringify(selector)});
  if (!el) return false;
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value").set.call(el, ${JSON.stringify(value)});
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.focus();
  return true;
})()`;

/** A conservative page-side audit: geometry, hit targets, surfaces and text contrast. */
const PROBE = `(() => {
  const rect = (el) => el ? el.getBoundingClientRect().toJSON() : null;
  const visible = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none";
  };
  const parse = (color) => {
    const rgba = color.match(/rgba?\\(([^)]+)\\)/);
    if (rgba) {
      const parts = rgba[1].split(/[ ,/]+/).filter(Boolean).map(Number);
      return [parts[0], parts[1], parts[2], parts.length > 3 ? parts[3] : 1];
    }
    // getComputedStyle resolves color-mix() to color(srgb ...), which the first parser misses.
    const srgb = color.match(/color\\(srgb\\s+([^)]+)\\)/);
    if (srgb) {
      const parts = srgb[1].split(/[ ,/]+/).filter(Boolean).map(Number);
      return [parts[0] * 255, parts[1] * 255, parts[2] * 255, parts.length > 3 ? parts[3] : 1];
    }
    return [0, 0, 0, 0];
  };
  const blend = (fg, bg) => {
    const a = fg[3] + bg[3] * (1 - fg[3]);
    if (a <= 0) return [0, 0, 0, 0];
    return [
      (fg[0] * fg[3] + bg[0] * bg[3] * (1 - fg[3])) / a,
      (fg[1] * fg[3] + bg[1] * bg[3] * (1 - fg[3])) / a,
      (fg[2] * fg[3] + bg[2] * bg[3] * (1 - fg[3])) / a,
      a,
    ];
  };
  const solidBgFor = (el) => {
    let bg = [0, 0, 0, 0];
    for (let n = el; n; n = n.parentElement) {
      const c = parse(getComputedStyle(n).backgroundColor);
      if (c[3] > 0) {
        bg = blend(bg, c);
        if (bg[3] >= 0.99) break;
      }
    }
    if (bg[3] < 0.99) bg = blend(bg, [10, 12, 18, 1]);
    return bg;
  };
  const gradientStops = (image) => {
    if (!image || image === \"none\") return [];
    return [...image.matchAll(/rgba?\\\\([^)]*\\\\)|color\\\\(srgb\\\\s+[^)]*\\\\)/g)]
      .map((match) => parse(match[0]))
      .filter((color) => color[3] > 0);
  };
  const lum = (c) => {
    const v = c.slice(0, 3).map((x) => {
      const s = x / 255;
      return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return v[0] * 0.2126 + v[1] * 0.7152 + v[2] * 0.0722;
  };
  const contrast = (el) => {
    if (!visible(el)) return null;
    const fg = parse(getComputedStyle(el).color);
    const solid = solidBgFor(el);
    const backgrounds = [solid];
    // A painted gradient can be lighter or darker than its base colour. Evaluate every stop it
    // can place under the text, not just the ancestor's background-color.
    for (let n = el; n; n = n.parentElement) {
      for (const stop of gradientStops(getComputedStyle(n).backgroundImage)) {
        backgrounds.push(blend(stop, solid));
      }
      if (getComputedStyle(n).backgroundImage.includes("url(")) {
        backgrounds.push(solid);
      }
    }
    return Math.round(Math.min(...backgrounds.map((bg) => {
      const text = blend(fg, bg);
      const a = lum(text), b = lum(bg);
      return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    })) * 100) / 100;
  };
  const controls = [...document.querySelectorAll(
    ".hud-btn, .bubble-action, .find-btn, .find-input, .composer-bar button, .composer-bar select, .plus-btn, .edit-strip-cancel, .edit-strip-confirm, .mission-card"
  )].filter(visible).map((el) => {
    const r = el.getBoundingClientRect();
    return {
      label: el.getAttribute("aria-label") || el.textContent.trim().replace(/\\s+/g, " ").slice(0, 32),
      w: Math.round(r.width),
      h: Math.round(r.height),
    };
  });
  const surfaces = {};
  for (const sel of [".chat", ".chat-hud", ".composer", ".mission-card", ".ctx-pop"]) {
    const el = document.querySelector(sel);
    if (el && visible(el)) surfaces[sel] = getComputedStyle(el).backgroundColor;
  }
  const contrastSamples = {};
  for (const [name, sel] of Object.entries({
    "hud-title": ".chat-hud-title",
    "hud-kicker": ".chat-hud-kicker",
    "agent-state": ".agent-state-label",
    "mission-detail": ".mission-detail",
    "mission-title": ".mission-title",
    "empty-sub": ".empty-sub",
    "bubble-action": ".bubble-action",
    "composer-placeholder": ".composer-input",
    "find-count": ".find-count",
    "find-input": ".find-input",
    "ctx-title": ".ctx-pop-title",
    "ctx-row": ".ctx-pop-row span",
    "ctx-copy": ".ctx-pop p",
    "turn-usage": ".turn-usage",
    "tool-label": ".run-label",
    "tool-name": ".run-name",
    "tool-time": ".run-time",
    "find-evidence": ".find-evidence p",
    "find-evidence-label": ".find-evidence-label",
    "find-mark": ".find-mark",
    "edit-confirm": ".edit-strip-confirm span",
  })) {
    const el = document.querySelector(sel);
    const c = el ? contrast(el) : null;
    if (c !== null) contrastSamples[name] = c;
  }
  const chat = document.querySelector(".chat");
  const hud = document.querySelector(".chat-hud");
  const composer = document.querySelector(".composer");
  const pop = document.querySelector(".ctx-pop");
  const grid = document.querySelector(".mission-grid");
  const root = document.documentElement;
  const findCount = document.querySelector(".find-count")?.textContent?.trim() ?? null;
  const findCurrentRow = document.querySelector(".turn-row.find-match, .bubble-row.find-match");
  const findEvidence = findCurrentRow?.querySelector(".find-evidence") ?? null;
  return {
    innerWidth, innerHeight, dpr: devicePixelRatio,
    chat: rect(chat), hud: rect(hud), composer: rect(composer), pop: rect(pop),
    documentOverflowX: Math.round(root.scrollWidth - innerWidth),
    hudOverflowX: hud ? Math.round(hud.scrollWidth - hud.clientWidth) : 0,
    controls,
    smallestControl: controls.length ? Math.min(...controls.map((c) => Math.min(c.w, c.h))) : null,
    surfaces,
    contrast: contrastSamples,
    gridColumns: grid ? getComputedStyle(grid).gridTemplateColumns.split(" ").filter(Boolean).length : 0,
    missionCards: document.querySelectorAll(".mission-card").length,
    editing: Boolean(document.querySelector(".composer.editing")),
    editStrip: Boolean(document.querySelector(".edit-strip")),
    editCheckbox: Boolean(document.querySelector(".edit-strip-confirm input")),
    editCheckTarget: (() => { const el = document.querySelector(".edit-strip-confirm"); if (!el) return null; const r = el.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; })(),
    checkboxSize: (() => { const el = document.querySelector(".edit-strip-confirm input"); if (!el) return null; const r = el.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; })(),
    userMessages: document.querySelectorAll(".bubble-row.user").length,
    turnRows: document.querySelectorAll(".turn-row").length,
    firstUserText: document.querySelector(".bubble-row.user .bubble")?.textContent?.trim() ?? null,
    sendDisabled: document.querySelector(".composer .send")?.disabled ?? null,
    attachment: Boolean([...document.querySelectorAll(".composer .pill")].find((el) => /cavern-reference/.test(el.textContent))),
    popOpen: Boolean(document.querySelector(".ctx-wrap[open]")),
    ctxWrap: rect(document.querySelector(".ctx-wrap")),
    popBox: document.querySelector(".ctx-pop") ? {
      left: getComputedStyle(document.querySelector(".ctx-pop")).left,
      right: getComputedStyle(document.querySelector(".ctx-pop")).right,
      position: getComputedStyle(document.querySelector(".ctx-pop")).position,
      offsetParent: document.querySelector(".ctx-pop").offsetParent?.className ?? null,
    } : null,
    findOpen: Boolean(document.querySelector(".find-bar")),
    findBar: rect(document.querySelector(".find-bar")),
    findCount,
    findHighlights: document.querySelectorAll(".bubble-row.find-match, .turn-row.find-match").length,
    findHits: document.querySelectorAll(".bubble-row.find-hit, .turn-row.find-hit").length,
    findMarks: [...document.querySelectorAll(".find-mark")].map((el) => el.textContent ?? ""),
    findEvidenceText: findEvidence?.textContent?.trim() ?? null,
    findEvidenceLabel: findEvidence?.querySelector(".find-evidence-label")?.textContent?.trim() ?? null,
    findExpandedRun: Boolean(findCurrentRow?.querySelector(".run-row[aria-expanded='true']")),
    toolRows: document.querySelectorAll(".run").length,
    toolDetailsOpen: document.querySelector(".turn-head")?.getAttribute("aria-expanded") === "true",
    jump: rect(document.querySelector(".jump-btn")),
    classicRadii: [...document.querySelectorAll(".chat-hud, .mission-card, .ctx-pop, .find-btn, .hud-btn, .bubble-action, .edit-strip, .bubble, .composer, .find-bar, .composer .seg")]
      .filter(visible).map((el) => getComputedStyle(el).borderRadius),
    inputValue: document.querySelector(".composer-input")?.value ?? null,
    theme: root.getAttribute("data-theme"),
    themeFamily: root.getAttribute("data-theme-family"),
    themeId: root.getAttribute("data-theme-id"),
  };
})()`;

function inside(inner, outer, pad = 1) {
  if (!inner || !outer) return false;
  return (
    inner.left >= outer.left - pad &&
    inner.right <= outer.right + pad &&
    inner.top >= outer.top - pad &&
    inner.bottom <= outer.bottom + pad
  );
}

function assert(checks, ok, message) {
  checks.push({ ok: Boolean(ok), message });
  if (!ok) process.exitCode = 1;
}

function assertContrast(checks, view, scope = "chat") {
  const low = Object.entries(view.contrast ?? {}).filter(([, value]) => typeof value === "number" && value < 4.5);
  assert(
    checks,
    low.length === 0,
    `${scope} text contrast >= 4.5:1${low.length ? ` (${low.map(([name, value]) => `${name} ${value}`).join(", ")})` : ""}`,
  );
}

async function createWindow(width, height) {
  const win = new BrowserWindow({
    show: false,
    width,
    height,
    useContentSize: true,
    backgroundColor: "#0b0e14",
    webPreferences: {
      offscreen: true,
      backgroundThrottling: false,
      contextIsolation: true,
      sandbox: false,
    },
  });
  // Offscreen windows on Windows report one extra content pixel; compensate for exact captures.
  win.setContentSize(Math.max(1, width - 1), Math.max(1, height - 1));
  win.webContents.on("console-message", (_event, level, message) => {
    if (level >= 2) console.log(`  [renderer] ${message}`);
  });
  win.webContents.on("did-fail-load", (_event, code, description, url) => {
    console.log(`  [load failed] ${code} ${description} ${url}`);
  });
  return win;
}

async function runScenario(win, scenario) {
  const url = `${BASE}?state=${scenario.state}&theme=${scenario.appearance ?? scenario.theme}&themeId=${encodeURIComponent(scenario.themeId)}`;
  try {
    await win.loadURL(url);
  } catch (error) {
    // A destroyed offscreen surface can abort the first navigation; retry once on the live window.
    console.log(`  retrying ${scenario.name} after ${error.code || error.message}`);
    await sleep(250);
    await win.loadURL(url);
  }
  await waitFor(win, "document.querySelector('.composer-input')", "the chat composer");
  await settle(win);
  const checks = [];

  const probe = await page(win, PROBE);
  assert(checks, Math.abs(probe.innerWidth - scenario.width) <= 1, `window content width ${probe.innerWidth} equals ${scenario.width}`);
  assert(checks, probe.chat && probe.chat.width >= 380, `chat pane width ${probe.chat ? Math.round(probe.chat.width) : 0} is usable`);
  assert(checks, probe.documentOverflowX <= 1, `no page-level horizontal overflow (${probe.documentOverflowX}px)`);
  assert(checks, probe.hudOverflowX <= 1, `HUD does not overflow horizontally (${probe.hudOverflowX}px)`);
  assert(checks, probe.composer && probe.composer.bottom <= probe.innerHeight + 1, "composer stays inside the viewport");
  assert(checks, probe.smallestControl === null || probe.smallestControl >= 24, `smallest visible control ${probe.smallestControl}px >= 24px`);
  assertContrast(checks, probe);

  if (scenario.theme === "classic") {
    assert(checks, probe.classicRadii.every((r) => parseFloat(r) <= 4), `classic controls use squared corners (${probe.classicRadii.join(", ")})`);
  }

  if (scenario.setup === "empty") {
    assert(checks, probe.missionCards === 4, "starter deck shows four missions");
    assert(checks, probe.gridColumns === 2, `starter deck uses a two-column grid at this width (${probe.gridColumns})`);
    assert(checks, probe.inputValue === "", "empty chat starts with an empty composer");
    await capture(win, scenario.name);
    await page(win, "document.querySelector('.mission-card')?.click()");
    await sleep(150);
    const loaded = await page(win, "document.querySelector('.composer-input')?.value ?? ''");
    assert(checks, loaded.length > 20, "clicking a mission loads its brief into the composer");
    return { probe, checks };
  }

  // The long-transcript view: expand the first tool log so step rows are part of the evidence.
  await page(win, "document.querySelector('.turn-head')?.click()");
  await page(win, "document.querySelector('.thread').scrollTop = 0; document.querySelector('.thread').dispatchEvent(new Event('scroll', { bubbles: true }))");
  await waitFor(win, "document.querySelector('.jump-btn')", "the jump-to-latest pill");
  await settle(win);
  let view = await page(win, PROBE);
  assert(checks, view.toolRows >= 6, `tool-heavy transcript renders its step rows (${view.toolRows})`);
  assert(checks, view.toolDetailsOpen, "first tool log opens on interaction");
  assert(checks, !view.jump || (view.jump.bottom <= (view.composer?.top ?? view.innerHeight) && view.jump.right <= view.composer.right + 1 && view.jump.left >= view.composer.left - 1), "jump-to-latest stays in the composer column above it");

  if (scenario.setup === "story") {
    assert(checks, view.jump && view.jump.bottom <= view.composer.top && view.jump.right <= view.composer.right + 1, "story shows a jump pill in the composer column");
    assert(checks, view.controls.filter((c) => c.h >= 24).length === view.controls.length, "story controls all meet the 24px target");
    await capture(win, scenario.name);
    await page(win, "document.querySelector('.hud-btn[aria-label=\"Copy conversation\"]')?.click()");
    await waitFor(win, "document.querySelector('.hud-btn[aria-label=\"Conversation copied\"]')", "the conversation copy confirmation");
    assert(checks, true, "copy conversation shows its confirmation through the shared copy hook");
    await page(win, "document.querySelector('.bubble-action[aria-label=\"Copy your message\"]')?.click()");
    await waitFor(win, "document.querySelector('.bubble-action[aria-label=\"Message copied\"]')", "the message copy confirmation");
    assert(checks, true, "copy message shows its confirmation through the shared copy hook");
    return { probe: view, checks };
  }

  if (scenario.setup === "edit") {
    await page(win, "document.querySelector('button[aria-label=\"Edit your message\"]')?.click()");
    await waitFor(win, "document.querySelector('.edit-strip')", "the edit confirmation strip");
    await settle(win);
    view = await page(win, PROBE);
    assert(checks, view.editing, "editing arms the composer");
    assert(checks, view.editStrip, "confirmation strip is visible");
    assert(checks, view.editCheckbox, "Studio-change acknowledgement is offered");
    assertContrast(checks, view, "edit strip");
    assert(checks, view.editCheckTarget && view.editCheckTarget.h >= 24, `acknowledgement label is a real hit target (${view.editCheckTarget?.h}px high)`);
    assert(checks, view.checkboxSize && view.checkboxSize.h >= 16, `acknowledgement checkbox is legible (${view.checkboxSize?.h}px)`);
    assert(checks, view.inputValue?.includes("lava cave"), "the edited prompt is loaded into the composer");
    assert(checks, view.sendDisabled === true, "send is gated until Studio changes are acknowledged");
    assert(checks, view.jump && view.jump.bottom <= (view.composer?.top ?? view.innerHeight), "jump pill moves above the taller edit composer");
    await capture(win, scenario.name);

    // Cancel is the safe escape hatch: the pre-edit draft must come back untouched.
    await page(win, "document.querySelector('.edit-strip-cancel')?.click()");
    await waitFor(win, "!document.querySelector('.edit-strip')", "the edit strip to close");
    const restoredDraft = await page(win, "document.querySelector('.composer-input')?.value ?? ''");
    assert(checks, restoredDraft === "", "cancelling restores the pre-edit draft");

    // Arm the replacement again and drive the confirmation transaction end to end.
    await page(win, "document.querySelector('button[aria-label=\"Edit your message\"]')?.click()");
    await waitFor(win, "document.querySelector('.edit-strip')", "the second edit strip");
    await page(win, "document.querySelector('.edit-strip-confirm input')?.click()");
    await waitFor(win, "!document.querySelector('.composer .send')?.disabled", "the acknowledged send button");
    await page(win, setInput(".composer-input", "Replaced prompt: keep the warning sign readable at spawn."));
    await settle(win);
    await page(win, "document.querySelector('.composer .send')?.click()");
    await waitFor(win, "!document.querySelector('.edit-strip') && !document.querySelector('.composer-input')?.value && document.querySelectorAll('.bubble-row.user').length === 1", "the replacement send to clear the edit and truncate the transcript");
    await settle(win);
    view = await page(win, PROBE);
    assert(checks, view.firstUserText?.includes("Replaced prompt"), "the edited prompt replaces the original user message");
    assert(checks, view.userMessages === 1, `later user messages are removed (${view.userMessages} remains)`);
    assert(checks, view.toolRows === 0, "step records from the replaced reply are gone");
    assert(checks, view.inputValue === "", "the composer clears after the replacement send");
    await capture(win, `${scenario.name}-confirmed`);
    return { probe: view, checks };
  }

  if (scenario.setup === "context") {
    await page(win, setInput(".composer-input", "Add a warm warning light and keep the cave readable."));
    await page(win, "document.querySelector('.ctx-wrap > summary')?.click()");
    await waitFor(win, "document.querySelector('.ctx-wrap[open]')", "the context popover");
    await settle(win);
    view = await page(win, PROBE);
    assert(checks, view.popOpen, "context popover opens");
    assert(checks, view.pop && inside(view.pop, view.chat, 2), "context popover is fully inside the chat pane");
    assert(checks, view.pop.top >= 0 && view.pop.bottom <= view.innerHeight, "context popover stays inside the viewport");
    assertContrast(checks, view, "context popover");
    await capture(win, scenario.name);
    await page(win, "document.querySelector('.chat-hud-title')?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))");
    await waitFor(win, "!document.querySelector('.ctx-wrap[open]')", "the context popover to dismiss on an outside click");
    assert(checks, true, "outside pointer input dismisses the context popover");
    await page(win, "document.querySelector('.ctx-wrap > summary')?.click()");
    await waitFor(win, "document.querySelector('.ctx-wrap[open]')", "the context popover to reopen");
    await page(win, "document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
    await waitFor(win, "!document.querySelector('.ctx-wrap[open]')", "the context popover to dismiss on Escape");
    assert(checks, true, "Escape dismisses the context popover");
    return { probe: view, checks };
  }

  if (scenario.setup === "find") {
    await page(win, "document.querySelector('button[aria-label=\"Find in conversation\"]')?.click()");
    await waitFor(win, "document.querySelector('.find-input')", "the find bar");
    await page(win, setInput(".find-input", "lava"));
    await sleep(200);
    view = await page(win, PROBE);
    assert(checks, view.findOpen, "find bar opens");
    assert(checks, /\d+ of \d+/.test(view.findCount ?? ""), `find reports a match count (${view.findCount})`);
    assert(checks, view.findHighlights > 0, "find highlights the current transcript match");
    assert(checks, view.findHits >= view.findHighlights && view.findHits >= 2, `find marks the full match set (${view.findHits} hits)`);
    assert(checks, view.findBar && view.findBar.right <= view.chat.right + 1 && view.findBar.left >= view.chat.left - 1, "find bar stays inside the chat pane");
    assertContrast(checks, view, "find bar");
    assert(checks, !view.jump, "find mode clears the jump-to-latest overlay");
    const before = view.findCount;
    let after = before;
    // Step until the current hit is the tool-record match, so the assertion proves find can reveal
    // a match that was hidden before the query rather than only outlining a visible answer.
    let revealedTool = false;
    for (let step = 0; step < 6; step += 1) {
      await page(win, "document.querySelector('.find-actions button:not(.find-prev):not(.find-close)')?.click()");
      await sleep(200);
      after = await page(win, "document.querySelector('.find-count')?.textContent?.trim() ?? ''");
      view = await page(win, PROBE);
      if (view.findExpandedRun && /Read script/i.test(view.findEvidenceLabel ?? "")) {
        revealedTool = true;
        break;
      }
    }
    assert(checks, before !== after, `stepping advances the find position (${before} -> ${after})`);
    assert(checks, view.findMarks.some((text) => /lava/i.test(text)), `find visibly marks the matched term (${view.findMarks.slice(0, 4).join(", ")})`);
    assert(checks, Boolean(view.findEvidenceText && /lava/i.test(view.findEvidenceText)), `find shows an excerpt for a hidden hit (${view.findEvidenceText ?? "none"})`);
    assert(checks, revealedTool, `find reveals the tool step that owns the match (${view.findEvidenceLabel ?? "none"})`);
    assertContrast(checks, view, "expanded find result");
    await capture(win, scenario.name);
    await page(win, "document.querySelector('.find-actions button:not(.find-prev):not(.find-close)')?.focus()");
    await page(win, "document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))");
    await waitFor(win, "!document.querySelector('.find-bar')", "the find bar to close from a focused stepper");
    assert(checks, true, "Escape closes find from a focused control, not only the input");
    // Focus can leave the strip for the transcript; Escape must still leave find, not only work
    // while focus stays inside the bar.
    await page(win, "document.querySelector('button[aria-label=\"Find in conversation\"]')?.click()");
    await waitFor(win, "document.querySelector('.find-input')", "the find bar to reopen");
    await page(win, setInput(".find-input", "lava"));
    await page(win, "document.querySelector('.turn-text, .bubble-copy')?.click()");
    await page(win, "document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))");
    await waitFor(win, "!document.querySelector('.find-bar')", "the find bar to close from the transcript");
    assert(checks, true, "Escape closes find after focus moves to the transcript");
    return { probe: view, checks };
  }

  if (scenario.setup === "draft") {
    await page(win, setInput(".composer-input", "Keep the glow but make the warning sign readable at spawn."));
    await page(win, "document.querySelector('button[aria-label=\"Attach image\"]')?.click()");
    await waitFor(win, "document.querySelector('.composer .pill img')", "the attachment preview");
    await settle(win);
    view = await page(win, PROBE);
    assert(checks, view.attachment, "attachment preview appears in the composer");
    assert(checks, view.inputValue?.includes("warning sign"), "draft text survives attaching an image");
    assert(checks, view.composer.bottom <= view.innerHeight + 1, "composer with a draft and attachment stays on screen");
    await capture(win, scenario.name);
    return { probe: view, checks };
  }

  return { probe: view, checks };
}

async function capture(win, name) {
  await sleep(100);
  const image = await win.webContents.capturePage();
  const file = path.join(OUT, `${name}.png`);
  await fs.writeFile(file, image.toPNG());
  return file;
}

async function main() {
  await fs.mkdir(OUT, { recursive: true });
  await app.whenReady();
  const report = [];
  const win = await createWindow(1600, 900);
  const reportPath = path.join(OUT, "render-report.json");
  try {
    for (const scenario of scenarios) {
      if (process.env.CHAT_RENDER_ONLY && !scenario.name.includes(process.env.CHAT_RENDER_ONLY)) continue;
      win.setContentSize(scenario.width - 1, scenario.height - 1);
      try {
        const { probe, checks } = await runScenario(win, scenario);
        report.push({ name: scenario.name, width: scenario.width, height: scenario.height, theme: scenario.theme, probe, checks });
        const failed = checks.filter((c) => !c.ok);
        console.log(`${failed.length ? "FAIL" : "PASS"} ${scenario.name} (${scenario.width}x${scenario.height})`);
        for (const check of failed) console.log(`  - ${check.message}`);
      } catch (error) {
        report.push({ name: scenario.name, error: String(error?.stack || error) });
        console.log(`ERROR ${scenario.name}: ${error?.message || error}`);
        process.exitCode = 1;
      }
      await fs.writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
      await sleep(150);
    }
  } finally {
    win.destroy();
  }
  const failures = report.flatMap((r) => (r.checks || []).filter((c) => !c.ok).map((c) => `${r.name}: ${c.message}`));
  console.log(`\n${report.length} renders, ${failures.length} failed checks.`);
  if (failures.length) console.log(failures.join("\n"));
  if (failures.length || process.exitCode) app.exit(1);
  else app.quit();
}

main().catch((error) => {
  console.error(error);
  app.exit(1);
});
