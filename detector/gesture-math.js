// Pure, dependency-free gesture landmark analysis, preset matching, and calibrated template matching.
// Used by detector/detector.js and directly importable by Node tests.

export const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
export const clamp01 = (x) => clamp(x, 0, 1);
export const invLerp = (a, b, x) => clamp01((x - a) / (b - a));

// Smooth plateau scoring: 1 inside [fullLo, fullHi], linear decay to 0 at zeroLo / zeroHi.
export function scoreRange(x, fullLo, fullHi, zeroLo, zeroHi) {
  if (x >= fullLo && x <= fullHi) return 1;
  if (x < fullLo) return zeroLo === fullLo ? 0 : invLerp(zeroLo, fullLo, x);
  return zeroHi === fullHi ? 0 : invLerp(zeroHi, fullHi, x);
}

export const sub = (a, b) => [a.x - b.x, a.y - b.y, (a.z || 0) - (b.z || 0)];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0]
];
export const vecNorm = (v) => Math.hypot(v[0], v[1], v[2]);
export function normalizeVec(v) {
  const n = vecNorm(v);
  return n > 1e-6 ? [v[0] / n, v[1] / n, v[2] / n] : null;
}

export const dist2 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
export const dist3 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, (a.z || 0) - (b.z || 0));

export function angleDeg(a, b, c) {
  const u = sub(a, b);
  const v = sub(c, b);
  const denom = vecNorm(u) * vecNorm(v);
  if (denom < 1e-7) return 0;
  return (Math.acos(clamp(dot(u, v) / denom, -1, 1)) * 180) / Math.PI;
}

const PALM_IDXS = [0, 5, 9, 13, 17];
const KEY_IDXS = [0, 5, 8, 9, 12, 17, 20];
const FINGERS = [
  [1, 2, 3, 4],     // thumb
  [5, 6, 7, 8],     // index
  [9, 10, 11, 12],  // middle
  [13, 14, 15, 16], // ring
  [17, 18, 19, 20]  // pinky
];
const SPREAD_PAIRS = [
  [4, 8],
  [8, 12],
  [12, 16],
  [16, 20],
  [4, 12],
  [4, 17]
];

export function palmCenter2D(pts) {
  let x = 0, y = 0;
  for (const i of PALM_IDXS) { x += pts[i].x; y += pts[i].y; }
  return { x: x / PALM_IDXS.length, y: y / PALM_IDXS.length };
}

export function palmCenter3D(pts) {
  let x = 0, y = 0, z = 0;
  for (const i of PALM_IDXS) { x += pts[i].x; y += pts[i].y; z += pts[i].z || 0; }
  return { x: x / PALM_IDXS.length, y: y / PALM_IDXS.length, z: z / PALM_IDXS.length };
}

export function palmSize3D(pts) {
  // Blended wrist-to-MCP length is far more stable than wrist->middleMCP alone under pitch.
  const d5 = dist3(pts[0], pts[5]);
  const d9 = dist3(pts[0], pts[9]);
  const d13 = dist3(pts[0], pts[13]);
  return (d9 + 0.5 * d5 + 0.5 * d13) / 2;
}

export function palmSize2D(pts) {
  const d5 = dist2(pts[0], pts[5]);
  const d9 = dist2(pts[0], pts[9]);
  const d13 = dist2(pts[0], pts[13]);
  return (d9 + 0.5 * d5 + 0.5 * d13) / 2;
}

function minInterHandDist2D(aPts, bPts) {
  let best = Infinity;
  for (const i of KEY_IDXS) {
    for (const j of KEY_IDXS) {
      const d = dist2(aPts[i], bPts[j]);
      if (d < best) best = d;
    }
  }
  return best;
}

function hasValidPoints(pts) {
  if (!Array.isArray(pts) || pts.length !== 21) return false;
  for (let i = 0; i < 21; i++) {
    const p = pts[i];
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return false;
    if (p.z !== undefined && !Number.isFinite(p.z)) return false;
  }
  return true;
}

/**
 * Normalizes a raw MediaPipe detection entry into aspect-corrected image landmarks + 3D landmarks.
 * Image landmarks are in pixel space (x*w, y*h, z*w) so distances are undistorted by aspect ratio.
 */
export function prepareHand(normLandmarks, worldLandmarks, handedness, width, height, opts = {}) {
  if (!hasValidPoints(normLandmarks) || !width || !height) return null;

  const img = normLandmarks.map((p) => ({
    x: p.x * width,
    y: p.y * height,
    z: (p.z || 0) * width
  }));

  const pSize2D = palmSize2D(img);
  if (!Number.isFinite(pSize2D) || pSize2D < 1e-4) return null;

  const useWorld = hasValidPoints(worldLandmarks) && palmSize3D(worldLandmarks) > 1e-4;
  const g3 = useWorld
    ? worldLandmarks.map((p) => ({ x: p.x, y: p.y, z: p.z || 0 }))
    : img;

  const pSize3 = palmSize3D(g3);
  if (!Number.isFinite(pSize3) || pSize3 < 1e-4) return null;

  // Frame bounds check (count landmarks reasonably inside the image).
  let inside = 0;
  for (let i = 0; i < 21; i++) {
    const p = normLandmarks[i];
    if (p.x >= -0.06 && p.x <= 1.06 && p.y >= -0.06 && p.y <= 1.06) inside++;
  }

  const label = handedness && handedness.categoryName ? handedness.categoryName : '';
  const score = handedness && Number.isFinite(handedness.score) ? handedness.score : 1;

  if (opts.strict) {
    // Reject tiny, heavily clipped, or low-confidence hands during calibration.
    if (pSize2D < Math.max(16, height * 0.045)) return null;
    if (inside < 17) return null;
    if (score < 0.45) return null;
  }

  return {
    norm: normLandmarks,
    img,
    g3,
    useWorld,
    size2D: pSize2D,
    size3D: pSize3,
    center2D: palmCenter2D(img),
    center3D: palmCenter3D(g3),
    handedness: label,
    handednessScore: score,
    insideCount: inside
  };
}

export function removeDuplicateHands(hands) {
  if (hands.length < 2) return hands;
  const out = [hands[0]];
  for (let i = 1; i < hands.length; i++) {
    const h = hands[i];
    let dup = false;
    for (const kept of out) {
      const avg = (kept.size2D + h.size2D) / 2;
      const cDist = dist2(kept.center2D, h.center2D) / Math.max(avg, 1e-6);
      if (cDist < 0.14) {
        let tipSum = 0;
        for (const k of [4, 8, 12, 16, 20]) tipSum += dist2(kept.img[k], h.img[k]);
        if (tipSum / (5 * Math.max(avg, 1e-6)) < 0.18) {
          dup = true;
          break;
        }
      }
    }
    if (!dup) out.push(h);
  }
  return out;
}

/* ---------- thresholds ---------- */
export function getPresetThreshold(sensitivity = 5) {
  const s = clamp(Number(sensitivity) || 5, 1, 10);
  // s=1 -> 0.83 (strict), s=5 -> 0.70 (balanced), s=10 -> 0.54 (forgiving)
  return clamp(0.70 - (s - 5) * 0.032, 0.52, 0.84);
}

export function getCustomThreshold(sensitivity = 5) {
  const s = clamp(Number(sensitivity) || 5, 1, 10);
  // s=1 -> 0.81 (strict), s=5 -> 0.68 (balanced), s=10 -> 0.52 (forgiving)
  return clamp(0.68 - (s - 5) * 0.032, 0.50, 0.82);
}

/* ---------- built-in preset: two-hand "tiger" seal ---------- */
function fingerExtensionScore(hand, idx) {
  const [mcp, pip, dip, tip] = FINGERS[idx].map((k) => hand.g3[k]);
  const wrist = hand.g3[0];
  const pipAng = angleDeg(mcp, pip, dip);
  const dipAng = angleDeg(pip, dip, tip);
  const tipWristRatio = dist3(tip, wrist) / Math.max(dist3(pip, wrist), 1e-6);
  const tipMcpRatio = dist3(tip, mcp) / Math.max(hand.size3D, 1e-6);

  const sPip = invLerp(112, 164, pipAng);
  const sDip = invLerp(108, 158, dipAng);
  const sRatio = invLerp(1.06, 1.36, tipWristRatio);
  const sMcp = invLerp(0.50, 0.88, tipMcpRatio);

  return 0.36 * sPip + 0.20 * sDip + 0.24 * sRatio + 0.20 * sMcp;
}

function fingerCurlScore(hand, idx) {
  const [mcp, pip, dip, tip] = FINGERS[idx].map((k) => hand.g3[k]);
  const wrist = hand.g3[0];
  const pipAng = angleDeg(mcp, pip, dip);
  const dipAng = angleDeg(pip, dip, tip);
  const tipWristRatio = dist3(tip, wrist) / Math.max(dist3(pip, wrist), 1e-6);
  const tipPalmRatio = dist3(tip, hand.center3D) / Math.max(hand.size3D, 1e-6);

  const sPip = 1 - invLerp(78, 152, pipAng);
  const sDip = 1 - invLerp(88, 158, dipAng);
  const sRatio = 1 - invLerp(0.88, 1.24, tipWristRatio);
  const sPalm = 1 - invLerp(0.52, 1.20, tipPalmRatio);

  return 0.36 * sPip + 0.18 * sDip + 0.24 * sRatio + 0.22 * sPalm;
}

export function analyzePresetHand(hand) {
  const idxExt = fingerExtensionScore(hand, 1);
  const midExt = fingerExtensionScore(hand, 2);
  const ringCurl = fingerCurlScore(hand, 3);
  const pnkCurl = fingerCurlScore(hand, 4);

  // Index and middle should stay close together (avoids wide peace/V sign).
  const tipGap = dist3(hand.g3[8], hand.g3[12]) / Math.max(hand.size3D, 1e-6);
  const pipGap = dist3(hand.g3[6], hand.g3[10]) / Math.max(hand.size3D, 1e-6);
  const closeScore =
    0.7 * scoreRange(tipGap, 0, 0.44, 0, 0.94) +
    0.3 * scoreRange(pipGap, 0, 0.42, 0, 0.80);

  // Generous upright tolerance: hands may tilt up to ~65 deg cleanly.
  const vx = hand.img[9].x - hand.img[0].x;
  const vy = hand.img[9].y - hand.img[0].y;
  const tiltDeg = Math.abs((Math.atan2(vx, -vy) * 180) / Math.PI);
  const uprightScore = scoreRange(tiltDeg, 0, 65, 0, 145);

  const coreAvg = 0.29 * idxExt + 0.29 * midExt + 0.21 * ringCurl + 0.21 * pnkCurl;
  const minKey = Math.min(idxExt, midExt, ringCurl, pnkCurl);

  // Blend core average with weakest finger so an open palm / 3-finger pose cannot pass.
  const fingerScore = 0.65 * coreAvg + 0.35 * minKey;
  const score = clamp01(fingerScore * (0.62 + 0.38 * closeScore) * (0.72 + 0.28 * uprightScore));

  return {
    score,
    fingerScore,
    closeScore,
    uprightScore,
    tiltDeg,
    idxExt,
    midExt,
    ringCurl,
    pnkCurl,
    tipGap
  };
}

export function scorePreset(hands, sensitivity = 5) {
  const threshold = getPresetThreshold(sensitivity);
  if (!hands || hands.length === 0) {
    return { match: false, confidence: 0, threshold, reason: 'no_hands', handsCount: 0 };
  }
  if (hands.length < 2) {
    const single = analyzePresetHand(hands[0]);
    // Expose partial score for live debugging, but never trigger two-hand preset from 1 hand.
    return {
      match: false,
      confidence: clamp01(single.score * 0.45),
      threshold,
      reason: 'one_hand',
      handsCount: 1,
      details: { single: single.score }
    };
  }

  let best = null;
  for (let i = 0; i < hands.length; i++) {
    for (let j = i + 1; j < hands.length; j++) {
      const h0 = hands[i];
      const h1 = hands[j];
      const a0 = analyzePresetHand(h0);
      const a1 = analyzePresetHand(h1);
      const avgPalm = (h0.size2D + h1.size2D) / 2;

      const cDist = dist2(h0.center2D, h1.center2D) / Math.max(avgPalm, 1e-6);
      const mDist = minInterHandDist2D(h0.img, h1.img) / Math.max(avgPalm, 1e-6);

      // Interlocked/overlapping seals have small cDist & near-zero mDist.
      const proxCenter = scoreRange(cDist, 0.20, 2.85, 0.05, 4.7);
      const proxMin = scoreRange(mDist, 0, 1.55, 0, 3.2);
      const proxScore = Math.max(proxCenter, proxMin);

      const yDiff = Math.abs(h0.center2D.y - h1.center2D.y) / Math.max(avgPalm, 1e-6);
      const alignScore = scoreRange(yDiff, 0, 1.25, 0, 2.8);

      // Similar apparent sizes check (weakly weighted so angled hands are fine).
      const sizeRatio = Math.min(h0.size2D, h1.size2D) / Math.max(h0.size2D, h1.size2D, 1e-6);
      const sizeScore = scoreRange(sizeRatio, 0.55, 1.0, 0.25, 1.0);

      const avgHand = (a0.score + a1.score) / 2;
      const minHand = Math.min(a0.score, a1.score);

      // Gate proximity/alignment bonuses by pose quality so two random close hands (open palms/fists) stay low.
      const poseBase = 0.74 * avgHand + 0.26 * minHand;
      let confidence = poseBase * (0.76 + 0.16 * proxScore + 0.05 * alignScore + 0.03 * sizeScore);

      // Prevent one great hand + one unrelated hand (fist/open palm) from passing.
      if (minHand < 0.45) confidence *= invLerp(0.10, 0.45, minHand);
      // Require hands to be reasonably near each other.
      if (proxScore < 0.30) confidence *= 0.35 + 0.65 * (proxScore / 0.30);

      confidence = clamp01(confidence);
      if (!best || confidence > best.confidence) {
        best = {
          match: confidence >= threshold,
          confidence,
          threshold,
          reason: confidence >= threshold ? 'match' : (proxScore < 0.35 ? 'hands_apart' : 'pose_mismatch'),
          handsCount: hands.length,
          details: { a0, a1, cDist, mDist, proxScore, alignScore }
        };
      }
    }
  }

  return best;
}

/* ---------- calibrated template v2 (rotation-invariant 3D features + soft orientation) ---------- */
function canonicalFrame(hand) {
  const g = hand.g3;
  const o = g[0];
  const yAxis = normalizeVec(sub(g[9], o));
  const across = sub(g[5], g[17]);
  if (!yAxis) return null;
  const zAxis = normalizeVec(cross(across, yAxis));
  if (!zAxis) return null;
  const xAxis = normalizeVec(cross(yAxis, zAxis));
  if (!xAxis) return null;

  const s = Math.max(hand.size3D, 1e-6);
  const canon = g.map((p) => {
    const d = sub(p, o);
    return [dot(d, xAxis) / s, dot(d, yAxis) / s, dot(d, zAxis) / s];
  });
  return { canon, normal: zAxis };
}

function handFeature(hand) {
  const frame = canonicalFrame(hand);
  if (!frame) return null;

  const s = Math.max(hand.size3D, 1e-6);
  const g = hand.g3;
  const wrist = g[0];
  const pc = hand.center3D;

  // 15 joint angles normalized to [0..1]
  const angles = [];
  for (const [m, p, d, t] of FINGERS) {
    angles.push(angleDeg(wrist, g[m], g[p]) / 180);
    angles.push(angleDeg(g[m], g[p], g[d]) / 180);
    angles.push(angleDeg(g[p], g[d], g[t]) / 180);
  }

  // 10 distance ratios (tip->wrist and tip->palmCenter)
  const ratios = [];
  for (const [, , , t] of FINGERS) {
    ratios.push(dist3(g[t], wrist) / s);
    ratios.push(dist3(g[t], pc) / s);
  }

  // 6 inter-finger spread ratios
  const spread = SPREAD_PAIRS.map(([a, b]) => dist3(g[a], g[b]) / s);

  // Soft 2D upright vector in camera space
  const upLen = Math.max(dist2(hand.img[0], hand.img[9]), 1e-6);
  const up = [(hand.img[9].x - hand.img[0].x) / upLen, (hand.img[9].y - hand.img[0].y) / upLen];

  return {
    angles,
    ratios,
    spread,
    canon: frame.canon,
    normal: frame.normal,
    up,
    center2D: [hand.center2D.x, hand.center2D.y],
    size2D: hand.size2D,
    handedness: hand.handedness || ''
  };
}

export function extractSignature(hands) {
  if (!hands || hands.length === 0) return null;
  const feats = [];
  for (const h of hands) {
    const f = handFeature(h);
    if (!f) return null;
    feats.push({ feat: f, raw: h });
  }
  // Consistent default ordering by x center.
  feats.sort((a, b) => a.feat.center2D[0] - b.feat.center2D[0]);

  let rel = null;
  if (feats.length === 2) {
    const a = feats[0], b = feats[1];
    const avg = Math.max((a.feat.size2D + b.feat.size2D) / 2, 1e-6);
    rel = {
      dist: dist2(a.raw.center2D, b.raw.center2D) / avg,
      minDist: minInterHandDist2D(a.raw.img, b.raw.img) / avg,
      dx: (b.feat.center2D[0] - a.feat.center2D[0]) / avg,
      dy: (b.feat.center2D[1] - a.feat.center2D[1]) / avg
    };
  }

  return {
    version: 2,
    hands: feats.map((f) => f.feat),
    rel
  };
}

function meanAbsDiff(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
}

function simHandFeature(a, b) {
  const angleErr = meanAbsDiff(a.angles, b.angles);         // ~0.04 good, ~0.20 bad
  const ratioErr = meanAbsDiff(a.ratios, b.ratios);         // ~0.10 good, ~0.50 bad
  const spreadErr = meanAbsDiff(a.spread, b.spread);        // ~0.10 good, ~0.50 bad

  let canonErr = 0;
  for (let k = 0; k < 21; k++) {
    canonErr += Math.hypot(
      a.canon[k][0] - b.canon[k][0],
      a.canon[k][1] - b.canon[k][1],
      a.canon[k][2] - b.canon[k][2]
    );
  }
  canonErr /= 21;                                           // ~0.12 good, ~0.55 bad

  // Convert errors to [0..1] similarity using smooth Gaussian-like response curves.
  const sAngle = Math.exp(-Math.pow(angleErr / 0.145, 1.8));
  const sRatio = Math.exp(-Math.pow(ratioErr / 0.38, 1.6));
  const sSpread = Math.exp(-Math.pow(spreadErr / 0.38, 1.6));
  const sCanon = Math.exp(-Math.pow(canonErr / 0.38, 1.7));

  // Soft orientation tolerance: ±35° rotation stays > 0.90; inverted drops sharply.
  const upDot = clamp(a.up[0] * b.up[0] + a.up[1] * b.up[1], -1, 1);
  const sUp = clamp01((upDot + 0.5) / 1.5);
  const nDot = clamp(dot(a.normal, b.normal), -1, 1);
  const sNorm = clamp01((nDot + 0.7) / 1.7);
  const sOrient = 0.65 * sUp + 0.35 * sNorm;

  return clamp01(
    0.34 * sAngle +
    0.18 * sRatio +
    0.14 * sSpread +
    0.24 * sCanon +
    0.10 * sOrient
  );
}

function simRel(liveRel, tmplRel, swapped = false) {
  if (!liveRel || !tmplRel) return 1;
  const distErr = Math.abs(liveRel.dist - tmplRel.dist);
  const minErr = Math.abs(liveRel.minDist - tmplRel.minDist);
  const dx = swapped ? -liveRel.dx : liveRel.dx;
  const dy = swapped ? -liveRel.dy : liveRel.dy;
  const offErr = Math.hypot(dx - tmplRel.dx, dy - tmplRel.dy);

  const sDist = Math.exp(-Math.pow(distErr / 1.45, 1.6));
  const sMin = Math.exp(-Math.pow(minErr / 1.25, 1.6));
  const sOff = Math.exp(-Math.pow(offErr / 1.9, 1.6));
  return clamp01(0.45 * sDist + 0.35 * sMin + 0.20 * sOff);
}

export function compareSignatures(live, tmpl) {
  if (!live || !tmpl || !live.hands.length || !tmpl.hands.length) return 0;

  if (tmpl.hands.length === 1) {
    let best = 0;
    for (let i = 0; i < live.hands.length; i++) {
      const s = simHandFeature(live.hands[i], tmpl.hands[0]);
      if (s > best) best = s;
    }
    // Slight preference if user shows 1 hand as calibrated, without breaking if a resting hand appears.
    return live.hands.length === 1 ? best : clamp01(best * 0.96);
  }

  if (live.hands.length < 2) {
    // Partial score for debugging only; never triggers a 2-hand template.
    return clamp01(
      Math.max(
        simHandFeature(live.hands[0], tmpl.hands[0]),
        simHandFeature(live.hands[0], tmpl.hands[1])
      ) * 0.45
    );
  }

  // Test all ordered pairs across live hands so left/right order flips never break matching.
  let best = 0;
  for (let i = 0; i < live.hands.length; i++) {
    for (let j = 0; j < live.hands.length; j++) {
      if (i === j) continue;
      const s0 = simHandFeature(live.hands[i], tmpl.hands[0]);
      const s1 = simHandFeature(live.hands[j], tmpl.hands[1]);
      const rSim = live.rel ? simRel(live.rel, tmpl.rel, i > j) : 1;
      const avg = (s0 + s1) / 2;
      const minH = Math.min(s0, s1);
      let score = 0.72 * avg + 0.14 * minH + 0.14 * rSim;
      if (minH < 0.42) score *= invLerp(0.10, 0.42, minH);
      if (score > best) best = score;
    }
  }
  return clamp01(best);
}

function averageSignatures(samples) {
  const n = samples.length;
  const hCount = samples[0].hands.length;
  const avgVec = (getArr) => {
    const len = getArr(samples[0]).length;
    const out = new Array(len).fill(0);
    for (const s of samples) {
      const arr = getArr(s);
      for (let i = 0; i < len; i++) out[i] += arr[i];
    }
    return out.map((v) => v / n);
  };

  const avgHands = [];
  for (let h = 0; h < hCount; h++) {
    const angles = avgVec((s) => s.hands[h].angles);
    const ratios = avgVec((s) => s.hands[h].ratios);
    const spread = avgVec((s) => s.hands[h].spread);
    const canon = Array.from({ length: 21 }, (_, k) => [
      samples.reduce((a, s) => a + s.hands[h].canon[k][0], 0) / n,
      samples.reduce((a, s) => a + s.hands[h].canon[k][1], 0) / n,
      samples.reduce((a, s) => a + s.hands[h].canon[k][2], 0) / n
    ]);
    const rawUp = [
      samples.reduce((a, s) => a + s.hands[h].up[0], 0) / n,
      samples.reduce((a, s) => a + s.hands[h].up[1], 0) / n
    ];
    const upLen = Math.hypot(rawUp[0], rawUp[1]) || 1;
    const rawNorm = normalizeVec([
      samples.reduce((a, s) => a + s.hands[h].normal[0], 0) / n,
      samples.reduce((a, s) => a + s.hands[h].normal[1], 0) / n,
      samples.reduce((a, s) => a + s.hands[h].normal[2], 0) / n
    ]) || [0, 0, 1];

    avgHands.push({
      angles,
      ratios,
      spread,
      canon,
      up: [rawUp[0] / upLen, rawUp[1] / upLen],
      normal: rawNorm,
      handedness: samples[0].hands[h].handedness || ''
    });
  }

  const rel = hCount === 2
    ? {
        dist: samples.reduce((a, s) => a + s.rel.dist, 0) / n,
        minDist: samples.reduce((a, s) => a + s.rel.minDist, 0) / n,
        dx: samples.reduce((a, s) => a + s.rel.dx, 0) / n,
        dy: samples.reduce((a, s) => a + s.rel.dy, 0) / n
      }
    : null;

  return { version: 2, hands: avgHands, rel };
}

/**
 * Aligns each sample's hand ordering to the reference signature so averaged landmarks never mix left/right.
 */
function alignSamplesToRef(samples, ref) {
  if (ref.hands.length !== 2) return samples;
  return samples.map((s) => {
    const keepScore =
      simHandFeature(s.hands[0], ref.hands[0]) + simHandFeature(s.hands[1], ref.hands[1]);
    const swapScore =
      simHandFeature(s.hands[1], ref.hands[0]) + simHandFeature(s.hands[0], ref.hands[1]);
    if (swapScore > keepScore) {
      return {
        version: 2,
        hands: [s.hands[1], s.hands[0]],
        rel: s.rel ? { dist: s.rel.dist, minDist: s.rel.minDist, dx: -s.rel.dx, dy: -s.rel.dy } : null
      };
    }
    return s;
  });
}

/**
 * Builds a stable averaged template with outlier rejection.
 * Keeps the most consistent 75% of collected frames.
 */
export function buildTemplate(rawSamples) {
  if (!rawSamples || rawSamples.length < 6) {
    return { ok: false, reason: 'Not enough clear frames captured. Try holding the pose steady.' };
  }

  // Pick the most central sample as initial alignment reference.
  let ref = rawSamples[0];
  let bestRefScore = -1;
  for (let i = 0; i < rawSamples.length; i++) {
    let sum = 0;
    for (let j = 0; j < rawSamples.length; j++) {
      if (i !== j) sum += compareSignatures(rawSamples[j], rawSamples[i]);
    }
    if (sum > bestRefScore) { bestRefScore = sum; ref = rawSamples[i]; }
  }

  const aligned = alignSamplesToRef(rawSamples, ref);
  const initialAvg = averageSignatures(aligned);

  // Rank samples by similarity to initial average and reject the worst outliers (~25%).
  const scored = aligned
    .map((s) => ({ s, sim: compareSignatures(s, initialAvg) }))
    .sort((a, b) => b.sim - a.sim);

  const keepCount = Math.max(6, Math.round(scored.length * 0.75));
  const kept = scored.slice(0, keepCount);
  const template = averageSignatures(kept.map((x) => x.s));
  const consistency = kept.reduce((a, x) => a + compareSignatures(x.s, template), 0) / kept.length;

  if (consistency < 0.62) {
    return {
      ok: false,
      consistency,
      reason: 'Hands moved too much during calibration. Hold the pose steadily and try again.'
    };
  }

  return {
    ok: true,
    template: { ...template, consistency: Number(consistency.toFixed(3)), samples: kept.length, createdAt: Date.now() },
    consistency,
    quality: consistency >= 0.82 ? 'good' : 'fair',
    kept: kept.length,
    dropped: scored.length - kept.length
  };
}

/* ---------- legacy v1 template fallback ---------- */
function scoreLegacyTemplate(hands, tmpl, sensitivity = 5) {
  if (!tmpl || !Array.isArray(tmpl.hands) || !tmpl.hands.length) {
    return { match: false, confidence: 0, threshold: getCustomThreshold(sensitivity), reason: 'no_template' };
  }
  const threshold = getCustomThreshold(sensitivity);
  if (hands.length !== tmpl.hands.length) {
    return { match: false, confidence: 0, threshold, reason: 'hand_count_mismatch' };
  }

  const norm = hands.map((h) => {
    const s = h.size2D || 1;
    return {
      pts: h.img.map((p) => [(p.x - h.img[0].x) / s, (p.y - h.img[0].y) / s]),
      cx: h.center2D.x,
      cy: h.center2D.y,
      size: s
    };
  }).sort((a, b) => a.cx - b.cx);

  let total = 0;
  for (let i = 0; i < norm.length; i++) {
    let sum = 0;
    for (let k = 0; k < 21; k++) {
      sum += Math.hypot(norm[i].pts[k][0] - tmpl.hands[i][k][0], norm[i].pts[k][1] - tmpl.hands[i][k][1]);
    }
    total += sum / 21;
  }
  let d = total / norm.length;
  if (norm.length === 2 && tmpl.rel) {
    const avg = (norm[0].size + norm[1].size) / 2;
    const rel = [(norm[1].cx - norm[0].cx) / avg, (norm[1].cy - norm[0].cy) / avg];
    d += Math.hypot(rel[0] - tmpl.rel[0], rel[1] - tmpl.rel[1]) * 0.12;
  }

  const confidence = clamp01(Math.exp(-Math.pow(d / 0.45, 1.8)));
  return {
    match: confidence >= threshold,
    confidence,
    threshold,
    reason: confidence >= threshold ? 'match' : 'pose_mismatch',
    legacy: true
  };
}

export function scoreCustom(hands, template, sensitivity = 5) {
  const threshold = getCustomThreshold(sensitivity);
  if (!template) {
    return { match: false, confidence: 0, threshold, reason: 'no_template', handsCount: hands.length };
  }
  if (!hands || hands.length === 0) {
    return { match: false, confidence: 0, threshold, reason: 'no_hands', handsCount: 0 };
  }
  if (template.version !== 2) {
    return { ...scoreLegacyTemplate(hands, template, sensitivity), handsCount: hands.length };
  }
  const sig = extractSignature(hands);
  if (!sig) {
    return { match: false, confidence: 0, threshold, reason: 'invalid_landmarks', handsCount: hands.length };
  }
  const confidence = compareSignatures(sig, template);
  const needTwo = template.hands.length === 2 && hands.length < 2;
  const match = !needTwo && confidence >= threshold;
  return {
    match,
    confidence,
    threshold,
    reason: match ? 'match' : (needTwo ? 'one_hand' : 'pose_mismatch'),
    handsCount: hands.length
  };
}
