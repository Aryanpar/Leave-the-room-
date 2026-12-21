# 🦅 Itachi Vanish

> **Leave the room like a shinobi.**  
> A **Manifest V3 Chrome Extension** that watches for your hand seal in real time during browser video calls—then dissolves your camera feed into a red flash, billowing smoke, and **22 flapping crows**. Perform the sign again to reappear.

![Chrome Extension](https://img.shields.io/badge/Chrome-Manifest%20V3-4285F4?logo=googlechrome&logoColor=white)
![MediaPipe](https://img.shields.io/badge/Powered%20by-MediaPipe%20Hand%20Landmarker-00A8E8)
![Privacy](https://img.shields.io/badge/Privacy-100%25%20Local%20Inference-2EA44F)

---

## ✨ Features

- **Real-time 3D Hand Seal Detection:** Powered by bundled **MediaPipe Hand Landmarker** running locally via WebAssembly (`GPU` with automatic `CPU` fallback)—zero cloud calls, zero video leaving your device.
- **Cinematic Vanish Effect:** Smooth state transition (`visible → vanishing → hidden → appearing → visible`) with a crimson flash, procedural smoke sprites, **22 animated crows** with flapping wings, and camera fade-out.
- **Built-in & Custom Hand Signs:** Works out of the box with a two-hand seal preset, or **calibrate your own pose** in seconds (16 steady frames with outlier rejection and rotation-invariant v2 matching).
- **Live Status Popup:** Real-time telemetry for camera state, model delegate (`GPU`/`CPU`), detected hands & handedness, confidence score vs. threshold, hold progress, and inference FPS/latency.
- **Works Across Major Web Call Platforms:** Google Meet, Microsoft Teams, Zoom Web, Webex, and Whereby (audio is left completely untouched).
- **Instant Manual Toggle:** Press **`Alt + Shift + V`** or click the popup button anytime to vanish/reappear on demand.

---

## 🚀 Quick Start

### 1. Download the Hand Model
Make sure [Node.js](https://nodejs.org/) is installed, then run:
```bash
node scripts/setup.js
```
This downloads the ~8 MB MediaPipe hand landmarker model into `models/hand_landmarker.task`.

### 2. Load the Extension in Chrome
1. Open **`chrome://extensions`** in your browser.
2. Enable **Developer mode** (top-right toggle).
3. Click **Load unpacked** and select the `itachi-vanish` folder (the one containing `manifest.json`).

### 3. Join a Video Call
1. Open a **Google Meet / Teams / Zoom Web / Webex / Whereby** call **after** loading the extension *(refresh the tab if it was already open)*.
2. Turn your camera on.
3. Open **DevTools (`F12` → Console)** on the meeting tab to verify:
   - `[Itachi Vanish] camera hooked` — video stream intercepted.
   - `hand detector ready` — MediaPipe model loaded.
4. **Hold your hand sign for ~0.7 s**, press **`Alt + Shift + V`**, or use the popup button to vanish!

---

## 🤲 The Hand Sign

### Built-in Preset (Two-Hand Seal)
- Raise **both hands** up and close together.
- Keep your **index and middle fingers** extended and close together.
- **Curl** your ring and pinky fingers.
- Uses **3D joint angles and normalized ratios**, so it tolerates modest finger relaxation, hand tilt, and camera distance changes.

### Calibrate Your Own Sign
1. Open the extension popup while a meeting tab is active with the camera on.
2. Click **Calibrate my sign** and hold your preferred pose.
3. It records **16 steady frames**, tolerates brief dropped hands, aligns left/right ordering, filters out outliers, and saves a rotation-invariant **v2 landmark template**.
4. Switch to **My calibrated sign** and fine-tune **Sensitivity** and **Hold time** as needed.

---

## 📊 Live Status Panel

Open the extension popup during a call to inspect live diagnostics without leaving the tab:
- Camera hook state (`hooked` / inactive)
- Model readiness & active delegate (`GPU` or `CPU` fallback)
- Detected hand count & handedness (`Left` / `Right`)
- Live match status & confidence score vs. threshold
- Hold progress bar
- Inference rate (FPS) and latency (ms)

*(Powered by an on-demand relay in `src/content.js`—zero extra permissions and zero background traffic when the popup is closed.)*

---

## 🏗️ How It Works

```text
Meeting App (getUserMedia)
        │
        ▼
  src/inject.js (MAIN world, document_start)
   ├─ Intercepts video track (audio untouched)
   ├─ Sends frames (≤ 480px, ~10–12.5 FPS) ──► detector/ (Extension-origin iframe)
   │                                            ├─ MediaPipe Hand Landmarker (WASM in lib/)
   │                                            └─ detector/gesture-math.js (3D scoring & v2 templates)
   ├─ Temporal state machine (smoothing, hysteresis, 320ms grace period)
   └─ MediaStreamTrackProcessor → Canvas Effects → MediaStreamTrackGenerator
        │
        ▼
  Processed Outgoing Video Track (falls back to canvas.captureStream() if needed)
```

### Project Structure

| Path | Description |
| :--- | :--- |
| `manifest.json` | Manifest V3 config with `script-src 'self' 'wasm-unsafe-eval'` for local WASM execution. |
| `src/inject.js` | Intercepts `getUserMedia`, runs the temporal state machine, and renders smoke/crow effects. |
| `src/content.js` | Relays popup settings (`chrome.storage`) and on-demand live status between page and popup. |
| `src/background.js` | Extension service worker handling commands and tab coordination. |
| `detector/` | Extension-origin iframe (`detector.html`, `detector.js`) isolated from site CSPs. |
| `detector/gesture-math.js` | 3D landmark normalization (`worldLandmarks`), continuous multi-feature scoring, and outlier-resistant v2 calibration templates. |
| `popup/` | Extension popup UI (`popup.html`, `popup.css`, `popup.js`) for controls, calibration, and live telemetry. |
| `lib/` | Bundled MediaPipe `vision_bundle.mjs` and WASM runtime files. |
| `models/` | Stores `hand_landmarker.task` (downloaded via `scripts/setup.js`). |
| `scripts/setup.js` | Helper script to download the MediaPipe hand model. |
| `icons/` | Extension icons (`16px`, `48px`, `128px`). |

---

## 🛠️ Recent Improvements

- Added MV3 `content_security_policy` with `'wasm-unsafe-eval'` so bundled MediaPipe WebAssembly runs cleanly inside the detector iframe.
- Replaced binary 2D threshold checks with **continuous 3D multi-feature scoring** (joint angles, curl/extension ratios, finger closeness, tilt tolerance, and gated two-hand proximity).
- Upgraded custom calibration to capture **16 validated frames** with outlier rejection, transient drop tolerance, left/right alignment, and rotation-invariant v2 matching (with legacy v1 fallback).
- Added temporal smoothing, hysteresis, a **320 ms grace period** for missed frames, one-shot triggering, and clean release hysteresis before re-arming.
- Optimized the frame pipeline: aspect-preserving 480 px max detection resolution, non-overlapping inference guards, adaptive pacing, GPU-to-CPU fallback, init timeout/recovery, and delayed teardown on camera handoffs.
- Added model asset verification with explicit warnings if `models/hand_landmarker.task` is missing.
- Built the live detection status UI in the popup via an on-demand relay.

---

## ⚠️ Known Limits

- Only web apps that request the camera via `getUserMedia` inside a page or frame matching `manifest.json` patterns are supported. Native desktop apps (Zoom/Teams desktop clients), Workers, or cross-origin iframes outside those patterns are not supported.
- To support additional sites, edit the `matches` list in `manifest.json`.
- The keyboard shortcut (`Alt + Shift + V`) and popup toggle apply to all open meeting tabs.
- Calling `stop()` on a *cloned* camera track will not release the physical camera until the processed track is also stopped.
