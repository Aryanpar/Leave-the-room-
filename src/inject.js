/*
 * Itachi Vanish: page-world engine.
 *
 *  getUserMedia() hook -> camera track -> [ effects renderer + gesture polling ] -> new track -> meeting app
 *
 * Runs in the MAIN world at document_start so it can wrap navigator.mediaDevices.getUserMedia
 * before the meeting app grabs the camera. Hand detection happens in an extension-origin iframe
 * (detector/detector.js) so MediaPipe's WASM is not blocked by the site's CSP.
 */
(() => {
  'use strict';
  if (window.__itachiVanish) return;
  window.__itachiVanish = true;

  const TAG = 'itachi-vanish';
  const LOG = (...a) => console.log('%c[Itachi Vanish]', 'color:#c41826;font-weight:bold', ...a);

  const DETECT_MAX_DIM = 480;          // preserves aspect ratio; never upscales beyond source
  const BASE_DETECT_INTERVAL_MS = 80;  // ~12.5 Hz target max when hardware permits
  const MAX_DETECT_INTERVAL_MS = 220;  // gentle backoff on slower frames
  const DETECT_TIMEOUT_MS = 1800;
  const DETECTOR_INIT_TIMEOUT_MS = 25000;
  const DETECTOR_RELEASE_GRACE_MS = 8000;
  const MAX_AUTO_RESTARTS = 2;

  /* ------------------------------------------------------------------ settings & status bridge */
  let base = null, settings = null, lastManual = null;
  let settingsResolve;
  const settingsReady = new Promise((r) => (settingsResolve = r));
  let activeCameras = 0;
  let cameraMuted = false;
  let cameraLabel = '';
  let lastStatusSent = 0;
  let lastStatusKey = '';
  let lastInferenceMs = 0;
  let lastHandsCount = 0;
  let lastHandedness = [];
  let lastConfidence = 0;
  let lastThreshold = 0.70;
  let lastReason = 'waiting';
  let lastMode = 'tiger';
  let lastCalib = null;
  let detectFps = 0;
  let detectWindowCount = 0;
  let detectWindowStart = performance.now();

  function computeStatusLabel() {
    if (!activeCameras) return 'Waiting for camera';
    if (!settings || !settings.enabled) return 'Paused (disabled)';
    if (Detector.state === 'missing' || Detector.state === 'error') return 'Detector unavailable';
    if (Detector.state === 'loading' || Detector.state === 'idle') return 'Loading detector…';
    if (cameraMuted) return 'Camera paused';
    if (lastCalib && lastCalib.active) {
      return lastCalib.phase === 'countdown'
        ? `Calibrating (${lastCalib.left}…)`
        : `Recording pose (${lastCalib.count || 0}/${lastCalib.target || 16})`;
    }
    if (Gesture.statusText) return Gesture.statusText;
    if (lastHandsCount === 0) return 'Waiting for hands';
    if (lastHandsCount === 1) return 'One hand detected';
    return 'Two hands detected';
  }

  function buildStatus() {
    const label = computeStatusLabel();
    return {
      cameraActive: activeCameras > 0,
      cameraMuted,
      cameraLabel,
      enabled: Boolean(settings && settings.enabled),
      mode: (settings && settings.mode) || lastMode || 'tiger',
      detectorState: Detector.state,   // 'idle' | 'loading' | 'ready' | 'missing' | 'error'
      detectorReady: Detector.ok,
      detectorError: Detector.error,
      delegate: Detector.delegate,
      hands: lastHandsCount,
      handedness: lastHandedness,
      confidence: Number(lastConfidence.toFixed(3)),
      smoothedConfidence: Number(Gesture.smoothed.toFixed(3)),
      threshold: Number(lastThreshold.toFixed(3)),
      match: Gesture.lastMatch,
      holdProgress: Number(Gesture.progress.toFixed(3)),
      holdMs: (settings && settings.holdMs) || 700,
      gesturePhase: Gesture.phase,     // 'idle' | 'holding' | 'triggered' | 'releasing'
      statusLabel: label,
      vanishState: fx.state,
      inferenceMs: lastInferenceMs,
      detectFps: Number(detectFps.toFixed(1)),
      reason: lastReason,
      at: Date.now()
    };
  }

  function emitStatus(force = false) {
    const now = performance.now();
    const st = buildStatus();
    const key = `${st.cameraActive}|${st.cameraMuted}|${st.detectorState}|${st.hands}|${st.gesturePhase}|${st.statusLabel}|${st.vanishState}|${st.enabled}`;
    if (!force && key === lastStatusKey && now - lastStatusSent < 200) return;
    lastStatusKey = key;
    lastStatusSent = now;
    try {
      window.postMessage({ source: TAG + '-page', type: 'status', status: st }, '*');
    } catch (_) {}
  }

  window.addEventListener('message', (e) => {
    const d = e.data;
    if (e.source !== window || !d) return;
    if (d.source === TAG && d.type === 'settings') {
      base = d.base;
      settings = d.settings;
      if (lastManual === null) lastManual = settings.manualToggle;
      else if (settings.manualToggle !== lastManual) { lastManual = settings.manualToggle; toggle(); }
      settingsResolve();
      emitStatus(true);
    } else if (d.source === TAG && d.type === 'request-status') {
      emitStatus(true);
    }
  });
  window.postMessage({ source: TAG + '-page', type: 'hello' }, '*');

  /* ------------------------------------------------------------------ vanish state machine */
  const VANISH_MS = 2300, APPEAR_MS = 2000;
  const fx = { state: 'visible', t0: 0, version: 0 };
  const setState = (s) => { fx.state = s; fx.t0 = performance.now(); fx.version++; emitStatus(true); };
  function toggle() {
    if (fx.state === 'visible') setState('vanishing');
    else if (fx.state === 'hidden') setState('appearing');
  }
  function advance(now) {
    if (fx.state === 'vanishing' && now - fx.t0 >= VANISH_MS) { fx.state = 'hidden'; fx.version++; emitStatus(true); }
    else if (fx.state === 'appearing' && now - fx.t0 >= APPEAR_MS) { fx.state = 'visible'; fx.version++; emitStatus(true); }
  }

  /* ------------------------------------------------------------------ temporal gesture state machine */
  const Gesture = {
    GRACE_MS: 320,                // brief dropped frames do not reset hold timer
    RELEASE_MS: 450,              // continuous non-match required before re-arming
    POST_TRIGGER_COOLDOWN_MS: 900,
    RECOGNISED_BANNER_MS: 1400,

    since: null,
    lastMatchAt: null,
    releaseSince: null,
    lastToggle: 0,
    armed: true,
    smoothed: 0,
    lastMatch: false,
    progress: 0,
    phase: 'idle',
    statusText: '',

    reset() {
      this.since = null;
      this.lastMatchAt = null;
      this.releaseSince = null;
      this.armed = true;
      this.smoothed = 0;
      this.lastMatch = false;
      this.progress = 0;
      this.phase = 'idle';
      this.statusText = '';
    },

    resetHold() {
      this.since = null;
      this.lastMatchAt = null;
      this.progress = 0;
      if (this.phase === 'holding') {
        this.phase = 'idle';
        this.statusText = '';
      }
    },

    update(res, now) {
      const conf = Number(res && res.confidence) || 0;
      const threshold = Number(res && res.threshold) || 0.70;
      const hands = Number(res && res.hands) || 0;
      const holdMs = Math.max(300, Math.min(2000, Number(settings && settings.holdMs) || 700));

      // Asymmetric exponential smoothing: responsive rise, gentle fall.
      const alpha = conf >= this.smoothed ? 0.55 : 0.35;
      this.smoothed = this.smoothed === 0 ? conf : alpha * conf + (1 - alpha) * this.smoothed;

      // Hysteresis prevents flickering when hovering right around the threshold.
      const canStay = this.phase === 'holding' || this.lastMatch;
      const stayFloor = Math.max(0.40, threshold - 0.08);
      const rawMatch = Boolean(res && res.match);
      const isMatch = rawMatch || (canStay && hands >= (res && res.mode === 'custom' ? 1 : 2) && (this.smoothed >= stayFloor || conf >= stayFloor));
      this.lastMatch = isMatch;

      // Cannot trigger again until released cleanly and cooldown passed.
      if (!this.armed) {
        this.since = null;
        this.progress = 0;
        const showingBanner = now - this.lastToggle < this.RECOGNISED_BANNER_MS;
        const releasedEnough = !rawMatch && this.smoothed < Math.max(0.32, threshold - 0.12);

        if (releasedEnough) {
          if (this.releaseSince === null) this.releaseSince = now;
        } else {
          this.releaseSince = null;
        }

        if (
          this.releaseSince !== null &&
          now - this.releaseSince >= this.RELEASE_MS &&
          now - this.lastToggle >= this.POST_TRIGGER_COOLDOWN_MS
        ) {
          this.armed = true;
          this.releaseSince = null;
          this.phase = 'idle';
          this.statusText = '';
        } else {
          this.phase = showingBanner ? 'triggered' : 'releasing';
          this.statusText = showingBanner ? 'Gesture recognised' : 'Release pose to re-arm';
        }
        return;
      }

      // Pause hold accumulation during vanish/appear transitions.
      if (fx.state === 'vanishing' || fx.state === 'appearing') {
        this.resetHold();
        return;
      }

      if (isMatch) {
        this.lastMatchAt = now;
        if (this.since === null) this.since = now;
        const elapsed = now - this.since;
        this.progress = Math.min(1, elapsed / holdMs);
        this.phase = 'holding';
        this.statusText = elapsed < 180 ? 'Pose detected' : 'Hold the pose';

        if (elapsed >= holdMs) {
          this.armed = false;
          this.since = null;
          this.lastMatchAt = null;
          this.releaseSince = null;
          this.lastToggle = now;
          this.progress = 1;
          this.phase = 'triggered';
          this.statusText = 'Gesture recognised';
          LOG('gesture recognised ->', fx.state === 'visible' ? 'vanish' : 'return', `(conf=${conf.toFixed(2)}, thr=${threshold.toFixed(2)})`);
          toggle();
        }
      } else if (this.since !== null && this.lastMatchAt !== null && now - this.lastMatchAt <= this.GRACE_MS) {
        // Short grace period: keep the hold timer alive across transient missed frames.
        const elapsed = now - this.since;
        this.progress = Math.min(0.99, elapsed / holdMs);
        this.phase = 'holding';
        this.statusText = 'Hold the pose';
      } else {
        this.resetHold();
      }
    }
  };

  /* ------------------------------------------------------------------ detector iframe client */
  const Detector = {
    iframe: null,
    ok: false,
    state: 'idle',    // 'idle' | 'loading' | 'ready' | 'missing' | 'error'
    delegate: null,
    error: null,
    refs: 0,
    pending: new Map(),
    nextId: 1,
    onMsg: null,
    releaseTimer: null,
    initTimer: null,
    timeoutStreak: 0,
    restarts: 0,

    acquire() {
      if (this.releaseTimer) { clearTimeout(this.releaseTimer); this.releaseTimer = null; }
      if (this.refs++ === 0) {
        if (!this.iframe) this.start();
      }
    },

    release() {
      this.refs = Math.max(0, this.refs - 1);
      if (this.refs === 0) {
        // Delay teardown slightly so preview->call handoffs or camera switches stay instant.
        if (this.releaseTimer) clearTimeout(this.releaseTimer);
        this.releaseTimer = setTimeout(() => {
          this.releaseTimer = null;
          if (this.refs === 0) this.stop();
        }, DETECTOR_RELEASE_GRACE_MS);
      }
    },

    start() {
      if (!base) {
        this.state = 'error';
        this.error = 'Extension bridge not ready.';
        emitStatus(true);
        return;
      }
      this.stopNow();
      this.state = 'loading';
      this.ok = false;
      this.error = null;
      this.timeoutStreak = 0;

      const ifr = document.createElement('iframe');
      ifr.src = base + 'detector/detector.html';
      ifr.setAttribute('aria-hidden', 'true');
      ifr.tabIndex = -1;
      ifr.style.cssText = 'position:fixed;left:-9999px;top:0;width:2px;height:2px;border:0;opacity:0;pointer-events:none;';

      this.onMsg = (e) => {
        const d = e.data;
        if (e.source !== ifr.contentWindow || !d || !d.itachi) return;
        if (d.t === 'ready') {
          clearTimeout(this.initTimer);
          this.initTimer = null;
          this.ok = true;
          this.state = 'ready';
          this.delegate = d.delegate || null;
          this.error = null;
          this.timeoutStreak = 0;
          LOG('hand detector ready' + (d.delegate ? ` (${d.delegate})` : ''));
          emitStatus(true);
        } else if (d.t === 'error') {
          clearTimeout(this.initTimer);
          this.initTimer = null;
          this.ok = false;
          this.state = d.code === 'MODEL_MISSING' ? 'missing' : 'error';
          this.error = d.message || 'Detector failed to initialize.';
          LOG('hand detector unavailable:', this.error, '\nManual trigger (Alt+Shift+V) still works.');
          emitStatus(true);
        } else if (d.t === 'result' || d.t === 'pong') {
          const entry = this.pending.get(d.id);
          if (entry) {
            this.pending.delete(d.id);
            clearTimeout(entry.timer);
            entry.resolve(d);
          }
        }
      };

      window.addEventListener('message', this.onMsg);
      ifr.addEventListener('error', () => {
        if (this.iframe !== ifr) return;
        this.ok = false;
        this.state = 'error';
        this.error = 'Detector iframe failed to load.';
        emitStatus(true);
      });

      this.initTimer = setTimeout(() => {
        if (this.iframe === ifr && this.state === 'loading') {
          this.ok = false;
          this.state = 'error';
          this.error = 'Detector initialization timed out.';
          LOG('hand detector initialization timed out. Manual trigger (Alt+Shift+V) still works.');
          emitStatus(true);
        }
      }, DETECTOR_INIT_TIMEOUT_MS);

      (document.body || document.documentElement).appendChild(ifr);
      this.iframe = ifr;
      emitStatus(true);
    },

    stopNow() {
      this.ok = false;
      clearTimeout(this.initTimer);
      this.initTimer = null;
      if (this.onMsg) {
        window.removeEventListener('message', this.onMsg);
        this.onMsg = null;
      }
      for (const entry of this.pending.values()) {
        clearTimeout(entry.timer);
        entry.resolve(null);
      }
      this.pending.clear();
      if (this.iframe) {
        try { this.iframe.remove(); } catch (_) {}
        this.iframe = null;
      }
    },

    stop() {
      this.stopNow();
      this.state = 'idle';
      this.delegate = null;
      this.error = null;
      this.restarts = 0;
      emitStatus(true);
    },

    restart(reason) {
      if (this.restarts >= MAX_AUTO_RESTARTS || this.refs <= 0) {
        this.ok = false;
        this.state = 'error';
        this.error = reason || 'Detector became unresponsive.';
        emitStatus(true);
        return;
      }
      this.restarts++;
      LOG('restarting hand detector:', reason, `(attempt ${this.restarts}/${MAX_AUTO_RESTARTS})`);
      this.start();
    },

    detect(bitmap) {
      if (!this.ok || !this.iframe || !this.iframe.contentWindow) {
        if (bitmap && typeof bitmap.close === 'function') { try { bitmap.close(); } catch (_) {} }
        return Promise.resolve(null);
      }
      const id = this.nextId++;
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          if (this.pending.delete(id)) {
            this.timeoutStreak++;
            if (this.timeoutStreak >= 5) {
              this.timeoutStreak = 0;
              this.restart('Repeated detection timeouts');
            }
            resolve(null);
          }
        }, DETECT_TIMEOUT_MS);
        this.pending.set(id, { resolve, timer });
        try {
          this.iframe.contentWindow.postMessage({ itachi: true, t: 'frame', id, bitmap }, '*', [bitmap]);
        } catch (err) {
          this.pending.delete(id);
          clearTimeout(timer);
          if (bitmap && typeof bitmap.close === 'function') { try { bitmap.close(); } catch (_) {} }
          resolve(null);
        }
      });
    }
  };

  /* ------------------------------------------------------------------ effects renderer */
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
  const rand = (a, b) => a + Math.random() * (b - a);
  const smooth = (e0, e1, x) => { const t = clamp((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); };

  let sprites = null;
  function getSprites() {
    if (sprites) return sprites;
    const make = (r, g, b) => {
      const c = new OffscreenCanvas(128, 128), x = c.getContext('2d');
      for (let i = 0; i < 8; i++) {
        const cx = 64 + rand(-24, 24), cy = 64 + rand(-24, 24), rr = rand(28, 44);
        const gr = x.createRadialGradient(cx, cy, 0, cx, cy, rr);
        gr.addColorStop(0, `rgba(${r},${g},${b},.55)`);
        gr.addColorStop(0.55, `rgba(${r},${g},${b},.3)`);
        gr.addColorStop(1, `rgba(${r},${g},${b},0)`);
        x.fillStyle = gr; x.fillRect(0, 0, 128, 128);
      }
      return c;
    };
    sprites = [make(22, 22, 28), make(34, 32, 40), make(118, 116, 130)];
    return sprites;
  }

  function drawCrow(ctx, c) {
    const s = c.size * (1 + 0.6 * (c.age / c.life)); // flies toward the viewer
    ctx.save();
    ctx.translate(c.x, c.y);
    ctx.rotate(c.ang);
    if (Math.cos(c.ang) < 0) ctx.scale(1, -1);
    ctx.scale(s, s);
    ctx.globalAlpha = c.alpha;
    ctx.fillStyle = '#050506';
    ctx.strokeStyle = 'rgba(190,190,205,.25)';
    ctx.lineWidth = 0.05;
    const f = Math.sin(c.phase);
    const wing = (k, dx) => {
      ctx.beginPath();
      ctx.moveTo(0.55 + dx, -0.05);
      ctx.quadraticCurveTo(0.45 + dx, -1.4 * f * k - 0.1, -0.9 + dx, -1.9 * f * k);
      ctx.quadraticCurveTo(-0.25 + dx, -0.7 * f * k + 0.25, -0.55 + dx, 0.12);
      ctx.closePath(); ctx.fill(); ctx.stroke();
    };
    wing(0.85, -0.25);                                           // far wing
    ctx.beginPath(); ctx.ellipse(0, 0, 1, 0.34, 0, 0, Math.PI * 2); ctx.fill();   // body
    ctx.beginPath(); ctx.moveTo(-0.8, -0.2); ctx.lineTo(-1.8, -0.3); ctx.lineTo(-1.7, 0.05); ctx.lineTo(-0.8, 0.2); ctx.closePath(); ctx.fill(); // tail
    ctx.beginPath(); ctx.ellipse(1.0, -0.12, 0.27, 0.24, 0, 0, Math.PI * 2); ctx.fill(); // head
    ctx.beginPath(); ctx.moveTo(1.18, -0.2); ctx.lineTo(1.78, -0.08); ctx.lineTo(1.2, 0.03); ctx.closePath(); ctx.fill(); // beak
    wing(1, 0);                                                  // near wing
    ctx.fillStyle = '#e0222f';
    ctx.beginPath(); ctx.arc(1.08, -0.17, 0.05, 0, Math.PI * 2); ctx.fill(); // red eye
    ctx.restore();
  }

  class Effects {
    constructor() { this.ver = -1; this.smoke = []; this.crows = []; this.queue = []; this.last = 0; }

    reset(now, w, h) {
      this.ver = fx.version; this.smoke = []; this.crows = []; this.queue = []; this.last = now;
      if (fx.state === 'vanishing' || fx.state === 'appearing') {
        const n = 22;
        for (let i = 0; i < n; i++) this.queue.push(rand(fx.state === 'vanishing' ? 0.25 : 0, fx.state === 'vanishing' ? 0.9 : 0.5));
        if (fx.state === 'appearing') this.puff(90, w, h, 1.4);
      }
    }

    puff(n, w, h, power = 1) {
      const S = getSprites();
      for (let i = 0; i < n; i++) {
        const a = rand(0, Math.PI * 2), sp = rand(0.05, 0.35) * h * power;
        const roll = Math.random();
        this.smoke.push({
          x: w * 0.5 + rand(-0.14, 0.14) * w, y: h * 0.55 + rand(-0.22, 0.22) * h,
          vx: Math.cos(a) * sp, vy: Math.sin(a) * sp * 0.8 - h * 0.03,
          r: h * rand(0.08, 0.16), gr: h * rand(0.1, 0.22),
          life: rand(1.1, 2.0), age: 0, a: rand(0.55, 0.95), rot: rand(0, 6.28), vr: rand(-0.6, 0.6),
          img: roll < 0.45 ? S[0] : roll < 0.75 ? S[1] : S[2]
        });
      }
    }

    spawnCrow(w, h) {
      const a = rand(-Math.PI * 1.05, Math.PI * 0.05), sp = h * rand(0.35, 0.85);
      this.crows.push({
        x: w * 0.5 + rand(-0.08, 0.08) * w, y: h * 0.6 + rand(-0.1, 0.1) * h,
        vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, turn: rand(-1.3, 1.3),
        size: h * rand(0.02, 0.042), phase: rand(0, 6.28), flap: rand(15, 22),
        life: rand(1.7, 2.5), age: 0, ang: a, alpha: 1
      });
    }

    draw(ctx, src, w, h, now) {
      advance(now);
      if (this.ver !== fx.version) this.reset(now, w, h);
      ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
      const st = fx.state;
      if (st === 'visible') { ctx.drawImage(src, 0, 0, w, h); return; }
      ctx.fillStyle = '#000'; ctx.fillRect(0, 0, w, h);
      if (st === 'hidden') return;

      const dur = st === 'vanishing' ? VANISH_MS : APPEAR_MS;
      const t = (now - fx.t0) / 1000;
      const p = clamp((now - fx.t0) / dur, 0, 1);
      const dt = clamp((now - this.last) / 1000, 0, 0.05);
      this.last = now;

      // camera picture fades out / in underneath the effect
      const a = st === 'vanishing' ? 1 - smooth(0.2, 0.85, p) : smooth(0.35, 0.95, p);
      if (a > 0.002) { ctx.globalAlpha = a; ctx.drawImage(src, 0, 0, w, h); ctx.globalAlpha = 1; }

      // red flash at the start, Sharingan style
      const flash = st === 'vanishing' ? 1 - p / 0.3 : 0;
      if (flash > 0) {
        const g = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, Math.max(w, h) * 0.7);
        g.addColorStop(0, `rgba(190,20,32,${0.35 * flash})`); g.addColorStop(1, 'rgba(190,20,32,0)');
        ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
      }

      // emit smoke
      if (st === 'vanishing' && p < 0.75) this.puff(Math.round(dt * 160), w, h, 1);
      else if (st === 'appearing' && p < 0.3) this.puff(Math.round(dt * 60), w, h, 0.8);
      if (this.smoke.length > 260) this.smoke.splice(0, this.smoke.length - 260);

      // crows scheduled for this phase
      for (let i = this.queue.length - 1; i >= 0; i--) if (t >= this.queue[i]) { this.queue.splice(i, 1); this.spawnCrow(w, h); }

      // smoke
      const drag = Math.pow(0.35, dt);
      for (let i = this.smoke.length - 1; i >= 0; i--) {
        const s = this.smoke[i];
        s.age += dt;
        if (s.age >= s.life) { this.smoke.splice(i, 1); continue; }
        s.x += s.vx * dt; s.y += s.vy * dt; s.vx *= drag; s.vy *= drag; s.r += s.gr * dt; s.rot += s.vr * dt;
        const k = s.age / s.life;
        ctx.globalAlpha = s.a * Math.min(1, s.age / 0.15) * Math.pow(1 - k, 1.3);
        ctx.save(); ctx.translate(s.x, s.y); ctx.rotate(s.rot);
        ctx.drawImage(s.img, -s.r, -s.r, s.r * 2, s.r * 2);
        ctx.restore();
      }

      // crows
      for (let i = this.crows.length - 1; i >= 0; i--) {
        const c = this.crows[i];
        c.age += dt;
        if (c.age >= c.life) { this.crows.splice(i, 1); continue; }
        const cs = Math.cos(c.turn * dt), sn = Math.sin(c.turn * dt);
        const vx = c.vx * cs - c.vy * sn, vy = c.vx * sn + c.vy * cs;
        c.vx = vx * (1 + 0.3 * dt); c.vy = vy * (1 + 0.3 * dt) - h * 0.1 * dt;
        c.x += c.vx * dt; c.y += c.vy * dt;
        c.ang = Math.atan2(c.vy, c.vx);
        c.phase += c.flap * dt;
        c.alpha = clamp((c.life - c.age) / (c.life * 0.35), 0, 1) * Math.min(1, c.age / 0.1);
        drawCrow(ctx, c);
      }
      ctx.globalAlpha = 1;
    }
  }

  /* ------------------------------------------------------------------ camera pipeline */
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function computeDetectSize(sw, sh) {
    const maxDim = Math.max(sw, sh);
    if (maxDim <= DETECT_MAX_DIM) {
      return {
        dw: Math.max(2, sw & ~1),
        dh: Math.max(2, sh & ~1)
      };
    }
    const scale = DETECT_MAX_DIM / maxDim;
    return {
      dw: Math.max(2, Math.round(sw * scale) & ~1),
      dh: Math.max(2, Math.round(sh * scale) & ~1)
    };
  }

  async function processStream(stream) {
    const vTrack = stream.getVideoTracks()[0];
    if (!vTrack) return stream;
    await Promise.race([settingsReady, sleep(2000)]);
    if (!base || !settings) { LOG('extension bridge not ready; passing camera through untouched'); return stream; }

    const hasInsertable = 'MediaStreamTrackProcessor' in window && 'MediaStreamTrackGenerator' in window;
    const st = vTrack.getSettings();
    const W = st.width || 1280, H = st.height || 720;
    const canvas = hasInsertable ? new OffscreenCanvas(W, H) : Object.assign(document.createElement('canvas'), { width: W, height: H });
    const ctx = canvas.getContext('2d', { alpha: false });
    const initSmall = computeDetectSize(W, H);
    const small = new OffscreenCanvas(initSmall.dw, initSmall.dh);
    const sctx = small.getContext('2d', { willReadFrequently: false });
    const effects = new Effects();

    activeCameras++;
    cameraLabel = vTrack.label || 'camera';
    cameraMuted = Boolean(vTrack.muted);
    Gesture.reset();
    Detector.acquire();
    emitStatus(true);

    let lastDetect = 0, detectInterval = BASE_DETECT_INTERVAL_MS, inflight = false, stopped = false, timer = null;

    const onMute = () => {
      cameraMuted = true;
      Gesture.resetHold();
      emitStatus(true);
    };
    const onUnmute = () => {
      cameraMuted = false;
      Gesture.resetHold();
      emitStatus(true);
    };
    vTrack.addEventListener('mute', onMute);
    vTrack.addEventListener('unmute', onUnmute);

    const renderOne = (src, sw, sh) => {
      if (!sw || !sh) return;
      const now = performance.now();
      if (canvas.width !== sw || canvas.height !== sh) { canvas.width = sw; canvas.height = sh; }
      if (!settings.enabled && fx.state !== 'visible') setState('visible');
      effects.draw(ctx, src, sw, sh, now);

      if (
        !stopped &&
        !cameraMuted &&
        settings.enabled &&
        Detector.ok &&
        !inflight &&
        now - lastDetect >= detectInterval
      ) {
        const { dw, dh } = computeDetectSize(sw, sh);
        try {
          if (small.width !== dw || small.height !== dh) { small.width = dw; small.height = dh; }
          sctx.drawImage(src, 0, 0, dw, dh); // synchronous copy before VideoFrame is closed
        } catch (_) {
          return;
        }
        inflight = true;
        lastDetect = now;
        createImageBitmap(small)
          .then((bmp) => Detector.detect(bmp))
          .then((r) => {
            if (!r || stopped) return;
            Detector.timeoutStreak = 0;
            if (r.skipped) return;

            lastInferenceMs = r.inferenceMs || 0;
            lastHandsCount = r.hands || 0;
            lastHandedness = Array.isArray(r.handedness) ? r.handedness : [];
            lastConfidence = r.confidence || 0;
            lastThreshold = r.threshold || lastThreshold;
            lastReason = r.reason || '';
            lastMode = r.mode || lastMode;
            lastCalib = r.calib || null;
            if (r.delegate) Detector.delegate = r.delegate;

            // Adaptive pacing keeps CPU reasonable while targeting ~10-12.5 Hz.
            detectInterval = clamp(
              Math.max(BASE_DETECT_INTERVAL_MS, Math.round(lastInferenceMs * 1.25)),
              BASE_DETECT_INTERVAL_MS,
              MAX_DETECT_INTERVAL_MS
            );

            // Rolling detect FPS
            detectWindowCount++;
            const tNow = performance.now();
            const span = tNow - detectWindowStart;
            if (span >= 1000) {
              detectFps = (detectWindowCount * 1000) / span;
              detectWindowCount = 0;
              detectWindowStart = tNow;
            }

            if (r.calib && r.calib.active) {
              Gesture.resetHold();
            } else {
              Gesture.update(r, tNow);
            }
            emitStatus(false);
          })
          .catch(() => {})
          .finally(() => { inflight = false; });
      }
    };

    let outTrack;
    if (hasInsertable) {
      const processor = new MediaStreamTrackProcessor({ track: vTrack });
      const generator = new MediaStreamTrackGenerator({ kind: 'video' });
      processor.readable
        .pipeThrough(new TransformStream({
          transform(frame, controller) {
            try {
              renderOne(frame, frame.displayWidth, frame.displayHeight);
              controller.enqueue(new VideoFrame(canvas, { timestamp: frame.timestamp, alpha: 'discard' }));
            } catch (err) {
              console.warn('[Itachi Vanish] frame error', err);
            } finally {
              frame.close();
            }
          }
        }))
        .pipeTo(generator.writable)
        .catch(() => {});
      outTrack = generator;
    } else {
      LOG('MediaStreamTrackProcessor unavailable; using canvas fallback (may stall in background tabs)');
      const video = document.createElement('video');
      video.muted = true; video.playsInline = true; video.srcObject = new MediaStream([vTrack]);
      video.play().catch(() => {});
      outTrack = canvas.captureStream(30).getVideoTracks()[0];
      timer = setInterval(() => {
        if (video.readyState >= 2 && video.videoWidth) renderOne(video, video.videoWidth, video.videoHeight);
      }, 33);
    }

    const cleanup = () => {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      vTrack.removeEventListener('mute', onMute);
      vTrack.removeEventListener('unmute', onUnmute);
      activeCameras = Math.max(0, activeCameras - 1);
      if (activeCameras === 0) {
        cameraMuted = false;
        lastHandsCount = 0;
        lastHandedness = [];
        lastConfidence = 0;
        lastCalib = null;
        detectFps = 0;
        Gesture.reset();
      }
      Detector.release();
      try { vTrack.stop(); } catch (_) {}
      emitStatus(true);
    };
    const nativeStop = outTrack.stop.bind(outTrack);
    outTrack.stop = () => { nativeStop(); cleanup(); };
    vTrack.addEventListener('ended', () => { cleanup(); outTrack.dispatchEvent(new Event('ended')); });

    // Make the processed track look like the real camera track to the meeting app.
    const nativeGetSettings = outTrack.getSettings.bind(outTrack);
    outTrack.getSettings = () => ({ ...nativeGetSettings(), ...vTrack.getSettings() });
    outTrack.applyConstraints = (c) => vTrack.applyConstraints(c);
    try { Object.defineProperty(outTrack, 'label', { get: () => vTrack.label }); } catch (_) {}

    LOG('camera hooked:', vTrack.label || 'camera', `${W}x${H}`, `(detect max ${DETECT_MAX_DIM}px)`);
    return new MediaStream([outTrack, ...stream.getAudioTracks()]);
  }

  /* ------------------------------------------------------------------ getUserMedia hook */
  if (!navigator.mediaDevices || !window.MediaDevices) return;
  const origGUM = MediaDevices.prototype.getUserMedia;
  MediaDevices.prototype.getUserMedia = async function (constraints) {
    const stream = await origGUM.call(this, constraints);
    if (!constraints || !constraints.video) return stream;
    try { return await processStream(stream); }
    catch (err) { console.warn('[Itachi Vanish] pipeline failed, using raw camera', err); return stream; }
  };
})();
