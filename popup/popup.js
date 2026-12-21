const DEFAULTS = { enabled: true, mode: 'tiger', sensitivity: 5, holdMs: 700, manualToggle: 0 };
const $ = (id) => document.getElementById(id);
let settings = { ...DEFAULTS };
let modelOk = true;
let activeTabId = null;
let bestStatus = null;
let bestStatusAt = 0;
let pollTimer = null;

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
  if (!bestStatus || !bestStatus.detectorReady) {
    showCalib({ state: 'failed', reason: !modelOk ? 'Model missing. Run node scripts/setup.js.' : 'Turn your camera on in a meeting tab first.' });
    return;
  }
  chrome.storage.local.remove('calibStatus');
  chrome.storage.local.set({ calibrate: { id: Date.now() } });
  showCalib({ state: 'countdown', left: 3 });
});

function showCalib(s) {
  const el = $('calibStatus');
  if (s.state === 'countdown') el.textContent = `Pose in ${s.left}…`;
  else if (s.state === 'capturing') el.textContent = s.target ? `Hold still (${s.count || 0}/${s.target})…` : 'Hold still, recording…';
  else if (s.state === 'done') {
    const q = s.quality ? `, ${s.quality}` : '';
    el.textContent = `Saved (${s.hands} hand${s.hands > 1 ? 's' : ''}${q}).`;
    settings.mode = 'custom';
    render();
    save();
  } else if (s.state === 'failed') el.textContent = s.reason || 'Calibration failed.';
  else if (s.state === 'saved') el.textContent = 'A calibrated sign is saved.';
}

chrome.storage.onChanged.addListener((c, area) => {
  if (area === 'local' && c.calibStatus && c.calibStatus.newValue) showCalib(c.calibStatus.newValue);
});

/* ---------- live detection status ---------- */
function renderStatus(st) {
  const dot = $('statusDot');
  const badge = $('readyBadge');
  const confBar = $('stConfBar');
  const thrMark = $('stThrMark');
  const holdBar = $('stHoldBar');

  if (!modelOk) {
    dot.className = 'dot dot-err';
    $('statusHeadline').textContent = 'Detector unavailable';
    badge.className = 'badge badge-err';
    badge.textContent = 'Model missing';
    $('stCamera').textContent = st && st.cameraActive ? 'Active' : 'Inactive';
    $('stModel').textContent = 'Missing';
    $('stHands').textContent = '0';
    $('stMatch').textContent = 'Unavailable';
    $('stConf').textContent = '0%';
    $('stHold').textContent = '0%';
    confBar.style.width = '0%';
    holdBar.style.width = '0%';
    $('stMeta').textContent = 'Run node scripts/setup.js and reload the extension.';
    return;
  }

  if (!st) {
    dot.className = 'dot dot-idle';
    $('statusHeadline').textContent = 'Waiting for camera';
    badge.className = 'badge';
    badge.textContent = 'Standby';
    $('stCamera').textContent = 'Inactive';
    $('stModel').textContent = 'Ready (local)';
    $('stHands').textContent = '0';
    $('stMatch').textContent = 'Waiting';
    $('stConf').textContent = '0%';
    $('stHold').textContent = '0%';
    confBar.style.width = '0%';
    thrMark.style.left = '70%';
    holdBar.style.width = '0%';
    $('stMeta').textContent = 'Open a supported meeting tab and turn your camera on.';
    return;
  }

  // Status dot & headline
  if (st.detectorState === 'missing' || st.detectorState === 'error') {
    dot.className = 'dot dot-err';
    badge.className = 'badge badge-err';
    badge.textContent = 'Unavailable';
  } else if (st.detectorReady && st.cameraActive && st.enabled) {
    if (st.gesturePhase === 'triggered') {
      dot.className = 'dot dot-hit';
      badge.className = 'badge badge-ok';
      badge.textContent = 'Triggered';
    } else if (st.gesturePhase === 'holding') {
      dot.className = 'dot dot-hold';
      badge.className = 'badge badge-ok';
      badge.textContent = 'Ready';
    } else {
      dot.className = 'dot dot-ok';
      badge.className = 'badge badge-ok';
      badge.textContent = 'Ready';
    }
  } else if (st.detectorState === 'loading') {
    dot.className = 'dot dot-hold';
    badge.className = 'badge';
    badge.textContent = 'Loading';
  } else {
    dot.className = 'dot dot-idle';
    badge.className = 'badge';
    badge.textContent = st.enabled ? 'Standby' : 'Paused';
  }

  $('statusHeadline').textContent = st.statusLabel || 'Waiting for hands';
  $('stCamera').textContent = st.cameraActive ? (st.cameraMuted ? 'Paused' : 'Active') : 'Inactive';

  const modelText =
    st.detectorState === 'ready' ? (st.delegate ? `Ready (${st.delegate})` : 'Ready') :
    st.detectorState === 'loading' ? 'Loading…' :
    st.detectorState === 'missing' ? 'Missing' :
    st.detectorState === 'error' ? 'Error' :
    'Standby';
  $('stModel').textContent = modelText;

  const hLabel = st.hands > 0 && Array.isArray(st.handedness) && st.handedness.length
    ? `${st.hands} (${st.handedness.map((x) => x[0]).join('/')})`
    : String(st.hands || 0);
  $('stHands').textContent = hLabel;

  let matchText = 'Waiting';
  if (st.detectorState === 'missing' || st.detectorState === 'error') matchText = 'Unavailable';
  else if (!st.cameraActive) matchText = 'Waiting';
  else if (!st.enabled) matchText = 'Paused';
  else if (st.gesturePhase === 'triggered') matchText = 'Recognised';
  else if (st.gesturePhase === 'releasing') matchText = 'Release pose';
  else if (st.gesturePhase === 'holding') matchText = 'Holding';
  else if (st.hands === 0) matchText = 'No hands';
  else if (st.reason === 'no_template') matchText = 'Not calibrated';
  else if (st.hands === 1 && st.reason === 'one_hand') matchText = 'Need 2 hands';
  else if (st.reason === 'hands_apart') matchText = 'Bring hands closer';
  else matchText = 'No match';
  $('stMatch').textContent = matchText;

  const confPct = Math.round((st.smoothedConfidence != null ? st.smoothedConfidence : st.confidence || 0) * 100);
  const thrPct = Math.round((st.threshold || 0.7) * 100);
  const holdPct = Math.round((st.holdProgress || 0) * 100);

  $('stConf').textContent = `${confPct}% (thr ${thrPct}%)`;
  confBar.style.width = `${Math.min(100, Math.max(0, confPct))}%`;
  confBar.className = confPct >= thrPct ? 'meter-fill meter-hit' : 'meter-fill';
  thrMark.style.left = `${Math.min(100, Math.max(0, thrPct))}%`;

  $('stHold').textContent = `${holdPct}%`;
  holdBar.style.width = `${Math.min(100, Math.max(0, holdPct))}%`;

  if (st.detectorError) {
    $('stMeta').textContent = st.detectorError;
  } else if (st.cameraActive) {
    const parts = [];
    parts.push(`State: ${st.vanishState || 'visible'}`);
    if (st.detectFps > 0) parts.push(`${st.detectFps} det/s`);
    if (st.inferenceMs > 0) parts.push(`${st.inferenceMs} ms`);
    $('stMeta').textContent = parts.join(' · ');
  } else {
    $('stMeta').textContent = 'Open a supported meeting tab and turn your camera on.';
  }
}

function statusPriority(s) {
  if (!s) return 0;
  if (s.cameraActive && s.detectorReady) return 4;
  if (s.cameraActive) return 3;
  if (s.detectorState === 'missing' || s.detectorState === 'error') return 2;
  return 1;
}

chrome.runtime.onMessage.addListener((msg) => {
  if (!msg || msg.type !== 'itachi-status' || !msg.status) return;
  const incoming = msg.status;
  const now = Date.now();
  const stale = now - bestStatusAt > 1500;
  if (!bestStatus || stale || statusPriority(incoming) >= statusPriority(bestStatus)) {
    bestStatus = incoming;
    bestStatusAt = now;
    renderStatus(bestStatus);
  }
});

function pollActiveTab() {
  if (activeTabId == null) return;
  try {
    chrome.tabs.sendMessage(activeTabId, { type: 'itachi-poll-status' }, () => {
      // Ignore tabs without our content script (e.g. chrome:// or non-meeting sites).
      void chrome.runtime.lastError;
    });
  } catch (_) {}
  if (bestStatus && Date.now() - bestStatusAt > 2500) {
    bestStatus = null;
    renderStatus(null);
  }
}

async function initStatusPolling() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab && typeof tab.id === 'number') {
      activeTabId = tab.id;
      pollActiveTab();
      pollTimer = setInterval(pollActiveTab, 200);
    }
  } catch (_) {}
}

window.addEventListener('unload', () => {
  if (pollTimer) clearInterval(pollTimer);
});

fetch(chrome.runtime.getURL('models/hand_landmarker.task'), { method: 'HEAD' })
  .then((r) => {
    if (!r.ok) throw 0;
    modelOk = true;
    renderStatus(bestStatus);
  })
  .catch(() => {
    modelOk = false;
    $('modelWarning').hidden = false;
    renderStatus(bestStatus);
  });

renderStatus(null);
initStatusPolling();
