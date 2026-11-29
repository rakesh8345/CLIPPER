// CLIPPER content script
// Addresses issue #1: scoped ad-hiding CSS, guarded skip/fast-forward,
// and safe re-injection (no stacked timers/observers).
(() => {
  "use strict";

  // 1) Hide YouTube ad UI elements — scoped to ad containers only.
  //    NEVER hide `.ad-showing` itself: that class sits on the player root
  //    (`#movie_player`) and hiding it blanks the entire player during ads
  //    while the ad keeps playing with audio.
  const injectStyle = () => {
    if (document.getElementById("yt-adblock-style")) return;

    const css = `
    ytd-display-ad-renderer,
    ytd-promoted-sparkles-web-renderer,
    ytd-ad-slot-renderer,
    ytd-in-feed-ad-layout-renderer,
    ytd-video-masthead-ad-advertiser-info-renderer,
    ytd-video-masthead-ad-primary-video-renderer,
    #player-ads,
    .video-ads {
      display: none !important;
    }
  `;

    const style = document.createElement("style");
    style.id = "yt-adblock-style";
    style.textContent = css;

    // Runs at document_start: <head> may not exist yet — fall back to <html>
    // so the CSS applies immediately instead of polling (avoids a flash of
    // ad UI before the style lands).
    const target = document.head || document.documentElement;
    if (target) {
      target.appendChild(style);
      return;
    }

    // Extremely rare: neither exists yet — poll briefly.
    const waitForHead = setInterval(() => {
      const fallback = document.head || document.documentElement;
      if (!fallback) return;
      fallback.appendChild(style);
      clearInterval(waitForHead);
    }, 50);
  };

  // 2) Skip the current ad: prefer the Skip button; otherwise fast-forward
  //    unskippable ads — but only when the player is *confirmed* in ad mode
  //    (player root has `.ad-showing` AND ad UI is present). The two-factor
  //    guard makes it fail-safe: if YouTube renames classes, we do nothing
  //    rather than skipping real content.
  const skipAds = () => {
    const skipBtn = document.querySelector(
      ".ytp-ad-skip-button, .ytp-ad-skip-button-modern"
    );
    if (skipBtn) {
      skipBtn.click();
      if (console.debug) console.debug("[CLIPPER] clicked skip-ad button");
      return;
    }

    const player = document.getElementById("movie_player");
    if (!player || !player.classList.contains("ad-showing")) return;
    if (!player.querySelector(".ytp-ad-module, .ytp-ad-text")) return;

    const video = Array.from(player.querySelectorAll("video")).find(
      (v) => !v.paused && v.readyState >= 2
    );
    if (!video || !Number.isFinite(video.duration) || video.duration <= 0) return;
    if (video.currentTime >= video.duration - 0.5) return;

    video.currentTime = video.duration;
    if (console.debug) console.debug("[CLIPPER] fast-forwarded unskippable ad");
  };

  // 3) Run continuously (YouTube is an SPA): interval poll + MutationObserver
  //    for faster reaction, both guarded so re-injection never stacks them.
  injectStyle();

  if (globalThis.__clipperSkipTimer) clearInterval(globalThis.__clipperSkipTimer);
  globalThis.__clipperSkipTimer = setInterval(skipAds, 500);

  if (globalThis.__clipperObserver) globalThis.__clipperObserver.disconnect();
  const observerTarget = document.documentElement || document.body;
  if (observerTarget && typeof MutationObserver !== "undefined") {
    const observer = new MutationObserver(() => {
      if (globalThis.__clipperDebounce) return;
      globalThis.__clipperDebounce = true;
      setTimeout(() => {
        globalThis.__clipperDebounce = false;
        skipAds();
      }, 250);
    });
    observer.observe(observerTarget, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class"],
    });
    globalThis.__clipperObserver = observer;
  }
})();
