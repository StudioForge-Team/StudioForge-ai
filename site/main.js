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
    });
    stage.addEventListener("pointerleave", () => {
      frame.style.transform = "";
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

  const MAC_DMG = "https://github.com/j9smilesss-spec/studioforge-ai/releases/download/studioforge/StudioForge-0.1.16-arm64.dmg";
  const WIN_EXE = "https://github.com/j9smilesss-spec/studioforge-ai/releases/download/studioforge/StudioForge.Installer.exe";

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

  const heroDownload = document.getElementById("hero-download");
  const heroMac = document.getElementById("hero-download-mac");
  const heroMeta = document.getElementById("hero-download-meta");
  const label = document.getElementById("hero-download-label");

  if (heroDownload && os === "macos") {
    heroDownload.href = MAC_DMG;
    if (label) label.textContent = "Download for macOS";
    if (heroMeta) heroMeta.textContent = "233 MB";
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
