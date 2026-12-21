// Isolated-world bridge: chrome.storage <-> page (MAIN world) via window.postMessage,
// plus on-demand live detection status relay to the popup (zero traffic when popup is closed).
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
  let latestStatus = null;

  const send = () => {
    try {
      window.postMessage({ source: TAG, type: 'settings', base: chrome.runtime.getURL(''), settings }, '*');
    } catch (_) {}
  };

  chrome.storage.local.get('settings').then((r) => {
    settings = { ...DEFAULTS, ...(r.settings || {}) };
    send();
  }).catch(() => {});

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.settings) {
      settings = { ...DEFAULTS, ...(changes.settings.newValue || {}) };
      send();
    }
  });

  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || e.data.source !== TAG + '-page') return;
    if (e.data.type === 'hello') {
      send();
    } else if (e.data.type === 'status' && e.data.status) {
      latestStatus = e.data.status;
    }
  });

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || msg.type !== 'itachi-poll-status') return;
    try {
      window.postMessage({ source: TAG, type: 'request-status' }, '*');
    } catch (_) {}
    if (latestStatus) {
      try {
        chrome.runtime.sendMessage({
          type: 'itachi-status',
          isTop: window === window.top,
          status: latestStatus
        }).catch(() => {});
      } catch (_) {}
    }
    sendResponse({ ok: true, hasStatus: Boolean(latestStatus) });
  });
})();
