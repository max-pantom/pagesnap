const tmplInput = document.getElementById('tmpl');
const wmInput = document.getElementById('wm');
const acInput = document.getElementById('ac');
const preview = document.getElementById('preview');

const DEFAULT_TMPL = '{host}_{yyyy}-{mm}-{dd}_{width}x{height}';

function pad(n) { return String(n).padStart(2, '0'); }
function makePreview(template) {
  const d = new Date();
  const map = {
    '{title}': 'Example Page Title',
    '{host}': 'example.com',
    '{yyyy}': d.getFullYear(),
    '{mm}': pad(d.getMonth() + 1),
    '{dd}': pad(d.getDate()),
    '{hh}': pad(d.getHours()),
    '{min}': pad(d.getMinutes()),
    '{width}': 1440,
    '{height}': 900
  };
  return template.replace(/\{.*?\}/g, t => map[t] || t);
}

async function load() {
  const { filenameTemplate = DEFAULT_TMPL, showWatermark = false, copyOnCapture = false } =
    await chrome.storage.sync.get(['filenameTemplate', 'showWatermark', 'copyOnCapture']);
  tmplInput.value = filenameTemplate;
  wmInput.checked = !!showWatermark;
  acInput.checked = !!copyOnCapture;
  preview.textContent = makePreview(filenameTemplate);
}

async function save() {
  const filenameTemplate = tmplInput.value.trim() || DEFAULT_TMPL;
  const showWatermark = wmInput.checked;
  const copyOnCapture = acInput.checked;
  await chrome.storage.sync.set({ filenameTemplate, showWatermark, copyOnCapture });
  preview.textContent = makePreview(filenameTemplate);
}

tmplInput.addEventListener('input', () => { save().catch(console.error); });
wmInput.addEventListener('change', () => { save().catch(console.error); });
acInput.addEventListener('change', () => { save().catch(console.error); });

load().catch(console.error);
