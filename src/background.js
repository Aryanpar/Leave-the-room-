// Keyboard shortcut (Alt+Shift+V) -> bump a counter in settings.
// Every meeting tab listens to storage changes and toggles when the counter changes.
chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'toggle-vanish') return;
  const { settings = {} } = await chrome.storage.local.get('settings');
  settings.manualToggle = (settings.manualToggle || 0) + 1;
  await chrome.storage.local.set({ settings });
});
