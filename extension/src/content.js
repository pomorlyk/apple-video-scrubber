(() => {
  'use strict';

  if (!window.AppleVideoScrubber) return;

  const STORAGE_KEY = 'appleVideoScrubberConfig';
  const currentHost = (() => {
    try {
      return window.location.hostname || '';
    } catch (_) {
      return '';
    }
  })();

  let savedRaw = Object.assign({}, window.APPLE_VIDEO_SCRUBBER_DEFAULTS, {
    disabledHosts: [],
  });

  function computeEffectiveConfig(raw) {
    const disabledHosts = Array.isArray(raw.disabledHosts) ? raw.disabledHosts : [];
    const siteDisabled = currentHost && disabledHosts.includes(currentHost);
    return Object.assign({}, window.APPLE_VIDEO_SCRUBBER_DEFAULTS, raw, {
      enabled: Boolean(raw.enabled) && !siteDisabled,
    });
  }

  const scrubber = new window.AppleVideoScrubber({
    initialConfig: computeEffectiveConfig(savedRaw),
    onConfigChange: (updatedEffective) => {
      // Preserve global enabled & disabledHosts while saving UI/behavior updates
      const next = Object.assign({}, savedRaw, updatedEffective, {
        enabled: savedRaw.enabled,
        disabledHosts: savedRaw.disabledHosts,
      });
      savedRaw = next;
      try {
        chrome.storage.local.set({ [STORAGE_KEY]: next });
      } catch (_) {
        // ignore
      }
    },
  });

  // Load persisted settings from chrome.storage.local
  try {
    chrome.storage.local.get([STORAGE_KEY], (res) => {
      if (chrome.runtime && chrome.runtime.lastError) return;
      if (res && res[STORAGE_KEY]) {
        savedRaw = Object.assign({}, savedRaw, res[STORAGE_KEY]);
        scrubber.updateConfig(computeEffectiveConfig(savedRaw), false);
      }
    });

    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'local' || !changes[STORAGE_KEY]) return;
      const newVal = changes[STORAGE_KEY].newValue;
      if (newVal) {
        savedRaw = Object.assign({}, savedRaw, newVal);
        scrubber.updateConfig(computeEffectiveConfig(savedRaw), false);
      }
    });

    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (!msg || !msg.type) return;
      if (msg.type === 'GET_STATUS') {
        if (window.top === window) {
          sendResponse({ ok: true, host: currentHost, status: scrubber.getStatus() });
        }
        return true;
      }
      if (msg.type === 'RESET_POS') {
        scrubber.resetFloatingBarPosition();
        sendResponse({ ok: true });
        return true;
      }
      if (msg.type === 'OPEN_SHEET') {
        if (window.top === window) scrubber.openSettings(true);
        sendResponse({ ok: true });
        return true;
      }
    });
  } catch (_) {
    // ignore outside extension runtime
  }
})();
