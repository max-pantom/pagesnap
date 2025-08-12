// content.js — safer header/footer dedupe + scrollbar masking

(function () {
  function viewportInfo() {
    const de = document.documentElement;
    return {
      dpr: window.devicePixelRatio || 1,
      viewportCssW: window.innerWidth,
      viewportCssH: window.innerHeight,
      totalCssW: de.scrollWidth,
      totalCssH: de.scrollHeight
    };
  }

  function buildFullPagePlan() {
    const { dpr, viewportCssH, totalCssH, viewportCssW, totalCssW } = viewportInfo();
    const overlap = 24;
    const stepCss = Math.max(1, viewportCssH - overlap);
    const steps = [];
    let y = 0;
    while (y < totalCssH) {
      const canvasY = y;
      steps.push({ y, canvasY, waitMs: 300 });
      y += stepCss;
      if (y + viewportCssH > totalCssH) {
        y = Math.max(0, totalCssH - viewportCssH);
        if (steps.length && steps[steps.length - 1].y === y) break;
      }
    }
    return { dpr, totalCssW, totalCssH, viewportCssW, viewportCssH, steps };
  }

  // Heuristics to avoid over-masking
  function headerFooterMasksSafe() {
    const masks = [];
    const vh = window.innerHeight;
    const vw = window.innerWidth;

    // bands near edges where headers/footers typically live
    const TOP_BAND = Math.min(160, Math.round(vh * 0.25));
    const BOTTOM_BAND = vh - Math.min(160, Math.round(vh * 0.25));

    const nodes = document.querySelectorAll("*");
    for (let i = 0; i < nodes.length; i++) {
      const el = nodes[i];
      // quick rejects
      if (!(el instanceof HTMLElement)) continue;
      const cs = getComputedStyle(el);
      if (
        cs.visibility === "hidden" ||
        cs.display === "none" ||
        parseFloat(cs.opacity || "1") < 0.01
      ) continue;

      const pos = cs.position;
      if (pos !== "fixed" && pos !== "sticky") continue;

      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;

      // Ignore massive fullscreen overlays (likely content, not header/footer)
      const area = r.width * r.height;
      const viewportArea = vw * vh;
      if (area > viewportArea * 0.6) continue;

      // Must touch top band (header) or bottom band (footer) in the CURRENT viewport
      const touchesTop = r.top <= 0 || r.top < TOP_BAND;
      const touchesBottom = r.bottom >= vh || r.bottom > BOTTOM_BAND;

      if (touchesTop || touchesBottom) {
        masks.push({
          x: r.left + window.scrollX,
          y: r.top + window.scrollY,
          w: r.width,
          h: r.height
        });
      }
    }

    // Also mask scrollbars so they never show
    const de = document.documentElement;
    const sbV = window.innerWidth - de.clientWidth;
    const sbH = window.innerHeight - de.clientHeight;

    if (sbV > 0) {
      masks.push({
        x: window.scrollX + window.innerWidth - sbV,
        y: window.scrollY,
        w: sbV,
        h: window.innerHeight
      });
    }
    if (sbH > 0) {
      masks.push({
        x: window.scrollX,
        y: window.scrollY + window.innerHeight - sbH,
        w: window.innerWidth,
        h: sbH
      });
    }

    return masks;
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.type === "PS_PING") { sendResponse(true); return true; }

    if (msg.type === "PS_PLAN") {
      sendResponse(buildFullPagePlan()); return true;
    }

    if (msg.type === "PS_SCROLL_TO") {
      window.scrollTo({ top: msg.y, left: 0, behavior: "instant" });
      sendResponse(true); return true;
    }

    if (msg.type === "PS_FIXED_MASKS") {
      sendResponse(headerFooterMasksSafe()); return true;
    }

    if (msg.type === "PS_VIEWPORT_DIMENSIONS") {
      const { dpr, viewportCssW, viewportCssH } = viewportInfo();
      sendResponse({ dpr, viewportCssW, viewportCssH }); return true;
    }
  });
})();
