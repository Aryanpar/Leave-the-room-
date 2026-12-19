# 🐦‍⬛ Itachi Vanish

<p align="center">
  <strong>Hold the sign. Vanish into smoke and crows.</strong><br>
  A Chrome extension that transforms your outgoing camera feed during browser-based video calls using hand-gesture detection and cinematic canvas effects.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Chrome-Manifest%20V3-4285F4?logo=googlechrome&logoColor=white" alt="Chrome Manifest V3">
  <img src="https://img.shields.io/badge/JavaScript-Vanilla-F7DF1E?logo=javascript&logoColor=222" alt="JavaScript">
  <img src="https://img.shields.io/badge/Hand%20Tracking-MediaPipe-4285F4" alt="MediaPipe">
  <img src="https://img.shields.io/badge/Status-Experimental-orange" alt="Experimental">
</p>

---

## ✨ What is Itachi Vanish?

**Itachi Vanish** is a Manifest V3 Chrome extension inspired by the iconic smoke-and-crow disappearance effect from *Naruto*.

During a supported browser video call, perform a hand sign and your **outgoing camera video** transitions into a burst of smoke and flying crows. Perform the sign again after disappearing to return to the camera.

You can also trigger the effect manually using the extension popup or `Alt + Shift + V`.

> **Note:** This is a visual effect applied to the outgoing video stream. It does not turn off your webcam or mute your microphone.

## 🎬 Features

- **Hand gesture detection** — uses MediaPipe Hand Landmarker to detect hand landmarks.
- **Custom gesture calibration** — capture your own hand pose and save its landmark template.
- **Cinematic vanish effect** — red flash, smoke sprites, animated crows, and camera fade.
- **Manual controls** — trigger vanish/return from the popup or keyboard shortcut.
- **Adjustable recognition** — tune gesture sensitivity and hold duration.
- **Audio preservation** — the processed stream replaces the video track while leaving audio tracks untouched.
- **CSP-friendly detector** — runs the MediaPipe detector in an extension-origin iframe with bundled WASM assets.

## 🧰 Tech used

| Technology | Purpose |
| --- | --- |
| Chrome Extensions Manifest V3 | Extension structure, permissions, popup, and commands |
| JavaScript | Extension logic and video effects |
| MediaPipe Hand Landmarker | Hand landmark detection |
| WebAssembly | MediaPipe runtime |
| MediaStream APIs | Camera stream interception and processed video output |
| Canvas 2D | Smoke, crow, flash, and fade rendering |
| Chrome Storage API | Persistent settings and calibration data |

## 📁 Project structure

```text
itachi-vanish/
├── detector/
│   ├── detector.html
│   └── detector.js
├── icons/
│   ├── icon16.png
│   ├── icon48.png
│   └── icon128.png
├── lib/
│   ├── MEDIAPIPE-LICENSE
│   ├── vision_bundle.mjs
│   └── wasm/
│       ├── vision_wasm_internal.js
│       └── vision_wasm_internal.wasm
├── models/
│   └── hand_landmarker.task       # downloaded by setup script
├── popup/
│   ├── popup.html
│   ├── popup.css
│   └── popup.js
├── scripts/
│   └── setup.js
├── src/
│   ├── background.js
│   ├── content.js
│   └── inject.js
├── manifest.json
└── README.md
```

## 🚀 Installation

### Requirements

- Google Chrome or a compatible Chromium-based browser.
- **Node.js 18 or later** (the setup script uses the built-in `fetch` API).
- A webcam.
- A supported browser-based meeting site.

### 1. Get the project

Clone the repository and move into its directory:

```bash
git clone https://github.com/YOUR_USERNAME/itachi-vanish.git
cd itachi-vanish
```

Alternatively, download the repository as a ZIP and extract it.

### 2. Download the MediaPipe model

Run the setup script from the project root:

```bash
node scripts/setup.js
```

The script downloads the MediaPipe Hand Landmarker model to:

```text
models/hand_landmarker.task
```

If the model is already present and larger than 1 MB, the script leaves it in place.

### 3. Load the extension in Chrome

1. Open `chrome://extensions`.
2. Turn on **Developer mode**.
3. Select **Load unpacked**.
4. Choose the `itachi-vanish` project folder containing `manifest.json`.
5. Confirm that **Itachi Vanish** appears in your extensions list.

### 4. Open a meeting

1. Open a supported meeting website after loading the extension.
2. If the meeting tab was already open, reload it.
3. Allow the site to use your camera and turn the camera on.
4. Keep the meeting tab open while testing the gesture or popup controls.

## ✋ Using the hand sign

### Built-in preset

The built-in `tiger` preset is a placeholder two-hand seal. It expects both hands raised and brought together, with the index and middle fingers extended and the ring and pinky fingers curled.

Recognition can vary with camera angle, lighting, hand position, and the visibility of both hands.

### Calibrate your own sign

To capture a custom pose:

1. Open a supported meeting tab and turn on your camera.
2. Open the Itachi Vanish extension popup.
3. Select **Calibrate my sign**.
4. Hold your desired pose during the three-second preparation period.
5. The extension captures a landmark template and selects **My calibrated sign**.

Use the popup's **Sensitivity** and **Hold time** controls to tune recognition. The default hold duration is approximately 700 ms.

### Manual activation

- Click **Vanish / return now** in the extension popup, or
- Press `Alt + Shift + V`.

You can change the shortcut at `chrome://extensions/shortcuts`.

The manual command updates extension settings, so it can toggle the effect in each open meeting tab where the extension is active.

## ⚙️ How it works

The extension intercepts camera acquisition in the page's main JavaScript world and supplies the meeting app with a processed video track.

```text
Meeting page calls getUserMedia()
                |
                v
     MAIN-world camera hook
          src/inject.js
                |
                v
       Original camera track
                |
        +-------+--------+
        |                |
        v                v
  Frame sampling    Video renderer
        |           Canvas effects
        v                |
  Detector iframe        |
  detector/              |
        |                |
        v                |
  MediaPipe landmarks    |
        |                |
        +-------+--------+
                |
                v
       Processed video track
                |
                v
       Meeting application
```

### Main components

**`src/inject.js` — page-world engine**

- Runs in the `MAIN` world at `document_start`.
- Wraps `navigator.mediaDevices.getUserMedia()` so the meeting page receives the processed video track.
- Uses `MediaStreamTrackProcessor` and `MediaStreamTrackGenerator` where available.
- Renders the camera and visual effects through a canvas.
- Uses `canvas.captureStream()` as a fallback when the insertable-stream APIs are unavailable.
- Manages the visible, vanishing, hidden, and appearing states.

**`detector/` — hand detection**

- Hosts MediaPipe Hand Landmarker in an extension-origin iframe.
- Loads the bundled MediaPipe JavaScript and WebAssembly runtime from `lib/`.
- Receives downscaled video frames from the page and returns hand landmark results.
- Keeps the detector isolated from the meeting site's page context and CSP.

**`src/content.js` — settings bridge**

- Reads settings from `chrome.storage.local`.
- Sends the extension settings and extension resource base URL to the page-world engine.
- Relays storage updates so popup changes can be applied.

**`src/background.js` — keyboard command**

- Listens for the `toggle-vanish` extension command.
- Updates the manual-toggle counter in stored settings.

**`popup/` — user controls**

- Enables or disables the extension's gesture behavior.
- Selects the built-in or calibrated sign.
- Starts custom gesture calibration.
- Adjusts sensitivity and hold time.
- Provides a manual vanish/return button.

### Effect sequence

The visual state machine is:

```text
VISIBLE
   |
   | gesture or manual toggle
   v
VANISHING
   |
   v
HIDDEN
   |
   | gesture or manual toggle
   v
APPEARING
   |
   v
VISIBLE
```

The transition combines a red flash, smoke sprites, procedural crow animation, and a camera fade. The effect uses 22 crows.

## 🧪 Troubleshooting

Open DevTools on the meeting tab and check the **Console**.

| Console message | Meaning |
| --- | --- |
| `[Itachi Vanish] camera hooked` | The page-world camera hook has been installed. |
| `[Itachi Vanish] hand detector ready` | The MediaPipe detector iframe has loaded and is ready. |

### The hand sign does not trigger

- Check that the extension is enabled.
- Make sure the meeting tab was opened or reloaded after the extension was loaded.
- Keep your hands clearly visible to the camera.
- Try improving the lighting and positioning your hands within the camera frame.
- Adjust **Sensitivity** and **Hold time** in the popup.
- Recalibrate your custom pose if needed.

### The detector does not load

- Run `node scripts/setup.js` from the extension root.
- Confirm that `models/hand_landmarker.task` exists.
- Reload the extension from `chrome://extensions`.
- Reload the meeting tab and check the Console again.

### Manual activation works, but gesture detection does not

Manual activation does not depend on successful hand detection. Check the model setup and the `hand detector ready` Console message.

## ⚠️ Compatibility and limitations

The extension is designed for browser meeting pages that obtain camera access through `getUserMedia()` in a page or frame covered by the extension's match patterns.

The manifest currently includes match patterns for:

- Google Meet
- Zoom for the web (`zoom.us` and `zoom.com`)
- Microsoft Teams web
- Webex
- Whereby

Actual compatibility can vary as these sites change their camera and frame architecture.

The extension does **not** support the native Zoom or Microsoft Teams desktop applications. Camera access performed in a worker or in an uncovered cross-origin frame may not be intercepted.

To add another website, review the `matches` entries in `manifest.json` and add the appropriate site patterns to the relevant content-script and web-accessible-resource entries. Test the site's camera flow before assuming compatibility.

**Camera track lifecycle:** stopping a clone of the original camera track does not necessarily release the physical camera while the processed track remains active. Stop the processed track as well when managing its lifecycle.

## 🔐 Privacy

The extension processes camera frames locally in the browser for hand detection and video effects. The project does not describe a cloud-based video processing service.

The extension requests the Chrome `storage` permission to save settings and calibration data. The browser meeting site still requires its own camera permission.

## 🛣️ Possible next steps

- [ ] Add more built-in hand-sign presets.
- [ ] Add more visual effect themes.
- [ ] Improve gesture recognition across different camera angles.
- [ ] Add effect customization controls.
- [ ] Test and document compatibility across more meeting platforms.
- [ ] Improve performance on lower-powered devices.

## 🤝 Contributing

Bug reports, ideas, and pull requests are welcome.

1. Fork the repository.
2. Create a branch for your change.
3. Make and test your changes.
4. Commit with a clear message.
5. Open a pull request describing the change.

Example:

```bash
git checkout -b feature/my-improvement
git add .
git commit -m "feat: describe the improvement"
git push origin feature/my-improvement
```

## 📄 Third-party notices

The project bundles MediaPipe runtime assets. See [`lib/MEDIAPIPE-LICENSE`](lib/MEDIAPIPE-LICENSE) for the included license notice.

Add a repository-level `LICENSE` file if you intend to publish this project with a specific open-source license.

---

<p align="center">
  <strong>“You are already under my genjutsu.”</strong><br><br>
  Made with ❤️ and a little shinobi magic.<br>
  <strong>ITACHI VANISH 🐦‍⬛</strong>
</p>
