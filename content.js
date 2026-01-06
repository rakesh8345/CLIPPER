// 1️⃣ Hide YouTube ad UI elements
const injectStyle = () => {
  if (document.getElementById("yt-adblock-style")) return;

  const css = `
    .ad-showing,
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

  // ⏳ Wait until <head> exists
  const waitForHead = setInterval(() => {
    if (document.head) {
      document.head.appendChild(style);
      clearInterval(waitForHead);
    }
  }, 50);
};


// 2️⃣ Auto-skip skippable ads
const skipAds = () => {
  const skipBtn = document.querySelector(
    ".ytp-ad-skip-button, .ytp-ad-skip-button-modern"
  );
  if (skipBtn) skipBtn.click();
};

// 3️⃣ Run continuously (YouTube is SPA-based)
injectStyle();
setInterval(skipAds, 500);
