(() => {
  'use strict';

  const STORAGE_KEY = 'appleVideoScrubberConfig';

  const DEFAULTS = {
    enabled: true,
    playerMode: 'auto',
    gestureEnabled: true,
    floatingBarEnabled: true,
    floatingBarCollapsed: false,
    floatingBarWidth: 340,
    floatingBarScale: 1.0,
    floatingBarLocked: false,
    floatingBarPos: { xPct: 50, yPct: 86 },
    floatingBarPosWide: { xPct: 76, yPct: 86 },
    sensitivityMode: 'apple',
    sensitivityMultiplier: 1.2,
    fastSwipeBoost: true,
    fixedSecondsPerScreen: 180,
    pauseWhileScrubbing: true,
    livePlaybackScrub: true,
    preloadFrameTape: true,
    useFastSeek: true,
    minSeekIntervalMs: 16,
    hapticFeedback: true,
    swipeScope: 'anywhere',
    desktopMouseSupport: true,
    showPrecisionGuide: true,
    disabledHosts: [],
  };

  let config = Object.assign({}, DEFAULTS);
  let activeTabId = null;
  let activeHost = '';

  const $ = (id) => document.getElementById(id);

  function formatTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) sec = 0;
    const total = Math.floor(sec);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const pad = (n) => (n < 10 ? '0' + n : '' + n);
    return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
  }

  function saveConfig(patch) {
    config = Object.assign({}, config, patch);
    chrome.storage.local.set({ [STORAGE_KEY]: config });
    render();
  }

  function render() {
    $('enabled').checked = Boolean(config.enabled);
    $('gestureEnabled').checked = Boolean(config.gestureEnabled);
    $('floatingBarEnabled').checked = Boolean(config.floatingBarEnabled);
    $('floatingBarLocked').checked = Boolean(config.floatingBarLocked);
    $('pauseWhileScrubbing').checked = Boolean(config.pauseWhileScrubbing);
    $('livePlaybackScrub').checked = config.livePlaybackScrub !== false;
    $('preloadFrameTape').checked = config.preloadFrameTape !== false;
    $('useFastSeek').checked = Boolean(config.useFastSeek);
    $('hapticFeedback').checked = Boolean(config.hapticFeedback);
    $('fastSwipeBoost').checked = config.fastSwipeBoost !== false;

    $('playerMode').value = config.playerMode || 'auto';
    $('swipeScope').value = config.swipeScope || 'anywhere';
    $('sensitivityMode').value = config.sensitivityMode || 'apple';

    const barW = Number(config.floatingBarWidth || 340);
    $('floatingBarWidth').value = barW;
    $('barWidthValue').textContent = `${barW} px`;

    const barScalePct = Math.round(Number(config.floatingBarScale || 1) * 100);
    $('floatingBarScale').value = barScalePct;
    $('barScaleValue').textContent = `${barScalePct}%`;

    const sensMult = Number(config.sensitivityMultiplier || 1.2);
    $('sensitivityMultiplierPct').value = Math.round(sensMult * 100);
    $('sensMultValue').textContent = `${sensMult.toFixed(1)}×`;

    const sec = Number(config.fixedSecondsPerScreen || 180);
    $('fixedSecondsPerScreen').value = sec;
    $('secValue').textContent = `${sec} 秒`;

    const interval = config.minSeekIntervalMs !== undefined ? Number(config.minSeekIntervalMs) : 16;
    $('minSeekIntervalMs').value = interval;
    $('intervalValue').textContent = interval === 0 ? '0 ms (满速)' : `${interval} ms`;

    if (activeHost) {
      $('siteToggleRow').style.display = 'flex';
      $('siteHostLabel').textContent = activeHost;
      const disabled = Array.isArray(config.disabledHosts) && config.disabledHosts.includes(activeHost);
      $('siteEnabled').checked = !disabled;
    } else {
      $('siteToggleRow').style.display = 'none';
    }
  }

  function bindControls() {
    const checkboxes = [
      'enabled',
      'gestureEnabled',
      'floatingBarEnabled',
      'floatingBarLocked',
      'pauseWhileScrubbing',
      'livePlaybackScrub',
      'preloadFrameTape',
      'useFastSeek',
      'hapticFeedback',
      'fastSwipeBoost',
    ];
    checkboxes.forEach((id) => {
      $(id).addEventListener('change', (e) => {
        saveConfig({ [id]: e.target.checked });
      });
    });

    $('playerMode').addEventListener('change', (e) => {
      saveConfig({ playerMode: e.target.value });
    });

    $('swipeScope').addEventListener('change', (e) => {
      saveConfig({ swipeScope: e.target.value });
    });

    $('sensitivityMode').addEventListener('change', (e) => {
      saveConfig({ sensitivityMode: e.target.value });
    });

    $('floatingBarWidth').addEventListener('input', (e) => {
      saveConfig({ floatingBarWidth: Number(e.target.value) });
    });

    $('floatingBarScale').addEventListener('input', (e) => {
      saveConfig({ floatingBarScale: Number(e.target.value) / 100 });
    });

    $('sensitivityMultiplierPct').addEventListener('input', (e) => {
      saveConfig({ sensitivityMultiplier: Number(e.target.value) / 100 });
    });

    $('fixedSecondsPerScreen').addEventListener('input', (e) => {
      saveConfig({ fixedSecondsPerScreen: Number(e.target.value) });
    });

    $('minSeekIntervalMs').addEventListener('input', (e) => {
      saveConfig({ minSeekIntervalMs: Number(e.target.value) });
    });

    $('siteEnabled').addEventListener('change', (e) => {
      if (!activeHost) return;
      const list = new Set(Array.isArray(config.disabledHosts) ? config.disabledHosts : []);
      if (e.target.checked) {
        list.delete(activeHost);
      } else {
        list.add(activeHost);
      }
      saveConfig({ disabledHosts: Array.from(list) });
    });

    $('resetPosBtn').addEventListener('click', () => {
      saveConfig({
        floatingBarPos: { xPct: 50, yPct: 86 },
        floatingBarPosWide: { xPct: 76, yPct: 86 },
        floatingBarCollapsed: false,
      });
      if (activeTabId !== null) {
        chrome.tabs.sendMessage(activeTabId, { type: 'RESET_POS' }, () => {
          void chrome.runtime.lastError;
        });
      }
      const btn = $('resetPosBtn');
      const prev = btn.textContent;
      btn.textContent = '已重置悬浮条位置 ✓';
      setTimeout(() => {
        btn.textContent = prev;
      }, 1200);
    });
  }

  function queryActiveTab() {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (!tabs || !tabs[0]) return;
      const tab = tabs[0];
      activeTabId = tab.id;
      try {
        const u = new URL(tab.url || '');
        if (u.protocol === 'http:' || u.protocol === 'https:') {
          activeHost = u.hostname;
        }
      } catch (_) {
        // ignore
      }
      render();

      chrome.tabs.sendMessage(tab.id, { type: 'GET_STATUS' }, (resp) => {
        if (chrome.runtime.lastError || !resp || !resp.ok) {
          $('statusDot').classList.remove('active');
          $('statusTitle').textContent = '当前页面未加载脚本';
          $('statusSub').textContent = '系统内置页不可注入，请打开视频网页';
          return;
        }
        const st = resp.status;
        if (st && st.hasVideo) {
          $('statusDot').classList.add('active');
          $('statusTitle').textContent = st.isRemote ? '已接管内嵌框架视频' : '已检测到网页视频';
          $('statusSub').textContent = `当前进度 ${formatTime(st.currentTime)} / ${formatTime(st.duration)} · ${st.paused ? '已暂停' : '播放中'}`;
        } else {
          $('statusDot').classList.remove('active');
          $('statusTitle').textContent = '待命中（暂未检测到视频）';
          $('statusSub').textContent = '开始播放任意 HTML5 视频后自动激活';
        }
      });
    });
  }

  bindControls();
  chrome.storage.local.get([STORAGE_KEY], (res) => {
    if (res && res[STORAGE_KEY]) {
      config = Object.assign({}, DEFAULTS, res[STORAGE_KEY]);
    }
    render();
    queryActiveTab();
  });
})();
