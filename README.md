# Itachi Vanish

Chrome extension (Manifest V3). When you perform a hand sign in a browser video call, your outgoing camera dissolves into smoke and crows; perform it again and you return.

## Install
1. `node scripts/setup.js` (downloads the ~8 MB MediaPipe hand model into `models/`).
2. Open `chrome://extensions`, enable Developer mode, click **Load unpacked**, pick this folder.
3. Open a Google Meet / Teams / Zoom web / Webex / Whereby call **after** the extension is loaded (reload the tab if it was already open), and turn your camera on.
4. Hold the sign for about 0.7 s, or press **Alt+Shift+V** / the popup button to trigger it manually.

Open DevTools on the meeting tab: a `[Itachi Vanish] camera hooked` line confirms the camera was intercepted, and `hand detector ready` confirms the model loaded.

## How it works
- `src/inject.js` (MAIN world, document_start) wraps `MediaDevices.getUserMedia`, pipes the camera track through `MediaStreamTrackProcessor` -> canvas effects -> `MediaStreamTrackGenerator`, and returns the new track to the meeting app. Audio is untouched. Falls back to `canvas.captureStream()` if insertable streams are missing.
- `detector/` is an extension-origin iframe running MediaPipe Hand Landmarker (WASM bundled in `lib/`), so site CSPs cannot block it. `manifest.json` includes `script-src 'self' 'wasm-unsafe-eval'` for local WebAssembly execution. The page sends aspect-preserved frames (up to 480 px on the longest side) at roughly 10–12.5 attempts per second with adaptive backoff.
- `detector/gesture-math.js` handles 3D landmark normalization (`worldLandmarks` when available), continuous multi-feature scoring for the built-in two-hand seal, and rotation-invariant v2 templates for custom calibration with outlier rejection.
- `src/inject.js` includes a temporal state machine with confidence smoothing, hysteresis, a 320 ms missed-frame grace period, configurable hold time, one-shot triggering, and a clean release requirement before re-arming.
- `src/content.js` relays popup settings (`chrome.storage`) and on-demand live detection status between the page and the popup (no extra permissions and no traffic when the popup is closed).
- Effects: red flash, smoke sprites, 22 procedural crows with flapping wings, camera fade. States: visible -> vanishing -> hidden (black) -> appearing -> visible.

## The hand sign
The built-in preset detects both hands up and close together, index and middle fingers extended and close together, ring and pinky curled. It tolerates modest finger relaxation, hand tilt, and distance changes using 3D joint angles and normalized ratios. To use your own pose, open the popup (with a meeting tab open and camera on), click **Calibrate my sign**, and hold your pose while it records 16 steady frames; it filters out outliers, stores a v2 landmark template, and switches to **My calibrated sign**. Tune **Sensitivity** and **Hold time** if needed.

## Live status panel
The popup displays real-time camera state, model/delegate status (`GPU` or `CPU` fallback), detected hand count and handedness, match status, confidence score vs. threshold, hold progress, and inference rate/latency.

## Changes
- Added MV3 `content_security_policy` with `'wasm-unsafe-eval'` so bundled MediaPipe WebAssembly runs in the detector iframe.
- Replaced binary 2D threshold checks with continuous 3D multi-feature scoring (joint angles, curl/extension ratios, finger closeness, tilt tolerance, and gated two-hand proximity).
- Upgraded custom calibration to capture 16 validated frames, tolerate transient dropped hands, align left/right ordering, reject outliers, and match using rotation-invariant v2 features (with legacy v1 fallback).
- Added temporal smoothing, hysteresis, a 320 ms grace period for brief missed frames, one-shot triggering, and continuous release hysteresis before re-arming.
- Improved camera frame pipeline: aspect-preserving 480 px max detection resolution, non-overlapping inference guards, adaptive pacing, GPU-to-CPU runtime fallback, detector init timeout/recovery, and delayed teardown on camera handoffs.
- Added model asset verification with explicit warnings when `models/hand_landmarker.task` is missing.
- Added live detection status UI in the popup via an on-demand relay in `src/content.js`.

## Known limits
- Only apps that obtain the camera through `getUserMedia` in a page or frame covered by the match patterns work. Apps that open the camera in a Worker, a cross-origin frame outside the patterns, or the native Zoom/Teams clients are not supported. Add adapters in `inject.js` / `manifest.json` per platform.
- Edit `matches` in `manifest.json` to add other sites.
- The shortcut and popup button toggle in every open meeting tab.
- Calling `stop()` on a *clone* of the camera track will not release the physical camera until the processed track is stopped too.
