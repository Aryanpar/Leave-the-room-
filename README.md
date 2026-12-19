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
- `detector/` is an extension-origin iframe running MediaPipe Hand Landmarker (WASM bundled in `lib/`), so site CSPs cannot block it. The page sends it 320 px frames about 10 times per second.
- `src/content.js` relays popup settings (chrome.storage) into the page.
- Effects: red flash, smoke sprites, 22 procedural crows with flapping wings, camera fade. States: visible -> vanishing -> hidden (black) -> appearing -> visible.

## The hand sign
The built-in preset is a placeholder: both hands up and together, index and middle fingers extended, ring and pinky curled. To use the real pose, open the popup, click **Calibrate my sign**, and hold your pose; it stores a landmark template and switches to **My calibrated sign**. Tune **Sensitivity** if it misfires or never triggers.

## Known limits
- Only apps that obtain the camera through `getUserMedia` in a page or frame covered by the match patterns work. Apps that open the camera in a Worker, a cross-origin frame outside the patterns, or the native Zoom/Teams clients are not supported. Add adapters in `inject.js` / `manifest.json` per platform.
- Edit `matches` in `manifest.json` to add other sites.
- The shortcut and popup button toggle in every open meeting tab.
- Calling `stop()` on a *clone* of the camera track will not release the physical camera until the processed track is stopped too.
