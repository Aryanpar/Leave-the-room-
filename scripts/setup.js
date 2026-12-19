// Downloads the MediaPipe hand landmarker model into models/. Requires Node 18+.
const fs = require('fs');
const path = require('path');
const URL_ = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';
const out = path.join(__dirname, '..', 'models', 'hand_landmarker.task');

(async () => {
  if (fs.existsSync(out) && fs.statSync(out).size > 1e6) return console.log('Model already present:', out);
  console.log('Downloading hand_landmarker.task ...');
  const res = await fetch(URL_);
  if (!res.ok) throw new Error('HTTP ' + res.status);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, Buffer.from(await res.arrayBuffer()));
  console.log('Saved', out, '(' + (fs.statSync(out).size / 1e6).toFixed(1) + ' MB)');
  console.log('Now reload the extension at chrome://extensions');
})().catch((e) => { console.error('Download failed:', e.message, '\nDownload it manually from:\n' + URL_ + '\nand save it as models/hand_landmarker.task'); process.exit(1); });
