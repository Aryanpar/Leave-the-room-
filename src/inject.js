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

  /* ------------------------------------------------------------------ settings bridge */
  let base = null, settings = null, lastManual = null;
  let settingsResolve;
  const settingsReady = new Promise((r) => (settingsResolve = r));

  window.addEventListener('message', (e) => {
    const d = e.data;
    if (e.source !== window || !d || d.source !== TAG || d.type !== 'settings') return;
    base = d.base;
    settings = d.settings;
    if (lastManual === null) lastManual = settings.manualToggle;
    else if (settings.manualToggle !== lastManual) { lastManual = settings.manualToggle; toggle(); }
    settingsResolve();
  });
  window.postMessage({ source: TAG + '-page', type: 'hello' }, '*');

  /* ------------------------------------------------------------------ vanish state machine */
  const VANISH_MS = 2300, APPEAR_MS = 2000;
  const fx = { state: 'visible', t0: 0, version: 0 };
  const setState = (s) => { fx.state = s; fx.t0 = performance.now(); fx.version++; };
  function toggle() {
    if (fx.state === 'visible') setState('vanishing');
    else if (fx.state === 'hidden') setState('appearing');
  }
  function advance(now) {
    if (fx.state === 'vanishing' && now - fx.t0 >= VANISH_MS) { fx.state = 'hidden'; fx.version++; }
    else if (fx.state === 'appearing' && now - fx.t0 >= APPEAR_MS) { fx.state = 'visible'; fx.version++; }
  }

  /* ------------------------------------------------------------------ gesture hold logic */
  const Gesture = {
    since: 0, armed: true, lastToggle: 0,
    update(match, now) {
      if (!match) {
        this.since = 0;
        if (now - this.lastToggle > 1500) this.armed = true; // must drop the sign before it can toggle again
        return;
      }
      if (!this.armed) return;
      if (!this.since) this.since = now;
      if (now - this.since >= (settings.holdMs || 700) && (fx.state === 'visible' || fx.state === 'hidden')) {
        this.armed = false; this.since = 0; this.lastToggle = now;
        LOG('gesture recognised ->', fx.state === 'visible' ? 'vanish' : 'return');
        toggle();
      }
    }
  };

  /* ------------------------------------------------------------------ detector iframe client */
  const Detector = {
    iframe: null, ok: false, refs: 0, pending: new Map(), nextId: 1, onMsg: null,
    acquire() { if (this.refs++ === 0) this.start(); },
    release() { if (--this.refs <= 0) this.stop(); },
    start() {
      const ifr = document.createElement('iframe');
      ifr.src = base + 'detector/detector.html';
      ifr.setAttribute('aria-hidden', 'true');
      ifr.tabIndex = -1;
      ifr.style.cssText = 'position:fixed;left:-9999px;top:0;width:2px;height:2px;border:0;opacity:0;pointer-events:none;';
      this.onMsg = (e) => {
        const d = e.data;
        if (e.source !== ifr.contentWindow || !d || !d.itachi) return;
        if (d.t === 'ready') { this.ok = true; LOG('hand detector ready'); }
        else if (d.t === 'error') {
          LOG('hand detector unavailable:', d.message, '\nDid you run `node scripts/setup.js` to download the model? Manual trigger (Alt+Shift+V) still works.');
        } else if (d.t === 'result') {
          const res = this.pending.get(d.id);
          if (res) { this.pending.delete(d.id); res(d); }
        }
      };
      window.addEventListener('message', this.onMsg);
      (document.body || document.documentElement).appendChild(ifr);
      this.iframe = ifr;
    },
    stop() {
      this.ok = false;
      window.removeEventListener('message', this.onMsg);
      if (this.iframe) this.iframe.remove();
      this.iframe = null;
      this.pending.clear();
    },
    detect(bitmap) {
      if (!this.ok || !this.iframe) { bitmap.close(); return Promise.resolve(null); }
      const id = this.nextId++;
      return new Promise((resolve) => {
        this.pending.set(id, resolve);
        setTimeout(() => { if (this.pending.delete(id)) resolve(null); }, 1500);
        this.iframe.contentWindow.postMessage({ itachi: true, t: 'frame', id, bitmap }, '*', [bitmap]);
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
    const small = new OffscreenCanvas(320, 180), sctx = small.getContext('2d', { willReadFrequently: false });
    const effects = new Effects();
    Detector.acquire();

    let lastDetect = 0, inflight = false, stopped = false, timer = null;

    const renderOne = (src, sw, sh) => {
      const now = performance.now();
      if (canvas.width !== sw || canvas.height !== sh) { canvas.width = sw; canvas.height = sh; }
      if (!settings.enabled && fx.state !== 'visible') setState('visible');
      effects.draw(ctx, src, sw, sh, now);

      if (settings.enabled && Detector.ok && !inflight && now - lastDetect > 90) {
        inflight = true; lastDetect = now;
        const dw = 320, dh = Math.max(2, Math.round((320 * sh) / sw));
        if (small.width !== dw || small.height !== dh) { small.width = dw; small.height = dh; }
        sctx.drawImage(src, 0, 0, dw, dh);                 // synchronous copy, so the frame can be closed right after
        createImageBitmap(small)
          .then((bmp) => Detector.detect(bmp))
          .then((r) => { if (r) Gesture.update(r.match, performance.now()); })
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
      Detector.release();
      try { vTrack.stop(); } catch (_) {}
    };
    const nativeStop = outTrack.stop.bind(outTrack);
    outTrack.stop = () => { nativeStop(); cleanup(); };
    vTrack.addEventListener('ended', () => { cleanup(); outTrack.dispatchEvent(new Event('ended')); });

    // Make the processed track look like the real camera track to the meeting app.
    const nativeGetSettings = outTrack.getSettings.bind(outTrack);
    outTrack.getSettings = () => ({ ...nativeGetSettings(), ...vTrack.getSettings() });
    outTrack.applyConstraints = (c) => vTrack.applyConstraints(c);
    try { Object.defineProperty(outTrack, 'label', { get: () => vTrack.label }); } catch (_) {}

    LOG('camera hooked:', vTrack.label || 'camera', `${W}x${H}`);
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
