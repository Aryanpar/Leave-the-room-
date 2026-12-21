// Runs inside an extension-origin iframe so MediaPipe's WASM is not blocked by the meeting site's CSP.
// Receives downscaled camera frames from the page, runs local MediaPipe Hand Landmarker inference,
// and returns continuous match confidence, hand count, and diagnostics.
import { FilesetResolver, HandLandmarker } from '../lib/vision_bundle.mjs';
import {
  prepareHand,
  removeDuplicateHands,
  scorePreset,
  scoreCustom,
  extractSignature,
  buildTemplate
} from './gesture-math.js';

const DEFAULTS = { enabled: true, mode: 'tiger', sensitivity: 5, holdMs: 700 };
const MODEL_PATH = 'models/hand_landmarker.task';
const WASM_PATH = 'lib/wasm';
const INIT_TIMEOUT_MS = 20000;
const CALIB_TARGET_SAMPLES = 16;
const CALIB_COUNTDOWN_MS = 3000;
const CALIB_DEADLINE_MS = 28000;

let settings = { ...DEFAULTS };
let template = null;
let calib = null;
let landmarker = null;
let activeDelegate = null;
let modelStatus = 'loading'; // 'loading' | 'ready' | 'missing' | 'error'
let initError = null;
let busy = false;
let lastTs = 0;
let consecutiveErrors = 0;
let switchingDelegate = false;

const post = (msg) => {
  try {
    window.parent.postMessage({ itachi: true, ...msg }, '*');
  } catch (_) {}
};

function closeBitmap(bmp) {
  if (bmp && typeof bmp.close === 'function') {
    try { bmp.close(); } catch (_) {}
  }
}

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

const setCalibStatus = (s) => chrome.storage.local.set({ calibStatus: { ...s, at: Date.now() } });

/* ---------- calibration ---------- */
function startCalibration() {
  if (modelStatus !== 'ready' || !landmarker) {
    setCalibStatus({
      state: 'failed',
      reason: modelStatus === 'missing'
        ? 'Hand model is missing. Run node scripts/setup.js and reload the extension.'
        : 'Detector is not ready yet. Wait a moment and try again.'
    });
    return;
  }
  const now = performance.now();
  calib = {
    start: now,
    countdown: CALIB_COUNTDOWN_MS,
    deadline: now + CALIB_DEADLINE_MS,
    samples: [],
    expectedCount: 0,
    mismatchStreak: 0,
    lastShown: -1,
    lastProgress: -1,
    rejectedFrames: 0
  };
  setCalibStatus({ state: 'countdown', left: 3 });
}

function feedCalibration(strictHands) {
  const now = performance.now();
  const elapsed = now - calib.start;

  if (now > calib.deadline) {
    const hadAny = calib.samples.length > 0;
    calib = null;
    setCalibStatus({
      state: 'failed',
      reason: hadAny
        ? 'Timed out before capturing enough steady frames. Hold your pose clearly in good light and try again.'
        : 'No clear hands detected. Keep your pose in front of the camera and try again.'
    });
    return { active: false, phase: 'failed' };
  }

  if (elapsed < calib.countdown) {
    const left = Math.ceil((calib.countdown - elapsed) / 1000);
    if (left !== calib.lastShown) {
      calib.lastShown = left;
      setCalibStatus({ state: 'countdown', left });
    }
    return { active: true, phase: 'countdown', left };
  }

  if (calib.lastShown !== 0) {
    calib.lastShown = 0;
    setCalibStatus({ state: 'capturing', count: 0, target: CALIB_TARGET_SAMPLES });
  }

  if (!strictHands.length) {
    calib.rejectedFrames++;
    return { active: true, phase: 'capturing', count: calib.samples.length, target: CALIB_TARGET_SAMPLES };
  }

  const sig = extractSignature(strictHands);
  if (!sig) {
    calib.rejectedFrames++;
    return { active: true, phase: 'capturing', count: calib.samples.length, target: CALIB_TARGET_SAMPLES };
  }

  const hCount = sig.hands.length;
  if (calib.expectedCount === 0) {
    calib.expectedCount = hCount;
  } else if (hCount !== calib.expectedCount) {
    // Ignore transient dropped/extra hand frames instead of wiping valid samples.
    calib.mismatchStreak++;
    if (calib.mismatchStreak >= 6) {
      calib.expectedCount = hCount;
      calib.samples = [sig];
      calib.mismatchStreak = 0;
      calib.lastProgress = 1;
      setCalibStatus({ state: 'capturing', count: 1, target: CALIB_TARGET_SAMPLES });
    }
    return { active: true, phase: 'capturing', count: calib.samples.length, target: CALIB_TARGET_SAMPLES };
  }

  calib.mismatchStreak = 0;
  calib.samples.push(sig);

  if (calib.samples.length !== calib.lastProgress) {
    calib.lastProgress = calib.samples.length;
    setCalibStatus({ state: 'capturing', count: calib.samples.length, target: CALIB_TARGET_SAMPLES });
  }

  if (calib.samples.length >= CALIB_TARGET_SAMPLES) {
    const built = buildTemplate(calib.samples);
    calib = null;
    if (!built.ok) {
      setCalibStatus({ state: 'failed', reason: built.reason });
      return { active: false, phase: 'failed' };
    }
    chrome.storage.local.set({ template: built.template });
    setCalibStatus({
      state: 'done',
      hands: built.template.hands.length,
      quality: built.quality,
      consistency: Number(built.consistency.toFixed(2))
    });
    return { active: false, phase: 'done' };
  }

  return { active: true, phase: 'capturing', count: calib.samples.length, target: CALIB_TARGET_SAMPLES };
}

/* ---------- model verification & initialization ---------- */
function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms} ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function verifyModelAsset() {
  const url = chrome.runtime.getURL(MODEL_PATH);
  let res;
  try {
    res = await fetch(url, { method: 'HEAD' });
  } catch (err) {
    throw Object.assign(
      new Error(`Hand model (${MODEL_PATH}) could not be loaded. Run \`node scripts/setup.js\` and reload the extension.`),
      { code: 'MODEL_MISSING', cause: err }
    );
  }
  if (!res.ok) {
    throw Object.assign(
      new Error(`Hand model (${MODEL_PATH}) not found (HTTP ${res.status}). Run \`node scripts/setup.js\` and reload the extension.`),
      { code: 'MODEL_MISSING' }
    );
  }
  const lenHeader = res.headers.get('content-length');
  if (lenHeader !== null && Number(lenHeader) < 100000) {
    throw Object.assign(
      new Error(`Hand model (${MODEL_PATH}) appears incomplete (${lenHeader} bytes). Re-run \`node scripts/setup.js\`.`),
      { code: 'MODEL_MISSING' }
    );
  }
  return url;
}

async function createLandmarker(delegate, modelUrl) {
  const wasmUrl = chrome.runtime.getURL(WASM_PATH);
  const fileset = await withTimeout(
    FilesetResolver.forVisionTasks(wasmUrl),
    INIT_TIMEOUT_MS,
    'WASM fileset load'
  );
  return withTimeout(
    HandLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: modelUrl, delegate },
      runningMode: 'VIDEO',
      numHands: 2,
      // Slightly forgiving detector thresholds reduce dropouts during hand overlap;
      // geometric multi-feature scoring + temporal hold prevent false triggers.
      minHandDetectionConfidence: 0.40,
      minHandPresenceConfidence: 0.35,
      minTrackingConfidence: 0.35
    }),
    INIT_TIMEOUT_MS,
    `HandLandmarker (${delegate}) init`
  );
}

async function initLandmarker() {
  modelStatus = 'loading';
  initError = null;

  const modelUrl = await verifyModelAsset();
  try {
    landmarker = await createLandmarker('GPU', modelUrl);
    activeDelegate = 'GPU';
  } catch (gpuErr) {
    console.warn('[Itachi Vanish] GPU delegate failed, falling back to CPU:', gpuErr);
    landmarker = await createLandmarker('CPU', modelUrl);
    activeDelegate = 'CPU';
  }
  modelStatus = 'ready';
  consecutiveErrors = 0;
  lastTs = 0;
  post({ t: 'ready', delegate: activeDelegate, modelStatus });
}

async function fallbackToCpu() {
  if (switchingDelegate || activeDelegate === 'CPU') return;
  switchingDelegate = true;
  console.warn('[Itachi Vanish] Switching MediaPipe delegate from GPU to CPU after repeated errors.');
  try {
    if (landmarker && typeof landmarker.close === 'function') {
      try { landmarker.close(); } catch (_) {}
    }
    landmarker = null;
    const modelUrl = chrome.runtime.getURL(MODEL_PATH);
    landmarker = await createLandmarker('CPU', modelUrl);
    activeDelegate = 'CPU';
    modelStatus = 'ready';
    consecutiveErrors = 0;
    lastTs = 0;
    post({ t: 'ready', delegate: activeDelegate, modelStatus, fallback: true });
  } catch (err) {
    modelStatus = 'error';
    initError = String(err && err.message || err);
    post({ t: 'error', code: 'INIT_FAILED', message: initError, modelStatus });
  } finally {
    switchingDelegate = false;
  }
}

/* ---------- frame handling ---------- */
function extractHandsFromResult(res, w, h, strict = false) {
  const normList = res && res.landmarks ? res.landmarks : [];
  const worldList = res && res.worldLandmarks ? res.worldLandmarks : [];
  const handedList = res && (res.handednesses || res.handedness) ? (res.handednesses || res.handedness) : [];

  const hands = [];
  for (let i = 0; i < normList.length; i++) {
    const hd = handedList[i] && handedList[i][0] ? handedList[i][0] : null;
    const prepared = prepareHand(normList[i], worldList[i] || null, hd, w, h, { strict });
    if (prepared) hands.push(prepared);
  }
  return removeDuplicateHands(hands);
}

function handleFrame(data) {
  const { id, bitmap } = data;
  if (!landmarker || busy || switchingDelegate) {
    closeBitmap(bitmap);
    post({
      t: 'result',
      id,
      skipped: true,
      match: false,
      confidence: 0,
      threshold: 0,
      hands: 0,
      delegate: activeDelegate,
      modelStatus
    });
    return;
  }

  if (!bitmap || !bitmap.width || !bitmap.height) {
    closeBitmap(bitmap);
    post({
      t: 'result',
      id,
      skipped: true,
      match: false,
      confidence: 0,
      threshold: 0,
      hands: 0,
      delegate: activeDelegate,
      modelStatus
    });
    return;
  }

  busy = true;
  const tStart = performance.now();
  let hands = [];
  let strictHands = [];
  let res = null;
  const w = bitmap.width;
  const h = bitmap.height;

  try {
    const ts = Math.max(tStart, lastTs + 1);
    lastTs = ts;
    res = landmarker.detectForVideo(bitmap, ts);
    consecutiveErrors = 0;
    hands = extractHandsFromResult(res, w, h, false);
    if (calib) strictHands = extractHandsFromResult(res, w, h, true);
  } catch (err) {
    consecutiveErrors++;
    console.warn('[Itachi Vanish] detect failed', err);
    if (consecutiveErrors >= 4 && activeDelegate === 'GPU') {
      // Schedule async fallback without blocking current reply.
      setTimeout(() => fallbackToCpu(), 0);
    }
  } finally {
    closeBitmap(bitmap);
    busy = false;
  }

  const inferenceMs = Math.round(performance.now() - tStart);
  let score = { match: false, confidence: 0, threshold: 0, reason: 'no_hands' };
  let calibInfo = null;

  if (calib) {
    calibInfo = feedCalibration(strictHands);
    score = {
      match: false,
      confidence: 0,
      threshold: 0,
      reason: calibInfo.phase === 'countdown' ? 'calibrating' : 'capturing'
    };
  } else if (settings.mode === 'custom') {
    score = scoreCustom(hands, template, settings.sensitivity);
  } else {
    score = scorePreset(hands, settings.sensitivity);
  }

  const handedness = hands.map((hd) => hd.handedness || '').filter(Boolean);
  post({
    t: 'result',
    id,
    match: Boolean(score.match),
    confidence: Number((score.confidence || 0).toFixed(3)),
    threshold: Number((score.threshold || 0).toFixed(3)),
    reason: score.reason || '',
    hands: hands.length,
    handedness,
    hasWorldLandmarks: hands.some((hd) => hd.useWorld),
    mode: settings.mode,
    inferenceMs,
    delegate: activeDelegate,
    modelStatus,
    calib: calibInfo
  });
}

window.addEventListener('message', (e) => {
  if (e.source !== window.parent || !e.data || !e.data.itachi) return;
  const d = e.data;
  if (d.t === 'frame') {
    handleFrame(d);
  } else if (d.t === 'ping') {
    post({
      t: 'pong',
      id: d.id,
      modelStatus,
      delegate: activeDelegate,
      ready: modelStatus === 'ready' && Boolean(landmarker),
      error: initError
    });
  }
});

(async () => {
  try {
    await loadStorage();
    await initLandmarker();
  } catch (err) {
    const isMissing = err && err.code === 'MODEL_MISSING';
    modelStatus = isMissing ? 'missing' : 'error';
    initError = String(err && err.message || err);
    console.warn('[Itachi Vanish] detector failed to start:', initError);
    post({
      t: 'error',
      code: isMissing ? 'MODEL_MISSING' : 'INIT_FAILED',
      message: initError,
      modelStatus
    });
  }
})();
