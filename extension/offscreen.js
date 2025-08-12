// offscreen.js — seamless stitch, optional watermark, clipboard + ImageData

if (!globalThis.__PS_OFFSCREEN_LOADED__) {
  globalThis.__PS_OFFSCREEN_LOADED__ = true;

  // State
  let canvas, ctx;
  let session = null;

  // Limits (Chrome hard caps near 32k)
  const MAX_SIDE = 32760;
  const SAFE_SIDE = 30000;

  // Unified scale for this export (applied to ALL slices consistently)
  let S = 1;

  // ---------- Helpers ----------
  function ensureCanvas(w, h) {
    if (!canvas) canvas = document.createElement("canvas");
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    ctx = canvas.getContext("2d", { alpha: true });
    ctx.imageSmoothingEnabled = false; // avoid fuzzy seams
  }

  function computeExportScale(W, H) {
    if (W <= SAFE_SIDE && H <= SAFE_SIDE) return 1;
    const s = Math.min(SAFE_SIDE / W, SAFE_SIDE / H);
    return Math.max(0.2, Math.min(1, s));
  }

  async function dataUrlToBitmap(url) {
    const res = await fetch(url);
    const blob = await res.blob();
    return await createImageBitmap(blob);
  }

  // Draw one slice onto the main canvas with a tiny top overlap cropped off
  function drawSlice(slice, isFirst) {
    // overlap in *device* pixels; crop from top of every slice except the first
    const seamDevPx = isFirst ? 0 : Math.max(2, Math.round(session.dpr));
    const seamScaled = Math.round(seamDevPx * S);

    // prepare a temp canvas to apply masks at native device pixels first
    const tmp = document.createElement("canvas");
    tmp.width = slice.w;
    tmp.height = slice.h;
    const tctx = tmp.getContext("2d", { alpha: true });
    tctx.imageSmoothingEnabled = false;

    // raw slice
    tctx.drawImage(slice.img, 0, 0);

    // erase masked rects relative to this slice
    if (slice.masks && slice.masks.length) {
      tctx.globalCompositeOperation = "destination-out";
      for (const m of slice.masks) {
        const ix = Math.max(0, m.x - slice.x);
        const iy = Math.max(0, m.y - slice.y);
        const iw = Math.max(0, Math.min(slice.w, (m.x + m.w) - slice.x) - ix);
        const ih = Math.max(0, Math.min(slice.h, (m.y + m.h) - slice.y) - iy);
        if (iw > 0 && ih > 0) tctx.fillRect(ix, iy, iw, ih);
      }
      tctx.globalCompositeOperation = "source-over";
    }

    // Source rect (crop the overlap from the top)
    const srcX = 0;
    const srcY = seamDevPx;
    const srcW = slice.w;
    const srcH = slice.h - seamDevPx;

    // Destination rect on the final canvas (scaled once by S)
    const dstX = Math.round(slice.x * S);
    const dstY = Math.round((slice.y + seamDevPx) * S);
    const dstW = Math.round(slice.w * S);
    const dstH = Math.round((slice.h - seamDevPx) * S);

    // Draw onto the main canvas
    if (srcH > 0 && dstH > 0) {
      ctx.drawImage(tmp, srcX, srcY, srcW, srcH, dstX, dstY, dstW, dstH);
    }

    tmp.width = tmp.height = 0;
  }

  function drawWatermarkIfAny(watermark) {
    if (!watermark?.enabled) return;
    const text = watermark.text || "";
    if (!text) return;

    ctx.save();
    ctx.font = "12px system-ui, -apple-system, Segoe UI, Roboto, sans-serif";
    ctx.textBaseline = "bottom";
    ctx.textAlign = "right";
    // shadow
    ctx.fillStyle = "rgba(0,0,0,.45)";
    ctx.fillText(text, canvas.width - 4, canvas.height - 4);
    // text
    ctx.fillStyle = "rgba(255,255,255,.92)";
    ctx.fillText(text, canvas.width - 5, canvas.height - 5);
    ctx.restore();
  }

  // ---------- Message handlers ----------
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    // Start a new session
    if (msg.type === "PS_INIT") {
      session = { slices: [], dpr: 1, mode: "full" };
      S = 1;
      sendResponse(true);
      return;
    }

    // Receive one viewport slice
    if (msg.type === "PS_SLICE") {
      const { index, dataUrl, x, y, viewportCssW, viewportCssH, dpr, masks } = msg.payload;
      (async () => {
        const bmp = await dataUrlToBitmap(dataUrl);
        session.dpr = dpr || session.dpr || 1;

        session.slices.push({
          index,
          img: bmp,
          x: Math.round(x * dpr),
          y: Math.round(y * dpr),
          w: Math.round(viewportCssW * dpr),
          h: Math.round(viewportCssH * dpr),
          masks: (masks || []).map(m => ({
            x: Math.round(m.x * dpr),
            y: Math.round(m.y * dpr),
            w: Math.round(m.w * dpr),
            h: Math.round(m.h * dpr)
          }))
        });

        sendResponse(true);
      })();
      return true; // async
    }

    // Finalize full-page image
    if (msg.type === "PS_FINALIZE") {
      const { totalCssW, totalCssH, dpr, watermark, copy } = msg.payload;
      const W = Math.round(totalCssW * dpr);
      const H = Math.round(totalCssH * dpr);

      S = computeExportScale(W, H);
      const outW = Math.floor(W * S);
      const outH = Math.floor(H * S);

      ensureCanvas(outW, outH);
      // Solid background helps hide any sub-pixel artifacts on some GPUs
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, outW, outH);

      const sorted = session.slices.sort((a, b) => a.index - b.index);
      for (let i = 0; i < sorted.length; i++) {
        drawSlice(sorted[i], i === 0);
        sorted[i].img.close?.();
      }

      drawWatermarkIfAny(watermark);

      if (copy) {
        canvas.toBlob(async (blob) => {
          try {
            await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
            chrome.runtime.sendMessage({ type: "PS_COPIED" });
          } catch (e) {
            // swallow; background has a second clipboard path if needed
            console.warn("Offscreen clipboard failed:", e);
          }
        }, "image/png");
      }

      const dataUrl = canvas.toDataURL("image/png");
      const ts = new Date().toISOString().replace(/[:.]/g, "");
      const fileName = `PageSnap_${ts}.png`;
      sendResponse({ dataUrl, fileName, widthPx: canvas.width, heightPx: canvas.height });
      return true;
    }

    // Viewport one-shot compose
    if (msg.type === "PS_VIEWPORT_SLICE") {
      const { dataUrl, viewportCssW, viewportCssH, dpr, masks } = msg.payload;
      session.mode = "viewport";
      (async () => {
        const bmp = await dataUrlToBitmap(dataUrl);
        const w = Math.round(viewportCssW * dpr);
        const h = Math.round(viewportCssH * dpr);

        S = computeExportScale(w, h);
        ensureCanvas(Math.floor(w * S), Math.floor(h * S));
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        // Build a fake slice object so we can reuse drawSlice
        const slice = {
          img: bmp,
          x: 0, y: 0, w, h,
          masks: (masks || []).map(m => ({
            x: Math.round(m.x * dpr),
            y: Math.round(m.y * dpr),
            w: Math.round(m.w * dpr),
            h: Math.round(m.h * dpr)
          }))
        };
        drawSlice(slice, true);
        slice.img.close?.();

        sendResponse(true);
      })();
      return true; // async
    }

    if (msg.type === "PS_VIEWPORT_FINALIZE") {
      const { watermark, copy } = msg.payload;

      drawWatermarkIfAny(watermark);

      if (copy) {
        canvas.toBlob(async (blob) => {
          try {
            await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
            chrome.runtime.sendMessage({ type: "PS_COPIED" });
          } catch (e) {
            console.warn("Offscreen clipboard failed:", e);
          }
        }, "image/png");
      }

      const dataUrl = canvas.toDataURL("image/png");
      const ts = new Date().toISOString().replace(/[:.]/g, "");
      const fileName = `PageSnap_viewport_${ts}.png`;
      sendResponse({ dataUrl, fileName, widthPx: canvas.width, heightPx: canvas.height });
      return true;
    }

    // Provide raw pixels for the background's chrome.clipboard.setImageData path
    if (msg.type === "PS_GET_IMAGEDATA") {
      const w = canvas?.width || 0;
      const h = canvas?.height || 0;
      const imageData = w && h ? ctx.getImageData(0, 0, w, h) : null;
      sendResponse({ imageData, w, h });
      return true;
    }

    if (msg.type === "PS_RESET") {
      session = null;
      S = 1;
      sendResponse(true);
      return;
    }
  });
}
