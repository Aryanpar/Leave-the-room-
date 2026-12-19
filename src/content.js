// Isolated-world bridge: chrome.storage  <->  page (MAIN world) via window.postMessage.
(() => {
  const TAG = 'itachi-vanish';
  const DEFAULTS = {
    enabled: true,
    mode: 'tiger',        // 'tiger' (built-in two-hand seal) | 'custom' (calibrated template)
    sensitivity: 5,       // 1..10
    holdMs: 700,          // how long the sign must be held
    manualToggle: 0
  };
  let settings = { ...DEFAULTS };

  const send = () =>
    window.postMessage({ source: TAG, type: 'settings', base: chrome.runtime.getURL(''), settings }, '*');

  chrome.storage.local.get('settings').then((r) => {
    settings = { ...DEFAULTS, ...(r.settings || {}) };
    send();
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.settings) {
      settings = { ...DEFAULTS, ...(changes.settings.newValue || {}) };
      send();
    }
  });

  window.addEventListener('message', (e) => {
    if (e.source === window && e.data && e.data.source === TAG + '-page' && e.data.type === 'hello') send();
  });
})();
