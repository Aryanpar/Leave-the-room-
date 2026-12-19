// Runs inside an extension-origin iframe so MediaPipe's WASM is not blocked by the meeting site's CSP.
// Receives downscaled camera frames from the page, returns whether the configured hand sign is present.
import { FilesetResolver, HandLandmarker } from '../lib/vision_bundle.mjs';

const DEFAULTS = { enabled: true, mode: 'tiger', sensitivity: 5, holdMs: 700 };
let settings = { ...DEFAULTS };
let template = null;      // calibrated pose, see signature()
let calib = null;         // active calibration session
let landmarker = null;

const post = (msg) => window.parent.postMessage({ itachi: true, ...msg }, '*');
const D = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

/* ---------- storage ---------- */
async function loadStorage() {
  const r = await chrome.storage.local.get(['settings', 'template']);
  settings = { ...DEFAULTS, ...(r.settings || {}) };
  template = r.template || null;
}
chrome.storage.onChanged.addListener((c, area) => {
  if (area !== 'local') return;
  if (c.settings) settings = { ...DEFAULTS, ...(c.settings.newValue || {}) };
  if (c.template) template = c.template.newValue || null;
  if (c.calibrate && c.calibrate.newValue) startCalibration();
});
const setStatus = (s) => chrome.storage.local.set({ calibStatus: { ...s, at: Date.now() } });

/* ---------- built-in preset: two-hand "seal" ---------- */
// Both hands up and close together, index + middle finger extended, ring + pinky curled.
// This is a placeholder for the real Itachi pose; use Calibrate in the popup to teach your own.
function fingerRatio(l, tip, pip) { return D(l[tip], l[0]) / Math.max(D(l[pip], l[0]), 1e-6); }

function analyzeHand(l) {
  const s = settings.sensitivity;
  const extMin = 1.22 - (s - 5) * 0.025;
  const curlMax = 1.0 + (s - 5) * 0.035;
  const maxAngle = 45 + (s - 5) * 7;
  const idx = fingerRatio(l, 8, 6), mid = fingerRatio(l, 12, 10);
  const ring = fingerRatio(l, 16, 14), pnk = fingerRatio(l, 20, 18);
  const v = { x: l[12].x - l[0].x, y: l[12].y - l[0].y };
  const angle = Math.abs(Math.atan2(v.x, -v.y) * 180 / Math.PI);
  const size = D(l[0], l[9]);
  const center = { x: (l[0].x + l[5].x + l[9].x + l[13].x + l[17].x) / 5, y: (l[0].y + l[5].y + l[9].y + l[13].y + l[17].y) / 5 };
  const ok = idx > extMin && mid > extMin && ring < curlMax && pnk < curlMax && angle < maxAngle;
  return { ok, size, center };
}

function matchPreset(hands) {
  if (hands.length !== 2) return false;
  const a = hands.map(analyzeHand);
  if (!a[0].ok || !a[1].ok) return false;
  const avg = (a[0].size + a[1].size) / 2;
  const together = D(a[0].center, a[1].center) < avg * (3.0 + (settings.sensitivity - 5) * 0.3);
  return together;
}

/* ---------- calibrated template ---------- */
function normHand(l) {
  const s = D(l[0], l[9]) || 1;
  return {
    pts: l.map((p) => [(p.x - l[0].x) / s, (p.y - l[0].y) / s]),
    cx: (l[0].x + l[5].x + l[9].x + l[13].x + l[17].x) / 5,
    cy: (l[0].y + l[5].y + l[9].y + l[13].y + l[17].y) / 5,
    size: s
  };
}
function signature(hands) {
  const n = hands.map(normHand).sort((a, b) => a.cx - b.cx);
  let rel = null;
  if (n.length === 2) {
    const avg = (n[0].size + n[1].size) / 2;
    rel = [(n[1].cx - n[0].cx) / avg, (n[1].cy - n[0].cy) / avg];
  }
  return { hands: n.map((h) => h.pts), rel };
}
function signatureDistance(a, b) {
  if (a.hands.length !== b.hands.length) return Infinity;
  let total = 0;
  for (let i = 0; i < a.hands.length; i++) {
    let sum = 0;
    for (let k = 0; k < 21; k++) sum += Math.hypot(a.hands[i][k][0] - b.hands[i][k][0], a.hands[i][k][1] - b.hands[i][k][1]);
    total += sum / 21;
  }
  let d = total / a.hands.length;
  if (a.rel && b.rel) d += Math.hypot(a.rel[0] - b.rel[0], a.rel[1] - b.rel[1]) * 0.12;
  return d;
}
function matchTemplate(hands) {
  if (!template || !hands.length) return false;
  const threshold = 0.30 + (settings.sensitivity - 5) * 0.04;
  return signatureDistance(signature(hands), template) < threshold;
}

/* ---------- calibration ---------- */
function startCalibration() {
  calib = { start: performance.now(), countdown: 3000, deadline: performance.now() + 25000, samples: [], lastShown: -1 };
  setStatus({ state: 'countdown', left: 3 });
}
function feedCalibration(hands) {
  const now = performance.now();
  const elapsed = now - calib.start;
  if (now > calib.deadline) { calib = null; setStatus({ state: 'failed', reason: 'No hands were seen. Keep the sign in view of the camera.' }); return; }
  if (elapsed < calib.countdown) {
    const left = Math.ceil((calib.countdown - elapsed) / 1000);
    if (left !== calib.lastShown) { calib.lastShown = left; setStatus({ state: 'countdown', left }); }
    return;
  }
  if (calib.lastShown !== 0) { calib.lastShown = 0; setStatus({ state: 'capturing' }); }
  if (!hands.length) return;
  const sig = signature(hands);
  if (calib.samples.length && calib.samples[0].hands.length !== sig.hands.length) { calib.samples = []; }
  calib.samples.push(sig);
  if (calib.samples.length >= 12) {
    const S = calib.samples, n = S.length, h = S[0].hands.length;
    const avgHands = [];
    for (let i = 0; i < h; i++) {
      avgHands.push(Array.from({ length: 21 }, (_, k) => [
        S.reduce((a, s) => a + s.hands[i][k][0], 0) / n,
        S.reduce((a, s) => a + s.hands[i][k][1], 0) / n
      ]));
    }
    const rel = h === 2 ? [S.reduce((a, s) => a + s.rel[0], 0) / n, S.reduce((a, s) => a + s.rel[1], 0) / n] : null;
    calib = null;
    chrome.storage.local.set({ template: { hands: avgHands, rel } });
    setStatus({ state: 'done', hands: h });
  }
}

/* ---------- detection ---------- */
async function createLandmarker(delegate) {
  const fileset = await FilesetResolver.forVisionTasks(chrome.runtime.getURL('lib/wasm'));
  return HandLandmarker.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: chrome.runtime.getURL('models/hand_landmarker.task'), delegate },
    runningMode: 'VIDEO',
    numHands: 2,
    minHandDetectionConfidence: 0.5,
    minHandPresenceConfidence: 0.5,
    minTrackingConfidence: 0.5
  });
}

let lastTs = 0;
async function handleFrame({ id, bitmap }) {
  let hands = [];
  try {
    const ts = Math.max(performance.now(), lastTs + 1);
    lastTs = ts;
    const res = landmarker.detectForVideo(bitmap, ts);
    const w = bitmap.width, h = bitmap.height;
    // Convert to pixel space so distances are not distorted by the aspect ratio.
    hands = (res.landmarks || []).map((l) => l.map((p) => ({ x: p.x * w, y: p.y * h })));
  } catch (err) {
    console.warn('[Itachi Vanish] detect failed', err);
  } finally {
    bitmap.close();
  }
  let match = false;
  if (calib) feedCalibration(hands);
  else if (settings.mode === 'custom') match = matchTemplate(hands);
  else match = matchPreset(hands);
  post({ t: 'result', id, match, hands: hands.length });
}

window.addEventListener('message', (e) => {
  if (e.source !== window.parent || !e.data || !e.data.itachi || e.data.t !== 'frame') return;
  if (!landmarker) { e.data.bitmap.close(); return post({ t: 'result', id: e.data.id, match: false, hands: 0 }); }
  handleFrame(e.data);
});

(async () => {
  try {
    await loadStorage();
    try { landmarker = await createLandmarker('GPU'); }
    catch (gpuErr) { console.warn('[Itachi Vanish] GPU delegate failed, using CPU', gpuErr); landmarker = await createLandmarker('CPU'); }
    post({ t: 'ready' });
  } catch (err) {
    console.warn('[Itachi Vanish] detector failed to start', err);
    post({ t: 'error', message: String(err && err.message || err) });
  }
})();
