// ==UserScript==
// @name         丝滑进度条 · Apple-Style Video Scrubber
// @namespace    https://local.apple-video-scrubber/
// @version      2.0.0
// @description  安卓/桌面浏览器视频进度条终极引擎：苹果手摇放映机(0.15×~16×) + 15fps高密倒放环 + 双路并行预载 + B站/YouTube官方雪碧流 + One-Euro零滞后防抖。
// @match        *://*/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @run-at       document-start
// ==/UserScript==

(() => {
  'use strict';

  if (window.__APPLE_VIDEO_SCRUBBER_LOADED__) return;
  window.__APPLE_VIDEO_SCRUBBER_LOADED__ = true;

  const MSG_NS = '__APPLE_VIDEO_SCRUBBER_V1__';

  const DEFAULT_CONFIG = {
    enabled: true,
    playerMode: 'auto', // 'auto' (原生自动苹果接管,大站保留原按钮) | 'apple' (强制苹果接管) | 'floating' (原生+悬浮条)
    gestureEnabled: true,
    floatingBarEnabled: true,
    floatingBarCollapsed: false,
    floatingBarWidth: 340, // 单手友好宽度 (220~520px)
    floatingBarScale: 1.0, // 整体缩放比例 (0.8~1.35)
    floatingBarLocked: false, // 锁定位置与大小，防误拖
    floatingBarPos: { xPct: 50, yPct: 86 },
    floatingBarPosWide: { xPct: 76, yPct: 86 }, // 展开大屏默认偏右，适配右手单手持机
    sensitivityMode: 'apple', // 'apple' (智能全片自适应+微调) | 'proportional' (全片100%) | 'fixed' (固定秒数/屏)
    sensitivityMultiplier: 1.2, // 智能模式灵敏度倍率 (0.5 ~ 3.0)
    fastSwipeBoost: true, // 快速甩动自动加速
    fixedSecondsPerScreen: 180, // 固定模式每屏秒数 (30 ~ 600)
    pauseWhileScrubbing: true,
    livePlaybackScrub: true, // 正向拖动实时变速连续播放 (0.15x ~ 12x 像手摇放映机)
    preloadFrameTape: true, // 后台预加载+实时缓存帧磁带 (倒拖/大跨度飞甩 120Hz 连续画面)
    useFastSeek: true,
    minSeekIntervalMs: 16,
    hapticFeedback: true,
    swipeScope: 'anywhere', // 'anywhere' | 'videoOnly'
    desktopMouseSupport: true,
    showPrecisionGuide: true,
  };

  function clamp(val, min, max) {
    return Math.min(max, Math.max(min, val));
  }

  function formatTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) sec = 0;
    const total = Math.floor(sec);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const pad = (n) => (n < 10 ? '0' + n : '' + n);
    return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
  }

  function formatDelta(delta) {
    const sign = delta >= 0 ? '+' : '-';
    const abs = Math.abs(delta);
    if (abs < 10) {
      return `${sign}${abs.toFixed(1)}s`;
    }
    return `${sign}${formatTime(abs)}`;
  }

  function vibrate(ms) {
    try {
      if (navigator.vibrate) navigator.vibrate(ms);
    } catch (_) {
      // ignore
    }
  }

  function getVideoRange(video) {
    const dur = video.duration;
    if (Number.isFinite(dur) && dur > 0) {
      return { min: 0, max: dur, duration: dur };
    }
    try {
      if (video.seekable && video.seekable.length > 0) {
        const min = video.seekable.start(0);
        const max = video.seekable.end(video.seekable.length - 1);
        if (Number.isFinite(min) && Number.isFinite(max) && max - min > 1) {
          return { min, max, duration: max - min };
        }
      }
    } catch (_) {
      // ignore
    }
    return null;
  }

  function getBufferedEnd(video, currentTime) {
    try {
      const b = video.buffered;
      for (let i = 0; i < b.length; i++) {
        if (currentTime >= b.start(i) - 0.5 && currentTime <= b.end(i) + 0.5) {
          return b.end(i);
        }
      }
      if (b.length > 0) return b.end(b.length - 1);
    } catch (_) {
      // ignore
    }
    return currentTime;
  }

  function isTimeBuffered(video, targetTime) {
    try {
      const b = video.buffered;
      for (let i = 0; i < b.length; i++) {
        if (targetTime >= b.start(i) - 0.25 && targetTime <= b.end(i) + 0.25) {
          return true;
        }
      }
    } catch (_) {
      // ignore
    }
    return false;
  }

  // Cached open Shadow DOM roots so we never run expensive full-page `querySelectorAll('*')` during scrubbing!
  const _cachedShadowRoots = new Set();
  let _lastDeepShadowScanTs = 0;

  /**
   * Fast <video> collector:
   * - O(1) fast path via document.querySelectorAll('video') + cached Shadow DOM roots.
   * - Only scans full DOM tree for new open Shadow DOMs when no video is found and cooldown elapsed.
   */
  function collectVideos(root = document, allowDeepShadowScan = false) {
    const out = [];
    if (!root) return out;
    try {
      const vids = root.querySelectorAll('video');
      for (let i = 0; i < vids.length; i++) out.push(vids[i]);

      if (_cachedShadowRoots.size > 0) {
        _cachedShadowRoots.forEach((sr) => {
          try {
            if (!sr.host || !sr.host.isConnected) {
              _cachedShadowRoots.delete(sr);
              return;
            }
            const sv = sr.querySelectorAll('video');
            for (let i = 0; i < sv.length; i++) out.push(sv[i]);
          } catch (_) {
            _cachedShadowRoots.delete(sr);
          }
        });
      }

      if (out.length === 0 && allowDeepShadowScan) {
        const now = performance.now();
        if (now - _lastDeepShadowScanTs >= 3000) {
          _lastDeepShadowScanTs = now;
          const scanRoot = (node) => {
            try {
              const all = node.querySelectorAll('*');
              for (let i = 0; i < all.length; i++) {
                const sr = all[i].shadowRoot;
                if (sr) {
                  _cachedShadowRoots.add(sr);
                  const sv = sr.querySelectorAll('video');
                  for (let j = 0; j < sv.length; j++) out.push(sv[j]);
                  scanRoot(sr);
                }
              }
            } catch (_) {
              // ignore
            }
          };
          scanRoot(root);
        }
      }
    } catch (_) {
      // ignore
    }
    return out;
  }

  function getFullscreenElement() {
    return (
      document.fullscreenElement ||
      document.webkitFullscreenElement ||
      document.mozFullScreenElement ||
      document.msFullscreenElement ||
      null
    );
  }

  function isInteractiveInput(target) {
    if (!target || target.nodeType !== 1) return false;
    const tag = target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'OPTION') {
      return true;
    }
    if (target.isContentEditable) return true;
    return false;
  }

  /**
   * Adaptive one-screen span (in seconds) for Apple mode so short clips stay precise
   * while long videos (30m / 2h) scrub effortlessly without endless swiping.
   */
  function computeAdaptiveBaseSpan(duration, sensitivityMultiplier = 1.2) {
    const mult = clamp(Number(sensitivityMultiplier) || 1.2, 0.4, 3.0);
    if (!Number.isFinite(duration) || duration <= 0) return 90 * mult;
    let coverage;
    if (duration <= 180) {
      coverage = 1.0;
    } else {
      const logMin = Math.log10(180);
      const logMax = Math.log10(7200);
      const t = clamp((Math.log10(duration) - logMin) / (logMax - logMin), 0, 1.35);
      coverage = clamp(1.0 - 0.58 * Math.pow(t, 0.85), 0.34, 1.0);
    }
    const rawSpan = duration * coverage * mult;
    return clamp(rawSpan, Math.min(duration, 15), Math.max(duration * 1.4, 30));
  }

  function getPrecisionTier(dy, duration, source = 'screen', sensitivityMultiplier = 1.2) {
    // dy = currentY - anchorY (negative = finger moved UP, positive = finger moved DOWN)
    const vh = Math.max(window.innerHeight || 640, 260);

    if (source === 'bar') {
      // True iPhone AVPlayer behavior: dragging on the bar stays 1x within a generous deadzone;
      // pulling AWAY from the bar (either UP or DOWN, critical when bar sits near bottom!)
      // smoothly enters Apple fine-scrubbing tiers without jumping.
      const absDy = Math.abs(dy);
      const deadZone = clamp(vh * 0.125, 72, 108);
      const step = clamp(vh * 0.115, 64, 96);
      if (absDy < deadZone) {
        return {
          id: 'normal',
          short: '1×',
          label: '全片跟手 1×',
          mult: 1.0,
          color: '#ffffff',
        };
      }
      if (absDy < deadZone + step) {
        return {
          id: 'half',
          short: '0.5×',
          label: '精细 0.5×',
          mult: 0.5,
          color: '#64d2ff',
        };
      }
      if (absDy < deadZone + step * 2) {
        return {
          id: 'fine',
          short: '0.25×',
          label: '超精 0.25×',
          mult: 0.25,
          color: '#30d158',
        };
      }
      return {
        id: 'frame',
        short: '0.08×',
        label: '逐帧 0.08×',
        mult: 0.08,
        color: '#bf5af2',
      };
    }

    // Screen-wide swipe: generous 1x deadzone prevents natural thumb arc from triggering slow tiers!
    const upThreshold = clamp(vh * 0.12, 68, 102);
    const downDeadZone = clamp(vh * 0.145, 86, 128);
    const downStep = clamp(vh * 0.115, 68, 96);

    const fastMult = clamp(
      duration > 1800 ? 2.8 : 2.2,
      2.0,
      3.5
    );
    if (dy <= -upThreshold) {
      return {
        id: 'fast',
        short: `${fastMult.toFixed(1)}×`,
        label: `快速 ${fastMult.toFixed(1)}×`,
        mult: fastMult,
        color: '#ff9f0a',
      };
    }
    if (dy < downDeadZone) {
      const mLabel = Math.abs((Number(sensitivityMultiplier) || 1.2) - 1.0) > 0.05
        ? `自适应 1×`
        : '标准 1×';
      return {
        id: 'normal',
        short: '1×',
        label: mLabel,
        mult: 1.0,
        color: '#ffffff',
      };
    }
    if (dy < downDeadZone + downStep) {
      return {
        id: 'half',
        short: '0.5×',
        label: '精细 0.5×',
        mult: 0.5,
        color: '#64d2ff',
      };
    }
    if (dy < downDeadZone + downStep * 2) {
      return {
        id: 'fine',
        short: '0.25×',
        label: '超精 0.25×',
        mult: 0.25,
        color: '#30d158',
      };
    }
    return {
      id: 'frame',
      short: '0.08×',
      label: '逐帧 0.08×',
      mult: 0.08,
      color: '#bf5af2',
    };
  }

  /**
   * Compute the exact visible content rectangle of a <video> accounting for object-fit (contain/cover/fill)
   * so the FrameTape preview canvas aligns pixel-for-pixel with the rendered video frame.
   */
  function computeRenderedVideoRect(video) {
    if (!video || typeof video.getBoundingClientRect !== 'function') return null;
    const rect = video.getBoundingClientRect();
    if (rect.width < 16 || rect.height < 16) return null;

    const vw = video.videoWidth || 0;
    const vh = video.videoHeight || 0;
    if (!vw || !vh) {
      return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
    }

    let fit = 'contain';
    try {
      const cs = window.getComputedStyle ? window.getComputedStyle(video) : null;
      if (cs && cs.objectFit) fit = cs.objectFit;
    } catch (_) {
      // ignore
    }

    if (fit === 'fill' || fit === 'cover') {
      return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
    }

    const elemRatio = rect.width / rect.height;
    const vidRatio = vw / vh;
    let drawW = rect.width;
    let drawH = rect.height;
    if (vidRatio > elemRatio) {
      drawH = rect.width / vidRatio;
    } else {
      drawW = rect.height * vidRatio;
    }
    return {
      left: rect.left + (rect.width - drawW) / 2,
      top: rect.top + (rect.height - drawH) / 2,
      width: drawW,
      height: drawH,
    };
  }

  /**
   * One-Euro Filter (Apple/VR-grade zero-lag adaptive jitter smoother):
   * - Filters high-frequency touch digitizer micro-jitter during slow precision scrubbing
   *   so playback feels like gliding on silk.
   * - Dynamically raises cutoff frequency during fast flicks for ZERO perceptual lag.
   */
  class OneEuroFilter {
    constructor(minCutoff = 3.6, beta = 0.055, dCutoff = 1.0) {
      this.minCutoff = minCutoff;
      this.beta = beta;
      this.dCutoff = dCutoff;
      this.reset();
    }
    reset(val = null, ts = 0) {
      this.xPrev = val;
      this.dxPrev = 0;
      this.tPrev = ts;
    }
    _alpha(cutoff, dt) {
      const tau = 1.0 / (2 * Math.PI * cutoff);
      return 1.0 / (1.0 + tau / Math.max(dt, 0.001));
    }
    filter(x, tsMs) {
      if (this.xPrev === null) {
        this.xPrev = x;
        this.dxPrev = 0;
        this.tPrev = tsMs;
        return x;
      }
      const dt = clamp((tsMs - this.tPrev) / 1000, 0.002, 0.12);
      this.tPrev = tsMs;
      const dx = (x - this.xPrev) / dt;
      const aD = this._alpha(this.dCutoff, dt);
      const dxHat = aD * dx + (1 - aD) * this.dxPrev;
      this.dxPrev = dxHat;
      const cutoff = this.minCutoff + this.beta * Math.abs(dxHat);
      const aX = this._alpha(cutoff, dt);
      const xHat = aX * x + (1 - aX) * this.xPrev;
      this.xPrev = xHat;
      return xHat;
    }
  }

  /**
   * Official Storyboard / Sprite Sheet Provider (YouTube & Bilibili):
   * Zero-decode, instant full-video preview frames across hours-long unbuffered streams!
   * Silently no-ops on unsupported sites or if metadata is unavailable.
   */
  class StoryboardProvider {
    constructor() {
      this.reset();
    }

    reset() {
      this.ready = false;
      this.sourceKey = '';
      this.kind = ''; // 'yt' | 'bili'
      this.sheets = new Map(); // sheetIndex -> { img, loaded, failed }
      this.meta = null;
    }

    attachForPage(video) {
      const href = (() => {
        try { return window.location.href || ''; } catch (_) { return ''; }
      })();
      const host = (() => {
        try { return window.location.hostname || ''; } catch (_) { return ''; }
      })();
      if (!href || this.sourceKey === href) return;
      this.reset();
      this.sourceKey = href;

      if (host.endsWith('youtube.com')) {
        this._initYouTube(video);
      } else if (host.endsWith('bilibili.com')) {
        this._initBilibili(href);
      }
    }

    _initYouTube(video) {
      try {
        let spec = null;
        if (
          window.ytInitialPlayerResponse &&
          window.ytInitialPlayerResponse.storyboards &&
          window.ytInitialPlayerResponse.storyboards.playerStoryboardSpecRenderer
        ) {
          spec = window.ytInitialPlayerResponse.storyboards.playerStoryboardSpecRenderer.spec;
        }
        if (!spec && document.scripts) {
          for (let i = 0; i < document.scripts.length; i++) {
            const txt = document.scripts[i].textContent || '';
            if (txt.includes('playerStoryboardSpecRenderer')) {
              const m = txt.match(/"playerStoryboardSpecRenderer"\s*:\s*\{\s*"spec"\s*:\s*"([^"]+)"/);
              if (m && m[1]) {
                spec = m[1].replace(/\\u0026/g, '&').replace(/\\\//g, '/');
                break;
              }
            }
          }
        }
        if (!spec) return;

        const parts = spec.split('|');
        if (parts.length < 2) return;
        const baseUrl = parts[0];
        // Pick the highest-res level available (usually L2 or L3)
        const levelIdx = Math.min(parts.length - 2, 2);
        const levelParts = parts[levelIdx + 1].split('#');
        if (levelParts.length < 8) return;

        const w = Number(levelParts[0]);
        const h = Number(levelParts[1]);
        const count = Number(levelParts[2]);
        const cols = Number(levelParts[3]);
        const rows = Number(levelParts[4]);
        let intervalMs = Number(levelParts[5]);
        const name = levelParts[6];
        const sigh = levelParts[7];
        if (!w || !h || !count || !cols || !rows) return;

        const dur = video && Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
        if (!intervalMs && dur > 0) {
          intervalMs = (dur * 1000) / count;
        }
        if (!intervalMs) intervalMs = 2000;

        this.kind = 'yt';
        this.meta = { baseUrl, levelIdx, w, h, count, cols, rows, intervalSec: intervalMs / 1000, name, sigh };
        this.ready = true;
        // Eagerly warm first 2 sprite sheets (~100-200 frames!)
        this._ensureSheet(0);
        this._ensureSheet(1);
      } catch (_) {
        // ignore
      }
    }

    _initBilibili(href) {
      try {
        if (typeof fetch !== 'function') return;
        let bvid = '';
        let cid = '';
        const bm = href.match(/\/(BV[0-9A-Za-z]+)/);
        if (bm) bvid = bm[1];
        const st = window.__INITIAL_STATE__;
        if (st && st.videoData) {
          if (!bvid && st.videoData.bvid) bvid = st.videoData.bvid;
          if (st.videoData.cid) cid = String(st.videoData.cid);
        }
        if (!bvid) return;

        const keySnap = this.sourceKey;
        const url = `https://api.bilibili.com/x/player/videoshot?bvid=${encodeURIComponent(bvid)}${cid ? `&cid=${encodeURIComponent(cid)}` : ''}&index=1`;
        fetch(url, { credentials: 'include' })
          .then((r) => (r.ok ? r.json() : null))
          .then((json) => {
            if (this.sourceKey !== keySnap) return;
            const d = json && json.code === 0 ? json.data : null;
            if (!d || !Array.isArray(d.image) || !d.image.length || !Array.isArray(d.index) || !d.index.length) {
              return;
            }
            const urls = d.image.map((u) => (u.startsWith('//') ? 'https:' + u : u));
            this.kind = 'bili';
            this.meta = {
              urls,
              cols: Number(d.img_x_len) || 10,
              rows: Number(d.img_y_len) || 10,
              w: Number(d.img_x_size) || 160,
              h: Number(d.img_y_size) || 90,
              index: d.index,
            };
            this.ready = true;
            this._ensureSheet(0);
            if (urls.length > 1) this._ensureSheet(1);
          })
          .catch(() => {});
      } catch (_) {
        // ignore
      }
    }

    _getSheetUrl(sheetIdx) {
      if (!this.meta) return null;
      if (this.kind === 'yt') {
        const { baseUrl, levelIdx, name, sigh } = this.meta;
        const imgName = name.replace('$M', String(sheetIdx));
        let u = baseUrl.replace('$L', String(levelIdx)).replace('$N', imgName);
        u += (u.includes('?') ? '&' : '?') + 'sigh=' + encodeURIComponent(sigh);
        return u;
      }
      if (this.kind === 'bili') {
        return this.meta.urls[sheetIdx] || null;
      }
      return null;
    }

    _ensureSheet(sheetIdx) {
      if (sheetIdx < 0) return null;
      let entry = this.sheets.get(sheetIdx);
      if (entry) return entry;
      const url = this._getSheetUrl(sheetIdx);
      if (!url) return null;
      const img = new Image();
      img.referrerPolicy = 'no-referrer';
      entry = { img, loaded: false, failed: false };
      img.onload = () => { entry.loaded = true; };
      img.onerror = () => { entry.failed = true; };
      img.src = url;
      this.sheets.set(sheetIdx, entry);
      return entry;
    }

    lookup(targetTime) {
      if (!this.ready || !this.meta) return null;
      if (this.kind === 'yt') {
        const { count, cols, rows, w, h, intervalSec } = this.meta;
        const perSheet = cols * rows;
        const frameIdx = clamp(Math.round(targetTime / intervalSec), 0, count - 1);
        const sheetIdx = Math.floor(frameIdx / perSheet);
        const inSheet = frameIdx % perSheet;
        const entry = this._ensureSheet(sheetIdx);
        // Proactively warm adjacent sheet for seamless continuous scrubbing across sheet boundaries
        if (inSheet > perSheet * 0.7) this._ensureSheet(sheetIdx + 1);
        if (inSheet < perSheet * 0.3 && sheetIdx > 0) this._ensureSheet(sheetIdx - 1);
        if (!entry || !entry.loaded || entry.failed || !entry.img.naturalWidth) return null;

        const col = inSheet % cols;
        const row = Math.floor(inSheet / cols);
        return {
          kind: 'sprite',
          t: frameIdx * intervalSec,
          img: entry.img,
          sx: col * w,
          sy: row * h,
          sw: w,
          sh: h,
        };
      }

      if (this.kind === 'bili') {
        const { cols, rows, w, h, index } = this.meta;
        const perSheet = cols * rows;
        // Binary search Bilibili timestamp index array
        let lo = 0;
        let hi = index.length - 1;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (index[mid] < targetTime) lo = mid + 1;
          else hi = mid;
        }
        let bestIdx = lo;
        if (lo > 0 && Math.abs(index[lo - 1] - targetTime) < Math.abs(index[lo] - targetTime)) {
          bestIdx = lo - 1;
        }
        const sheetIdx = Math.floor(bestIdx / perSheet);
        const inSheet = bestIdx % perSheet;
        const entry = this._ensureSheet(sheetIdx);
        if (inSheet > perSheet * 0.7) this._ensureSheet(sheetIdx + 1);
        if (inSheet < perSheet * 0.3 && sheetIdx > 0) this._ensureSheet(sheetIdx - 1);
        if (!entry || !entry.loaded || entry.failed || !entry.img.naturalWidth) return null;

        const col = inSheet % cols;
        const row = Math.floor(inSheet / cols);
        return {
          kind: 'sprite',
          t: index[bestIdx],
          img: entry.img,
          sx: col * w,
          sy: row * h,
          sw: w,
          sh: h,
        };
      }

      return null;
    }
  }

  /**
   * FrameTapeCache v2 (3-Tier Ultra-Fluid Frame Pyramid):
   * - Tier 1 (15fps High-FPS Reverse Ring): 120-frame rolling ring (~8-12s) sampled via rVFC/live playback
   *   so reverse scrubbing recent footage plays like real 15fps reverse cinema!
   * - Tier 2 (Dual-Worker Focus-Adaptive Preloaded Global Tape): up to 180 full-video frames preloaded
   *   by 2 parallel offscreen decoders (6~10x faster!), automatically re-centering & densifying around wherever you jump!
   * - Tier 3 (Official YouTube / Bilibili Storyboard Sprite Sheets): 0-decode instant full-video previews!
   * - Auto-disables on DRM (EME mediaKeys) streams and releases memory cleanly on video switch or tab hide.
   */
  class FrameTapeCache {
    constructor(getConfig) {
      this.getConfig = getConfig;
      this.storyboard = new StoryboardProvider();
      this.boundVideo = null;
      this.boundSrc = '';

      // Tier 1: High-FPS recent reverse movie ring (~15fps, 120 frames ≈ 8-12s continuous reverse cinema)
      this.reverseRing = []; // [{ t, canvas }] sorted ascending
      this.maxRingFrames = 120;
      this.ringCaptureWidth = 240;
      this.lastRingCaptureTs = 0;
      this.rvfcHandle = null;

      // Tier 2: Full-video preloaded & visited tape (up to 180 frames)
      this.frames = []; // [{ t, canvas }] sorted ascending
      this.maxFrames = 180;
      this.captureWidth = 320;
      this.disabledForVideo = false;
      this.isCrossOrigin = false;
      this.lastLiveCaptureTs = 0;

      // Dual-worker parallel background preloader (for direct non-blob URLs)
      this.bgWorkers = []; // [{ video, busy, timer }]
      this.bgQueue = [];
      this.bgPaused = false;
      this.bgActive = false;
      this.bgDuration = 0;
    }

    bindVideo(video) {
      if (!video) return;
      const src = video.currentSrc || video.src || '';
      if (this.boundVideo === video && this.boundSrc === src) return;

      this.reset();
      this.boundVideo = video;
      this.boundSrc = src;

      if (video.mediaKeys) {
        this.disabledForVideo = true;
        return;
      }

      const cfg = this.getConfig();
      if (cfg.preloadFrameTape !== false) {
        this.storyboard.attachForPage(video);
        this._startReverseRingSampler(video);
        this._maybeStartDualPreload(video, src);
      }
    }

    setPaused(paused) {
      this.bgPaused = Boolean(paused);
      if (!this.bgPaused && this.bgActive && this.bgQueue.length > 0) {
        this.bgWorkers.forEach((w, idx) => {
          if (!w.busy) this._scheduleWorkerStep(w, 120 + idx * 60);
        });
      }
    }

    /**
     * Re-prioritize and densify background preloading around the user's new focal timestamp!
     */
    recenterFocus(focusTime) {
      if (!this.bgActive || !this.bgDuration || !Number.isFinite(focusTime)) return;
      const dur = this.bgDuration;
      // Inject a dense local halo (±90s at ~2s intervals) around the new focus position
      const halo = [];
      const start = Math.max(0.2, focusTime - 90);
      const end = Math.min(dur - 0.2, focusTime + 90);
      for (let t = start; t <= end; t += 2.2) {
        if (!this.findNearestIn(this.frames, t, 1.0)) {
          halo.push(t);
        }
      }
      if (halo.length) {
        this.bgQueue = halo.concat(this.bgQueue);
      }
      this.bgQueue.sort((a, b) => Math.abs(a - focusTime) - Math.abs(b - focusTime));
      if (!this.bgPaused) {
        this.bgWorkers.forEach((w, idx) => {
          if (!w.busy) this._scheduleWorkerStep(w, 140 + idx * 60);
        });
      }
    }

    reset() {
      this._stopDualPreload();
      this._stopReverseRingSampler();
      this.storyboard.reset();
      this.reverseRing = [];
      this.frames = [];
      this.boundVideo = null;
      this.boundSrc = '';
      this.disabledForVideo = false;
      this.isCrossOrigin = false;
      this.lastLiveCaptureTs = 0;
      this.lastRingCaptureTs = 0;
    }

    _startReverseRingSampler(video) {
      this._stopReverseRingSampler();
      if (!video || typeof video.requestVideoFrameCallback !== 'function') return;
      const onVideoFrame = () => {
        this.rvfcHandle = null;
        if (this.boundVideo !== video || this.disabledForVideo) return;
        if (!video.paused && !video.seeking) {
          this.captureRingFrame(video);
        }
        try {
          this.rvfcHandle = video.requestVideoFrameCallback(onVideoFrame);
        } catch (_) {
          this.rvfcHandle = null;
        }
      };
      try {
        this.rvfcHandle = video.requestVideoFrameCallback(onVideoFrame);
      } catch (_) {
        this.rvfcHandle = null;
      }
    }

    _stopReverseRingSampler() {
      if (this.rvfcHandle !== null && this.boundVideo && typeof this.boundVideo.cancelVideoFrameCallback === 'function') {
        try {
          this.boundVideo.cancelVideoFrameCallback(this.rvfcHandle);
        } catch (_) {}
      }
      this.rvfcHandle = null;
    }

    captureRingFrame(video, minIntervalMs = 66) {
      const cfg = this.getConfig();
      if (cfg.preloadFrameTape === false || !video || this.disabledForVideo) return false;
      if (video.mediaKeys) {
        this.disabledForVideo = true;
        return false;
      }
      if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) return false;
      const t = video.currentTime;
      if (!Number.isFinite(t) || t < 0) return false;

      const now = performance.now();
      if (now - this.lastRingCaptureTs < minIntervalMs) return false;

      const nearest = this.findNearestIn(this.reverseRing, t, 0.055);
      if (nearest) return false;

      const c = this._drawOffscreenFrame(video, this.ringCaptureWidth);
      if (!c) return false;
      this.lastRingCaptureTs = now;
      this._insertSorted(this.reverseRing, t, c, this.maxRingFrames, true, t);
      return true;
    }

    captureFromVideo(video, force = false) {
      const cfg = this.getConfig();
      if (cfg.preloadFrameTape === false) return false;
      if (!video || this.disabledForVideo) return false;
      if (video.mediaKeys) {
        this.disabledForVideo = true;
        return false;
      }
      if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) return false;

      // Always feed the 15fps high-density reverse ring during active playback/shuttle!
      this.captureRingFrame(video, force ? 0 : 66);

      const t = video.currentTime;
      if (!Number.isFinite(t) || t < 0) return false;

      const now = performance.now();
      if (!force && now - this.lastLiveCaptureTs < 340) return false;

      const nearest = this.findNearestIn(this.frames, t);
      if (!force && nearest && Math.abs(nearest.t - t) < 0.35) return false;
      if (force && nearest && Math.abs(nearest.t - t) < 0.14) return false;

      const frameCanvas = this._drawOffscreenFrame(video, this.captureWidth);
      if (!frameCanvas) return false;

      this.lastLiveCaptureTs = now;
      this._insertSorted(this.frames, t, frameCanvas, this.maxFrames, false, t);
      return true;
    }

    _drawOffscreenFrame(video, maxW = 320) {
      try {
        const vw = video.videoWidth || 320;
        const vh = video.videoHeight || 180;
        const w = Math.min(maxW, vw);
        const h = Math.max(16, Math.round((w * vh) / vw));
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        const ctx = c.getContext('2d', { alpha: false });
        if (!ctx) return null;
        ctx.drawImage(video, 0, 0, w, h);

        if (!this.isCrossOrigin && typeof ctx.getImageData === 'function') {
          try {
            const p = ctx.getImageData(Math.floor(w / 2), Math.floor(h / 2), 1, 1).data;
            const p2 = ctx.getImageData(Math.floor(w / 4), Math.floor(h / 4), 1, 1).data;
            if (p[0] === 0 && p[1] === 0 && p[2] === 0 && p2[0] === 0 && p2[1] === 0 && p2[2] === 0) {
              const p3 = ctx.getImageData(Math.floor((w * 3) / 4), Math.floor((h * 3) / 4), 1, 1).data;
              if (p3[0] === 0 && p3[1] === 0 && p3[2] === 0 && video.currentTime < 0.2) {
                return null;
              }
            }
          } catch (_) {
            this.isCrossOrigin = true;
          }
        }
        return c;
      } catch (_) {
        return null;
      }
    }

    _insertSorted(arr, t, canvas, maxCap, evictFarthest, anchorT) {
      let lo = 0;
      let hi = arr.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (arr[mid].t < t) lo = mid + 1;
        else hi = mid;
      }
      if (lo < arr.length && Math.abs(arr[lo].t - t) < 0.04) {
        arr[lo].canvas = canvas;
        return;
      }
      arr.splice(lo, 0, { t, canvas });

      if (arr.length > maxCap) {
        if (evictFarthest) {
          // Reverse ring keeps the densest window around the current playback head
          const firstDist = Math.abs(arr[0].t - anchorT);
          const lastDist = Math.abs(arr[arr.length - 1].t - anchorT);
          arr.splice(firstDist >= lastDist ? 0 : arr.length - 1, 1);
        } else {
          // Global tape evicts the interior frame with smallest gap to keep whole-video coverage even
          let minGap = Infinity;
          let evictIdx = 1;
          for (let i = 1; i < arr.length - 1; i++) {
            const gap = arr[i + 1].t - arr[i - 1].t;
            if (gap < minGap) {
              minGap = gap;
              evictIdx = i;
            }
          }
          arr.splice(evictIdx, 1);
        }
      }
    }

    findNearestIn(arr, t, maxDistSec = Infinity) {
      const n = arr.length;
      if (n === 0) return null;
      let lo = 0;
      let hi = n - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (arr[mid].t < t) lo = mid + 1;
        else hi = mid;
      }
      let best = arr[lo];
      if (lo > 0 && Math.abs(arr[lo - 1].t - t) < Math.abs(best.t - t)) {
        best = arr[lo - 1];
      }
      return Math.abs(best.t - t) <= maxDistSec ? best : null;
    }

    findNearest(t, maxDistSec = Infinity) {
      return this.findNearestIn(this.frames, t, maxDistSec);
    }

    /**
     * Resolve the single highest-fidelity preview frame across all 3 tiers:
     * 1) 15fps High-Density Reverse Ring (within ±0.65s -> cinema-grade reverse playback!)
     * 2) Closest match between Dual-Preloaded Global Tape & Official YouTube/Bilibili Storyboard!
     */
    resolveBestFrame(targetTime, duration = 60) {
      const ringHit = this.findNearestIn(this.reverseRing, targetTime, 0.65);
      if (ringHit) {
        return { kind: 'ring', t: ringHit.t, canvas: ringHit.canvas };
      }

      const maxDist = clamp(duration * 0.05, 3.0, 40);
      const tapeHit = this.findNearestIn(this.frames, targetTime, maxDist);
      const spriteHit = this.storyboard.lookup(targetTime);

      if (tapeHit && spriteHit) {
        const tapeErr = Math.abs(tapeHit.t - targetTime);
        const spriteErr = Math.abs(spriteHit.t - targetTime);
        // Prefer tape canvas if close or higher resolution, otherwise pick whichever timestamp is closer
        if (tapeErr <= spriteErr + 0.35) {
          return { kind: 'tape', t: tapeHit.t, canvas: tapeHit.canvas };
        }
        return spriteHit;
      }
      if (tapeHit) return { kind: 'tape', t: tapeHit.t, canvas: tapeHit.canvas };
      if (spriteHit) return spriteHit;
      return null;
    }

    _maybeStartDualPreload(video, src) {
      if (!src || src.startsWith('blob:') || src.startsWith('mediastream:')) return;
      const range = getVideoRange(video);
      if (!range || range.duration < 4 || range.duration > 14400) return;

      this._stopDualPreload();
      this.bgActive = true;
      this.bgDuration = range.duration;

      const dur = range.duration;
      const anchor = video.currentTime || 0;
      const pts = [];

      // 1) Dense local halo around anchor (±90s every ~2s) for instant high-density neighborhood scrubbing
      const hStart = Math.max(0.2, anchor - 90);
      const hEnd = Math.min(dur - 0.2, anchor + 90);
      for (let t = hStart; t <= hEnd; t += 2.2) {
        pts.push(t);
      }
      // 2) Uniform whole-video spine (up to 110 points)
      const globalCount = clamp(Math.round(dur / 2.2), 36, 110);
      const step = dur / globalCount;
      for (let i = 0; i < globalCount; i++) {
        pts.push(clamp(i * step + step * 0.5, 0.2, Math.max(0.2, dur - 0.2)));
      }
      // Deduplicate closely spaced timestamps & sort outward from current playback head
      pts.sort((a, b) => a - b);
      const dedup = [];
      for (let i = 0; i < pts.length; i++) {
        if (!dedup.length || pts[i] - dedup[dedup.length - 1] >= 0.9) {
          dedup.push(pts[i]);
        }
      }
      dedup.sort((a, b) => Math.abs(a - anchor) - Math.abs(b - anchor));
      this.bgQueue = dedup;

      // Spawn 2 parallel lightweight offscreen decoder workers (2x preload throughput!)
      const workerCount = dur >= 20 ? 2 : 1;
      for (let wIdx = 0; wIdx < workerCount; wIdx++) {
        try {
          const bg = document.createElement('video');
          bg.muted = true;
          bg.playsInline = true;
          bg.preload = 'auto';
          const worker = { video: bg, busy: false, timer: null, ready: false };
          this.bgWorkers.push(worker);

          const onMeta = () => {
            bg.removeEventListener('loadedmetadata', onMeta);
            if (!this.bgActive) return;
            worker.ready = true;
            this._scheduleWorkerStep(worker, 280 + wIdx * 120);
          };
          const onErr = () => {
            worker.ready = false;
            this._disposeWorker(worker);
          };
          bg.addEventListener('loadedmetadata', onMeta, { once: true });
          bg.addEventListener('error', onErr, { once: true });
          bg.src = src;
        } catch (_) {
          // ignore
        }
      }
    }

    _scheduleWorkerStep(worker, delayMs = 28) {
      clearTimeout(worker.timer);
      if (!this.bgActive || this.bgPaused || !worker.ready || !worker.video || this.bgQueue.length === 0) return;
      worker.timer = setTimeout(() => this._runWorkerStep(worker), delayMs);
    }

    _runWorkerStep(worker) {
      if (!this.bgActive || this.bgPaused || worker.busy || !worker.video) return;
      if (this.bgQueue.length === 0) {
        // Keep worker parked ready for recenterFocus() until video changes
        return;
      }

      const nextT = this.bgQueue.shift();
      if (this.findNearestIn(this.frames, nextT, 0.55)) {
        this._scheduleWorkerStep(worker, 6);
        return;
      }

      worker.busy = true;
      const bg = worker.video;
      let done = false;
      const finish = (ok) => {
        if (done) return;
        done = true;
        clearTimeout(timeout);
        bg.removeEventListener('seeked', onSeeked);
        if (ok && this.bgActive && worker.video === bg) {
          const c = this._drawOffscreenFrame(bg, this.captureWidth);
          if (c) this._insertSorted(this.frames, nextT, c, this.maxFrames, false, nextT);
        }
        worker.busy = false;
        if (this.bgActive && !this.bgPaused && this.bgQueue.length > 0) {
          this._scheduleWorkerStep(worker, 24);
        }
      };
      const onSeeked = () => finish(true);
      const timeout = setTimeout(() => finish(false), 1600);
      bg.addEventListener('seeked', onSeeked, { once: true });
      try {
        if (typeof bg.fastSeek === 'function') bg.fastSeek(nextT);
        else bg.currentTime = nextT;
      } catch (_) {
        finish(false);
      }
    }

    _disposeWorker(worker) {
      clearTimeout(worker.timer);
      worker.timer = null;
      worker.busy = false;
      worker.ready = false;
      if (worker.video) {
        try {
          worker.video.pause();
          worker.video.removeAttribute('src');
          worker.video.load();
        } catch (_) {}
        worker.video = null;
      }
    }

    _stopDualPreload() {
      this.bgActive = false;
      this.bgQueue = [];
      this.bgDuration = 0;
      for (let i = 0; i < this.bgWorkers.length; i++) {
        this._disposeWorker(this.bgWorkers[i]);
      }
      this.bgWorkers = [];
    }
  }

  /**
   * Real-time Seek Controller v4 (Apple Live-Playback Shuttle + Preloaded Frame Tape + Zero-Gap Seek):
   * - Forward smooth/medium scrubbing (0.15x ~ 12x inside buffer): drives the REAL hardware decoder
   *   in continuous muted playback via a 60~120Hz PD playbackRate servo! Drag slower -> plays slower;
   *   drag faster -> plays faster — true video motion instead of discrete image jumps!
   * - Reverse scrubbing / large jumps / unbuffered skips: seamlessly displays cached/preloaded frames
   *   from FrameTapeCache at 60~120fps while the zero-gap seek pipeline catches up the native HD video.
   * - Restores exact original playbackRate, muted state, and play/pause state on release.
   */
  class RealtimeSeekController {
    constructor(getConfig, callbacks = {}) {
      this.getConfig = getConfig;
      this.onFrameDecoded = typeof callbacks.onFrameDecoded === 'function' ? callbacks.onFrameDecoded : () => {};
      this.onTapePreview = typeof callbacks.onTapePreview === 'function' ? callbacks.onTapePreview : () => {};
      this.onHideTape = typeof callbacks.onHideTape === 'function' ? callbacks.onHideTape : () => {};
      this.onLiveRateChange = typeof callbacks.onLiveRateChange === 'function' ? callbacks.onLiveRateChange : () => {};

      this.video = null;
      this.range = null;
      this.active = false;
      this.wasPlaying = false;
      this.wasMuted = false;
      this.wasPlaybackRate = 1;
      this.didMute = false;

      // Zero-gap seek pipeline state
      this.inFlight = false;
      this.lastDispatchTs = 0;
      this.lastDispatchedTime = -1;
      this.lastUsedFastSeek = false;
      this.pendingTime = null;
      this.lastVelocity = 0;
      this.lastIsFine = false;
      this.avgSeekMs = 36;
      this.throttleTimer = null;
      this.watchdogTimer = null;
      this.probeTimer = null;
      this.presentRaf = null;
      this._boundOnSeeked = this._onSeeked.bind(this);

      // Live Playback Shuttle (PD speed servo) state
      this.shuttleMode = false;
      this.shuttleDisabledForSession = false;
      this.shuttleRaf = null;
      this.shuttleStartCheckTs = 0;
      this.shuttleStartCheckTime = 0;
      this.currentLiveRate = 0;
      this.fingerRateSecPerSec = 0;
      this.lastTargetTs = 0;
      this.lastTargetTime = 0;
      this.lastAppliedRate = 1;
    }

    begin(video) {
      if (this.active) this.end(false);
      const range = getVideoRange(video);
      if (!range) return null;

      this.video = video;
      this.range = range;
      this.active = true;
      this.wasPlaying = !video.paused && !video.ended;
      this.wasMuted = Boolean(video.muted);
      this.wasPlaybackRate = Number.isFinite(video.playbackRate) && video.playbackRate > 0 ? video.playbackRate : 1;
      this.didMute = false;
      this.inFlight = false;
      this.lastDispatchTs = 0;
      this.lastDispatchedTime = video.currentTime;
      this.lastUsedFastSeek = false;
      this.pendingTime = video.currentTime;
      this.lastVelocity = 0;
      this.lastIsFine = false;

      this.shuttleMode = false;
      this.shuttleDisabledForSession = false;
      this.currentLiveRate = 0;
      this.fingerRateSecPerSec = 0;
      this.lastTargetTs = performance.now();
      this.lastTargetTime = video.currentTime;
      this.lastAppliedRate = this.wasPlaybackRate;

      // Capture the starting frame immediately so reversing back to origin is instant
      this.onFrameDecoded(video, true);

      // Mute BEFORE changing playback state so mobile audio decoders never stall/click
      if (!this.wasMuted) {
        try {
          video.muted = true;
          this.didMute = true;
        } catch (_) {
          // ignore
        }
      }

      const cfg = this.getConfig();
      if (cfg.pauseWhileScrubbing && this.wasPlaying && cfg.livePlaybackScrub === false) {
        try {
          video.pause();
        } catch (_) {
          // ignore
        }
      } else if (cfg.pauseWhileScrubbing && this.wasPlaying) {
        // Pause initially until finger moves forward into Live Shuttle
        try {
          video.pause();
        } catch (_) {
          // ignore
        }
      }

      try {
        if (video.preload === 'none' || video.preload === 'metadata') {
          video.preload = 'auto';
        }
      } catch (_) {
        // ignore
      }

      video.addEventListener('seeked', this._boundOnSeeked);
      this._startShuttleServo();
      return range;
    }

    _startShuttleServo() {
      if (this.shuttleRaf !== null) cancelAnimationFrame(this.shuttleRaf);
      const tick = () => {
        if (!this.active || !this.video || !this.range) {
          this.shuttleRaf = null;
          return;
        }
        this._stepShuttleServo();
        this.shuttleRaf = requestAnimationFrame(tick);
      };
      this.shuttleRaf = requestAnimationFrame(tick);
    }

    _stopShuttlePlayback() {
      if (!this.shuttleMode) return;
      this.shuttleMode = false;
      this.currentLiveRate = 0;
      this.onLiveRateChange(0);
      if (this.video) {
        try {
          if (!this.video.paused) this.video.pause();
        } catch (_) {
          // ignore
        }
      }
    }

    _stepShuttleServo() {
      const cfg = this.getConfig();
      const video = this.video;
      const target = this.pendingTime;
      if (!video || target === null) return;

      const now = performance.now();
      // Decay finger rate smoothly toward 0 when finger holds still
      const idleSinceMoveMs = now - this.lastTargetTs;
      if (idleSinceMoveMs > 38) {
        this.fingerRateSecPerSec *= 0.55;
        if (Math.abs(this.fingerRateSecPerSec) < 0.04) this.fingerRateSecPerSec = 0;
      }

      const actual = video.currentTime;
      const err = target - actual; // positive = target is AHEAD of current video frame

      const allowShuttle =
        cfg.livePlaybackScrub !== false &&
        !this.shuttleDisabledForSession &&
        !this.inFlight &&
        !video.seeking;

      // Forward continuous playback window: target is 0.035s..24.0s ahead, buffered, and not dragging backward
      const inForwardShuttleWindow =
        allowShuttle &&
        err > 0.035 &&
        err < 24.0 &&
        this.fingerRateSecPerSec >= -0.25 &&
        isTimeBuffered(video, target) &&
        isTimeBuffered(video, Math.min(this.range.max, actual + 0.5));

      if (inForwardShuttleWindow) {
        // Zero-overshoot PD speed servo:
        // - Feedforward follows finger speed (drag slower -> plays slower; drag faster -> plays faster)
        // - Safe braking envelope (`err / 0.045`) guarantees smooth deceleration with ZERO overshoot!
        const activeFeedforward = idleSinceMoveMs < 90 ? Math.max(this.fingerRateSecPerSec, 0) : 0;
        const rawRate = activeFeedforward * 0.85 + err * 4.2;
        const brakingCap = Math.max(0.25, err / 0.045 + activeFeedforward * 0.35);
        const desiredRate = clamp(Math.min(rawRate, brakingCap), 0.15, 16.0);
        this.onHideTape();

        if (!this.shuttleMode) {
          this.shuttleMode = true;
          this.shuttleStartCheckTs = now;
          this.shuttleStartCheckTime = actual;
          this._clearPendingTimers();
        } else if (now - this.shuttleStartCheckTs > 260) {
          // Self-healing health check: if site blocked play() or decoder stalled, gracefully fall back to seek
          if (Math.abs(actual - this.shuttleStartCheckTime) < 0.015 && err > 0.25) {
            this._stopShuttlePlayback();
            this.shuttleDisabledForSession = true;
            this._dispatch(target, false);
            return;
          }
          this.shuttleStartCheckTs = now;
          this.shuttleStartCheckTime = actual;
        }

        if (Math.abs(desiredRate - this.lastAppliedRate) > 0.06) {
          try {
            video.playbackRate = desiredRate;
            this.lastAppliedRate = desiredRate;
          } catch (_) {
            try {
              const capped = clamp(desiredRate, 0.25, 4.0);
              video.playbackRate = capped;
              this.lastAppliedRate = capped;
            } catch (__) {
              this._stopShuttlePlayback();
              this.shuttleDisabledForSession = true;
              return;
            }
          }
        }

        if (video.paused && !video.ended) {
          try {
            const p = video.play();
            if (p && typeof p.catch === 'function') p.catch(() => {});
          } catch (_) {
            this._stopShuttlePlayback();
            this.shuttleDisabledForSession = true;
            return;
          }
        }

        this.currentLiveRate = this.lastAppliedRate;
        this.onLiveRateChange(this.currentLiveRate);
        this.onFrameDecoded(video, false);
        return;
      }

      // Hysteresis braking deadzone: if video slightly caught up or nudged <= 0.18s past target while
      // NOT actively reversing, simply pause and wait for finger rather than firing a jarring reverse seek!
      if (this.shuttleMode && err >= -0.18 && err <= 0.045 && this.fingerRateSecPerSec >= -0.15) {
        this._stopShuttlePlayback();
        this.onFrameDecoded(video, false);
        return;
      }

      // If already paused inside tiny tolerance band while not reversing, stay steady with zero seeks
      if (!this.inFlight && !video.seeking && err >= -0.16 && err <= 0.045 && this.fingerRateSecPerSec >= -0.15) {
        this.onHideTape();
        return;
      }

      // Otherwise (reversing, huge jump > 8s, or unbuffered): exit shuttle mode and let Tape + Zero-Gap Seek take over!
      if (this.shuttleMode) {
        this._stopShuttlePlayback();
      }

      // If main video is still catching up to target, show preloaded/cached FrameTape seamlessly!
      if (Math.abs(err) > 0.14 || video.seeking || this.inFlight) {
        const shownTape = this.onTapePreview(video, target);
        // Kick seek if not already in flight and far from target
        if (!this.inFlight && !this.throttleTimer && Math.abs(target - this.lastDispatchedTime) > 0.03) {
          this._scheduleSeek(target, this.lastVelocity, this.lastIsFine);
        }
        if (!shownTape && !video.seeking && Math.abs(err) <= 0.14) {
          this.onHideTape();
        }
      } else {
        this.onHideTape();
      }
    }

    _computeEffectiveInterval(targetTime, velocityPxPerSec) {
      const cfg = this.getConfig();
      const base = clamp(Number(cfg.minSeekIntervalMs ?? 16), 0, 120);
      const buffered = this.video ? isTimeBuffered(this.video, targetTime) : true;
      const vel = Math.max(0, Number(velocityPxPerSec) || 0);

      if (buffered) {
        return base;
      }
      const netBase = Math.max(base, 36);
      const velPad = vel > 550 ? clamp((vel - 550) * 0.045, 0, 40) : 0;
      return Math.round(netBase + velPad);
    }

    _quantizeTarget(t, velocityPxPerSec, isFine) {
      if (isFine || !this.range || this.range.duration <= 30) return t;
      const hasFastSeek = this.video && typeof this.video.fastSeek === 'function';
      if (!hasFastSeek && velocityPxPerSec > 680) {
        const step = velocityPxPerSec > 1300 ? 0.5 : 0.25;
        return clamp(Math.round(t / step) * step, this.range.min, this.range.max);
      }
      return t;
    }

    scrubTo(targetTime, velocityPxPerSec = 0, isFine = false) {
      if (!this.active || !this.video || !this.range) return;
      const clamped = clamp(targetTime, this.range.min, this.range.max);
      const now = performance.now();
      const dtSec = clamp((now - this.lastTargetTs) / 1000, 0.004, 0.15);
      const instRate = (clamped - this.lastTargetTime) / dtSec;
      this.fingerRateSecPerSec = this.fingerRateSecPerSec * 0.5 + instRate * 0.5;
      this.lastTargetTs = now;
      this.lastTargetTime = clamped;

      this.pendingTime = clamped;
      this.lastVelocity = velocityPxPerSec;
      this.lastIsFine = Boolean(isFine);

      const cfg = this.getConfig();
      const actual = this.video.currentTime;
      const err = clamped - actual;

      // If cleanly inside Live Playback Shuttle window (or within zero-overshoot braking deadzone while not reversing),
      // let the continuous playback servo handle it with ZERO discrete seeks!
      if (
        cfg.livePlaybackScrub !== false &&
        !this.shuttleDisabledForSession &&
        !this.inFlight &&
        !this.video.seeking &&
        err >= -0.16 &&
        err < 24.0 &&
        this.fingerRateSecPerSec >= -0.15 &&
        isTimeBuffered(this.video, clamped) &&
        isTimeBuffered(this.video, Math.min(this.range.max, actual + 0.5))
      ) {
        return;
      }

      // Exiting shuttle (reversing, jumping > 8s, or entering unbuffered region):
      if (this.shuttleMode) {
        this._stopShuttlePlayback();
      }

      // Immediately paint cached/preloaded frame at 120Hz while hardware seek catches up in background
      if (Math.abs(err) > 0.1) {
        this.onTapePreview(this.video, clamped);
      }

      if (this.inFlight) return;
      this._scheduleSeek(clamped, velocityPxPerSec, isFine);
    }

    _scheduleSeek(clamped, velocityPxPerSec, isFine) {
      const now = performance.now();
      const elapsed = now - this.lastDispatchTs;
      const effectiveInterval = this._computeEffectiveInterval(clamped, velocityPxPerSec);

      if (elapsed >= effectiveInterval) {
        this._dispatch(this._quantizeTarget(clamped, velocityPxPerSec, isFine), false);
      } else if (!this.throttleTimer) {
        const delay = Math.max(4, effectiveInterval - elapsed);
        this.throttleTimer = setTimeout(() => {
          this.throttleTimer = null;
          if (this.active && !this.inFlight && !this.shuttleMode && this.pendingTime !== null) {
            if (Math.abs(this.pendingTime - this.lastDispatchedTime) > 0.015) {
              this._dispatch(
                this._quantizeTarget(this.pendingTime, this.lastVelocity, this.lastIsFine),
                false
              );
            }
          }
        }, delay);
      }
    }

    _clearPendingTimers() {
      clearTimeout(this.throttleTimer);
      clearTimeout(this.watchdogTimer);
      clearTimeout(this.probeTimer);
      this.throttleTimer = null;
      this.watchdogTimer = null;
      this.probeTimer = null;
      if (this.presentRaf !== null) {
        cancelAnimationFrame(this.presentRaf);
        this.presentRaf = null;
      }
    }

    _dispatch(t, isFinal) {
      if (!this.video) return;
      this._clearPendingTimers();
      if (this.shuttleMode) this._stopShuttlePlayback();

      this.inFlight = true;
      this.lastDispatchTs = performance.now();
      this.lastDispatchedTime = t;
      this.lastUsedFastSeek = false;

      const cfg = this.getConfig();
      try {
        if (!isFinal && cfg.useFastSeek && typeof this.video.fastSeek === 'function') {
          this.video.fastSeek(t);
          this.lastUsedFastSeek = true;
        } else {
          this.video.currentTime = t;
        }
      } catch (_) {
        try {
          this.video.currentTime = t;
        } catch (__) {
          this.inFlight = false;
          return;
        }
      }

      this.probeTimer = setTimeout(() => {
        this.probeTimer = null;
        if (this.active && this.inFlight && this.video && !this.video.seeking) {
          this._releaseAfterPaint();
        }
      }, 72);

      const watchdogMs = Math.round(clamp(this.avgSeekMs * 3.8, 880, 1600));
      this.watchdogTimer = setTimeout(() => {
        this.watchdogTimer = null;
        if (!this.active || !this.inFlight) return;
        this.inFlight = false;
        if (this.pendingTime !== null && Math.abs(this.pendingTime - this.lastDispatchedTime) > 0.06) {
          this._dispatch(
            this._quantizeTarget(this.pendingTime, this.lastVelocity, this.lastIsFine),
            false
          );
        }
      }, watchdogMs);
    }

    _releaseAfterPaint() {
      if (!this.active) return;
      clearTimeout(this.watchdogTimer);
      clearTimeout(this.probeTimer);
      this.watchdogTimer = null;
      this.probeTimer = null;

      if (this.video) {
        // Store this freshly decoded frame into FrameTape for future instant scrubbing
        this.onFrameDecoded(this.video, false);
        // If native HD video caught up to finger, seamlessly hide the low-res tape canvas!
        if (this.pendingTime !== null && Math.abs(this.video.currentTime - this.pendingTime) <= 0.16) {
          this.onHideTape();
        }
      }

      if (this.presentRaf !== null) cancelAnimationFrame(this.presentRaf);
      this.presentRaf = requestAnimationFrame(() => {
        this.presentRaf = null;
        this.inFlight = false;
        if (!this.active || this.pendingTime === null || this.shuttleMode) return;

        const diff = Math.abs(this.pendingTime - this.lastDispatchedTime);
        if (diff <= 0.018) return;

        // If user is now moving smoothly forward in buffer, let Live Playback Shuttle take over seamlessly!
        const cfg = this.getConfig();
        const actual = this.video ? this.video.currentTime : this.lastDispatchedTime;
        const err = this.pendingTime - actual;
        if (
          cfg.livePlaybackScrub !== false &&
          !this.shuttleDisabledForSession &&
          err > 0.04 &&
          err < 24.0 &&
          this.fingerRateSecPerSec >= 0.05 &&
          this.video &&
          isTimeBuffered(this.video, this.pendingTime)
        ) {
          return;
        }

        const target = this._quantizeTarget(this.pendingTime, this.lastVelocity, this.lastIsFine);
        const effectiveInterval = this._computeEffectiveInterval(target, this.lastVelocity);
        const elapsed = performance.now() - this.lastDispatchTs;
        if (elapsed >= effectiveInterval) {
          this._dispatch(target, false);
        } else if (!this.throttleTimer) {
          this.throttleTimer = setTimeout(() => {
            this.throttleTimer = null;
            if (this.active && !this.inFlight && !this.shuttleMode && this.pendingTime !== null) {
              if (Math.abs(this.pendingTime - this.lastDispatchedTime) > 0.018) {
                this._dispatch(
                  this._quantizeTarget(this.pendingTime, this.lastVelocity, this.lastIsFine),
                  false
                );
              }
            }
          }, Math.max(4, effectiveInterval - elapsed));
        }
      });
    }

    _onSeeked() {
      if (!this.active) return;
      if (this.lastDispatchTs > 0) {
        const dt = clamp(performance.now() - this.lastDispatchTs, 12, 700);
        this.avgSeekMs = this.avgSeekMs * 0.65 + dt * 0.35;
      }
      this._releaseAfterPaint();
    }

    end(resumePlayback = true) {
      if (!this.active || !this.video) return;
      const video = this.video;
      const finalTime = this.pendingTime;
      const shouldResume = resumePlayback && this.wasPlaying;
      const shouldRestoreMute = this.didMute;
      const prevMuted = this.wasMuted;
      const prevRate = this.wasPlaybackRate;
      const wasShuttle = this.shuttleMode;

      if (this.shuttleRaf !== null) {
        cancelAnimationFrame(this.shuttleRaf);
        this.shuttleRaf = null;
      }
      this._clearPendingTimers();
      video.removeEventListener('seeked', this._boundOnSeeked);
      this.onHideTape();
      this.onLiveRateChange(0);

      // Pause shuttle if user wasn't playing originally, and restore original playbackRate immediately
      if (wasShuttle && !shouldResume) {
        try {
          video.pause();
        } catch (_) {}
      }
      try {
        if (Math.abs((video.playbackRate || 1) - prevRate) > 0.005) {
          video.playbackRate = prevRate;
        }
      } catch (_) {}

      const needExactSeek =
        finalTime !== null &&
        Number.isFinite(finalTime) &&
        (this.lastUsedFastSeek || Math.abs(video.currentTime - finalTime) > 0.05);

      this.active = false;
      this.inFlight = false;
      this.shuttleMode = false;
      this.currentLiveRate = 0;
      this.video = null;
      this.range = null;
      this.pendingTime = null;
      this.didMute = false;

      const finishResume = () => {
        if (shouldResume) {
          try {
            if (video.paused) {
              const p = video.play();
              if (p && typeof p.catch === 'function') p.catch(() => {});
            }
          } catch (_) {
            // ignore
          }
        }
        if (shouldRestoreMute) {
          try {
            video.muted = prevMuted;
          } catch (_) {
            // ignore
          }
        }
      };

      if (needExactSeek) {
        let resumed = false;
        const onceResume = () => {
          if (resumed) return;
          resumed = true;
          video.removeEventListener('seeked', onceResume);
          clearTimeout(fallbackTimer);
          finishResume();
        };
        const fallbackTimer = setTimeout(onceResume, 120);
        video.addEventListener('seeked', onceResume, { once: true });
        try {
          video.currentTime = finalTime;
        } catch (_) {
          onceResume();
        }
      } else {
        finishResume();
      }
    }
  }

  /**
   * Main Scrubber Engine (Shadow DOM HUD + Floating Bar + Gesture Handler + Cross-iframe Bridge)
   */
  class AppleVideoScrubber {
    constructor(options = {}) {
      this.config = Object.assign({}, DEFAULT_CONFIG, options.initialConfig || {});
      this.onConfigChange = typeof options.onConfigChange === 'function' ? options.onConfigChange : () => {};

      this.isTopFrame = window.top === window || Boolean(window.__APPLE_SCRUB_FORCE_TOP__);
      this.frameId = 'f_' + Math.random().toString(36).slice(2, 10);
      this.activeVideo = null;
      this.lastKnownVideo = null;
      this.remoteVideoState = null; // Used by top frame when video lives inside a child iframe
      this.remoteFrameSource = null;

      this.frameTape = new FrameTapeCache(() => this.config);
      this._xFilter = new OneEuroFilter(3.6, 0.055, 1.0);
      this._tapeLastKey = '';
      this._tapeKind = '';
      this._tapeRectCached = null;
      this._tapeVisible = false;
      this._liveRate = 0;

      this.seekCtrl = new RealtimeSeekController(() => this.config, {
        onFrameDecoded: (v, force) => this.frameTape.captureFromVideo(v, force),
        onTapePreview: (v, t) => this._paintTapePreview(v, t),
        onHideTape: () => this._hideTapePreview(),
        onLiveRateChange: (rate) => {
          this._liveRate = rate;
        },
      });

      // Gesture state machine
      this.gesture = {
        state: 'IDLE', // IDLE | PENDING | SCRUBBING | CANCELLED
        pointerType: 'touch', // 'touch' | 'mouse'
        touchId: null,
        startX: 0,
        startY: 0,
        startScrollX: 0,
        startScrollY: 0,
        downTs: 0,
        anchorX: 0,
        anchorY: 0,
        prevX: 0,
        prevY: 0,
        prevTs: 0,
        velocityPxPerSec: 0,
        startVideoTime: 0,
        virtualTime: 0,
        range: null,
        tierId: 'normal',
        usingRemote: false,
        source: 'screen', // 'screen' | 'bar'
        barTrackWidth: 0,
        barActiveEl: null,
        longPressTimer: null,
      };
      this._touchLockStyle = null;

      // Floating bar drag-move state
      this.barMove = {
        active: false,
        startX: 0,
        startY: 0,
        origXPct: 50,
        origYPct: 86,
        moved: false,
      };

      this.ui = null;
      this.hudHideTimer = null;
      this.barIdleTimer = null;
      this.appleControlsTimer = null;
      this.appleControlsOpen = true;
      this.takenOverVideos = new Map(); // video -> original controls boolean
      this.knownNativeVideos = new WeakMap(); // video -> whether it originally had native `controls`
      this.fsFallbackVideo = null;
      this.fsFallbackOrigStyle = '';
      this.uiSyncRaf = null;
      this.settingsOpen = false;
      this.scanTimer = null;
      this.suppressClickUntil = 0;
      this._scrubUIRaf = null;
      this._pendingScrubUI = null;
      this._perfScrubTimer = null;
      this._cachedTrackW = 0;
      this._cachedApTrackW = 0;
      this._lastApRectKey = '';
      this._lastIdleMetricTs = 0;
      this._lastIdleLayoutTs = 0;
      this._uiCache = {
        hudTime: '',
        hudDur: '',
        hudDelta: '',
        hudTier: '',
        hudColor: '',
        hudHint: '',
        hudHintVis: '',
        fbarCur: '',
        fbarDur: '',
        playIcon: '',
        apMute: '',
        apRate: '',
      };

      this._init();
    }

    _init() {
      this._bindGlobalEvents();
      this._bindMessageBridge();

      const bootUI = () => {
        this._ensureUI();
        this._startVideoScanner();
      };

      if (document.documentElement) {
        bootUI();
      } else {
        document.addEventListener('DOMContentLoaded', bootUI, { once: true });
      }
    }

    updateConfig(partial, persist = false) {
      this.config = Object.assign({}, this.config, partial);
      if (partial.floatingBarPos) {
        this.config.floatingBarPos = Object.assign(
          {},
          DEFAULT_CONFIG.floatingBarPos,
          partial.floatingBarPos
        );
      }
      if (partial.floatingBarPosWide) {
        this.config.floatingBarPosWide = Object.assign(
          {},
          DEFAULT_CONFIG.floatingBarPosWide,
          partial.floatingBarPosWide
        );
      }
      this._applyConfigToUI();
      if (persist) {
        this.onConfigChange(this.config);
      }
      // Broadcast config to child iframes if top frame
      if (this.isTopFrame) {
        this._broadcastToIframes({ type: 'CONFIG_SYNC', config: this.config });
      }
    }

    getStatus() {
      const v = this._findBestVideo();
      const range = v ? getVideoRange(v) : null;
      return {
        hasVideo: Boolean(v || this.remoteVideoState),
        isRemote: !v && Boolean(this.remoteVideoState),
        currentTime: v ? v.currentTime : this.remoteVideoState ? this.remoteVideoState.currentTime : 0,
        duration: range ? range.duration : this.remoteVideoState ? this.remoteVideoState.duration : 0,
        paused: v ? v.paused : this.remoteVideoState ? this.remoteVideoState.paused : true,
        config: this.config,
      };
    }

    resetFloatingBarPosition() {
      this.updateConfig(
        {
          floatingBarPos: { xPct: 50, yPct: 86 },
          floatingBarPosWide: { xPct: 76, yPct: 86 },
          floatingBarCollapsed: false,
        },
        true
      );
    }

    dockFloatingBar(side) {
      const xPct = side === 'left' ? 6 : side === 'right' ? 94 : 50;
      const cur = this._getActiveFloatingBarPos();
      const nextPos = { xPct, yPct: cur.yPct || 86 };
      const patch = {
        floatingBarEnabled: true,
        floatingBarCollapsed: false,
      };
      if (this._isWideViewport()) {
        patch.floatingBarPosWide = nextPos;
      } else {
        patch.floatingBarPos = nextPos;
      }
      this.updateConfig(patch, true);
      this._wakeFloatingBar();
      this.openSettings(false);
    }

    _isWideViewport() {
      return (window.innerWidth || 0) >= 580;
    }

    _getActiveFloatingBarPos() {
      if (this._isWideViewport()) {
        return this.config.floatingBarPosWide || DEFAULT_CONFIG.floatingBarPosWide;
      }
      return this.config.floatingBarPos || DEFAULT_CONFIG.floatingBarPos;
    }

    _setActiveFloatingBarPos(pos) {
      if (this._isWideViewport()) {
        this.config.floatingBarPosWide = pos;
      } else {
        this.config.floatingBarPos = pos;
      }
    }

    setPlayerMode(mode) {
      const next = mode === 'apple' || mode === 'floating' || mode === 'auto' ? mode : 'auto';
      this.updateConfig({ playerMode: next }, true);
      if (this._shouldUseAppleOverlay(this.activeVideo)) {
        this._showAppleControls(true);
      } else {
        this._wakeFloatingBar();
      }
    }

    togglePlayerMode() {
      const currentlyApple = this._shouldUseAppleOverlay(this.activeVideo);
      this.setPlayerMode(currentlyApple ? 'floating' : 'apple');
    }

    _videoOriginallyHadControls(video) {
      if (!video) return false;
      if (!this.knownNativeVideos.has(video)) {
        const had = Boolean(video.controls || video.hasAttribute('controls'));
        this.knownNativeVideos.set(video, had);
      }
      return this.knownNativeVideos.get(video);
    }

    _shouldUseAppleOverlay(video) {
      if (!this.config.enabled || !video) return false;
      if (this.config.playerMode === 'apple') return true;
      if (this.config.playerMode === 'floating') return false;
      // 'auto': Take over native <video controls>, preserve custom players like YouTube/Bilibili
      return this._videoOriginallyHadControls(video);
    }

    _syncNativeControlsTakeover() {
      const shouldTakeOver = this._shouldUseAppleOverlay(this.activeVideo);

      if (!shouldTakeOver) {
        // Restore original native controls for every video we previously took over
        if (this.takenOverVideos.size > 0) {
          this.takenOverVideos.forEach((origControls, video) => {
            try {
              video.controls = origControls;
            } catch (_) {
              // ignore
            }
          });
          this.takenOverVideos.clear();
        }
        return;
      }

      // Restore any other videos that are no longer activeVideo
      this.takenOverVideos.forEach((origControls, video) => {
        if (video !== this.activeVideo) {
          try {
            video.controls = origControls;
          } catch (_) {}
          this.takenOverVideos.delete(video);
        }
      });

      const v = this.activeVideo;
      if (!this.takenOverVideos.has(v)) {
        this.takenOverVideos.set(v, this._videoOriginallyHadControls(v));
      }
      if (v.controls) {
        try {
          v.controls = false;
        } catch (_) {
          // ignore
        }
      }
    }

    /* ===========================
     * Video Detection & Scoring
     * =========================== */
    _findBestVideo(touchX = null, touchY = null, allowDeepShadowScan = false) {
      const videos = collectVideos(document, allowDeepShadowScan);
      if (!videos.length) return null;

      const fsEl = getFullscreenElement();
      const vw = window.innerWidth || 1;
      const vh = window.innerHeight || 1;

      let best = null;
      let bestScore = -Infinity;

      for (let i = 0; i < videos.length; i++) {
        const v = videos[i];
        const range = getVideoRange(v);
        if (!range || v.readyState < 1) continue;

        const rect = v.getBoundingClientRect();
        const visibleW = Math.max(0, Math.min(rect.right, vw) - Math.max(rect.left, 0));
        const visibleH = Math.max(0, Math.min(rect.bottom, vh) - Math.max(rect.top, 0));
        const visibleArea = visibleW * visibleH;

        // Skip completely hidden 0x0 videos unless they are actively playing
        if (visibleArea < 100 && v.paused) continue;

        let score = 0;
        if (!v.paused && !v.ended) score += 1000;
        if (fsEl && (fsEl === v || fsEl.contains(v))) score += 800;
        if (v === this.lastKnownVideo) score += 120;
        score += Math.min(400, (visibleArea / (vw * vh)) * 500);
        if (range.duration > 5) score += 50;

        if (touchX !== null && touchY !== null) {
          if (
            touchX >= rect.left - 24 &&
            touchX <= rect.right + 24 &&
            touchY >= rect.top - 24 &&
            touchY <= rect.bottom + 24
          ) {
            score += 600;
          }
        }

        if (score > bestScore) {
          bestScore = score;
          best = v;
        }
      }

      if (best) this.lastKnownVideo = best;
      return best;
    }

    _isPointInsideVideo(video, x, y) {
      if (!video) return false;
      const rect = video.getBoundingClientRect();
      return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
    }

    _startVideoScanner() {
      const tick = () => {
        // NEVER run heavy video/DOM scanning while user is actively scrubbing or dragging!
        if (this.gesture.state === 'SCRUBBING' || this.barMove.active) return;

        const v = this._findBestVideo(null, null, true);
        this.activeVideo = v;

        if (v) {
          this.frameTape.bindVideo(v);
          if (!v.paused && !v.seeking) {
            this.frameTape.captureFromVideo(v, false);
          }
        }

        if (!this.isTopFrame && v) {
          const range = getVideoRange(v);
          if (range) {
            try {
              window.top.postMessage(
                {
                  ns: MSG_NS,
                  type: 'IFRAME_VIDEO_HEARTBEAT',
                  frameId: this.frameId,
                  state: {
                    currentTime: v.currentTime,
                    min: range.min,
                    max: range.max,
                    duration: range.duration,
                    bufferedEnd: getBufferedEnd(v, v.currentTime),
                    paused: v.paused,
                    ts: Date.now(),
                  },
                },
                '*'
              );
            } catch (_) {
              // ignore
            }
          }
        }

        // Expire stale remote video heartbeat
        if (this.remoteVideoState && Date.now() - this.remoteVideoState.ts > 3000) {
          this.remoteVideoState = null;
          this.remoteFrameSource = null;
        }

        this._ensureMountTarget();
        this._syncNativeControlsTakeover();
        this._updateFloatingBarVisibility();
        this._syncAppleOverlayLayout();
        this._syncFloatingBarMetrics();
      };

      tick();
      this.scanTimer = setInterval(tick, 800);

      // Zero-thrashing idle sync loop: completely yields CPU/GPU during active scrubbing!
      const syncLoop = (ts) => {
        if (this.gesture.state !== 'SCRUBBING' && !this.barMove.active && (this.activeVideo || this.remoteVideoState)) {
          if (ts - this._lastIdleMetricTs >= 50) {
            this._lastIdleMetricTs = ts;
            this._syncFloatingBarMetrics();
          }
          if (ts - this._lastIdleLayoutTs >= 260) {
            this._lastIdleLayoutTs = ts;
            this._syncAppleOverlayLayout();
          }
        }
        this.uiSyncRaf = requestAnimationFrame(syncLoop);
      };
      this.uiSyncRaf = requestAnimationFrame(syncLoop);

      // Update overlay promptly on passive page scroll (only when not scrubbing)
      let scrollPending = false;
      window.addEventListener(
        'scroll',
        () => {
          if (scrollPending || this.gesture.state === 'SCRUBBING') return;
          scrollPending = true;
          requestAnimationFrame(() => {
            scrollPending = false;
            if (this.gesture.state !== 'SCRUBBING') this._syncAppleOverlayLayout();
          });
        },
        { passive: true, capture: true }
      );
    }

    /* ===========================
     * Cross-Iframe Message Bridge
     * =========================== */
    _broadcastToIframes(payload) {
      const frames = document.querySelectorAll('iframe');
      for (let i = 0; i < frames.length; i++) {
        try {
          frames[i].contentWindow.postMessage(Object.assign({ ns: MSG_NS }, payload), '*');
        } catch (_) {
          // ignore
        }
      }
    }

    _bindMessageBridge() {
      window.addEventListener('message', (e) => {
        const data = e.data;
        if (!data || data.ns !== MSG_NS) return;

        if (this.isTopFrame) {
          if (data.type === 'IFRAME_VIDEO_HEARTBEAT') {
            this.remoteVideoState = data.state;
            this.remoteFrameSource = e.source;
            this._updateFloatingBarVisibility();
          }
          return;
        }

        // Inside child iframe: handle commands from top frame
        if (data.type === 'CONFIG_SYNC' && data.config) {
          this.config = Object.assign({}, this.config, data.config);
          this._applyConfigToUI();
          return;
        }

        const v = this._findBestVideo();
        if (!v) return;

        if (data.type === 'REMOTE_SCRUB_START') {
          this.seekCtrl.begin(v);
        } else if (data.type === 'REMOTE_SCRUB_TO') {
          this.seekCtrl.scrubTo(data.time, data.velocity || 0, Boolean(data.isFine));
        } else if (data.type === 'REMOTE_SCRUB_END') {
          this.seekCtrl.end(true);
        } else if (data.type === 'REMOTE_TOGGLE_PLAY') {
          try {
            if (v.paused) {
              const p = v.play();
              if (p && p.catch) p.catch(() => {});
            } else {
              v.pause();
            }
          } catch (_) {
            // ignore
          }
        }
      });
    }

    _sendRemote(payload) {
      if (!this.remoteFrameSource) return;
      try {
        this.remoteFrameSource.postMessage(Object.assign({ ns: MSG_NS }, payload), '*');
      } catch (_) {
        // ignore
      }
    }

    /* ===========================
     * Global Gesture Listeners
     * =========================== */
    _setScrubTouchLock(active) {
      try {
        const root = document.documentElement;
        if (!root) return;
        if (active) {
          if (!this._touchLockStyle) {
            const st = document.createElement('style');
            st.id = 'apple-video-scrubber-touch-lock';
            st.textContent =
              'html.avs-scrub-lock, html.avs-scrub-lock body, html.avs-scrub-lock video {' +
              'touch-action:none!important;overscroll-behavior:none!important;' +
              '-webkit-user-select:none!important;user-select:none!important;}';
            (document.head || root).appendChild(st);
            this._touchLockStyle = st;
          }
          root.classList.add('avs-scrub-lock');
        } else {
          root.classList.remove('avs-scrub-lock');
        }
      } catch (_) {
        // ignore
      }
    }

    _clearLongPress() {
      if (this.gesture.longPressTimer) {
        clearTimeout(this.gesture.longPressTimer);
        this.gesture.longPressTimer = null;
      }
    }

    _bindGlobalEvents() {
      // Use capture:true + passive:false so we can intercept horizontal scrub smoothly before sites hijack touch
      window.addEventListener('touchstart', (e) => this._onTouchStart(e), { capture: true, passive: false });
      window.addEventListener('touchmove', (e) => this._onTouchMove(e), { capture: true, passive: false });
      window.addEventListener('touchend', (e) => this._onTouchEnd(e), { capture: true, passive: false });
      window.addEventListener('touchcancel', (e) => this._onTouchEnd(e), { capture: true, passive: false });

      // Optional Desktop Shift+Drag support + global mouse tracking for bar scrubbing
      window.addEventListener('mousedown', (e) => this._onMouseDown(e), { capture: true });
      window.addEventListener('mousemove', (e) => this._onMouseMove(e), { capture: true });
      window.addEventListener('mouseup', (e) => this._onMouseUp(e), { capture: true });
      window.addEventListener('blur', () => {
        if (this.gesture.state === 'SCRUBBING') this._finishScrub();
      });

      // Block site pointer/click handlers from fighting our active scrub or toggling play/pause on release
      const blockDuringScrub = (e) => {
        if (this.gesture.state === 'SCRUBBING') {
          if (this._isEventInsideOwnUI(e) && this.gesture.source !== 'bar') return;
          if (e.cancelable) e.preventDefault();
          e.stopImmediatePropagation();
        }
      };
      window.addEventListener('pointermove', blockDuringScrub, { capture: true, passive: false });
      window.addEventListener('pointerup', blockDuringScrub, { capture: true, passive: false });
      window.addEventListener(
        'click',
        (e) => {
          if (this._isEventInsideOwnUI(e)) return;
          if (performance.now() < this.suppressClickUntil) {
            if (e.cancelable) e.preventDefault();
            e.stopImmediatePropagation();
          }
        },
        { capture: true }
      );

      const onFsChange = () => {
        this._ensureMountTarget();
        if (!getFullscreenElement() && this.fsFallbackVideo) {
          try {
            this.fsFallbackVideo.style.cssText = this.fsFallbackOrigStyle;
          } catch (_) {}
          this.fsFallbackVideo = null;
          this.fsFallbackOrigStyle = '';
        }
        this._syncAppleOverlayLayout();
      };
      document.addEventListener('fullscreenchange', onFsChange);
      document.addEventListener('webkitfullscreenchange', onFsChange);
      document.addEventListener('visibilitychange', () => {
        if (this.frameTape) {
          this.frameTape.setPaused(Boolean(document.hidden) || this.gesture.state === 'SCRUBBING');
        }
      });
      const onViewportResize = () => {
        this._applyFloatingBarPosition();
        this._syncAppleOverlayLayout();
      };
      window.addEventListener('resize', onViewportResize);
      window.addEventListener('orientationchange', () => setTimeout(onViewportResize, 140));
      if (window.visualViewport) {
        window.visualViewport.addEventListener('resize', onViewportResize);
      }
    }

    _isEventInsideOwnUI(e) {
      if (!this.ui || !this.ui.host) return false;
      if (typeof e.composedPath === 'function') {
        const path = e.composedPath();
        if (!path.includes(this.ui.host)) return false;
        // Allow horizontal swipe gestures anywhere on the Apple player overlay EXCEPT on actual interactive controls/bars/sheets
        for (let i = 0; i < path.length; i++) {
          const el = path[i];
          if (!el || el === this.ui.host || el === this.ui.shadow) break;
          if (el.nodeType !== 1) continue;
          const tag = el.tagName;
          if (tag === 'BUTTON' || tag === 'INPUT' || tag === 'SELECT' || tag === 'OPTION') {
            return true;
          }
          if (
            el.classList &&
            (el.classList.contains('fbar') ||
              el.classList.contains('sheet-backdrop') ||
              el.classList.contains('ap-pill-group') ||
              el.classList.contains('ap-track-wrap') ||
              el.classList.contains('aplayer-bottom'))
          ) {
            return true;
          }
        }
        // Blank canvas of Apple overlay (tap layer / chrome whitespace) allows direct screen-wide scrubbing!
        return false;
      }
      return e.target === this.ui.host;
    }

    _onTouchStart(e) {
      if (!this.config.enabled || !this.config.gestureEnabled) return;
      if (this.settingsOpen) return;
      if (this._isEventInsideOwnUI(e)) return;

      // Multi-touch (pinch-to-zoom etc.) immediately aborts scrubbing
      if (e.touches.length !== 1) {
        this._clearLongPress();
        if (this.gesture.state === 'SCRUBBING') {
          this._finishScrub();
        } else {
          this.gesture.state = 'CANCELLED';
        }
        return;
      }

      if (isInteractiveInput(e.target)) return;

      const touch = e.touches[0];
      const video = this._findBestVideo(touch.clientX, touch.clientY);
      const useRemote = !video && this.isTopFrame && Boolean(this.remoteVideoState);

      if (!video && !useRemote) return;

      const isFs = Boolean(getFullscreenElement());
      if (this.config.swipeScope === 'videoOnly' && !isFs) {
        if (video && !this._isPointInsideVideo(video, touch.clientX, touch.clientY)) {
          return;
        }
      }

      this._clearLongPress();
      this.activeVideo = video;
      this.gesture.state = 'PENDING';
      this.gesture.pointerType = 'touch';
      this.gesture.source = 'screen';
      this.gesture.touchId = touch.identifier;
      this.gesture.startX = touch.clientX;
      this.gesture.startY = touch.clientY;
      this.gesture.startScrollX = window.scrollX || 0;
      this.gesture.startScrollY = window.scrollY || 0;
      this.gesture.downTs = performance.now();
      this.gesture.prevX = touch.clientX;
      this.gesture.prevY = touch.clientY;
      this.gesture.prevTs = this.gesture.downTs;
      this.gesture.velocityPxPerSec = 0;
      this.gesture.usingRemote = useRemote;
      this.gesture.barTrackWidth = 0;
      this.gesture.barActiveEl = null;

      // In fullscreen mode, holding a finger for 220ms locks into Apple-style hold-to-scrub anywhere on screen
      if (isFs) {
        const startX = touch.clientX;
        const startY = touch.clientY;
        this.gesture.longPressTimer = setTimeout(() => {
          this.gesture.longPressTimer = null;
          if (this.gesture.state === 'PENDING' && this.gesture.pointerType === 'touch') {
            this._beginScrub(startX, startY, 'screen');
          }
        }, 220);
      }
    }

    _onTouchMove(e) {
      if (this.gesture.pointerType !== 'touch') return;
      if (this.gesture.state !== 'PENDING' && this.gesture.state !== 'SCRUBBING') return;
      if (e.touches.length !== 1) {
        this._clearLongPress();
        if (this.gesture.state === 'SCRUBBING') this._finishScrub();
        this.gesture.state = 'CANCELLED';
        return;
      }

      const touch = this._findTouchById(e.touches, this.gesture.touchId) || e.touches[0];
      if (!touch) return;

      const dx = touch.clientX - this.gesture.startX;
      const dy = touch.clientY - this.gesture.startY;
      const stepDx = touch.clientX - this.gesture.prevX;
      const stepDy = touch.clientY - this.gesture.prevY;

      if (this.gesture.state === 'PENDING') {
        const absDx = Math.abs(dx);
        const absDy = Math.abs(dy);
        const dist = Math.hypot(dx, dy);
        const isFs = Boolean(getFullscreenElement());

        if (dist < (isFs ? 6 : 8)) return;
        this._clearLongPress();

        const pageScrolled =
          Math.abs((window.scrollY || 0) - this.gesture.startScrollY) >= 8 ||
          Math.abs((window.scrollX || 0) - this.gesture.startScrollX) >= 8;

        if (!isFs && pageScrolled) {
          this.gesture.state = 'CANCELLED';
          return;
        }

        // Generous horizontal trigger (45deg tolerance on normal pages, ultra-forgiving in fullscreen),
        // AND if initial nudge was slightly diagonal without scrolling the page, allow recovery when motion turns horizontal!
        const directHorizontal = isFs
          ? absDx >= 6 && absDx >= absDy * 0.65
          : absDx >= 8 && absDx >= absDy * 0.95;
        const recoveredHorizontal =
          !pageScrolled && absDx >= 14 && Math.abs(stepDx) > Math.abs(stepDy) * 1.15;

        if (directHorizontal || recoveredHorizontal) {
          const started = this._beginScrub(touch.clientX, touch.clientY, 'screen');
          if (!started) {
            this.gesture.state = 'CANCELLED';
            return;
          }
          if (e.cancelable) e.preventDefault();
          e.stopPropagation();
        } else if (!isFs && absDy >= 44 && absDx < 12) {
          // Clearly an intentional vertical page scroll
          this.gesture.state = 'CANCELLED';
          return;
        } else {
          // Keep pending while finger hasn't scrolled page yet
          this.gesture.prevX = touch.clientX;
          this.gesture.prevY = touch.clientY;
          return;
        }
      }

      if (this.gesture.state === 'SCRUBBING') {
        if (e.cancelable) e.preventDefault();
        e.stopPropagation();
        this._updateScrub(
          touch.clientX,
          touch.clientY,
          this.gesture.source === 'bar' ? this.gesture.barTrackWidth : null
        );
      }
    }

    _onTouchEnd(e) {
      if (this.gesture.pointerType !== 'touch') return;
      this._clearLongPress();
      if (this.gesture.state === 'SCRUBBING') {
        // Only finish if our tracked finger was lifted (or touchcancel fired)
        if (e && e.type === 'touchend' && e.touches && e.touches.length > 0) {
          if (this._findTouchById(e.touches, this.gesture.touchId)) return;
        }
        if (e && e.cancelable) e.preventDefault();
        if (e) e.stopPropagation();
        this._finishScrub();
      } else {
        this.gesture.state = 'IDLE';
      }
    }

    _onMouseDown(e) {
      if (!this.config.enabled || !this.config.gestureEnabled || !this.config.desktopMouseSupport) return;
      if (e.button !== 0 || !e.shiftKey) return; // Require Shift + Left Drag on desktop to avoid breaking text selection
      if (this._isEventInsideOwnUI(e) || isInteractiveInput(e.target)) return;

      const video = this._findBestVideo(e.clientX, e.clientY);
      const useRemote = !video && this.isTopFrame && Boolean(this.remoteVideoState);
      if (!video && !useRemote) return;

      this.activeVideo = video;
      this.gesture.state = 'PENDING';
      this.gesture.pointerType = 'mouse';
      this.gesture.source = 'screen';
      this.gesture.startX = e.clientX;
      this.gesture.startY = e.clientY;
      this.gesture.prevX = e.clientX;
      this.gesture.prevY = e.clientY;
      this.gesture.prevTs = performance.now();
      this.gesture.velocityPxPerSec = 0;
      this.gesture.usingRemote = useRemote;
      this.gesture.barTrackWidth = 0;
      this.gesture.barActiveEl = null;
      e.preventDefault();
    }

    _onMouseMove(e) {
      if (this.gesture.pointerType !== 'mouse') return;
      if (this.gesture.state !== 'PENDING' && this.gesture.state !== 'SCRUBBING') return;

      const dx = e.clientX - this.gesture.startX;
      if (this.gesture.state === 'PENDING') {
        if (Math.abs(dx) < 5) return;
        const started = this._beginScrub(e.clientX, e.clientY, 'screen');
        if (!started) {
          this.gesture.state = 'IDLE';
          return;
        }
      }

      if (this.gesture.state === 'SCRUBBING') {
        e.preventDefault();
        this._updateScrub(
          e.clientX,
          e.clientY,
          this.gesture.source === 'bar' ? this.gesture.barTrackWidth : null
        );
      }
    }

    _onMouseUp() {
      if (this.gesture.pointerType !== 'mouse') return;
      if (this.gesture.state === 'SCRUBBING') {
        this._finishScrub();
      } else {
        this.gesture.state = 'IDLE';
      }
    }

    _findTouchById(touchList, id) {
      for (let i = 0; i < touchList.length; i++) {
        if (touchList[i].identifier === id) return touchList[i];
      }
      return null;
    }

    _paintTapePreview(video, targetTime) {
      if (!this.ui || !this.ui.tapeCanvas || !video || !this.gesture.range) return false;
      if (this.config.preloadFrameTape === false) return false;

      const dur = this.gesture.range.duration || 60;
      const hit = this.frameTape.resolveBestFrame(targetTime, dur);
      if (!hit) return false;

      // Strict ironclad rule: only cover main video if our cached/sprite frame is strictly closer
      // to targetTime than the main video already is!
      const videoDist = Math.abs((video.currentTime || 0) - targetTime);
      const frameDist = Math.abs(hit.t - targetTime);
      if (frameDist >= videoDist - 0.12 || (!video.seeking && videoDist <= 0.14)) {
        this._hideTapePreview();
        return false;
      }

      const rect = this._tapeRectCached || computeRenderedVideoRect(video);
      if (!rect || rect.width < 40 || rect.height < 40) return false;
      this._tapeRectCached = rect;

      const c = this.ui.tapeCanvas;
      const targetW = hit.kind === 'sprite' ? hit.sw : hit.canvas.width;
      const targetH = hit.kind === 'sprite' ? hit.sh : hit.canvas.height;

      if (!this._tapeVisible) {
        c.style.left = `${rect.left.toFixed(1)}px`;
        c.style.top = `${rect.top.toFixed(1)}px`;
        c.style.width = `${rect.width.toFixed(1)}px`;
        c.style.height = `${rect.height.toFixed(1)}px`;
        c.width = targetW;
        c.height = targetH;
        c.classList.add('visible');
        this._tapeVisible = true;
        this._tapeLastKey = '';
      }

      this._tapeKind = hit.kind;
      const frameKey =
        hit.kind === 'sprite'
          ? `s:${hit.t.toFixed(2)}:${hit.sx}:${hit.sy}`
          : `${hit.kind}:${hit.t.toFixed(3)}`;

      if (this._tapeLastKey !== frameKey) {
        this._tapeLastKey = frameKey;
        if (c.width !== targetW || c.height !== targetH) {
          c.width = targetW;
          c.height = targetH;
        }
        try {
          const ctx = this.ui.tapeCtx;
          if (ctx) {
            if (hit.kind === 'sprite') {
              ctx.drawImage(hit.img, hit.sx, hit.sy, hit.sw, hit.sh, 0, 0, c.width, c.height);
            } else {
              ctx.drawImage(hit.canvas, 0, 0, c.width, c.height);
            }
          }
        } catch (_) {
          this._hideTapePreview();
          return false;
        }
      }
      return true;
    }

    _hideTapePreview() {
      if (!this._tapeVisible) return;
      this._tapeVisible = false;
      this._tapeLastKey = '';
      this._tapeKind = '';
      if (this.ui && this.ui.tapeCanvas) {
        this.ui.tapeCanvas.classList.remove('visible');
      }
    }

    _setPerfScrubMode(active) {
      if (!this.ui) return;
      clearTimeout(this._perfScrubTimer);
      this._perfScrubTimer = null;
      if (active) {
        if (this.ui.hud) this.ui.hud.classList.add('perf-scrub');
        if (this.ui.fbar) this.ui.fbar.classList.add('perf-scrub');
        // Cache track widths once at scrub start to avoid reading layout on every frame!
        if (this.ui.fbarTrack) {
          this._cachedTrackW = this.ui.fbarTrack.offsetWidth || this._cachedTrackW || 160;
        }
        if (this.ui.apTrack) {
          this._cachedApTrackW = this.ui.apTrack.offsetWidth || this._cachedApTrackW || 240;
        }
      } else {
        this._perfScrubTimer = setTimeout(() => {
          this._perfScrubTimer = null;
          if (this.gesture.state === 'SCRUBBING') return;
          if (this.ui && this.ui.hud) this.ui.hud.classList.remove('perf-scrub');
          if (this.ui && this.ui.fbar) this.ui.fbar.classList.remove('perf-scrub');
        }, 220);
      }
    }

    _scheduleScrubUIUpdate(virtualTime, delta, range, tier) {
      this._pendingScrubUI = { virtualTime, delta, range, tier };
      if (this._scrubUIRaf !== null) return;
      this._scrubUIRaf = requestAnimationFrame(() => {
        this._scrubUIRaf = null;
        const job = this._pendingScrubUI;
        this._pendingScrubUI = null;
        if (!job) return;
        this._renderHUD(job.virtualTime, job.delta, job.range, job.tier);
        this._syncFloatingBarMetrics(job.virtualTime, job.range);
      });
    }

    /* ===========================
     * Scrubbing Core Math
     * =========================== */
    _beginScrub(clientX, clientY, source = 'screen', explicitStartTime = null) {
      let range = null;
      let startTime = 0;

      if (this.gesture.usingRemote && this.remoteVideoState) {
        range = {
          min: this.remoteVideoState.min || 0,
          max: this.remoteVideoState.max || this.remoteVideoState.duration,
          duration: this.remoteVideoState.duration,
        };
        startTime = explicitStartTime !== null ? explicitStartTime : this.remoteVideoState.currentTime;
        this._sendRemote({ type: 'REMOTE_SCRUB_START' });
      } else {
        const video = this.activeVideo || this._findBestVideo(clientX, clientY);
        if (!video) return false;
        this.activeVideo = video;
        range = this.seekCtrl.begin(video);
        if (!range) return false;
        startTime = explicitStartTime !== null ? explicitStartTime : video.currentTime;
      }

      this._clearLongPress();
      this._setScrubTouchLock(true);
      this._setPerfScrubMode(true);
      this.frameTape.setPaused(true);
      this._tapeRectCached = this.activeVideo ? computeRenderedVideoRect(this.activeVideo) : null;
      this._liveRate = 0;

      const now = performance.now();
      this._xFilter.reset(clientX, now);
      this.gesture.state = 'SCRUBBING';
      this.gesture.source = source;
      this.gesture.anchorX = clientX;
      this.gesture.anchorY = clientY;
      this.gesture.prevX = clientX;
      this.gesture.prevY = clientY;
      this.gesture.prevTs = now;
      this.gesture.velocityPxPerSec = 0;
      this.gesture.range = range;
      this.gesture.startVideoTime = clamp(startTime, range.min, range.max);
      this.gesture.virtualTime = this.gesture.startVideoTime;
      this.gesture.tierId = 'normal';

      if (this.config.hapticFeedback) vibrate(8);
      this._wakeFloatingBar();
      const initTier = getPrecisionTier(0, range.duration, source, this.config.sensitivityMultiplier);
      this._renderHUD(this.gesture.virtualTime, 0, range, initTier);
      this._syncFloatingBarMetrics(this.gesture.virtualTime, range);

      if (explicitStartTime !== null) {
        this._dispatchTarget(this.gesture.virtualTime, 0, false);
      }
      return true;
    }

    _updateScrub(clientX, clientY, barTrackWidth = null) {
      const g = this.gesture;
      if (!g.range) return;

      const now = performance.now();
      const dtMs = clamp(now - (g.prevTs || now), 4, 120);
      // One-Euro zero-lag adaptive smoothing eliminates 240Hz finger micro-jitter during precision scrubbing!
      const filteredX = this._xFilter.filter(clientX, now);
      const stepDx = filteredX - g.prevX;
      g.prevX = filteredX;
      g.prevY = clientY;
      g.prevTs = now;

      // Smoothed horizontal finger speed (px/sec) for both adaptive seek scheduling & fast-swipe acceleration
      const instVel = (Math.abs(stepDx) / dtMs) * 1000;
      g.velocityPxPerSec = g.velocityPxPerSec * 0.55 + instVel * 0.45;

      const dy = clientY - g.anchorY;
      const dur = g.range.duration;
      const mode = this.config.sensitivityMode || 'apple';
      const sensMult = clamp(Number(this.config.sensitivityMultiplier) || 1.2, 0.4, 3.0);
      const fullWidth = Math.max(window.innerWidth, 320);
      // Cap thumb-swipe reference width on wide unfolded/tablet screens (e.g. Samsung Z Fold inner screen)
      // so one-handed thumb travel feels equally responsive folded or unfolded.
      const thumbRefWidth = clamp(fullWidth, 300, 440);

      let tier = { id: 'normal', short: '1×', label: '标准 1×', mult: 1.0, color: '#ffffff' };
      let baseSecPerPx = 0;

      if (barTrackWidth) {
        // Dragging from the progress bar (and continuing anywhere on screen without lifting!):
        // Base maps the bar width to 100% of video duration; pulling away vertically enters Apple fine tiers.
        baseSecPerPx = dur / Math.max(barTrackWidth, 120);
        if (mode === 'apple') {
          tier = getPrecisionTier(dy, dur, 'bar', sensMult);
        } else {
          tier = { id: 'normal', short: '1×', label: '全片 1×', mult: 1.0, color: '#ffffff' };
        }
      } else if (mode === 'proportional') {
        baseSecPerPx = (dur / thumbRefWidth) * Math.max(0.8, sensMult);
        tier = { id: 'prop', short: '全片', label: '全片映射', mult: 1.0, color: '#ffffff' };
      } else if (mode === 'fixed') {
        const span = Math.min(dur, Math.max(15, Number(this.config.fixedSecondsPerScreen) || 180));
        baseSecPerPx = span / thumbRefWidth;
        tier = { id: 'fixed', short: `${Math.round(span)}s`, label: `固定 ${Math.round(span)}s/屏`, mult: 1.0, color: '#ffffff' };
      } else {
        // Apple Smart Adaptive mode: scales automatically with video duration + generous deadzone + velocity boost
        const baseSpan = computeAdaptiveBaseSpan(dur, sensMult);
        baseSecPerPx = baseSpan / thumbRefWidth;
        tier = getPrecisionTier(dy, dur, 'screen', sensMult);
      }

      if (tier.id !== g.tierId) {
        g.tierId = tier.id;
        if (this.config.hapticFeedback) vibrate(12);
      }

      // Natural fast-swipe boost (only in normal/fast screen swipes, never interferes with fine precision tiers!)
      let velBoost = 1.0;
      if (
        !barTrackWidth &&
        this.config.fastSwipeBoost !== false &&
        (tier.id === 'normal' || tier.id === 'fast' || tier.id === 'fixed') &&
        g.velocityPxPerSec > 420
      ) {
        velBoost = 1 + clamp((g.velocityPxPerSec - 420) / 880, 0, 1.25);
      }

      // Incremental accumulation guarantees ZERO jump when switching precision tiers
      g.virtualTime = clamp(
        g.virtualTime + stepDx * baseSecPerPx * tier.mult * velBoost,
        g.range.min,
        g.range.max
      );

      const isFineTier = tier.id === 'half' || tier.id === 'fine' || tier.id === 'frame';
      this._dispatchTarget(g.virtualTime, g.velocityPxPerSec, isFineTier);

      let displayTier = tier;
      if (this._liveRate > 0.05 && tier.id === 'normal') {
        const r = this._liveRate;
        displayTier = {
          id: 'live',
          label: r < 0.85 ? `🎬 慢放 ${r.toFixed(1)}×` : r >= 4.0 ? `🎬 疾速 ${r.toFixed(1)}×` : `🎬 实时 ${r.toFixed(1)}×`,
          color: r < 0.85 ? '#64d2ff' : r >= 4.0 ? '#ff9f0a' : '#30d158',
        };
      } else if (this._tapeVisible && tier.id === 'normal') {
        if (this._tapeKind === 'ring') {
          displayTier = { id: 'ring', label: '⏪ 15fps 倒放流', color: '#bf5af2' };
        } else if (this._tapeKind === 'sprite') {
          displayTier = { id: 'sprite', label: '⚡ 官方雪碧流', color: '#30d158' };
        } else {
          displayTier = { id: 'tape', label: '🎞 预载磁带流', color: '#64d2ff' };
        }
      } else if (velBoost > 1.25 && tier.id === 'normal') {
        displayTier = {
          id: 'boost',
          label: `⚡ 快滑 ${velBoost.toFixed(1)}×`,
          color: '#ff9f0a',
        };
      }

      const delta = g.virtualTime - g.startVideoTime;
      // Coalesce high-frequency 120Hz/240Hz touchmove DOM updates into 1 clean GPU compositor frame!
      this._scheduleScrubUIUpdate(g.virtualTime, delta, g.range, displayTier);
    }

    _dispatchTarget(t, velocityPxPerSec = 0, isFine = false) {
      if (this.gesture.usingRemote) {
        this._sendRemote({ type: 'REMOTE_SCRUB_TO', time: t, velocity: velocityPxPerSec, isFine });
        if (this.remoteVideoState) this.remoteVideoState.currentTime = t;
      } else {
        this.seekCtrl.scrubTo(t, velocityPxPerSec, isFine);
      }
    }

    _finishScrub() {
      const landedTime = this.gesture.virtualTime;
      this._clearLongPress();
      this._setScrubTouchLock(false);
      this._setPerfScrubMode(false);
      this._hideTapePreview();
      this._tapeRectCached = null;
      this._liveRate = 0;
      this.frameTape.setPaused(false);
      if (Number.isFinite(landedTime)) {
        this.frameTape.recenterFocus(landedTime);
      }

      if (this._scrubUIRaf !== null) {
        cancelAnimationFrame(this._scrubUIRaf);
        this._scrubUIRaf = null;
      }
      const lastJob = this._pendingScrubUI;
      this._pendingScrubUI = null;
      if (lastJob) {
        this._renderHUD(lastJob.virtualTime, lastJob.delta, lastJob.range, lastJob.tier);
        this._syncFloatingBarMetrics(lastJob.virtualTime, lastJob.range);
      }

      if (this.gesture.barActiveEl) {
        this.gesture.barActiveEl.classList.remove('scrubbing');
        if (this.ui && this.gesture.barActiveEl === this.ui.aplayer) {
          this._showAppleControls(true);
        }
        this.gesture.barActiveEl = null;
      }

      if (this.gesture.usingRemote) {
        this._sendRemote({ type: 'REMOTE_SCRUB_END' });
      } else {
        this.seekCtrl.end(true);
      }
      this.gesture.state = 'IDLE';
      this.gesture.touchId = null;
      this.gesture.range = null;
      this.gesture.barTrackWidth = 0;
      this.gesture.velocityPxPerSec = 0;
      this.suppressClickUntil = performance.now() + 280;
      this._scheduleHideHUD();
      this._scheduleDimFloatingBar();
    }

    /* ===========================
     * Shadow DOM UI Construction
     * =========================== */
    _ensureUI() {
      if (this.ui) return;

      const host = document.createElement('div');
      host.id = 'apple-video-scrubber-host';
      host.style.cssText =
        'position:fixed!important;inset:0!important;width:100%!important;height:100%!important;' +
        'pointer-events:none!important;z-index:2147483647!important;margin:0!important;padding:0!important;' +
        'border:none!important;background:transparent!important;';

      const shadow = host.attachShadow({ mode: 'open' });

      const style = document.createElement('style');
      style.textContent = `
        :host {
          all: initial;
          font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
          -webkit-user-select: none;
          user-select: none;
          -webkit-tap-highlight-color: transparent;
        }
        * { box-sizing: border-box; }

        /* ===== Instant Preloaded FrameTape Preview Layer ===== */
        .tape-preview {
          position: fixed;
          left: 0;
          top: 0;
          width: 0;
          height: 0;
          pointer-events: none;
          display: none;
          z-index: 1;
          background: #000;
        }
        .tape-preview.visible {
          display: block;
        }

        /* ===== Apple-style Glassmorphic HUD ===== */
        .hud {
          position: fixed;
          z-index: 5;
          top: 10%;
          left: 50%;
          transform: translate(-50%, -8px) scale(0.95);
          min-width: 248px;
          max-width: min(88vw, 360px);
          padding: 12px 16px 11px;
          border-radius: 18px;
          background: rgba(20, 20, 24, 0.78);
          -webkit-backdrop-filter: blur(18px) saturate(160%);
          backdrop-filter: blur(18px) saturate(160%);
          border: 1px solid rgba(255, 255, 255, 0.14);
          box-shadow: 0 12px 36px rgba(0, 0, 0, 0.45);
          color: #fff;
          opacity: 0;
          pointer-events: none;
          transition: opacity 0.16s ease, transform 0.16s cubic-bezier(0.2, 0.9, 0.3, 1);
          display: flex;
          flex-direction: column;
          gap: 7px;
        }
        .hud.visible {
          opacity: 1;
          transform: translate(-50%, 0) scale(1);
        }
        /* Free mobile GPU bandwidth from expensive live backdrop blur over decoding video during active scrubbing */
        .hud.perf-scrub,
        .fbar.perf-scrub {
          -webkit-backdrop-filter: none !important;
          backdrop-filter: none !important;
          background: rgba(18, 18, 22, 0.90) !important;
        }
        .hud-top {
          display: flex;
          align-items: baseline;
          justify-content: space-between;
          gap: 10px;
        }
        .hud-time {
          font-variant-numeric: tabular-nums;
          font-size: 19px;
          font-weight: 700;
          letter-spacing: 0.2px;
          color: #ffffff;
        }
        .hud-dur {
          font-variant-numeric: tabular-nums;
          font-size: 13px;
          font-weight: 500;
          color: rgba(255, 255, 255, 0.58);
          margin-left: 4px;
        }
        .hud-delta {
          font-variant-numeric: tabular-nums;
          font-size: 13px;
          font-weight: 600;
          padding: 2px 7px;
          border-radius: 999px;
          background: rgba(255, 255, 255, 0.14);
          color: #fff;
        }
        .hud-track {
          position: relative;
          width: 100%;
          height: 5px;
          border-radius: 999px;
          background: rgba(255, 255, 255, 0.2);
          overflow: hidden;
        }
        .hud-buf {
          position: absolute;
          left: 0; top: 0; bottom: 0;
          width: 100%;
          transform-origin: left center;
          transform: scaleX(0);
          will-change: transform;
          background: rgba(255, 255, 255, 0.32);
          border-radius: 999px;
        }
        .hud-fill {
          position: absolute;
          left: 0; top: 0; bottom: 0;
          width: 100%;
          transform-origin: left center;
          transform: scaleX(0);
          will-change: transform;
          background: #ffffff;
          border-radius: 999px;
        }
        .hud-meta {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          font-size: 11px;
          color: rgba(255, 255, 255, 0.72);
        }
        .hud-tier {
          font-weight: 700;
          padding: 1px 7px;
          border-radius: 999px;
          background: rgba(255, 255, 255, 0.14);
          color: #fff;
        }
        .hud-hint {
          opacity: 0.75;
          white-space: nowrap;
        }

        /* ===== Floating Scrub Bar ===== */
        .fbar {
          position: fixed;
          z-index: 6;
          left: 50%;
          top: 86%;
          transform: translate(-50%, -50%);
          width: min(92vw, 430px);
          border-radius: 20px;
          background: rgba(22, 22, 26, 0.76);
          -webkit-backdrop-filter: blur(18px) saturate(160%);
          backdrop-filter: blur(18px) saturate(160%);
          border: 1px solid rgba(255, 255, 255, 0.15);
          box-shadow: 0 10px 28px rgba(0, 0, 0, 0.42);
          color: #fff;
          pointer-events: auto;
          touch-action: none;
          transition: opacity 0.28s ease, width 0.22s ease, border-radius 0.22s ease, padding 0.22s ease, left 0.22s ease, top 0.22s ease;
          padding: 6px 10px;
          display: none;
          align-items: center;
          gap: 8px;
        }
        .fbar.dragging {
          transition: none !important;
          opacity: 1 !important;
          border-color: rgba(100, 210, 255, 0.7);
        }
        .fbar.shown {
          display: flex;
        }
        .fbar.dimmed {
          opacity: 0.42;
        }
        .fbar.scrubbing {
          opacity: 1 !important;
          border-color: rgba(255, 255, 255, 0.35);
          background: rgba(18, 18, 22, 0.88);
        }
        .fbar.locked .handle {
          display: none !important;
        }
        .fbar.collapsed {
          width: auto;
          padding: 6px 11px;
          border-radius: 999px;
          gap: 6px;
        }
        .fbar.collapsed .fbar-expanded-only {
          display: none !important;
        }
        .fbar:not(.collapsed) .fbar-collapsed-only {
          display: none !important;
        }

        .fbtn {
          appearance: none;
          border: none;
          background: rgba(255, 255, 255, 0.1);
          color: #fff;
          width: 30px;
          height: 30px;
          border-radius: 50%;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          font-size: 13px;
          cursor: pointer;
          flex-shrink: 0;
          padding: 0;
          transition: background 0.15s ease, transform 0.12s ease;
        }
        .fbtn:active {
          transform: scale(0.92);
          background: rgba(255, 255, 255, 0.24);
        }
        .fbtn.handle {
          width: 30px;
          height: 32px;
          border-radius: 10px;
          background: rgba(255, 255, 255, 0.14);
          color: rgba(255, 255, 255, 0.9);
          cursor: grab;
          font-size: 15px;
          letter-spacing: -1px;
        }
        .fbtn.handle:active {
          cursor: grabbing;
          background: rgba(10, 132, 255, 0.45);
        }
        .fbtn.to-apple-btn.active {
          background: rgba(10, 132, 255, 0.42);
          box-shadow: inset 0 0 0 1px rgba(100, 210, 255, 0.5);
        }
        .fbtn.mini-pill {
          width: auto;
          height: 28px;
          padding: 0 10px;
          border-radius: 999px;
          font-size: 12px;
          font-weight: 600;
          font-variant-numeric: tabular-nums;
          gap: 6px;
          background: rgba(255, 255, 255, 0.12);
        }

        .ftrack-wrap {
          flex: 1;
          min-width: 90px;
          height: 44px;
          display: flex;
          flex-direction: column;
          justify-content: center;
          gap: 4px;
          cursor: ew-resize;
          touch-action: none;
        }
        .ftrack-labels {
          display: flex;
          justify-content: space-between;
          font-size: 10.5px;
          font-variant-numeric: tabular-nums;
          color: rgba(255, 255, 255, 0.8);
          line-height: 1;
          pointer-events: none;
        }
        .ftrack {
          position: relative;
          width: 100%;
          height: 6px;
          border-radius: 999px;
          background: rgba(255, 255, 255, 0.22);
          transition: height 0.12s ease;
          pointer-events: none;
        }
        .fbar.scrubbing .ftrack {
          height: 9px;
        }
        .ftrack-buf {
          position: absolute;
          left: 0; top: 0; bottom: 0;
          width: 100%;
          transform-origin: left center;
          transform: scaleX(0);
          will-change: transform;
          border-radius: 999px;
          background: rgba(255, 255, 255, 0.34);
        }
        .ftrack-fill {
          position: absolute;
          left: 0; top: 0; bottom: 0;
          width: 100%;
          transform-origin: left center;
          transform: scaleX(0);
          will-change: transform;
          border-radius: 999px;
          background: #ffffff;
        }
        .ftrack-thumb {
          position: absolute;
          top: 50%;
          left: -7px;
          width: 14px;
          height: 14px;
          border-radius: 50%;
          background: #fff;
          box-shadow: 0 1px 6px rgba(0, 0, 0, 0.55);
          transform: translate3d(0px, -50%, 0) scale(0.95);
          will-change: transform;
        }

        /* ===== Quick In-Page Settings Sheet ===== */
        .sheet-backdrop {
          position: fixed;
          z-index: 10;
          inset: 0;
          background: rgba(0, 0, 0, 0.45);
          pointer-events: auto;
          display: none;
          align-items: center;
          justify-content: center;
          padding: 16px;
        }
        .sheet-backdrop.open {
          display: flex;
        }
        .sheet {
          width: min(92vw, 340px);
          max-height: 86vh;
          overflow-y: auto;
          border-radius: 18px;
          background: rgba(26, 26, 30, 0.94);
          -webkit-backdrop-filter: blur(22px);
          backdrop-filter: blur(22px);
          border: 1px solid rgba(255, 255, 255, 0.15);
          box-shadow: 0 18px 48px rgba(0, 0, 0, 0.55);
          color: #fff;
          padding: 13px 14px;
          display: flex;
          flex-direction: column;
          gap: 9px;
        }
        .sheet-head {
          display: flex;
          align-items: center;
          justify-content: space-between;
          font-size: 14px;
          font-weight: 700;
        }
        .sheet-row {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          font-size: 12.5px;
          color: rgba(255, 255, 255, 0.9);
        }
        .sheet-row small {
          display: block;
          font-size: 11px;
          color: rgba(255, 255, 255, 0.55);
        }
        .sheet select, .sheet input[type="range"] {
          background: rgba(255, 255, 255, 0.12);
          color: #fff;
          border: 1px solid rgba(255, 255, 255, 0.18);
          border-radius: 10px;
          padding: 5px 8px;
          font-size: 12px;
          outline: none;
        }
        .sheet select option {
          background: #1c1c20;
          color: #fff;
        }
        .sheet-toggle {
          width: 42px;
          height: 24px;
          border-radius: 999px;
          background: rgba(255, 255, 255, 0.22);
          position: relative;
          cursor: pointer;
          border: none;
          flex-shrink: 0;
          transition: background 0.18s ease;
        }
        .sheet-toggle.on {
          background: #30d158;
        }
        .sheet-toggle::after {
          content: "";
          position: absolute;
          top: 2px;
          left: 2px;
          width: 20px;
          height: 20px;
          border-radius: 50%;
          background: #fff;
          transition: transform 0.18s ease;
        }
        .sheet-toggle.on::after {
          transform: translateX(18px);
        }
        .sheet-btn {
          width: 100%;
          padding: 9px 12px;
          border-radius: 12px;
          border: none;
          background: rgba(255, 255, 255, 0.14);
          color: #fff;
          font-size: 13px;
          font-weight: 600;
          cursor: pointer;
        }
        .sheet-btn:active {
          background: rgba(255, 255, 255, 0.24);
        }
        .sheet-dock-row {
          display: flex;
          gap: 8px;
        }
        .sheet-dock-row .sheet-btn {
          flex: 1;
          padding: 7px 6px;
          font-size: 12px;
        }

        /* ===== Apple-Style Native Player Takeover Overlay ===== */
        .aplayer {
          position: fixed;
          z-index: 3;
          left: 0;
          top: 0;
          width: 0;
          height: 0;
          pointer-events: none;
          display: none;
          overflow: hidden;
          color: #fff;
        }
        .aplayer.active {
          display: block;
        }
        .aplayer-tap-layer {
          position: absolute;
          inset: 0;
          pointer-events: auto;
          background: transparent;
          touch-action: pan-y;
        }
        .aplayer.fullscreen .aplayer-tap-layer {
          touch-action: none;
        }
        .aplayer-chrome {
          position: absolute;
          inset: 0;
          pointer-events: none;
          display: flex;
          flex-direction: column;
          justify-content: space-between;
          padding: 12px 14px 12px;
          background:
            linear-gradient(180deg, rgba(0, 0, 0, 0.52) 0%, rgba(0, 0, 0, 0) 28%, rgba(0, 0, 0, 0) 64%, rgba(0, 0, 0, 0.72) 100%);
          opacity: 0;
          transition: opacity 0.22s ease;
        }
        .aplayer.controls-open .aplayer-chrome,
        .aplayer.scrubbing .aplayer-chrome {
          opacity: 1;
        }
        .aplayer-top,
        .aplayer-center,
        .aplayer-bottom {
          pointer-events: none;
        }
        .aplayer.controls-open .aplayer-top *,
        .aplayer.controls-open .aplayer-center *,
        .aplayer.controls-open .aplayer-bottom *,
        .aplayer.scrubbing .aplayer-bottom * {
          pointer-events: auto;
        }
        .aplayer-top {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
        }
        .ap-pill-group {
          display: inline-flex;
          align-items: center;
          gap: 4px;
          padding: 4px;
          border-radius: 999px;
          background: rgba(24, 24, 28, 0.62);
          -webkit-backdrop-filter: blur(16px) saturate(160%);
          backdrop-filter: blur(16px) saturate(160%);
          border: 1px solid rgba(255, 255, 255, 0.14);
        }
        .ap-btn {
          appearance: none;
          border: none;
          background: transparent;
          color: #fff;
          height: 30px;
          min-width: 30px;
          padding: 0 8px;
          border-radius: 999px;
          font-size: 12.5px;
          font-weight: 600;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          gap: 4px;
          cursor: pointer;
          transition: background 0.14s ease, transform 0.12s ease;
          white-space: nowrap;
        }
        .ap-btn:hover {
          background: rgba(255, 255, 255, 0.14);
        }
        .ap-btn:active {
          transform: scale(0.93);
          background: rgba(255, 255, 255, 0.24);
        }
        .ap-btn.switch-native {
          background: rgba(255, 255, 255, 0.14);
          padding: 0 10px;
          font-size: 12px;
        }
        .aplayer-center {
          display: flex;
          align-items: center;
          justify-content: center;
          gap: 24px;
        }
        .ap-center-btn {
          appearance: none;
          border: 1px solid rgba(255, 255, 255, 0.18);
          background: rgba(24, 24, 28, 0.56);
          -webkit-backdrop-filter: blur(16px);
          backdrop-filter: blur(16px);
          color: #fff;
          width: 44px;
          height: 44px;
          border-radius: 50%;
          font-size: 12px;
          font-weight: 700;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          cursor: pointer;
          transition: transform 0.12s ease, background 0.14s ease;
        }
        .ap-center-btn.main-play {
          width: 58px;
          height: 58px;
          font-size: 22px;
          background: rgba(24, 24, 28, 0.68);
        }
        .ap-center-btn:active {
          transform: scale(0.91);
          background: rgba(255, 255, 255, 0.28);
        }
        .aplayer-bottom {
          display: flex;
          flex-direction: column;
          gap: 4px;
          padding: 8px 12px 6px;
          border-radius: 16px;
          background: rgba(20, 20, 24, 0.58);
          -webkit-backdrop-filter: blur(16px) saturate(160%);
          backdrop-filter: blur(16px) saturate(160%);
          border: 1px solid rgba(255, 255, 255, 0.12);
        }
        .ap-track-wrap {
          width: 100%;
          height: 28px;
          display: flex;
          align-items: center;
          cursor: ew-resize;
          touch-action: none;
        }
        .ap-track {
          position: relative;
          width: 100%;
          height: 6px;
          border-radius: 999px;
          background: rgba(255, 255, 255, 0.26);
          transition: height 0.12s ease;
          pointer-events: none;
        }
        .aplayer.scrubbing .ap-track {
          height: 10px;
        }
        .ap-track-buf {
          position: absolute;
          left: 0; top: 0; bottom: 0;
          width: 100%;
          transform-origin: left center;
          transform: scaleX(0);
          will-change: transform;
          border-radius: 999px;
          background: rgba(255, 255, 255, 0.36);
        }
        .ap-track-fill {
          position: absolute;
          left: 0; top: 0; bottom: 0;
          width: 100%;
          transform-origin: left center;
          transform: scaleX(0);
          will-change: transform;
          border-radius: 999px;
          background: #ffffff;
        }
        .ap-track-thumb {
          position: absolute;
          top: 50%;
          left: -7px;
          width: 14px;
          height: 14px;
          border-radius: 50%;
          background: #ffffff;
          box-shadow: 0 1px 6px rgba(0, 0, 0, 0.55);
          transform: translate3d(0px, -50%, 0) scale(0.95);
          will-change: transform;
        }
        .ap-time-row {
          display: flex;
          align-items: center;
          justify-content: space-between;
          font-size: 11.5px;
          font-weight: 600;
          font-variant-numeric: tabular-nums;
          color: rgba(255, 255, 255, 0.85);
          line-height: 1;
        }
        .ap-time-hint {
          font-size: 10.5px;
          font-weight: 500;
          color: rgba(255, 255, 255, 0.56);
        }
        .aplayer.compact .aplayer-chrome {
          padding: 8px 10px 8px;
        }
        .aplayer.compact .ap-btn {
          height: 26px;
          min-width: 26px;
          padding: 0 7px;
          font-size: 11.5px;
        }
        .aplayer.compact .ap-center-btn {
          width: 36px;
          height: 36px;
          font-size: 11px;
        }
        .aplayer.compact .ap-center-btn.main-play {
          width: 46px;
          height: 46px;
          font-size: 18px;
        }
        .aplayer.compact .aplayer-center {
          gap: 16px;
        }
        .aplayer.compact .aplayer-bottom {
          padding: 5px 10px 4px;
        }
        .aplayer.compact .ap-time-hint {
          display: none;
        }
        .aplayer.wide .aplayer-chrome {
          padding: 16px 20px max(16px, env(safe-area-inset-bottom, 0px));
        }
        .aplayer.wide .ap-center-btn {
          width: 50px;
          height: 50px;
          font-size: 13px;
        }
        .aplayer.wide .ap-center-btn.main-play {
          width: 66px;
          height: 66px;
          font-size: 25px;
        }
        .aplayer.wide .aplayer-bottom {
          width: 100%;
          max-width: 780px;
          margin: 0 auto;
          padding: 10px 16px 8px;
        }
        @media (max-width: 420px) {
          .fbar {
            padding: 5px 7px;
            gap: 5px;
          }
          .fbtn {
            width: 28px;
            height: 28px;
            font-size: 12px;
          }
          .fbtn.handle {
            width: 20px;
          }
        }
      `;

      const container = document.createElement('div');
      container.innerHTML = `
        <canvas class="tape-preview" part="tape-preview"></canvas>

        <div class="aplayer" part="aplayer">
          <div class="aplayer-tap-layer"></div>
          <div class="aplayer-chrome">
            <div class="aplayer-top">
              <div class="ap-pill-group">
                <button class="ap-btn ap-mute-btn" title="静音/取消静音">🔊</button>
                <button class="ap-btn ap-rate-btn" title="切换播放倍速">1×</button>
                <button class="ap-btn ap-gear-btn" title="快捷设置">⚙</button>
              </div>
              <div class="ap-pill-group">
                <button class="ap-btn switch-native ap-to-native-btn" title="恢复浏览器原生控制条">切回原生</button>
                <button class="ap-btn ap-fs-btn" title="全屏/退出全屏">⛶</button>
              </div>
            </div>
            <div class="aplayer-center">
              <button class="ap-center-btn ap-back-btn" title="后退 10 秒">-10s</button>
              <button class="ap-center-btn main-play ap-play-btn" title="播放/暂停">▶</button>
              <button class="ap-center-btn ap-fwd-btn" title="快进 10 秒">+10s</button>
            </div>
            <div style="height:12px"></div>
          </div>
        </div>

        <div class="hud" part="hud">
          <div class="hud-top">
            <div><span class="hud-time">00:00</span><span class="hud-dur">/ 00:00</span></div>
            <div class="hud-delta">+0.0s</div>
          </div>
          <div class="hud-track">
            <div class="hud-buf"></div>
            <div class="hud-fill"></div>
          </div>
          <div class="hud-meta">
            <span class="hud-tier">标准 1×</span>
            <span class="hud-hint">↑快进 · ↓精细微调</span>
          </div>
        </div>

        <div class="fbar" part="fbar">
          <button class="fbtn handle" title="按住拖动位置" aria-label="移动悬浮条">⋮⋮</button>
          <button class="fbtn mini-pill fbar-collapsed-only" title="点击展开悬浮进度条">
            <span class="mini-time">00:00</span>
            <span>⤢</span>
          </button>
          <button class="fbtn play-btn fbar-expanded-only" title="播放/暂停">▶</button>
          <div class="ftrack-wrap fbar-expanded-only">
            <div class="ftrack-labels">
              <span class="fbar-cur">00:00</span>
              <span class="fbar-dur">00:00</span>
            </div>
            <div class="ftrack">
              <div class="ftrack-buf"></div>
              <div class="ftrack-fill"></div>
              <div class="ftrack-thumb"></div>
            </div>
          </div>
          <button class="fbtn to-apple-btn fbar-expanded-only" title="切换为苹果接管播放器（隐藏原生进度条）">🍎</button>
          <button class="fbtn gear-btn fbar-expanded-only" title="快捷设置">⚙</button>
          <button class="fbtn collapse-btn fbar-expanded-only" title="收起为胶囊">—</button>
        </div>

        <div class="sheet-backdrop">
          <div class="sheet">
            <div class="sheet-head">
              <span>丝滑进度条设置</span>
              <button class="fbtn sheet-close">✕</button>
            </div>
            <div class="sheet-row">
              <div>播放器外观模式<small>智能模式自动接管原生播放器，保留大站原按钮</small></div>
              <select data-select="playerMode">
                <option value="auto">智能接管（推荐）</option>
                <option value="apple">🍎 强制苹果接管</option>
                <option value="floating">原生 + 悬浮进度条</option>
              </select>
            </div>
            <div class="sheet-row">
              <div>任意位置横滑手势<small>屏幕任何地方横向滑动实时拖进度</small></div>
              <button class="sheet-toggle" data-key="gestureEnabled"></button>
            </div>
            <div class="sheet-row">
              <div>显示可移动进度条<small>唯一进度条，可随时拖动、调大小并锁定</small></div>
              <button class="sheet-toggle" data-key="floatingBarEnabled"></button>
            </div>
            <div class="sheet-row">
              <div>🎬 苹果手摇放映机<small>正向拖动实时变速连续播放(0.15×~16×)，拖越快放越快</small></div>
              <button class="sheet-toggle" data-key="livePlaybackScrub"></button>
            </div>
            <div class="sheet-row">
              <div>🎞 预加载帧磁带<small>后台预载直链关键帧+缓存已看帧，倒拖/飞甩连续如视频</small></div>
              <button class="sheet-toggle" data-key="preloadFrameTape"></button>
            </div>
            <div class="sheet-row">
              <div>拖动时暂停加速解码<small>关闭手摇模式或大跨度跳转时加速出帧，松手恢复</small></div>
              <button class="sheet-toggle" data-key="pauseWhileScrubbing"></button>
            </div>
            <div class="sheet-row">
              <div>极速预览 (fastSeek)<small>拖动中优先关键帧，松手精确帧定格</small></div>
              <button class="sheet-toggle" data-key="useFastSeek"></button>
            </div>
            <div class="sheet-row">
              <div>灵敏度模式<small>智能模式按视频长度自动提速，长片不再龟速</small></div>
              <select data-select="sensitivityMode">
                <option value="apple">苹果智能自适应（推荐）</option>
                <option value="proportional">全片 100% 映射</option>
                <option value="fixed">固定秒数/屏</option>
              </select>
            </div>
            <div class="sheet-row">
              <div>滑动灵敏度倍率 (<span class="val-sens">1.2</span>×)<small>调高后单指轻滑即可跨越大段进度</small></div>
              <input type="range" min="50" max="300" step="10" data-range="sensitivityMultiplierPct" style="width:115px" />
            </div>
            <div class="sheet-row">
              <div>⚡ 快滑自动加速<small>快速甩动自动提速，慢滑保持精细</small></div>
              <button class="sheet-toggle" data-key="fastSwipeBoost"></button>
            </div>
            <div class="sheet-row">
              <div>横滑范围</div>
              <select data-select="swipeScope">
                <option value="anywhere">屏幕任意位置</option>
                <option value="videoOnly">仅视频区域/全屏</option>
              </select>
            </div>
            <div class="sheet-row">
              <div>🔒 固定悬浮条位置<small>锁定后隐藏拖动手柄，防止单手滑进度时误移</small></div>
              <button class="sheet-toggle" data-key="floatingBarLocked"></button>
            </div>
            <div class="sheet-row">
              <div>悬浮条宽度 (<span class="val-barw">340</span>px)<small>调窄方便单手拇指够到整条</small></div>
              <input type="range" min="220" max="520" step="10" data-range="floatingBarWidth" style="width:115px" />
            </div>
            <div class="sheet-row">
              <div>悬浮条大小 (<span class="val-bars">100</span>%)<small>整体放大或缩小按钮与进度轨</small></div>
              <input type="range" min="80" max="135" step="5" data-range="floatingBarScalePct" style="width:115px" />
            </div>
            <div class="sheet-dock-row">
              <button class="sheet-btn dock-btn" data-dock="left">靠左单手</button>
              <button class="sheet-btn dock-btn" data-dock="center">居中</button>
              <button class="sheet-btn dock-btn" data-dock="right">靠右单手</button>
            </div>
            <div class="sheet-row">
              <div>固定模式秒数 (<span class="val-sec">180</span>秒/屏)</div>
              <input type="range" min="30" max="600" step="15" data-range="fixedSecondsPerScreen" style="width:115px" />
            </div>
            <button class="sheet-btn reset-pos-btn">重置悬浮进度条位置</button>
          </div>
        </div>
      `;

      shadow.appendChild(style);
      shadow.appendChild(container);

      const tapeCanvas = shadow.querySelector('.tape-preview');
      let tapeCtx = null;
      try {
        if (tapeCanvas && typeof tapeCanvas.getContext === 'function') {
          tapeCtx = tapeCanvas.getContext('2d', { alpha: false });
        }
      } catch (_) {}

      this.ui = {
        host,
        shadow,
        tapeCanvas,
        tapeCtx,
        aplayer: shadow.querySelector('.aplayer'),
        apTapLayer: shadow.querySelector('.aplayer-tap-layer'),
        apMuteBtn: shadow.querySelector('.ap-mute-btn'),
        apRateBtn: shadow.querySelector('.ap-rate-btn'),
        apGearBtn: shadow.querySelector('.ap-gear-btn'),
        apToNativeBtn: shadow.querySelector('.ap-to-native-btn'),
        apFsBtn: shadow.querySelector('.ap-fs-btn'),
        apBackBtn: shadow.querySelector('.ap-back-btn'),
        apPlayBtn: shadow.querySelector('.ap-play-btn'),
        apFwdBtn: shadow.querySelector('.ap-fwd-btn'),
        apTrackWrap: shadow.querySelector('.ap-track-wrap'),
        apTrack: shadow.querySelector('.ap-track'),
        apBuf: shadow.querySelector('.ap-track-buf'),
        apFill: shadow.querySelector('.ap-track-fill'),
        apThumb: shadow.querySelector('.ap-track-thumb'),
        apCur: shadow.querySelector('.ap-cur'),
        apDur: shadow.querySelector('.ap-dur'),
        hud: shadow.querySelector('.hud'),
        hudTime: shadow.querySelector('.hud-time'),
        hudDur: shadow.querySelector('.hud-dur'),
        hudDelta: shadow.querySelector('.hud-delta'),
        hudBuf: shadow.querySelector('.hud-buf'),
        hudFill: shadow.querySelector('.hud-fill'),
        hudTier: shadow.querySelector('.hud-tier'),
        hudHint: shadow.querySelector('.hud-hint'),
        fbar: shadow.querySelector('.fbar'),
        handle: shadow.querySelector('.handle'),
        miniPill: shadow.querySelector('.mini-pill'),
        miniTime: shadow.querySelector('.mini-time'),
        playBtn: shadow.querySelector('.play-btn'),
        trackWrap: shadow.querySelector('.ftrack-wrap'),
        fbarTrack: shadow.querySelector('.ftrack'),
        fbarCur: shadow.querySelector('.fbar-cur'),
        fbarDur: shadow.querySelector('.fbar-dur'),
        fbarBuf: shadow.querySelector('.ftrack-buf'),
        fbarFill: shadow.querySelector('.ftrack-fill'),
        fbarThumb: shadow.querySelector('.ftrack-thumb'),
        toAppleBtn: shadow.querySelector('.to-apple-btn'),
        gearBtn: shadow.querySelector('.gear-btn'),
        collapseBtn: shadow.querySelector('.collapse-btn'),
        sheetBackdrop: shadow.querySelector('.sheet-backdrop'),
        sheetClose: shadow.querySelector('.sheet-close'),
        resetPosBtn: shadow.querySelector('.reset-pos-btn'),
        valSec: shadow.querySelector('.val-sec'),
        valSens: shadow.querySelector('.val-sens'),
        valBarW: shadow.querySelector('.val-barw'),
        valBarS: shadow.querySelector('.val-bars'),
      };

      this._bindUIEvents();
      this._ensureMountTarget();
      this._applyConfigToUI();
    }

    _ensureMountTarget() {
      if (!this.ui || !this.ui.host) return;
      const targetParent = getFullscreenElement() || document.documentElement || document.body;
      if (!targetParent) return;
      if (this.ui.host.parentNode !== targetParent) {
        try {
          targetParent.appendChild(this.ui.host);
        } catch (_) {
          // ignore
        }
      }
    }

    _bindUIEvents() {
      const ui = this.ui;

      // 1. Play / Pause button
      ui.playBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this._wakeFloatingBar();
        if (this.activeVideo) {
          try {
            if (this.activeVideo.paused) {
              const p = this.activeVideo.play();
              if (p && p.catch) p.catch(() => {});
            } else {
              this.activeVideo.pause();
            }
          } catch (_) {}
        } else if (this.remoteVideoState) {
          this._sendRemote({ type: 'REMOTE_TOGGLE_PLAY' });
        }
      });

      // 2. Collapse / Expand
      ui.collapseBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.updateConfig({ floatingBarCollapsed: true }, true);
      });
      ui.miniPill.addEventListener('click', (e) => {
        e.stopPropagation();
        if (this.barMove.moved) return;
        this.updateConfig({ floatingBarCollapsed: false }, true);
        this._wakeFloatingBar();
      });

      // 3. Reposition Floating Bar via handle (Pointer Events + Touch/Mouse fallback, saves Cover vs Unfolded positions separately)
      const startMove = (clientX, clientY) => {
        if (this.config.floatingBarLocked) return;
        this._wakeFloatingBar();
        this.barMove.active = true;
        this.barMove.moved = false;
        this.barMove.startX = clientX;
        this.barMove.startY = clientY;
        const curPos = this._getActiveFloatingBarPos();
        // Start from actual rendered clamped left/top so first pixel of drag never jumps!
        const renderedLeft = parseFloat(ui.fbar.style.left);
        const renderedTop = parseFloat(ui.fbar.style.top);
        this.barMove.origXPct = Number.isFinite(renderedLeft) ? renderedLeft : curPos.xPct;
        this.barMove.origYPct = Number.isFinite(renderedTop) ? renderedTop : curPos.yPct;
        ui.fbar.classList.add('dragging');
      };
      const doMove = (clientX, clientY) => {
        if (!this.barMove.active) return;
        const dx = clientX - this.barMove.startX;
        const dy = clientY - this.barMove.startY;
        if (Math.hypot(dx, dy) > 4) this.barMove.moved = true;
        const vw = Math.max(window.innerWidth, 1);
        const vh = Math.max(window.innerHeight, 1);
        const xPct = clamp(this.barMove.origXPct + (dx / vw) * 100, 2, 98);
        const yPct = clamp(this.barMove.origYPct + (dy / vh) * 100, 5, 94);
        this._setActiveFloatingBarPos({ xPct, yPct });
        this._applyFloatingBarPosition();
      };
      const endMove = () => {
        if (!this.barMove.active) return;
        this.barMove.active = false;
        ui.fbar.classList.remove('dragging');
        this.onConfigChange(this.config);
        this._scheduleDimFloatingBar();
      };

      if (window.PointerEvent) {
        ui.handle.addEventListener('pointerdown', (e) => {
          if (e.button !== 0 && e.pointerType === 'mouse') return;
          e.stopPropagation();
          if (e.cancelable) e.preventDefault();
          try { ui.handle.setPointerCapture(e.pointerId); } catch (_) {}
          startMove(e.clientX, e.clientY);
        });
        ui.handle.addEventListener('pointermove', (e) => {
          if (!this.barMove.active) return;
          e.stopPropagation();
          if (e.cancelable) e.preventDefault();
          doMove(e.clientX, e.clientY);
        });
        ui.handle.addEventListener('pointerup', (e) => {
          e.stopPropagation();
          try { ui.handle.releasePointerCapture(e.pointerId); } catch (_) {}
          endMove();
        });
        ui.handle.addEventListener('pointercancel', () => endMove());
      } else {
        ui.handle.addEventListener('touchstart', (e) => {
          if (e.touches.length !== 1) return;
          e.stopPropagation();
          if (e.cancelable) e.preventDefault();
          startMove(e.touches[0].clientX, e.touches[0].clientY);
        }, { passive: false });
        ui.handle.addEventListener('touchmove', (e) => {
          if (!this.barMove.active || !e.touches.length) return;
          e.stopPropagation();
          if (e.cancelable) e.preventDefault();
          doMove(e.touches[0].clientX, e.touches[0].clientY);
        }, { passive: false });
        ui.handle.addEventListener('touchend', () => endMove());
        ui.handle.addEventListener('touchcancel', () => endMove());

        ui.handle.addEventListener('mousedown', (e) => {
          e.stopPropagation();
          e.preventDefault();
          startMove(e.clientX, e.clientY);
          const onMM = (ev) => doMove(ev.clientX, ev.clientY);
          const onMU = () => {
            window.removeEventListener('mousemove', onMM);
            window.removeEventListener('mouseup', onMU);
            endMove();
          };
          window.addEventListener('mousemove', onMM);
          window.addEventListener('mouseup', onMU);
        });
      }

      // 4. Shared Direct Track Scrubber (Apple-style full-screen continuation: once pressed on the bar,
      // global window capture listeners track the finger anywhere on the entire screen until lifted!)
      const bindTrackScrubber = (trackEl, activeClassEl) => {
        const beginBarScrub = (clientX, clientY, pointerType, touchId = null) => {
          const video = this._findBestVideo();
          const useRemote = !video && this.isTopFrame && Boolean(this.remoteVideoState);
          if (!video && !useRemote) return;

          this.activeVideo = video;
          const range = video ? getVideoRange(video) : this.remoteVideoState;
          if (!range) return;

          const rect = trackEl.getBoundingClientRect();
          const ratio = clamp((clientX - rect.left) / Math.max(rect.width, 1), 0, 1);
          const min = range.min || 0;
          const dur = range.duration;
          const initialTarget = min + ratio * dur;

          this.gesture.pointerType = pointerType;
          this.gesture.touchId = touchId;
          this.gesture.usingRemote = useRemote;
          this.gesture.barTrackWidth = Math.max(rect.width, 120);
          this.gesture.barActiveEl = activeClassEl;
          activeClassEl.classList.add('scrubbing');
          this._beginScrub(clientX, clientY, 'bar', initialTarget);
          this._syncFloatingBarMetrics(initialTarget, this.gesture.range);
        };

        trackEl.addEventListener('touchstart', (e) => {
          if (e.touches.length !== 1) return;
          e.stopPropagation();
          if (e.cancelable) e.preventDefault();
          const t = e.touches[0];
          beginBarScrub(t.clientX, t.clientY, 'touch', t.identifier);
        }, { passive: false });

        trackEl.addEventListener('mousedown', (e) => {
          if (e.button !== 0) return;
          e.stopPropagation();
          e.preventDefault();
          beginBarScrub(e.clientX, e.clientY, 'mouse');
        });
      };

      bindTrackScrubber(ui.trackWrap, ui.fbar);
      if (ui.apTrackWrap) bindTrackScrubber(ui.apTrackWrap, ui.aplayer);

      // 4b. Instant Bidirectional Switch Buttons + Apple Player Overlay Controls
      ui.toAppleBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.togglePlayerMode();
      });

      ui.apToNativeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.setPlayerMode('floating');
      });

      ui.apTapLayer.addEventListener('click', (e) => {
        if (performance.now() < this.suppressClickUntil) return;
        e.stopPropagation();
        if (this.appleControlsOpen) {
          this._hideAppleControls();
        } else {
          this._showAppleControls(true);
        }
      });

      ui.apPlayBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this._showAppleControls(true);
        if (this.activeVideo) {
          try {
            if (this.activeVideo.paused) {
              const p = this.activeVideo.play();
              if (p && p.catch) p.catch(() => {});
            } else {
              this.activeVideo.pause();
            }
          } catch (_) {}
        }
      });

      const jumpBy = (deltaSec) => {
        this._showAppleControls(true);
        if (!this.activeVideo) return;
        const range = getVideoRange(this.activeVideo);
        if (!range) return;
        const target = clamp(this.activeVideo.currentTime + deltaSec, range.min, range.max);
        try {
          this.activeVideo.currentTime = target;
        } catch (_) {}
        this._renderHUD(target, deltaSec, range, {
          id: 'jump',
          label: deltaSec > 0 ? `+${deltaSec}s` : `${deltaSec}s`,
          color: '#64d2ff',
        });
        this._scheduleHideHUD();
        this._syncFloatingBarMetrics(target, range);
      };

      ui.apBackBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        jumpBy(-10);
      });
      ui.apFwdBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        jumpBy(10);
      });

      ui.apMuteBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this._showAppleControls(true);
        if (!this.activeVideo) return;
        this.activeVideo.muted = !this.activeVideo.muted;
        this._syncFloatingBarMetrics();
      });

      const SPEEDS = [0.75, 1, 1.25, 1.5, 2];
      ui.apRateBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this._showAppleControls(true);
        if (!this.activeVideo) return;
        const cur = this.activeVideo.playbackRate || 1;
        const idx = SPEEDS.findIndex((s) => Math.abs(s - cur) < 0.05);
        const next = SPEEDS[(idx + 1) % SPEEDS.length];
        this.activeVideo.playbackRate = next;
        this._syncFloatingBarMetrics();
      });

      ui.apGearBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.openSettings(true);
      });

      ui.apFsBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this._showAppleControls(true);
        this._toggleFullscreen();
      });

      // 5. Quick Settings Sheet
      ui.gearBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.openSettings(true);
      });
      ui.sheetClose.addEventListener('click', () => this.openSettings(false));
      ui.sheetBackdrop.addEventListener('click', (e) => {
        if (e.target === ui.sheetBackdrop) this.openSettings(false);
      });
      ui.resetPosBtn.addEventListener('click', () => {
        this.resetFloatingBarPosition();
        this.openSettings(false);
      });
      ui.shadow.querySelectorAll('.dock-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.dockFloatingBar(btn.getAttribute('data-dock'));
        });
      });

      ui.shadow.querySelectorAll('.sheet-toggle').forEach((btn) => {
        btn.addEventListener('click', () => {
          const key = btn.getAttribute('data-key');
          this.updateConfig({ [key]: !this.config[key] }, true);
        });
      });
      ui.shadow.querySelectorAll('[data-select]').forEach((sel) => {
        sel.addEventListener('change', () => {
          const key = sel.getAttribute('data-select');
          this.updateConfig({ [key]: sel.value }, true);
        });
      });
      ui.shadow.querySelectorAll('[data-range]').forEach((rng) => {
        rng.addEventListener('input', () => {
          const key = rng.getAttribute('data-range');
          const val = Number(rng.value);
          if (key === 'floatingBarScalePct') {
            this.updateConfig({ floatingBarScale: val / 100 }, true);
          } else if (key === 'sensitivityMultiplierPct') {
            this.updateConfig({ sensitivityMultiplier: val / 100 }, true);
          } else {
            this.updateConfig({ [key]: val }, true);
          }
        });
      });
    }

    openSettings(open) {
      if (!this.ui) return;
      this.settingsOpen = Boolean(open);
      this.ui.sheetBackdrop.classList.toggle('open', this.settingsOpen);
      if (this.settingsOpen) this._applyConfigToUI();
    }

    _applyConfigToUI() {
      if (!this.ui) return;
      const ui = this.ui;
      ui.fbar.classList.toggle('collapsed', Boolean(this.config.floatingBarCollapsed));
      ui.fbar.classList.toggle('locked', Boolean(this.config.floatingBarLocked));
      this._syncNativeControlsTakeover();
      this._applyFloatingBarPosition();
      this._updateFloatingBarVisibility();
      this._syncAppleOverlayLayout();

      ui.shadow.querySelectorAll('.sheet-toggle').forEach((btn) => {
        const key = btn.getAttribute('data-key');
        btn.classList.toggle('on', Boolean(this.config[key]));
      });
      ui.shadow.querySelectorAll('[data-select]').forEach((sel) => {
        const key = sel.getAttribute('data-select');
        if (this.config[key] !== undefined) sel.value = this.config[key];
      });
      ui.shadow.querySelectorAll('[data-range]').forEach((rng) => {
        const key = rng.getAttribute('data-range');
        if (key === 'floatingBarScalePct') {
          rng.value = Math.round(clamp(Number(this.config.floatingBarScale || 1), 0.8, 1.35) * 100);
        } else if (key === 'sensitivityMultiplierPct') {
          rng.value = Math.round(clamp(Number(this.config.sensitivityMultiplier || 1.2), 0.5, 3.0) * 100);
        } else if (this.config[key] !== undefined) {
          rng.value = this.config[key];
        }
      });
      if (ui.valSec) ui.valSec.textContent = String(this.config.fixedSecondsPerScreen || 180);
      if (ui.valSens) ui.valSens.textContent = clamp(Number(this.config.sensitivityMultiplier || 1.2), 0.5, 3.0).toFixed(1);
      if (ui.valBarW) ui.valBarW.textContent = String(this.config.floatingBarWidth || 340);
      if (ui.valBarS) ui.valBarS.textContent = String(Math.round(clamp(Number(this.config.floatingBarScale || 1), 0.8, 1.35) * 100));
    }

    _showAppleControls(autoHide = true) {
      if (!this.ui || !this.ui.aplayer) return;
      clearTimeout(this.appleControlsTimer);
      this.appleControlsOpen = true;
      this.ui.aplayer.classList.add('controls-open');
      if (autoHide) {
        this.appleControlsTimer = setTimeout(() => {
          if (this.activeVideo && !this.activeVideo.paused && this.gesture.state !== 'SCRUBBING' && !this.settingsOpen) {
            this._hideAppleControls();
          }
        }, 3200);
      }
    }

    _hideAppleControls() {
      if (!this.ui || !this.ui.aplayer) return;
      clearTimeout(this.appleControlsTimer);
      this.appleControlsOpen = false;
      this.ui.aplayer.classList.remove('controls-open');
    }

    _toggleFullscreen() {
      const fsEl = getFullscreenElement();
      if (fsEl) {
        try {
          if (document.exitFullscreen) document.exitFullscreen();
          else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
        } catch (_) {}
        return;
      }

      const v = this.activeVideo;
      if (!v) return;
      const vRect = v.getBoundingClientRect();
      const vArea = Math.max(1, vRect.width * vRect.height);
      const p = v.parentElement;

      let target = null;
      if (p && p !== document.body && p !== document.documentElement) {
        const pRect = p.getBoundingClientRect();
        const pArea = pRect.width * pRect.height;
        if (pArea > 0 && pArea <= vArea * 2.5) {
          target = p;
        }
      }
      if (!target) {
        target = document.documentElement;
        this.fsFallbackVideo = v;
        this.fsFallbackOrigStyle = v.style.cssText || '';
        v.style.cssText =
          'position:fixed!important;inset:0!important;width:100vw!important;height:100vh!important;' +
          'object-fit:contain!important;background:#000!important;z-index:2147483640!important;margin:0!important;';
      }

      try {
        if (target.requestFullscreen) target.requestFullscreen();
        else if (target.webkitRequestFullscreen) target.webkitRequestFullscreen();
        else if (v.webkitEnterFullscreen) v.webkitEnterFullscreen();
      } catch (_) {}
    }

    _syncAppleOverlayLayout() {
      if (!this.ui || !this.ui.aplayer) return;
      const useApple = this._shouldUseAppleOverlay(this.activeVideo);
      if (!useApple) {
        this.ui.aplayer.classList.remove('active');
        return;
      }

      const v = this.activeVideo;
      const rect = v.getBoundingClientRect();
      const vw = window.innerWidth || 1;
      const vh = window.innerHeight || 1;
      // Clamp overlay to the visible intersection of the video with the viewport so controls
      // never clip off the bottom/top edge in landscape mode or partial page scroll!
      const visLeft = Math.max(0, rect.left);
      const visTop = Math.max(0, rect.top);
      const visRight = Math.min(vw, rect.right);
      const visBottom = Math.min(vh, rect.bottom);
      const visW = visRight - visLeft;
      const visH = visBottom - visTop;
      if (visW < 120 || visH < 110) {
        this.ui.aplayer.classList.remove('active');
        return;
      }

      const ap = this.ui.aplayer;
      const wasActive = ap.classList.contains('active');
      const isFs = Boolean(getFullscreenElement());
      const rectKey = `${Math.round(visLeft)},${Math.round(visTop)},${Math.round(visW)},${Math.round(visH)},${isFs ? 1 : 0}`;
      if (!wasActive || rectKey !== this._lastApRectKey) {
        this._lastApRectKey = rectKey;
        ap.classList.add('active');
        ap.classList.toggle('fullscreen', isFs);
        ap.classList.toggle('compact', visH < 215 || visW < 360);
        ap.classList.toggle('wide', visW >= 580 && visH >= 320);
        ap.style.left = `${visLeft}px`;
        ap.style.top = `${visTop}px`;
        ap.style.width = `${visW}px`;
        ap.style.height = `${visH}px`;
      }

      if (!wasActive) {
        this._showAppleControls(true);
      }
    }

    _applyFloatingBarPosition() {
      if (!this.ui || !this.ui.fbar) return;
      const vw = Math.max(window.innerWidth || 360, 1);
      const targetW = clamp(Number(this.config.floatingBarWidth || 340), 220, 520);
      const scale = clamp(Number(this.config.floatingBarScale || 1), 0.8, 1.35);
      if (this.config.floatingBarCollapsed) {
        this.ui.fbar.style.width = '';
      } else {
        this.ui.fbar.style.width = `min(92vw, ${targetW}px)`;
      }
      this.ui.fbar.style.transform = `translate(-50%, -50%) scale(${scale.toFixed(2)})`;
      const pos = this._getActiveFloatingBarPos();
      const rawW = this.ui.fbar.offsetWidth || (this.config.floatingBarCollapsed ? 110 : Math.min(vw * 0.92, targetW));
      const barW = rawW * scale;
      const minXPct = clamp(((barW / 2 + 8) / vw) * 100, 6, 50);
      const maxXPct = 100 - minXPct;
      this.ui.fbar.style.left = `${clamp(pos.xPct, minXPct, maxXPct)}%`;
      this.ui.fbar.style.top = `${clamp(pos.yPct, 6, 93)}%`;
      if (this.ui.fbarTrack && this.ui.fbarTrack.offsetWidth) {
        this._cachedTrackW = this.ui.fbarTrack.offsetWidth;
      }
    }

    _updateFloatingBarVisibility() {
      if (!this.ui || !this.ui.fbar) return;
      const hasVideo = Boolean(this.activeVideo || (this.isTopFrame && this.remoteVideoState));
      const appleTakeoverActive = this._shouldUseAppleOverlay(this.activeVideo);
      const allowInThisFrame = this.isTopFrame || Boolean(getFullscreenElement());
      // Always keep the unified movable progress bar visible when enabled (never hidden by Apple takeover!)
      const show = Boolean(
        this.config.enabled &&
          this.config.floatingBarEnabled &&
          hasVideo &&
          allowInThisFrame
      );
      this.ui.fbar.classList.toggle('shown', show);
      if (this.ui.toAppleBtn) {
        this.ui.toAppleBtn.classList.toggle('active', appleTakeoverActive);
        this.ui.toAppleBtn.title = appleTakeoverActive
          ? '当前已隐藏原生控制条，点击恢复原生播放器'
          : '点击隐藏原生控制条，切换苹果风格叠加层';
      }
    }

    _syncFloatingBarMetrics(overrideTime = null, overrideRange = null) {
      if (!this.ui) return;
      const barShown = this.ui.fbar.classList.contains('shown');
      const apShown = this.ui.aplayer.classList.contains('active');
      if (!barShown && !apShown) return;

      let cur = 0;
      let min = 0;
      let dur = 0;
      let bufEnd = 0;
      let paused = true;
      let muted = false;
      let rate = 1;

      if (overrideTime !== null && overrideRange) {
        cur = overrideTime;
        min = overrideRange.min;
        dur = overrideRange.duration;
        bufEnd = this.activeVideo ? getBufferedEnd(this.activeVideo, cur) : cur;
        paused = this.activeVideo ? this.activeVideo.paused : true;
        muted = this.activeVideo ? this.activeVideo.muted : false;
        rate = this.activeVideo ? this.activeVideo.playbackRate || 1 : 1;
      } else if (this.activeVideo) {
        const range = getVideoRange(this.activeVideo);
        if (!range) return;
        cur = this.activeVideo.currentTime;
        min = range.min;
        dur = range.duration;
        bufEnd = getBufferedEnd(this.activeVideo, cur);
        paused = this.activeVideo.paused;
        muted = this.activeVideo.muted;
        rate = this.activeVideo.playbackRate || 1;
      } else if (this.remoteVideoState) {
        cur = this.remoteVideoState.currentTime;
        min = this.remoteVideoState.min || 0;
        dur = this.remoteVideoState.duration || 1;
        bufEnd = this.remoteVideoState.bufferedEnd || cur;
        paused = this.remoteVideoState.paused;
      } else {
        return;
      }

      const ratio = dur > 0 ? clamp((cur - min) / dur, 0, 1) : 0;
      const bufRatio = dur > 0 ? clamp((bufEnd - min) / dur, 0, 1) : 0;
      const isScrubbing = this.gesture.state === 'SCRUBBING';

      const curStr = formatTime(cur - min);
      const durStr = formatTime(dur);
      const cache = this._uiCache;

      if (barShown) {
        if (curStr !== cache.fbarCur) {
          cache.fbarCur = curStr;
          this.ui.fbarCur.textContent = curStr;
          this.ui.miniTime.textContent = curStr;
        }
        if (durStr !== cache.fbarDur) {
          cache.fbarDur = durStr;
          this.ui.fbarDur.textContent = durStr;
        }
        const trackW =
          (isScrubbing && this._cachedTrackW) ||
          (this.ui.fbarTrack && this.ui.fbarTrack.offsetWidth) ||
          this._cachedTrackW ||
          160;
        if (!isScrubbing && trackW > 0) this._cachedTrackW = trackW;

        this.ui.fbarFill.style.transform = `scaleX(${ratio.toFixed(4)})`;
        this.ui.fbarBuf.style.transform = `scaleX(${bufRatio.toFixed(4)})`;
        this.ui.fbarThumb.style.transform = `translate3d(${(ratio * trackW).toFixed(1)}px, -50%, 0) scale(${isScrubbing ? 1.24 : 0.95})`;

        const playIcon = paused ? '▶' : '❚❚';
        if (playIcon !== cache.playIcon) {
          cache.playIcon = playIcon;
          this.ui.playBtn.textContent = playIcon;
        }
      }

      if (apShown) {
        if (this.ui.apCur && curStr !== this.ui.apCur.textContent) this.ui.apCur.textContent = curStr;
        if (this.ui.apDur && durStr !== this.ui.apDur.textContent) this.ui.apDur.textContent = durStr;
        if (this.ui.apFill) this.ui.apFill.style.transform = `scaleX(${ratio.toFixed(4)})`;
        if (this.ui.apBuf) this.ui.apBuf.style.transform = `scaleX(${bufRatio.toFixed(4)})`;
        if (this.ui.apThumb) {
          const apW =
            (isScrubbing && this._cachedApTrackW) ||
            (this.ui.apTrack && this.ui.apTrack.offsetWidth) ||
            this._cachedApTrackW ||
            240;
          if (!isScrubbing && apW > 0) this._cachedApTrackW = apW;
          this.ui.apThumb.style.transform = `translate3d(${(ratio * apW).toFixed(1)}px, -50%, 0) scale(${isScrubbing ? 1.25 : 0.95})`;
        }
        const playIcon = paused ? '▶' : '❚❚';
        if (this.ui.apPlayBtn.textContent !== playIcon) this.ui.apPlayBtn.textContent = playIcon;
        const muteIcon = muted ? '🔇' : '🔊';
        if (muteIcon !== cache.apMute) {
          cache.apMute = muteIcon;
          this.ui.apMuteBtn.textContent = muteIcon;
        }
        const rateStr = `${Number(rate.toFixed(2))}×`;
        if (rateStr !== cache.apRate) {
          cache.apRate = rateStr;
          this.ui.apRateBtn.textContent = rateStr;
        }
      }
    }

    _renderHUD(targetTime, delta, range, tier) {
      if (!this.ui) return;
      clearTimeout(this.hudHideTimer);

      const relCur = targetTime - range.min;
      const ratio = range.duration > 0 ? clamp(relCur / range.duration, 0, 1) : 0;
      const bufEnd = this.activeVideo
        ? getBufferedEnd(this.activeVideo, targetTime)
        : this.remoteVideoState
        ? this.remoteVideoState.bufferedEnd || targetTime
        : targetTime;
      const bufRatio = range.duration > 0 ? clamp((bufEnd - range.min) / range.duration, 0, 1) : 0;

      const cache = this._uiCache;
      const tStr = formatTime(relCur);
      const dStr = `/ ${formatTime(range.duration)}`;
      const deltaStr = formatDelta(delta);
      const tierColor = tier.color || '#fff';

      if (tStr !== cache.hudTime) {
        cache.hudTime = tStr;
        this.ui.hudTime.textContent = tStr;
      }
      if (dStr !== cache.hudDur) {
        cache.hudDur = dStr;
        this.ui.hudDur.textContent = dStr;
      }
      if (deltaStr !== cache.hudDelta) {
        cache.hudDelta = deltaStr;
        this.ui.hudDelta.textContent = deltaStr;
      }
      this.ui.hudFill.style.transform = `scaleX(${ratio.toFixed(4)})`;
      this.ui.hudBuf.style.transform = `scaleX(${bufRatio.toFixed(4)})`;

      if (tier.label !== cache.hudTier) {
        cache.hudTier = tier.label;
        this.ui.hudTier.textContent = tier.label;
      }
      if (tierColor !== cache.hudColor) {
        cache.hudColor = tierColor;
        this.ui.hudTier.style.color = tierColor;
      }

      if (this.config.sensitivityMode === 'apple' && this.config.showPrecisionGuide) {
        if (cache.hudHintVis !== 'show') {
          cache.hudHintVis = 'show';
          this.ui.hudHint.style.display = '';
        }
        const hintStr =
          this.gesture.source === 'bar'
            ? '不松手满屏续滑 · ↑↓远离精细微调'
            : '不松手满屏续滑 · ↑快进 · ↓精细微调';
        if (hintStr !== cache.hudHint) {
          cache.hudHint = hintStr;
          this.ui.hudHint.textContent = hintStr;
        }
      } else if (cache.hudHintVis !== 'hide') {
        cache.hudHintVis = 'hide';
        this.ui.hudHint.style.display = 'none';
      }

      if (!this.ui.hud.classList.contains('visible')) {
        this.ui.hud.classList.add('visible');
      }
    }

    _scheduleHideHUD() {
      clearTimeout(this.hudHideTimer);
      this.hudHideTimer = setTimeout(() => {
        if (this.ui && this.gesture.state !== 'SCRUBBING') {
          this.ui.hud.classList.remove('visible');
        }
      }, 420);
    }

    _wakeFloatingBar() {
      if (!this.ui) return;
      clearTimeout(this.barIdleTimer);
      this.ui.fbar.classList.remove('dimmed');
      this._scheduleDimFloatingBar();
    }

    _scheduleDimFloatingBar() {
      clearTimeout(this.barIdleTimer);
      this.barIdleTimer = setTimeout(() => {
        if (this.ui && this.gesture.state !== 'SCRUBBING' && !this.barMove.active) {
          this.ui.fbar.classList.add('dimmed');
        }
      }, 3000);
    }
  }

  window.AppleVideoScrubber = AppleVideoScrubber;
  window.APPLE_VIDEO_SCRUBBER_DEFAULTS = DEFAULT_CONFIG;
})();

(() => {
  'use strict';
  if (!window.AppleVideoScrubber) return;

  const KEY = 'appleVideoScrubberUserConfig';

  function loadCfg() {
    try {
      if (typeof GM_getValue === 'function') {
        const raw = GM_getValue(KEY, null);
        if (raw) return typeof raw === 'string' ? JSON.parse(raw) : raw;
      }
    } catch (_) {}
    try {
      const ls = localStorage.getItem(KEY);
      if (ls) return JSON.parse(ls);
    } catch (_) {}
    return {};
  }

  function saveCfg(cfg) {
    try {
      if (typeof GM_setValue === 'function') {
        GM_setValue(KEY, JSON.stringify(cfg));
      }
    } catch (_) {}
    try {
      localStorage.setItem(KEY, JSON.stringify(cfg));
    } catch (_) {}
  }

  const scrubber = new window.AppleVideoScrubber({
    initialConfig: loadCfg(),
    onConfigChange: (cfg) => saveCfg(cfg),
  });

  try {
    if (typeof GM_registerMenuCommand === 'function' && window.top === window) {
      GM_registerMenuCommand('🍎 切换苹果/原生播放器', () => scrubber.togglePlayerMode());
      GM_registerMenuCommand('⚙ 打开丝滑进度条设置', () => scrubber.openSettings(true));
      GM_registerMenuCommand('↺ 重置悬浮进度条位置', () => scrubber.resetFloatingBarPosition());
    }
  } catch (_) {}
})();
