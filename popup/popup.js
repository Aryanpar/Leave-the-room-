const DEFAULTS = { enabled: true, mode: 'tiger', sensitivity: 5, holdMs: 700, manualToggle: 0 };
const $ = (id) => document.getElementById(id);
let settings = { ...DEFAULTS };

const save = () => chrome.storage.local.set({ settings });
const render = () => {
  $('enabled').checked = settings.enabled;
  $('mode').value = settings.mode;
  $('sensitivity').value = settings.sensitivity;
  $('holdMs').value = settings.holdMs;
  $('sensOut').textContent = settings.sensitivity;
  $('holdOut').textContent = (settings.holdMs / 1000).toFixed(1) + ' s';
};

chrome.storage.local.get(['settings', 'template', 'calibStatus']).then((r) => {
  settings = { ...DEFAULTS, ...(r.settings || {}) };
  render();
  if (r.template && !r.calibStatus) showCalib({ state: 'saved' });
});

$('enabled').addEventListener('change', (e) => { settings.enabled = e.target.checked; save(); });
$('mode').addEventListener('change', (e) => { settings.mode = e.target.value; save(); });
$('sensitivity').addEventListener('input', (e) => { settings.sensitivity = +e.target.value; render(); save(); });
$('holdMs').addEventListener('input', (e) => { settings.holdMs = +e.target.value; render(); save(); });
$('toggle').addEventListener('click', () => { settings.manualToggle = (settings.manualToggle || 0) + 1; save(); });
$('calibrate').addEventListener('click', () => {
  chrome.storage.local.remove('calibStatus');
  chrome.storage.local.set({ calibrate: { id: Date.now() } });
  showCalib({ state: 'countdown', left: 3 });
});

function showCalib(s) {
  const el = $('calibStatus');
  if (s.state === 'countdown') el.textContent = `Pose in ${s.left}…`;
  else if (s.state === 'capturing') el.textContent = 'Hold still, recording…';
  else if (s.state === 'done') { el.textContent = `Saved (${s.hands} hand${s.hands > 1 ? 's' : ''}).`; settings.mode = 'custom'; render(); save(); }
  else if (s.state === 'failed') el.textContent = s.reason || 'Calibration failed.';
  else if (s.state === 'saved') el.textContent = 'A calibrated sign is saved.';
}
chrome.storage.onChanged.addListener((c, area) => {
  if (area === 'local' && c.calibStatus && c.calibStatus.newValue) showCalib(c.calibStatus.newValue);
});

fetch(chrome.runtime.getURL('models/hand_landmarker.task'), { method: 'HEAD' })
  .then((r) => { if (!r.ok) throw 0; })
  .catch(() => { $('modelWarning').hidden = false; });
