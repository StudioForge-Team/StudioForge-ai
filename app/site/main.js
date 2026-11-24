// StudioForge site behaviour: nav state, scroll reveals, a light pointer tilt on the
// mockup, and platform detection that never promises a build that does not exist.
(function () {
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  /* ---- Nav state, scroll progress ---- */
  const nav = document.getElementById("nav");
  const progress = document.getElementById("progress");
  const navToggle = document.getElementById("nav-toggle");
  const navLinks = document.getElementById("nav-links");

  const syncScroll = () => {
    nav?.classList.toggle("scrolled", window.scrollY > 8);
    if (progress) {
      const max = document.documentElement.scrollHeight - window.innerHeight;
      const ratio = max > 0 ? Math.min(1, Math.max(0, window.scrollY / max)) : 0;
      progress.style.transform = `scaleX(${ratio})`;
    }
  };
  syncScroll();
  window.addEventListener("scroll", syncScroll, { passive: true });
  window.addEventListener("resize", syncScroll);

  /* ---- Mobile menu ---- */
  const closeMenu = () => {
    navToggle?.setAttribute("aria-expanded", "false");
    navLinks?.classList.remove("open");
  };
  navToggle?.addEventListener("click", () => {
    const open = navToggle.getAttribute("aria-expanded") !== "true";
    navToggle.setAttribute("aria-expanded", String(open));
    navLinks?.classList.toggle("open", open);
  });
  navLinks?.addEventListener("click", (event) => {
    if (event.target.closest("a")) closeMenu();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeMenu();
  });

  /* ---- Reveal on scroll ---- */
  const reveals = Array.from(document.querySelectorAll(".reveal"));
  if (reduceMotion || !("IntersectionObserver" in window)) {
    reveals.forEach((el) => el.classList.add("in"));
  } else {
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          entry.target.classList.add("in");
          io.unobserve(entry.target);
        }
      },
      { rootMargin: "0px 0px -6% 0px", threshold: 0.06 },
    );
    reveals.forEach((el) => io.observe(el));
  }

  /* ---- Pointer tilt on the app mockup ---- */
  const stage = document.getElementById("stage");
  const frame = document.getElementById("app-frame");
  const finePointer = window.matchMedia("(hover: hover) and (pointer: fine)").matches;
  if (stage && frame && !reduceMotion && finePointer) {
    stage.addEventListener("pointermove", (event) => {
      const rect = stage.getBoundingClientRect();
      const x = (event.clientX - rect.left) / rect.width - 0.5;
      const y = (event.clientY - rect.top) / rect.height - 0.5;
      frame.style.transform = `rotateX(${(0.4 - y * 2.4).toFixed(2)}deg) rotateY(${(x * 2.6).toFixed(2)}deg)`;
      frame.style.setProperty("--mx", `${(((event.clientX - rect.left) / rect.width) * 100).toFixed(1)}%`);
      frame.style.setProperty("--my", `${(((event.clientY - rect.top) / rect.height) * 100).toFixed(1)}%`);
    });
    stage.addEventListener("pointerleave", () => {
      frame.style.transform = "";
      frame.style.removeProperty("--mx");
      frame.style.removeProperty("--my");
    });
  }

  /* ---- Interactive hero demo ---- */
  const demoChat = document.getElementById("demo-chat");
  if (demoChat) {
    const CHATS = {
      obby: {
        question: "hey! can you build a neon obby with checkpoints and a timer?",
        tools: ["search_game_tree", "execute_luau", "screen_capture"],
        lead: "Your obby is playable.",
        body: "Six floating platforms over a lava pit, a checkpoint ring after every second jump, and a timer that starts on the first step and resets on every respawn.",
        points: [
          "kill bricks flash red and send you back to the last checkpoint",
          "checkpoint rings save progress and glow once they are claimed",
          "finish pad stops the timer and shows your best run",
        ],
        custom: {
          body: "The ask ran as three tool calls: the route was read, the platforms were rebuilt around your change, and a capture confirmed the finish pad still catches you.",
          points: [
            "the new spacing holds from the first jump to the finish",
            "checkpoints still save the last ring you touched",
            "the timer restarts cleanly after a respawn",
          ],
        },
      },
      pets: {
        question: "make a pet shop where the pets follow you around the shop",
        tools: ["search_game_tree", "execute_luau", "screen_capture"],
        lead: "Your pet shop is open.",
        body: "A counter, three adoption pens and a row of shelves, with every pet wandering its pen until a player buys it and follows them out.",
        points: [
          "pets trot after their new owner and head back to a pen when dropped",
          "the counter awards coins with a floating +1",
          "a sign by the door shows the shop name and open hours",
        ],
        custom: {
          body: "The ask ran as three tool calls: the pens were read, the shop floor was rebuilt around your change, and a capture checked the pet paths.",
          points: [
            "pets path around the shelves instead of through them",
            "the counter still pays out and floats the +1",
            "new pets spawn into a free pen",
          ],
        },
      },
      horror: {
        question: "build a horror game in an abandoned school",
        tools: ["search_game_tree", "execute_luau", "screen_capture"],
        lead: "Your school is ready to scare.",
        body: "A dark hallway loop of six classrooms, flickering ceiling lights, and a flashlight that only reaches a few studs.",
        points: [
          "the lights cut out one by one as you move down the hall",
          "a figure appears at the end of the corridor and vanishes when the flash finds it",
          "the exit door slams and respawns you at the last lit classroom",
        ],
        custom: {
          body: "The ask ran as three tool calls: the hallway was read, the lighting was rebuilt around your change, and a capture checked the exit.",
          points: [
            "lights cut out in the same order every run",
            "the figure keeps to the dark side of the hall",
            "the exit still respawns you at the last lit room",
          ],
        },
      },
    };

    const questionEl = document.getElementById("demo-question");
    const turnEl = document.getElementById("demo-turn");
    const turnTitleEl = document.getElementById("demo-turn-title");
    const toolsEl = document.getElementById("demo-tools");
    const answerEl = document.getElementById("demo-answer");
    const leadEl = document.getElementById("demo-lead");
    const bodyEl = document.getElementById("demo-body");
    const listEl = document.getElementById("demo-list");
    const retryBtn = document.getElementById("demo-retry");
    const copyBtn = document.getElementById("demo-copy");
    const copyLabel = document.getElementById("demo-copy-label");
    const form = document.getElementById("demo-form");
    const input = document.getElementById("demo-input");
    const chatButtons = Array.from(document.querySelectorAll("#demo-chats .side-row"));

    let current = "obby";
    let lastRun = { key: "obby", ask: "", content: CHATS.obby };
    let runToken = 0;
    let timers = [];
    let copyTimer;

    const setActive = (key) => {
      chatButtons.forEach((button) => {
        const on = button.dataset.chat === key;
        button.classList.toggle("on", on);
        button.setAttribute("aria-pressed", String(on));
      });
    };

    const fill = (content, ask) => {
      questionEl.textContent = ask || content.question;
      leadEl.textContent = content.lead;
      bodyEl.textContent = content.body;
      listEl.replaceChildren(
        ...content.points.map((point) => {
          const li = document.createElement("li");
          li.textContent = point;
          return li;
        }),
      );
      toolsEl.replaceChildren(
        ...content.tools.map((name) => {
          const span = document.createElement("span");
          span.textContent = name;
          return span;
        }),
      );
      turnTitleEl.textContent = `Planned ${content.tools.length} steps`;
      copyLabel.textContent = "Copy";
    };

    const run = (key, ask = "", content = CHATS[key]) => {
      const token = ++runToken;
      timers.forEach((timer) => clearTimeout(timer));
      timers = [];
      current = key;
      lastRun = { key, ask, content };
      setActive(key);
      fill(content, ask);

      demoChat.classList.remove("swap");
      void demoChat.offsetWidth;
      if (!reduceMotion) demoChat.classList.add("swap");

      turnEl.classList.add("working");
      turnTitleEl.textContent = "Planning…";
      answerEl.classList.add("pending");
      answerEl.setAttribute("aria-busy", "true");

      const steps = Array.from(toolsEl.children);
      steps.forEach((step) => step.classList.remove("run"));

      const finish = () => {
        if (token !== runToken) return;
        steps.forEach((step) => step.classList.add("run"));
        turnEl.classList.remove("working");
        turnTitleEl.textContent = `Planned ${steps.length} steps`;
        answerEl.classList.remove("pending");
        answerEl.setAttribute("aria-busy", "false");
      };

      if (reduceMotion) {
        finish();
        return;
      }

      const stepDelay = 260;
      steps.forEach((step, index) => {
        timers.push(
          setTimeout(() => {
            if (token === runToken) step.classList.add("run");
          }, 360 + index * stepDelay),
        );
      });
      timers.push(setTimeout(finish, 360 + steps.length * stepDelay + 260));
    };

    const pickChat = (text) => {
      const lower = text.toLowerCase();
      if (/(pet|shop|animal|dog|cat)/.test(lower)) return "pets";
      if (/(horror|scary|school|ghost|monster|dark)/.test(lower)) return "horror";
      if (/(obby|platform|checkpoint|timer|jump|lava|neon)/.test(lower)) return "obby";
      return current;
    };

    chatButtons.forEach((button) => {
      button.addEventListener("click", () => {
        if (button.dataset.chat === current) return;
        run(button.dataset.chat);
      });
    });

    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const ask = input.value.trim();
      if (!ask) {
        input.focus();
        return;
      }
      const key = pickChat(ask);
      const base = CHATS[key];
      input.value = "";
      run(key, ask, {
        ...base,
        lead: "Done — the place is updated.",
        body: base.custom.body,
        points: base.custom.points,
      });
    });

    retryBtn.addEventListener("click", () => {
      run(lastRun.key, lastRun.ask, lastRun.content);
    });

    const answerText = () =>
      [
        leadEl.textContent,
        bodyEl.textContent,
        ...Array.from(listEl.children).map((li) => `- ${li.textContent}`),
      ].join("\n");

    copyBtn.addEventListener("click", async () => {
      const text = answerText();
      try {
        if (!navigator.clipboard?.writeText) throw new Error("clipboard unavailable");
        await navigator.clipboard.writeText(text);
      } catch {
        const area = document.createElement("textarea");
        area.value = text;
        area.setAttribute("readonly", "");
        area.style.position = "fixed";
        area.style.top = "-1000px";
        document.body.appendChild(area);
        area.select();
        try {
          document.execCommand("copy");
        } catch {
          /* nothing else to try */
        }
        area.remove();
      }
      copyLabel.textContent = "Copied";
      clearTimeout(copyTimer);
      copyTimer = setTimeout(() => {
        copyLabel.textContent = "Copy";
      }, 1600);
    });
  }

  /* ---- Platform detection ---- */
  const detect = () => {
    const uaData = navigator.userAgentData;
    if (uaData && typeof uaData.platform === "string") {
      const p = uaData.platform.toLowerCase();
      if (p.includes("win")) return "windows";
      if (p.includes("mac")) return "macos";
    }
    const hint = `${navigator.platform || ""} ${navigator.userAgent || ""}`;
    if (/win/i.test(hint)) return "windows";
    if (/mac|iphone|ipad/i.test(hint)) return "macos";
    return "other";
  };

  const os = detect();
  const labels = { windows: "Windows", macos: "macOS", other: "your system" };

  /** Apple Silicon and Intel Macs need different DMGs. Browsers only expose this as a GPU
   *  renderer hint; when it is hidden, send the visitor to the release page to choose. */
  const macArch = () => {
    try {
      const canvas = document.createElement("canvas");
      const gl = canvas.getContext("webgl");
      const ext = gl && gl.getExtension("WEBGL_debug_renderer_info");
      const renderer = ext && gl ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : "";
      if (/apple\s*(?:m\d|gpu)/i.test(renderer)) return "arm";
      if (/intel|amd|radeon/i.test(renderer)) return "intel";
    } catch {
      /* WebGL can be unavailable; the release page still lists both builds. */
    }
    return null;
  };

  const MAC_ARM_DMG = "https://github.com/StudioForge-Team/studioforge-ai/releases/download/studioforge/StudioForge-0.1.17-arm64.dmg";
  const MAC_X64_DMG = "https://github.com/StudioForge-Team/studioforge-ai/releases/download/studioforge/StudioForge-0.1.17-x64.dmg";
  const MAC_RELEASE = "https://github.com/StudioForge-Team/studioforge-ai/releases/tag/studioforge";
  const WIN_EXE = "https://github.com/StudioForge-Team/studioforge-ai/releases/download/studioforge/StudioForge.Installer.exe";
  const arch = os === "macos" ? macArch() : null;
  const macDmg = arch === "intel" ? MAC_X64_DMG : arch === "arm" ? MAC_ARM_DMG : MAC_RELEASE;

  const card = document.querySelector(`.platform[data-os="${os}"]`);
  if (card) {
    card.classList.add("current");
    const tag = card.querySelector("[data-tag]");
    if (tag && (os === "windows" || os === "macos")) tag.textContent = "Available · your system";
  }

  const meta = document.getElementById("hero-meta");
  if (meta) {
    const base = "Windows 10 / 11 · x64 · free · no account needed to start";
    if (os === "macos") {
      meta.textContent = "macOS · Apple Silicon and Intel · free · no account needed to start";
    } else {
      meta.textContent = base;
    }
  }

  const macCardDownload = document.getElementById("mac-card-download");
  if (macCardDownload) {
    if (arch === "intel") {
      macCardDownload.href = MAC_X64_DMG;
      macCardDownload.textContent = "Download Intel .dmg · 271 MB";
    } else if (arch === "arm") {
      macCardDownload.href = MAC_ARM_DMG;
      macCardDownload.textContent = "Download Apple Silicon .dmg · 271 MB";
    } else {
      macCardDownload.href = MAC_RELEASE;
      macCardDownload.textContent = "Choose Apple Silicon or Intel .dmg";
    }
  }

  const heroDownload = document.getElementById("hero-download");
  const heroMac = document.getElementById("hero-download-mac");
  const heroMeta = document.getElementById("hero-download-meta");
  const label = document.getElementById("hero-download-label");

  if (heroDownload && os === "macos") {
    heroDownload.href = macDmg;
    if (label) label.textContent = "Download for macOS";
    if (heroMeta) heroMeta.textContent = arch ? "271 MB" : "Choose your build";
    const glyph = heroDownload.querySelector(".os-glyph");
    if (glyph) {
      glyph.className = "os-glyph mac";
      const use = glyph.querySelector("use");
      if (use) use.setAttribute("href", "#i-apple");
    }
    if (heroMac) heroMac.hidden = true;
  } else if (heroDownload) {
    heroDownload.href = WIN_EXE;
  }

  /* ---- Active section in the nav ---- */
  const spyLinks = Array.from(document.querySelectorAll(".nav-links a"));
  if (spyLinks.length && "IntersectionObserver" in window) {
    const spy = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const id = `#${entry.target.id}`;
          spyLinks.forEach((link) => link.classList.toggle("active", link.getAttribute("href") === id));
        }
      },
      { rootMargin: "-45% 0px -50% 0px" },
    );
    for (const link of spyLinks) {
      const section = document.querySelector(link.getAttribute("href"));
      if (section) spy.observe(section);
    }
  }

  /* ---- Footer year ---- */
  const year = document.getElementById("year");
  if (year) year.textContent = String(new Date().getFullYear());

  /* ---- Gallery: thumbnails, zoom, lightbox, keyboard ---- */
  const mainImg = document.getElementById("gallery-img");
  const thumbs = Array.from(document.querySelectorAll("#gallery-thumbs .thumb"));
  const titleEl = document.getElementById("gallery-title");
  const modeEl = document.getElementById("gallery-mode");
  const countEl = document.getElementById("gallery-count");
  const openBtn = document.getElementById("gallery-open");
  const lightbox = document.getElementById("lightbox");
  const lightboxImg = document.getElementById("lightbox-img");
  const closeBtn = document.getElementById("lightbox-close");
  let active = Math.max(0, thumbs.findIndex((t) => t.classList.contains("on")));

  const show = (index) => {
    const thumb = thumbs[index];
    if (!thumb) return;
    active = index;
    thumbs.forEach((t, i) => {
      t.classList.toggle("on", i === index);
      t.setAttribute("aria-selected", String(i === index));
    });
    const name = thumb.dataset.name || "StudioForge";
    const mode = thumb.dataset.mode === "light" ? "Light" : "Dark";
    const alt = `${name} preset, ${mode.toLowerCase()} appearance`;
    if (mainImg) {
      mainImg.src = thumb.dataset.src;
      mainImg.alt = alt;
    }
    if (lightboxImg && !lightbox?.hidden) {
      lightboxImg.src = thumb.dataset.src;
      lightboxImg.alt = alt;
    }
    if (titleEl) titleEl.textContent = name;
    if (modeEl) modeEl.textContent = mode;
    if (countEl) countEl.textContent = `${index + 1} / ${thumbs.length}`;
  };

  thumbs.forEach((thumb, index) => thumb.addEventListener("click", () => show(index)));

  const openLightbox = () => {
    if (!lightbox || !lightboxImg || !mainImg) return;
    lightboxImg.src = mainImg.src;
    lightboxImg.alt = mainImg.alt;
    lightbox.hidden = false;
    closeBtn?.focus();
    document.body.style.overflow = "hidden";
  };
  const closeLightbox = () => {
    if (!lightbox) return;
    lightbox.hidden = true;
    document.body.style.overflow = "";
  };

  openBtn?.addEventListener("click", openLightbox);
  closeBtn?.addEventListener("click", closeLightbox);
  lightbox?.addEventListener("click", (event) => {
    if (event.target === lightbox) closeLightbox();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeLightbox();
    if (!thumbs.length) return;
    if (event.key === "ArrowRight" && document.activeElement?.closest("#gallery-thumbs")) {
      const nextIndex = (active + 1) % thumbs.length;
      show(nextIndex);
      thumbs[nextIndex]?.focus();
    }
    if (event.key === "ArrowLeft" && document.activeElement?.closest("#gallery-thumbs")) {
      const prevIndex = (active - 1 + thumbs.length) % thumbs.length;
      show(prevIndex);
      thumbs[prevIndex]?.focus();
    }
  });

  // Warm the images so a thumbnail click never flashes an empty frame.
  thumbs.forEach((thumb) => {
    if (!thumb.dataset.src) return;
    const preload = new Image();
    preload.src = thumb.dataset.src;
  });
})();
