// background.js — adds auto copy on capture and popup hooks

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

let running = false;

const BASE_CAPTURE_INTERVAL_MS = 700;
let nextAllowedCaptureAt = 0;
const now = () => Date.now();

async function throttledCapture(windowId) {
  const wait = Math.max(0, nextAllowedCaptureAt - now());
  if (wait > 0) await sleep(wait);

  let attempt = 0;
  let interval = BASE_CAPTURE_INTERVAL_MS;

  while (true) {
    try {
      const url = await chrome.tabs.captureVisibleTab(windowId, { format: "png" });
      nextAllowedCaptureAt = now() + interval;
      return url;
    } catch (e) {
      const msg = String(e?.message || e);
      if (msg.includes("MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND")) {
        attempt += 1;
        interval = Math.min(2000, Math.round(interval * 1.5));
        nextAllowedCaptureAt = now() + interval;
        if (attempt <= 5) { await sleep(interval); continue; }
      }
      throw e;
    }
  }
}

async function ensureOffscreen() {
  try {
    await chrome.offscreen.createDocument({
      url: "offscreen.html",
      reasons: ["BLOBS"],
      justification: "Stitch screenshots into a single image"
    });
  } catch (_) {}
}

async function ensureContent(tabId) {
  await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
  for (let i = 0; i < 10; i++) {
    try {
      const ok = await chrome.tabs.sendMessage(tabId, { type: "PS_PING" });
      if (ok) return;
    } catch {}
    await sleep(80);
  }
  throw new Error("content script not responding");
}

function formatFilename(template, meta) {
  const pad = n => String(n).padStart(2, '0');
  const d = new Date();
  const map = {
    '{title}': (meta.title || '').replace(/[\\/:*?"<>|]/g, '_'),
    '{host}': meta.host || '',
    '{yyyy}': d.getFullYear(),
    '{mm}': pad(d.getMonth() + 1),
    '{dd}': pad(d.getDate()),
    '{hh}': pad(d.getHours()),
    '{min}': pad(d.getMinutes()),
    '{width}': meta.width,
    '{height}': meta.height
  };
  return template.replace(/\{.*?\}/g, t => map[t] || t);
}

// popup to background commands
chrome.runtime.onMessage.addListener(async (msg, sender, sendResponse) => {
  if (msg?.type === "PS_POPUP_CAPTURE") {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id || !tab.windowId) { sendResponse(false); return; }
    if (msg.mode === "full") await captureFullPage(tab, { copy: false });
    if (msg.mode === "viewport") await captureViewport(tab, { copy: false });
    if (msg.mode === "copy-full") await captureFullPage(tab, { copy: true });
    if (msg.mode === "copy-viewport") await captureViewport(tab, { copy: true });
    sendResponse(true);
    return true;
  }
});

chrome.commands.onCommand.addListener(async (cmd) => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !tab.windowId) return;
  if (cmd === "capture-full-page") await captureFullPage(tab, { copy: false });
  if (cmd === "capture-viewport") await captureViewport(tab, { copy: false });
  if (cmd === "copy-full-page") await captureFullPage(tab, { copy: true });
  if (cmd === "copy-viewport") await captureViewport(tab, { copy: true });
});

chrome.action.onClicked.addListener(async (tab) => {
  if (!tab?.id || !tab.windowId) return;
  await captureFullPage(tab, { copy: false });
});

async function maybeAutoCopy() {
  const { copyOnCapture = false } = await chrome.storage.sync.get(["copyOnCapture"]);
  return !!copyOnCapture;
}

async function doCopyFromOffscreen() {
  const { imageData } = await chrome.runtime.sendMessage({ type: "PS_GET_IMAGEDATA" });
  if (!imageData) throw new Error("no ImageData");
  await new Promise((resolve, reject) => {
    chrome.clipboard.setImageData(imageData, "png", () => {
      const err = chrome.runtime.lastError;
      if (err) reject(err); else resolve();
    });
  });
}

// core flows
async function captureFullPage(tab, { copy }) {
  if (running) return;
  running = true;
  try {
    await ensureOffscreen();
    await ensureContent(tab.id);

    await chrome.runtime.sendMessage({ type: "PS_INIT" });
    const plan = await chrome.tabs.sendMessage(tab.id, { type: "PS_PLAN" });
    if (!plan || !plan.steps) throw new Error("no capture plan");

    for (let i = 0; i < plan.steps.length; i++) {
      const step = plan.steps[i];
      await chrome.tabs.sendMessage(tab.id, { type: "PS_SCROLL_TO", y: step.y });
      await sleep(step.waitMs);
      const masks = await chrome.tabs.sendMessage(tab.id, { type: "PS_FIXED_MASKS" });
      const dataUrl = await throttledCapture(tab.windowId);
      await chrome.runtime.sendMessage({
        type: "PS_SLICE",
        payload: {
          index: i, dataUrl, x: 0, y: step.canvasY,
          viewportCssW: plan.viewportCssW, viewportCssH: plan.viewportCssH,
          dpr: plan.dpr, masks
        }
      });
    }

    const { filenameTemplate = '{host}_{yyyy}-{mm}-{dd}_{width}x{height}', showWatermark = false } =
      await chrome.storage.sync.get(['filenameTemplate', 'showWatermark']);

    const finalize = await chrome.runtime.sendMessage({
      type: "PS_FINALIZE",
      payload: {
        totalCssW: plan.totalCssW,
        totalCssH: plan.totalCssH,
        dpr: plan.dpr,
        watermark: { enabled: !!showWatermark, text: new URL(tab.url).host + '  ' + new Date().toLocaleString() }
      }
    });

    const { dataUrl, fileName: fallbackName, widthPx, heightPx } = finalize;

    if (copy) {
      await doCopyFromOffscreen();
    } else {
      const computedName = formatFilename(filenameTemplate, {
        title: tab.title,
        host: new URL(tab.url).host,
        width: widthPx,
        height: heightPx
      }) + '.png';
      await chrome.downloads.download({ url: dataUrl, filename: computedName || fallbackName, saveAs: true });
      if (await maybeAutoCopy()) await doCopyFromOffscreen();
    }

    await chrome.runtime.sendMessage({ type: "PS_RESET" });
  } finally {
    running = false;
  }
}

async function captureViewport(tab, { copy }) {
  await ensureOffscreen();
  await ensureContent(tab.id);

  const plan = await chrome.tabs.sendMessage(tab.id, { type: "PS_VIEWPORT_DIMENSIONS" });
  await chrome.runtime.sendMessage({ type: "PS_INIT" });

  const masks = await chrome.tabs.sendMessage(tab.id, { type: "PS_FIXED_MASKS" });
  const dataUrl = await throttledCapture(tab.windowId);

  await chrome.runtime.sendMessage({
    type: "PS_VIEWPORT_SLICE",
    payload: { dataUrl, viewportCssW: plan.viewportCssW, viewportCssH: plan.viewportCssH, dpr: plan.dpr, masks }
  });

  const { filenameTemplate = '{host}_{yyyy}-{mm}-{dd}_{width}x{height}', showWatermark = false } =
    await chrome.storage.sync.get(['filenameTemplate', 'showWatermark']);

  const finalize = await chrome.runtime.sendMessage({
    type: "PS_VIEWPORT_FINALIZE",
    payload: {
      viewportCssW: plan.viewportCssW,
      viewportCssH: plan.viewportCssH,
      dpr: plan.dpr,
      watermark: { enabled: !!showWatermark, text: new URL(tab.url).host + '  ' + new Date().toLocaleString() }
    }
  });

  const { dataUrl: outUrl, fileName: fallbackName, widthPx, heightPx } = finalize;

  if (copy) {
    await doCopyFromOffscreen();
  } else {
    const computedName = formatFilename(filenameTemplate, {
      title: tab.title,
      host: new URL(tab.url).host,
      width: widthPx,
      height: heightPx
    }) + '.png';
    await chrome.downloads.download({ url: outUrl, filename: computedName || fallbackName, saveAs: true });
    if (await maybeAutoCopy()) await doCopyFromOffscreen();
  }

  await chrome.runtime.sendMessage({ type: "PS_RESET" });
}
