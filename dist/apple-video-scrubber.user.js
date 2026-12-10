// ==UserScript==
// @name         丝滑进度条 · Apple-Style Video Scrubber
// @namespace    https://local.apple-video-scrubber/
// @version      3.2.0
// @description  极简流畅的安卓/桌面视频进度条增强：不暂停、不黑屏、高容错任意位置横滑 + 唯一可移动缩放锁定悬浮进度条。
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

  const MSG_NS = '__APPLE_VIDEO_SCRUBBER_V3__';

  const DEFAULT_CONFIG = {
    enabled: true,
    gestureEnabled: true,
    hideNativeControls: true, // 自动隐藏普通网页的原生 <video controls>（大站自定义播放器不受影响）
    floatingBarEnabled: true,
    floatingBarCollapsed: false,
    floatingBarWidth: 340, // 单手友好宽度 (220~520px)
    floatingBarScale: 1.0, // 整体缩放 (0.8~1.35)
    floatingBarLocked: false, // 锁定位置防误拖
    floatingBarPos: { xPct: 50, yPct: 86 },
    floatingBarPosWide: { xPct: 76, yPct: 86 }, // 展开大屏默认偏右，适配右手单手
    secondsPerScreen: 90, // 横滑一屏对应的秒数（短视频自动不超过视频总时长）
    desktopMouseSupport: true, // 电脑端按住 Shift+左键横拖测试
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
    if (abs < 10) return `${sign}${abs.toFixed(1)}s`;
    return `${sign}${formatTime(abs)}`;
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
    } catch (_) {}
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
    } catch (_) {}
    return currentTime;
  }

  function collectVideos(root = document, out = []) {
    if (!root) return out;
    try {
      const vids = root.querySelectorAll('video');
      for (let i = 0; i < vids.length; i++) out.push(vids[i]);
      const all = root.querySelectorAll('*');
      for (let i = 0; i < all.length; i++) {
        if (all[i].shadowRoot) collectVideos(all[i].shadowRoot, out);
      }
    } catch (_) {}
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

  function isInteractiveElement(target) {
    if (!target || target.nodeType !== 1) return false;
    const tag = target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'OPTION') return true;
    if (target.isContentEditable) return true;
    return false;
  }

  /**
   * SmoothSeekEngine (v3.2 — Continuous Video Motion Engine):
   * - Forward drag (0.06x ~ 16x, buffered): Uses closed-loop native `video.playbackRate` so hardware
   *   decoder plays sequentially at full 60/120fps — ZERO GOP re-decode, ZERO stutter, looks like real video!
   * - Finger pause mid-drag: Sets `playbackRate = 0` (clean freeze frame WITHOUT calling `video.pause()`).
   * - Reverse drag / huge jump (>16s or unbuffered): Holds `playbackRate = 0` and runs 0ms-overhead
   *   single-in-flight seek gated by `seeked` + `requestVideoFrameCallback` (32ms fallback) — max decoder
   *   framerate with ZERO black-screen buffer flushes!
   * - Release: Synchronously restores exact original playbackRate & muted state inside `touchend`!
   */
  class SmoothSeekEngine {
    constructor() {
      this.video = null;
      this.range = null;
      this.active = false;
      this.wasPlaying = false;
      this.wasMuted = false;
      this.wasRate = 1;
      this.didMute = false;
      this.inFlight = false;
      this.lastRateApplied = -1;
      this.lastDispatchedTime = -1;
      this.targetTime = null;
      this.lastTargetTime = 0;
      this.lastMoveTs = 0;
      this.fingerVel = 0; // smoothed video seconds per real second
      this.loopRaf = null;
      this.stallTimer = null;
      this.vfcHandle = null;
      this.vfcFallbackTimer = null;
      this._boundOnSeeked = this._onSeeked.bind(this);
    }

    _setRate(video, rate) {
      if (!video) return;
      const clamped = rate <= 0.01 ? 0 : clamp(rate, 0.0625, 16);
      if (Math.abs(clamped - this.lastRateApplied) < 0.035 && !(clamped === 0 && this.lastRateApplied !== 0)) {
        return;
      }
      try {
        video.playbackRate = clamped;
        this.lastRateApplied = clamped;
      } catch (_) {}
    }

    _isBufferedForShuttle(video, fromT, toT) {
      try {
        const b = video.buffered;
        if (!b || b.length === 0) return video.readyState >= 3;
        for (let i = 0; i < b.length; i++) {
          if (fromT >= b.start(i) - 0.5 && fromT <= b.end(i) + 0.5) {
            return toT <= b.end(i) + 1.2;
          }
        }
        return false;
      } catch (_) {
        return video.readyState >= 3;
      }
    }

    begin(video) {
      if (this.active) this.end();
      const range = getVideoRange(video);
      if (!range) return null;

      this.video = video;
      this.range = range;
      this.active = true;
      this.wasPlaying = !video.paused && !video.ended;
      this.wasMuted = Boolean(video.muted);
      this.wasRate = Number.isFinite(video.playbackRate) && video.playbackRate > 0 ? video.playbackRate : 1;
      this.didMute = false;
      this.inFlight = Boolean(video.seeking);
      this.lastRateApplied = this.wasRate;
      this.lastDispatchedTime = video.currentTime;
      this.targetTime = video.currentTime;
      this.lastTargetTime = video.currentTime;
      this.lastMoveTs = performance.now();
      this.fingerVel = 0;

      // Mute quietly BEFORE changing playbackRate so audio hardware never clicks or stalls
      if (!this.wasMuted) {
        try {
          video.muted = true;
          this.didMute = true;
        } catch (_) {}
      }

      // Freeze at rate=0 without calling pause() — keeps hardware decoder warm and avoids Android pause-lock!
      this._setRate(video, 0);
      if (video.paused && !video.ended) {
        try {
          const p = video.play();
          if (p && typeof p.catch === 'function') p.catch(() => {});
        } catch (_) {}
      }

      video.addEventListener('seeked', this._boundOnSeeked);
      this._startLoop();
      return range;
    }

    scrubTo(targetTime) {
      if (!this.active || !this.video || !this.range) return;
      const clamped = clamp(targetTime, this.range.min, this.range.max);
      const now = performance.now();
      const dtSec = Math.max(0.004, (now - this.lastMoveTs) / 1000);
      const instVel = (clamped - this.lastTargetTime) / dtSec;
      // Exponential smoothing prevents quantized touch pixel jitter from spiking playbackRate
      this.fingerVel = this.fingerVel * 0.55 + clamp(instVel, -60, 60) * 0.45;
      this.lastTargetTime = clamped;
      this.lastMoveTs = now;
      this.targetTime = clamped;
    }

    _startLoop() {
      if (this.loopRaf !== null) cancelAnimationFrame(this.loopRaf);
      const tick = () => {
        if (!this.active || !this.video || !this.range) {
          this.loopRaf = null;
          return;
        }
        this._stepFrame();
        this.loopRaf = requestAnimationFrame(tick);
      };
      this.loopRaf = requestAnimationFrame(tick);
    }

    _stepFrame() {
      const video = this.video;
      const target = this.targetTime;
      if (!video || target === null) return;

      const idleMs = performance.now() - this.lastMoveTs;
      if (idleMs > 42) {
        this.fingerVel *= 0.55;
        if (Math.abs(this.fingerVel) < 0.05) this.fingerVel = 0;
      }

      // Strictly wait while a seek is decoding/painting -> ZERO overlapping seeks, ZERO black frames!
      if (this.inFlight || video.seeking) return;

      const actual = video.currentTime;
      const err = target - actual;

      // 1. Holding still on exact frame -> clean rate=0 freeze (no pause!)
      if (Math.abs(err) <= 0.045 && Math.abs(this.fingerVel) < 0.08) {
        this._setRate(video, 0);
        return;
      }

      // 2. Forward continuous playback regime (0.0625x .. 16x real 60/120fps decoded video!)
      if (
        err > 0.03 &&
        err <= 16.0 &&
        !video.paused &&
        !video.ended &&
        this._isBufferedForShuttle(video, actual, target)
      ) {
        const desiredRate = clamp(Math.max(0, this.fingerVel) + err * 5.2, 0.0625, 16.0);
        this._setRate(video, desiredRate);
        return;
      }

      // 3. Reverse drag OR huge forward jump (>16s) OR unbuffered jump -> 0ms-overhead rVFC-gated seek
      this._setRate(video, 0);
      if (Math.abs(target - this.lastDispatchedTime) < 0.035 && Math.abs(err) < 0.06) {
        return;
      }
      this._dispatchSeek(target);
    }

    _dispatchSeek(t) {
      if (!this.video) return;
      clearTimeout(this.stallTimer);
      clearTimeout(this.vfcFallbackTimer);

      this.inFlight = true;
      this.lastDispatchedTime = t;

      try {
        if (typeof this.video.fastSeek === 'function') {
          this.video.fastSeek(t);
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

      // Safety watchdog ONLY for genuine network stalls (900ms), never interrupts healthy decoding
      this.stallTimer = setTimeout(() => {
        this.inFlight = false;
      }, 900);
    }

    _onSeeked() {
      clearTimeout(this.stallTimer);
      this.stallTimer = null;

      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        clearTimeout(this.vfcFallbackTimer);
        this.vfcFallbackTimer = null;
        this.vfcHandle = null;
        this.inFlight = false;
        // Immediately step next frame with ZERO artificial sleep!
        if (this.active) this._stepFrame();
      };

      // Wait for real frame presentation via rVFC, with 32ms fallback so rate=0 can never deadlock
      if (this.video && typeof this.video.requestVideoFrameCallback === 'function') {
        this.vfcFallbackTimer = setTimeout(release, 32);
        try {
          this.vfcHandle = this.video.requestVideoFrameCallback(() => release());
          return;
        } catch (_) {}
      }
      requestAnimationFrame(release);
    }

    end() {
      if (!this.active || !this.video) return;
      const video = this.video;
      const finalTime = this.targetTime;
      const wasPlaying = this.wasPlaying;
      const shouldRestoreMute = this.didMute;
      const prevMuted = this.wasMuted;
      const prevRate = this.wasRate;

      if (this.loopRaf !== null) {
        cancelAnimationFrame(this.loopRaf);
        this.loopRaf = null;
      }
      clearTimeout(this.stallTimer);
      clearTimeout(this.vfcFallbackTimer);
      this.stallTimer = null;
      this.vfcFallbackTimer = null;
      if (this.vfcHandle !== null && typeof video.cancelVideoFrameCallback === 'function') {
        try { video.cancelVideoFrameCallback(this.vfcHandle); } catch (_) {}
      }
      this.vfcHandle = null;
      video.removeEventListener('seeked', this._boundOnSeeked);

      this.active = false;
      this.inFlight = false;
      this.video = null;
      this.range = null;
      this.targetTime = null;
      this.didMute = false;

      // Restore exact original playbackRate synchronously
      try {
        video.playbackRate = prevRate;
      } catch (_) {}

      // Only issue final seek if meaningfully off target (avoids release glitch when already synced!)
      if (finalTime !== null && Number.isFinite(finalTime)) {
        if (Math.abs(video.currentTime - finalTime) > 0.25) {
          try { video.currentTime = finalTime; } catch (_) {}
        }
      }

      // Restore original play/pause state & audio synchronously inside user gesture
      if (!wasPlaying) {
        try { video.pause(); } catch (_) {}
      } else if (video.paused && !video.ended) {
        try {
          const p = video.play();
          if (p && typeof p.catch === 'function') p.catch(() => {});
        } catch (_) {}
      }

      if (shouldRestoreMute) {
        try { video.muted = prevMuted; } catch (_) {}
      }
    }
  }

  /**
   * Lean Apple-Style Video Scrubber (v3.0)
   * Single unified movable bar + high-tolerance linear horizontal swipe + zero black-screen seek engine.
   */
  class AppleVideoScrubber {
    constructor(options = {}) {
      this.config = Object.assign({}, DEFAULT_CONFIG, options.initialConfig || {});
      this.onConfigChange = typeof options.onConfigChange === 'function' ? options.onConfigChange : () => {};

      this.isTopFrame = window.top === window || Boolean(window.__APPLE_SCRUB_FORCE_TOP__);
      this.frameId = 'f_' + Math.random().toString(36).slice(2, 10);
      this.activeVideo = null;
      this.lastKnownVideo = null;
      this.remoteVideoState = null;
      this.remoteFrameSource = null;

      this.seekEngine = new SmoothSeekEngine();

      this.gesture = {
        state: 'IDLE', // IDLE | PENDING | SCRUBBING | CANCELLED
        pointerType: 'touch',
        touchId: null,
        startX: 0,
        startY: 0,
        prevX: 0,
        startVideoTime: 0,
        virtualTime: 0,
        range: null,
        usingRemote: false,
        source: 'screen', // 'screen' | 'bar'
      };

      this.barMove = {
        active: false,
        startX: 0,
        startY: 0,
        origXPct: 50,
        origYPct: 86,
        moved: false,
      };

      this.takenOverVideos = new Map();
      this.knownNativeVideos = new WeakMap();
      this.ui = null;
      this.hudHideTimer = null;
      this.barIdleTimer = null;
      this.uiSyncRaf = null;
      this.settingsOpen = false;
      this.scanTimer = null;
      this.suppressClickUntil = 0;

      this._init();
    }

    _init() {
      this._bindGlobalEvents();
      this._bindMessageBridge();

      const bootUI = () => {
        this._ensureUI();
        this._startVideoScanner();
      };

      if (document.documentElement) bootUI();
      else document.addEventListener('DOMContentLoaded', bootUI, { once: true });
    }

    updateConfig(partial, persist = false) {
      this.config = Object.assign({}, this.config, partial);
      if (partial.floatingBarPos) {
        this.config.floatingBarPos = Object.assign({}, DEFAULT_CONFIG.floatingBarPos, partial.floatingBarPos);
      }
      if (partial.floatingBarPosWide) {
        this.config.floatingBarPosWide = Object.assign({}, DEFAULT_CONFIG.floatingBarPosWide, partial.floatingBarPosWide);
      }
      this._applyConfigToUI();
      if (persist) this.onConfigChange(this.config);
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
          floatingBarLocked: false,
        },
        true
      );
    }

    dockFloatingBar(side) {
      const xPct = side === 'left' ? 6 : side === 'right' ? 94 : 50;
      const cur = this._getActiveFloatingBarPos();
      const nextPos = { xPct, yPct: cur.yPct || 86 };
      const patch = { floatingBarEnabled: true, floatingBarCollapsed: false };
      if (this._isWideViewport()) patch.floatingBarPosWide = nextPos;
      else patch.floatingBarPos = nextPos;
      this.updateConfig(patch, true);
      this._wakeFloatingBar();
      this.openSettings(false);
    }

    toggleNativeControls() {
      this.updateConfig({ hideNativeControls: !this.config.hideNativeControls }, true);
    }

    _isWideViewport() {
      return (window.innerWidth || 0) >= 580;
    }

    _getActiveFloatingBarPos() {
      return this._isWideViewport()
        ? this.config.floatingBarPosWide || DEFAULT_CONFIG.floatingBarPosWide
        : this.config.floatingBarPos || DEFAULT_CONFIG.floatingBarPos;
    }

    _setActiveFloatingBarPos(pos) {
      if (this._isWideViewport()) this.config.floatingBarPosWide = pos;
      else this.config.floatingBarPos = pos;
    }

    _videoOriginallyHadControls(video) {
      if (!video) return false;
      if (!this.knownNativeVideos.has(video)) {
        this.knownNativeVideos.set(video, Boolean(video.controls || video.hasAttribute('controls')));
      }
      return this.knownNativeVideos.get(video);
    }

    _syncNativeControls() {
      const v = this.activeVideo;
      const shouldHide = Boolean(this.config.enabled && this.config.hideNativeControls && v && this._videoOriginallyHadControls(v));

      if (!shouldHide) {
        if (this.takenOverVideos.size > 0) {
          this.takenOverVideos.forEach((orig, vid) => {
            try { vid.controls = orig; } catch (_) {}
          });
          this.takenOverVideos.clear();
        }
        return;
      }

      this.takenOverVideos.forEach((orig, vid) => {
        if (vid !== v) {
          try { vid.controls = orig; } catch (_) {}
          this.takenOverVideos.delete(vid);
        }
      });

      if (!this.takenOverVideos.has(v)) {
        this.takenOverVideos.set(v, true);
      }
      if (v.controls) {
        try { v.controls = false; } catch (_) {}
      }
    }

    /* ===========================
     * Video Detection
     * =========================== */
    _findBestVideo(touchX = null, touchY = null) {
      const videos = collectVideos(document);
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
        const visW = Math.max(0, Math.min(rect.right, vw) - Math.max(rect.left, 0));
        const visH = Math.max(0, Math.min(rect.bottom, vh) - Math.max(rect.top, 0));
        const visArea = visW * visH;
        if (visArea < 100 && v.paused) continue;

        let score = 0;
        if (!v.paused && !v.ended) score += 1000;
        if (fsEl && (fsEl === v || fsEl.contains(v))) score += 800;
        if (v === this.lastKnownVideo) score += 120;
        score += Math.min(400, (visArea / (vw * vh)) * 500);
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

    _startVideoScanner() {
      const tick = () => {
        const v = this._findBestVideo();
        this.activeVideo = v;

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
            } catch (_) {}
          }
        }

        if (this.remoteVideoState && Date.now() - this.remoteVideoState.ts > 3000) {
          this.remoteVideoState = null;
          this.remoteFrameSource = null;
        }

        this._ensureMountTarget();
        this._syncNativeControls();
        this._updateFloatingBarVisibility();
        this._syncBarMetrics();
      };

      tick();
      this.scanTimer = setInterval(tick, 500);

      const syncLoop = () => {
        if ((this.activeVideo || this.remoteVideoState) && this.gesture.state !== 'SCRUBBING') {
          this._syncBarMetrics();
        }
        this.uiSyncRaf = requestAnimationFrame(syncLoop);
      };
      this.uiSyncRaf = requestAnimationFrame(syncLoop);
    }

    /* ===========================
     * Cross-Iframe Bridge
     * =========================== */
    _broadcastToIframes(payload) {
      const frames = document.querySelectorAll('iframe');
      for (let i = 0; i < frames.length; i++) {
        try {
          frames[i].contentWindow.postMessage(Object.assign({ ns: MSG_NS }, payload), '*');
        } catch (_) {}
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

        if (data.type === 'CONFIG_SYNC' && data.config) {
          this.config = Object.assign({}, this.config, data.config);
          this._applyConfigToUI();
          return;
        }

        const v = this._findBestVideo();
        if (!v) return;

        if (data.type === 'REMOTE_SCRUB_START') {
          this.seekEngine.begin(v);
        } else if (data.type === 'REMOTE_SCRUB_TO') {
          this.seekEngine.scrubTo(data.time);
        } else if (data.type === 'REMOTE_SCRUB_END') {
          this.seekEngine.end();
        } else if (data.type === 'REMOTE_TOGGLE_PLAY') {
          try {
            if (v.paused) {
              const p = v.play();
              if (p && p.catch) p.catch(() => {});
            } else {
              v.pause();
            }
          } catch (_) {}
        } else if (data.type === 'REMOTE_JUMP') {
          const range = getVideoRange(v);
          if (range) {
            try { v.currentTime = clamp(v.currentTime + (Number(data.delta) || 0), range.min, range.max); } catch (_) {}
          }
        } else if (data.type === 'REMOTE_SET_RATE') {
          try { v.playbackRate = Number(data.rate) || 1; } catch (_) {}
        }
      });
    }

    _sendRemote(payload) {
      if (!this.remoteFrameSource) return;
      try {
        this.remoteFrameSource.postMessage(Object.assign({ ns: MSG_NS }, payload), '*');
      } catch (_) {}
    }

    /* ===========================
     * High-Tolerance Global Touch Gesture
     * =========================== */
    _bindGlobalEvents() {
      window.addEventListener('touchstart', (e) => this._onTouchStart(e), { capture: true, passive: false });
      window.addEventListener('touchmove', (e) => this._onTouchMove(e), { capture: true, passive: false });
      window.addEventListener('touchend', (e) => this._onTouchEnd(e), { capture: true, passive: false });
      window.addEventListener('touchcancel', (e) => this._onTouchEnd(e), { capture: true, passive: false });

      window.addEventListener('mousedown', (e) => this._onMouseDown(e), { capture: true });
      window.addEventListener('mousemove', (e) => this._onMouseMove(e), { capture: true });
      window.addEventListener('mouseup', (e) => this._onMouseUp(e), { capture: true });

      const blockDuringScrub = (e) => {
        if (this._isEventInsideOwnUI(e)) return;
        if (this.gesture.state === 'SCRUBBING') {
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

      const onViewportChange = () => {
        this._ensureMountTarget();
        this._applyFloatingBarPosition();
      };
      document.addEventListener('fullscreenchange', onViewportChange);
      document.addEventListener('webkitfullscreenchange', onViewportChange);
      window.addEventListener('resize', onViewportChange);
      window.addEventListener('orientationchange', () => setTimeout(onViewportChange, 140));
      if (window.visualViewport) {
        window.visualViewport.addEventListener('resize', onViewportChange);
      }
    }

    _isEventInsideOwnUI(e) {
      if (!this.ui || !this.ui.host) return false;
      if (typeof e.composedPath === 'function') {
        return e.composedPath().includes(this.ui.host);
      }
      return e.target === this.ui.host;
    }

    _onTouchStart(e) {
      if (!this.config.enabled || !this.config.gestureEnabled) return;
      if (this.settingsOpen || this._isEventInsideOwnUI(e)) return;

      // Multi-touch immediately aborts scrubbing
      if (e.touches.length !== 1) {
        if (this.gesture.state === 'SCRUBBING') this._finishScrub();
        else this.gesture.state = 'CANCELLED';
        return;
      }

      if (isInteractiveElement(e.target)) return;

      const touch = e.touches[0];
      const video = this._findBestVideo(touch.clientX, touch.clientY);
      const useRemote = !video && this.isTopFrame && Boolean(this.remoteVideoState);
      if (!video && !useRemote) return;

      this.activeVideo = video;
      this.gesture.state = 'PENDING';
      this.gesture.pointerType = 'touch';
      this.gesture.source = 'screen';
      this.gesture.touchId = touch.identifier;
      this.gesture.startX = touch.clientX;
      this.gesture.startY = touch.clientY;
      this.gesture.prevX = touch.clientX;
      this.gesture.usingRemote = useRemote;
    }

    _onTouchMove(e) {
      if (this.gesture.pointerType !== 'touch') return;
      if (this.gesture.state !== 'PENDING' && this.gesture.state !== 'SCRUBBING') return;
      if (e.touches.length !== 1) {
        if (this.gesture.state === 'SCRUBBING') this._finishScrub();
        this.gesture.state = 'CANCELLED';
        return;
      }

      const touch = this._findTouchById(e.touches, this.gesture.touchId) || e.touches[0];
      const dx = touch.clientX - this.gesture.startX;
      const dy = touch.clientY - this.gesture.startY;

      if (this.gesture.state === 'PENDING') {
        const dist = Math.hypot(dx, dy);
        // High fault tolerance: 18px deadzone + clearly horizontal (1.8x) before locking scrub
        if (dist < 18) return;

        if (Math.abs(dx) > Math.abs(dy) * 1.8) {
          const started = this._beginScrub(touch.clientX, 'screen');
          if (!started) {
            this.gesture.state = 'CANCELLED';
            return;
          }
          if (e.cancelable) e.preventDefault();
          e.stopPropagation();
        } else {
          this.gesture.state = 'CANCELLED';
          return;
        }
      }

      if (this.gesture.state === 'SCRUBBING') {
        if (e.cancelable) e.preventDefault();
        e.stopPropagation();
        // Pure linear horizontal delta — vertical thumb wobble is completely ignored!
        this._updateScrub(touch.clientX, null);
      }
    }

    _onTouchEnd(e) {
      if (this.gesture.pointerType !== 'touch') return;
      if (this.gesture.state === 'SCRUBBING') {
        if (e.cancelable) e.preventDefault();
        e.stopPropagation();
        this._finishScrub();
      } else {
        this.gesture.state = 'IDLE';
      }
    }

    _onMouseDown(e) {
      if (!this.config.enabled || !this.config.gestureEnabled || !this.config.desktopMouseSupport) return;
      if (e.button !== 0 || !e.shiftKey) return;
      if (this._isEventInsideOwnUI(e) || isInteractiveElement(e.target)) return;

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
      this.gesture.usingRemote = useRemote;
      e.preventDefault();
    }

    _onMouseMove(e) {
      if (this.gesture.pointerType !== 'mouse') return;
      if (this.gesture.state !== 'PENDING' && this.gesture.state !== 'SCRUBBING') return;

      if (this.gesture.state === 'PENDING') {
        if (Math.abs(e.clientX - this.gesture.startX) < 8) return;
        if (!this._beginScrub(e.clientX, 'screen')) {
          this.gesture.state = 'IDLE';
          return;
        }
      }

      if (this.gesture.state === 'SCRUBBING') {
        e.preventDefault();
        this._updateScrub(e.clientX, null);
      }
    }

    _onMouseUp() {
      if (this.gesture.pointerType !== 'mouse') return;
      if (this.gesture.state === 'SCRUBBING') this._finishScrub();
      else this.gesture.state = 'IDLE';
    }

    _findTouchById(touchList, id) {
      for (let i = 0; i < touchList.length; i++) {
        if (touchList[i].identifier === id) return touchList[i];
      }
      return null;
    }

    /* ===========================
     * Simple Linear Scrub Math
     * =========================== */
    _beginScrub(clientX, source = 'screen', explicitStartTime = null) {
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
        const video = this.activeVideo || this._findBestVideo(clientX, null);
        if (!video) return false;
        this.activeVideo = video;
        range = this.seekEngine.begin(video);
        if (!range) return false;
        startTime = explicitStartTime !== null ? explicitStartTime : video.currentTime;
      }

      this.gesture.state = 'SCRUBBING';
      this.gesture.source = source;
      this.gesture.prevX = clientX;
      this.gesture.range = range;
      this.gesture.startVideoTime = clamp(startTime, range.min, range.max);
      this.gesture.virtualTime = this.gesture.startVideoTime;

      this._wakeFloatingBar();
      this._renderHUD(this.gesture.virtualTime, 0, range);

      if (explicitStartTime !== null) {
        this._dispatchTarget(this.gesture.virtualTime);
      }
      return true;
    }

    _updateScrub(clientX, barTrackRect = null) {
      const g = this.gesture;
      if (!g.range) return;

      const dur = g.range.duration;
      if (barTrackRect) {
        // Direct 1:1 mapping on the floating bar track
        const ratio = clamp((clientX - barTrackRect.left) / Math.max(barTrackRect.width, 1), 0, 1);
        g.virtualTime = clamp(g.range.min + ratio * dur, g.range.min, g.range.max);
      } else {
        // Pure linear screen swipe (capped thumb width so Z Fold unfolded feels identical to cover screen)
        const stepDx = clientX - g.prevX;
        g.prevX = clientX;
        const thumbSpanPx = clamp(window.innerWidth || 360, 320, 480);
        const spanSec = Math.min(dur, clamp(Number(this.config.secondsPerScreen || 90), 20, 300));
        const secPerPx = spanSec / thumbSpanPx;
        g.virtualTime = clamp(g.virtualTime + stepDx * secPerPx, g.range.min, g.range.max);
      }

      this._dispatchTarget(g.virtualTime);
      this._renderHUD(g.virtualTime, g.virtualTime - g.startVideoTime, g.range);
      this._syncBarMetrics(g.virtualTime, g.range);
    }

    _dispatchTarget(t) {
      if (this.gesture.usingRemote) {
        this._sendRemote({ type: 'REMOTE_SCRUB_TO', time: t });
        if (this.remoteVideoState) this.remoteVideoState.currentTime = t;
      } else {
        this.seekEngine.scrubTo(t);
      }
    }

    _finishScrub() {
      if (this.gesture.usingRemote) {
        this._sendRemote({ type: 'REMOTE_SCRUB_END' });
      } else {
        this.seekEngine.end();
      }
      this.gesture.state = 'IDLE';
      this.gesture.touchId = null;
      this.gesture.range = null;
      this.suppressClickUntil = performance.now() + 260;
      this._scheduleHideHUD();
      this._scheduleDimFloatingBar();
    }

    /* ===========================
     * Clean Minimal Shadow DOM UI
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
          font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, sans-serif;
          -webkit-user-select: none;
          user-select: none;
          -webkit-tap-highlight-color: transparent;
        }
        * { box-sizing: border-box; }

        /* Minimal Top HUD */
        .hud {
          position: fixed;
          top: 9%;
          left: 50%;
          transform: translate(-50%, -6px) scale(0.96);
          min-width: 210px;
          max-width: min(84vw, 310px);
          padding: 10px 14px;
          border-radius: 16px;
          background: rgba(18, 18, 22, 0.78);
          -webkit-backdrop-filter: blur(16px);
          backdrop-filter: blur(16px);
          border: 1px solid rgba(255, 255, 255, 0.14);
          box-shadow: 0 10px 30px rgba(0, 0, 0, 0.42);
          color: #fff;
          opacity: 0;
          pointer-events: none;
          transition: opacity 0.15s ease, transform 0.15s ease;
          display: flex;
          flex-direction: column;
          gap: 6px;
        }
        .hud.visible {
          opacity: 1;
          transform: translate(-50%, 0) scale(1);
        }
        .hud-top {
          display: flex;
          align-items: baseline;
          justify-content: space-between;
          gap: 10px;
        }
        .hud-time {
          font-variant-numeric: tabular-nums;
          font-size: 18px;
          font-weight: 700;
        }
        .hud-dur {
          font-variant-numeric: tabular-nums;
          font-size: 12.5px;
          color: rgba(255, 255, 255, 0.58);
          margin-left: 4px;
        }
        .hud-delta {
          font-variant-numeric: tabular-nums;
          font-size: 12.5px;
          font-weight: 600;
          padding: 1px 7px;
          border-radius: 999px;
          background: rgba(255, 255, 255, 0.14);
        }
        .hud-track {
          position: relative;
          width: 100%;
          height: 4px;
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
          background: rgba(255, 255, 255, 0.34);
        }
        .hud-fill {
          position: absolute;
          left: 0; top: 0; bottom: 0;
          width: 100%;
          transform-origin: left center;
          transform: scaleX(0);
          will-change: transform;
          background: #fff;
        }

        /* Unified Single Movable Progress Bar */
        .fbar {
          position: fixed;
          left: 50%;
          top: 86%;
          transform: translate(-50%, -50%);
          width: min(92vw, 340px);
          border-radius: 20px;
          background: rgba(20, 20, 24, 0.76);
          -webkit-backdrop-filter: blur(18px) saturate(150%);
          backdrop-filter: blur(18px) saturate(150%);
          border: 1px solid rgba(255, 255, 255, 0.15);
          box-shadow: 0 10px 28px rgba(0, 0, 0, 0.42);
          color: #fff;
          pointer-events: auto;
          touch-action: none;
          transition: opacity 0.25s ease, width 0.2s ease, left 0.2s ease, top 0.2s ease;
          padding: 6px 8px;
          display: none;
          align-items: center;
          gap: 7px;
        }
        .fbar.shown { display: flex; }
        .fbar.dimmed { opacity: 0.44; }
        .fbar.dragging {
          transition: none !important;
          opacity: 1 !important;
          border-color: rgba(100, 210, 255, 0.75);
        }
        .fbar.scrubbing {
          opacity: 1 !important;
          border-color: rgba(255, 255, 255, 0.36);
          background: rgba(16, 16, 20, 0.9);
        }
        .fbar.locked .handle { display: none !important; }
        .fbar.collapsed {
          width: auto !important;
          padding: 5px 10px;
          border-radius: 999px;
          gap: 6px;
        }
        .fbar.collapsed .fbar-expanded-only { display: none !important; }
        .fbar:not(.collapsed) .fbar-collapsed-only { display: none !important; }

        .fbtn {
          appearance: none;
          border: none;
          background: rgba(255, 255, 255, 0.11);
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
          transition: background 0.14s ease, transform 0.1s ease;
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
          color: rgba(255, 255, 255, 0.92);
          cursor: grab;
          font-size: 15px;
          letter-spacing: -1px;
        }
        .fbtn.handle:active {
          cursor: grabbing;
          background: rgba(10, 132, 255, 0.45);
        }
        .fbtn.skip-btn {
          width: 30px;
          height: 30px;
          font-size: 10.5px;
          font-weight: 700;
          letter-spacing: -0.4px;
          font-variant-numeric: tabular-nums;
        }
        .fbtn.skip-btn.boosting {
          background: rgba(10, 132, 255, 0.55);
          box-shadow: inset 0 0 0 1px rgba(100, 210, 255, 0.7);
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
        }

        .ftrack-wrap {
          flex: 1;
          min-width: 84px;
          height: 38px;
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
          color: rgba(255, 255, 255, 0.82);
          line-height: 1;
          pointer-events: none;
        }
        .ftrack {
          position: relative;
          width: 100%;
          height: 6px;
          border-radius: 999px;
          background: rgba(255, 255, 255, 0.24);
          transition: height 0.12s ease;
          pointer-events: none;
        }
        .fbar.scrubbing .ftrack { height: 9px; }
        .ftrack-buf {
          position: absolute;
          left: 0; top: 0; bottom: 0;
          width: 100%;
          transform-origin: left center;
          transform: scaleX(0);
          will-change: transform;
          border-radius: 999px;
          background: rgba(255, 255, 255, 0.36);
        }
        .ftrack-fill {
          position: absolute;
          left: 0; top: 0; bottom: 0;
          width: 100%;
          transform-origin: left center;
          transform: scaleX(0);
          will-change: transform;
          border-radius: 999px;
          background: #fff;
        }
        .ftrack-thumb {
          position: absolute;
          top: 50%;
          left: 0%;
          width: 14px;
          height: 14px;
          border-radius: 50%;
          background: #fff;
          box-shadow: 0 1px 6px rgba(0, 0, 0, 0.55);
          transform: translate(-50%, -50%);
          transition: transform 0.12s ease;
        }
        .fbar.scrubbing .ftrack-thumb { transform: translate(-50%, -50%) scale(1.22); }

        /* Minimal Settings Sheet (only 5 essential controls) */
        .sheet-backdrop {
          position: fixed;
          inset: 0;
          background: rgba(0, 0, 0, 0.45);
          pointer-events: auto;
          display: none;
          align-items: center;
          justify-content: center;
          padding: 14px;
        }
        .sheet-backdrop.open { display: flex; }
        .sheet {
          width: min(92vw, 330px);
          max-height: 86vh;
          overflow-y: auto;
          border-radius: 18px;
          background: rgba(24, 24, 28, 0.95);
          -webkit-backdrop-filter: blur(20px);
          backdrop-filter: blur(20px);
          border: 1px solid rgba(255, 255, 255, 0.14);
          box-shadow: 0 18px 44px rgba(0, 0, 0, 0.55);
          color: #fff;
          padding: 14px;
          display: flex;
          flex-direction: column;
          gap: 11px;
        }
        .sheet-head {
          display: flex;
          align-items: center;
          justify-content: space-between;
          font-size: 14.5px;
          font-weight: 700;
        }
        .sheet-row {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          font-size: 13px;
          color: rgba(255, 255, 255, 0.92);
        }
        .sheet-row small {
          display: block;
          font-size: 11px;
          color: rgba(255, 255, 255, 0.54);
        }
        .sheet input[type="range"] {
          width: 118px;
          accent-color: #0a84ff;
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
          transition: background 0.16s ease;
        }
        .sheet-toggle.on { background: #30d158; }
        .sheet-toggle::after {
          content: "";
          position: absolute;
          top: 2px;
          left: 2px;
          width: 20px;
          height: 20px;
          border-radius: 50%;
          background: #fff;
          transition: transform 0.16s ease;
        }
        .sheet-toggle.on::after { transform: translateX(18px); }
        .sheet-dock-row {
          display: flex;
          gap: 8px;
        }
        .sheet-btn {
          flex: 1;
          padding: 8px 10px;
          border-radius: 11px;
          border: none;
          background: rgba(255, 255, 255, 0.13);
          color: #fff;
          font-size: 12.5px;
          font-weight: 600;
          cursor: pointer;
        }
        .sheet-btn:active { background: rgba(255, 255, 255, 0.24); }

        @media (max-width: 420px) {
          .fbar { padding: 5px 7px; gap: 5px; }
          .fbtn { width: 28px; height: 28px; font-size: 12px; }
          .fbtn.handle { width: 26px; height: 30px; }
        }
      `;

      const container = document.createElement('div');
      container.innerHTML = `
        <div class="hud">
          <div class="hud-top">
            <div><span class="hud-time">00:00</span><span class="hud-dur">/ 00:00</span></div>
            <div class="hud-delta">+0.0s</div>
          </div>
          <div class="hud-track">
            <div class="hud-buf"></div>
            <div class="hud-fill"></div>
          </div>
        </div>

        <div class="fbar">
          <button class="fbtn handle" title="按住拖动位置">⋮⋮</button>
          <button class="fbtn mini-pill fbar-collapsed-only" title="点击展开进度条">
            <span class="mini-time">00:00</span>
            <span>⤢</span>
          </button>
          <button class="fbtn play-btn fbar-expanded-only" title="播放/暂停">▶</button>
          <button class="fbtn skip-btn back-btn fbar-expanded-only" title="快退 10 秒">-10</button>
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
          <button class="fbtn skip-btn fwd-btn fbar-expanded-only" title="快进 10 秒（长按 2× 倍速）">+10</button>
          <button class="fbtn gear-btn fbar-expanded-only" title="设置">⚙</button>
          <button class="fbtn collapse-btn fbar-expanded-only" title="收起">—</button>
        </div>

        <div class="sheet-backdrop">
          <div class="sheet">
            <div class="sheet-head">
              <span>进度条设置</span>
              <button class="fbtn sheet-close">✕</button>
            </div>
            <div class="sheet-row">
              <div>屏幕任意横滑<small>不碰进度条也能横向滑调进度</small></div>
              <button class="sheet-toggle" data-key="gestureEnabled"></button>
            </div>
            <div class="sheet-row">
              <div>隐藏原生控制条<small>避免出现两个进度条</small></div>
              <button class="sheet-toggle" data-key="hideNativeControls"></button>
            </div>
            <div class="sheet-row">
              <div>🔒 固定位置<small>锁定后隐藏拖动手柄，防误移</small></div>
              <button class="sheet-toggle" data-key="floatingBarLocked"></button>
            </div>
            <div class="sheet-row">
              <div>横滑灵敏度 (<span class="val-sec">90</span>秒/屏)</div>
              <input type="range" min="30" max="240" step="10" data-range="secondsPerScreen" />
            </div>
            <div class="sheet-row">
              <div>进度条宽度 (<span class="val-barw">340</span>px)</div>
              <input type="range" min="220" max="520" step="10" data-range="floatingBarWidth" />
            </div>
            <div class="sheet-row">
              <div>进度条大小 (<span class="val-bars">100</span>%)</div>
              <input type="range" min="80" max="135" step="5" data-range="floatingBarScalePct" />
            </div>
            <div class="sheet-dock-row">
              <button class="sheet-btn dock-btn" data-dock="left">靠左</button>
              <button class="sheet-btn dock-btn" data-dock="center">居中</button>
              <button class="sheet-btn dock-btn" data-dock="right">靠右</button>
            </div>
            <button class="sheet-btn reset-pos-btn">重置位置</button>
          </div>
        </div>
      `;

      shadow.appendChild(style);
      shadow.appendChild(container);

      this.ui = {
        host,
        shadow,
        hud: shadow.querySelector('.hud'),
        hudTime: shadow.querySelector('.hud-time'),
        hudDur: shadow.querySelector('.hud-dur'),
        hudDelta: shadow.querySelector('.hud-delta'),
        hudBuf: shadow.querySelector('.hud-buf'),
        hudFill: shadow.querySelector('.hud-fill'),
        fbar: shadow.querySelector('.fbar'),
        handle: shadow.querySelector('.handle'),
        miniPill: shadow.querySelector('.mini-pill'),
        miniTime: shadow.querySelector('.mini-time'),
        playBtn: shadow.querySelector('.play-btn'),
        trackWrap: shadow.querySelector('.ftrack-wrap'),
        fbarCur: shadow.querySelector('.fbar-cur'),
        fbarDur: shadow.querySelector('.fbar-dur'),
        fbarBuf: shadow.querySelector('.ftrack-buf'),
        fbarFill: shadow.querySelector('.ftrack-fill'),
        fbarThumb: shadow.querySelector('.ftrack-thumb'),
        backBtn: shadow.querySelector('.back-btn'),
        fwdBtn: shadow.querySelector('.fwd-btn'),
        gearBtn: shadow.querySelector('.gear-btn'),
        collapseBtn: shadow.querySelector('.collapse-btn'),
        sheetBackdrop: shadow.querySelector('.sheet-backdrop'),
        sheetClose: shadow.querySelector('.sheet-close'),
        resetPosBtn: shadow.querySelector('.reset-pos-btn'),
        valSec: shadow.querySelector('.val-sec'),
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
      if (targetParent && this.ui.host.parentNode !== targetParent) {
        try { targetParent.appendChild(this.ui.host); } catch (_) {}
      }
    }

    _bindUIEvents() {
      const ui = this.ui;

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

      // Quick -10s rewind & +10s fast-forward (long-press +10s = temporary 2x speed while holding)
      const skipBy = (deltaSec) => {
        this._wakeFloatingBar();
        if (this.activeVideo) {
          const range = getVideoRange(this.activeVideo);
          if (!range) return;
          const target = clamp(this.activeVideo.currentTime + deltaSec, range.min, range.max);
          try { this.activeVideo.currentTime = target; } catch (_) {}
          this._renderHUD(target, deltaSec, range);
          this._scheduleHideHUD();
          this._syncBarMetrics(target, range);
        } else if (this.remoteVideoState) {
          const min = this.remoteVideoState.min || 0;
          const dur = this.remoteVideoState.duration || 1;
          const max = this.remoteVideoState.max || min + dur;
          const target = clamp(this.remoteVideoState.currentTime + deltaSec, min, max);
          this.remoteVideoState.currentTime = target;
          this._sendRemote({ type: 'REMOTE_JUMP', delta: deltaSec });
          this._renderHUD(target, deltaSec, { min, max, duration: dur });
          this._scheduleHideHUD();
          this._syncBarMetrics(target, { min, max, duration: dur });
        }
      };

      ui.backBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        skipBy(-10);
      });

      let holdTimer = null;
      let isBoosting = false;
      let savedRate = 1;

      const startFwdHold = () => {
        clearTimeout(holdTimer);
        isBoosting = false;
        holdTimer = setTimeout(() => {
          isBoosting = true;
          ui.fwdBtn.classList.add('boosting');
          ui.fwdBtn.textContent = '2×';
          if (this.activeVideo) {
            savedRate = Number.isFinite(this.activeVideo.playbackRate) && this.activeVideo.playbackRate > 0 ? this.activeVideo.playbackRate : 1;
            try { this.activeVideo.playbackRate = 2; } catch (_) {}
          } else if (this.remoteVideoState) {
            savedRate = 1;
            this._sendRemote({ type: 'REMOTE_SET_RATE', rate: 2 });
          }
        }, 320);
      };

      const endFwdHold = (triggerTap) => {
        clearTimeout(holdTimer);
        holdTimer = null;
        if (isBoosting) {
          isBoosting = false;
          ui.fwdBtn.classList.remove('boosting');
          ui.fwdBtn.textContent = '+10';
          if (this.activeVideo) {
            try { this.activeVideo.playbackRate = savedRate; } catch (_) {}
          } else if (this.remoteVideoState) {
            this._sendRemote({ type: 'REMOTE_SET_RATE', rate: savedRate });
          }
          return;
        }
        if (triggerTap) skipBy(10);
      };

      if (window.PointerEvent) {
        ui.fwdBtn.addEventListener('pointerdown', (e) => {
          if (e.button !== 0 && e.pointerType === 'mouse') return;
          e.stopPropagation();
          try { ui.fwdBtn.setPointerCapture(e.pointerId); } catch (_) {}
          startFwdHold();
        });
        ui.fwdBtn.addEventListener('pointerup', (e) => {
          e.stopPropagation();
          try { ui.fwdBtn.releasePointerCapture(e.pointerId); } catch (_) {}
          endFwdHold(true);
        });
        ui.fwdBtn.addEventListener('pointercancel', () => endFwdHold(false));
      } else {
        ui.fwdBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          skipBy(10);
        });
      }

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

      // Reposition handle with Pointer Capture
      const startMove = (clientX, clientY) => {
        if (this.config.floatingBarLocked) return;
        this._wakeFloatingBar();
        this.barMove.active = true;
        this.barMove.moved = false;
        this.barMove.startX = clientX;
        this.barMove.startY = clientY;
        const curPos = this._getActiveFloatingBarPos();
        const rl = parseFloat(ui.fbar.style.left);
        const rt = parseFloat(ui.fbar.style.top);
        this.barMove.origXPct = Number.isFinite(rl) ? rl : curPos.xPct;
        this.barMove.origYPct = Number.isFinite(rt) ? rt : curPos.yPct;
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
      }

      // Direct 1:1 scrub on floating bar track
      const beginBarScrub = (clientX, pointerType, touchId = null) => {
        const video = this._findBestVideo();
        const useRemote = !video && this.isTopFrame && Boolean(this.remoteVideoState);
        if (!video && !useRemote) return;

        this.activeVideo = video;
        const range = video ? getVideoRange(video) : this.remoteVideoState;
        if (!range) return;

        const rect = ui.trackWrap.getBoundingClientRect();
        const ratio = clamp((clientX - rect.left) / Math.max(rect.width, 1), 0, 1);
        const initialTarget = (range.min || 0) + ratio * range.duration;

        this.gesture.pointerType = pointerType;
        this.gesture.touchId = touchId;
        this.gesture.usingRemote = useRemote;
        ui.fbar.classList.add('scrubbing');
        this._beginScrub(clientX, 'bar', initialTarget);
        this._syncBarMetrics(initialTarget, this.gesture.range);
      };

      const moveBarScrub = (clientX) => {
        if (this.gesture.state !== 'SCRUBBING' || this.gesture.source !== 'bar') return;
        this._updateScrub(clientX, ui.trackWrap.getBoundingClientRect());
      };

      const endBarScrub = () => {
        ui.fbar.classList.remove('scrubbing');
        if (this.gesture.state === 'SCRUBBING' && this.gesture.source === 'bar') {
          this._finishScrub();
        }
      };

      ui.trackWrap.addEventListener('touchstart', (e) => {
        if (e.touches.length !== 1) return;
        e.stopPropagation();
        if (e.cancelable) e.preventDefault();
        beginBarScrub(e.touches[0].clientX, 'touch', e.touches[0].identifier);
      }, { passive: false });
      ui.trackWrap.addEventListener('touchmove', (e) => {
        if (this.gesture.state !== 'SCRUBBING' || this.gesture.source !== 'bar') return;
        e.stopPropagation();
        if (e.cancelable) e.preventDefault();
        const t = this._findTouchById(e.touches, this.gesture.touchId) || e.touches[0];
        if (t) moveBarScrub(t.clientX);
      }, { passive: false });
      ui.trackWrap.addEventListener('touchend', (e) => { e.stopPropagation(); endBarScrub(); });
      ui.trackWrap.addEventListener('touchcancel', () => endBarScrub());

      ui.trackWrap.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return;
        e.stopPropagation();
        e.preventDefault();
        beginBarScrub(e.clientX, 'mouse');
        const onMM = (ev) => moveBarScrub(ev.clientX);
        const onMU = () => {
          window.removeEventListener('mousemove', onMM);
          window.removeEventListener('mouseup', onMU);
          endBarScrub();
        };
        window.addEventListener('mousemove', onMM);
        window.addEventListener('mouseup', onMU);
      });

      // Minimal Settings Sheet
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
        btn.addEventListener('click', () => this.dockFloatingBar(btn.getAttribute('data-dock')));
      });
      ui.shadow.querySelectorAll('.sheet-toggle').forEach((btn) => {
        btn.addEventListener('click', () => {
          const key = btn.getAttribute('data-key');
          this.updateConfig({ [key]: !this.config[key] }, true);
        });
      });
      ui.shadow.querySelectorAll('[data-range]').forEach((rng) => {
        rng.addEventListener('input', () => {
          const key = rng.getAttribute('data-range');
          const val = Number(rng.value);
          if (key === 'floatingBarScalePct') this.updateConfig({ floatingBarScale: val / 100 }, true);
          else this.updateConfig({ [key]: val }, true);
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
      this._syncNativeControls();
      this._applyFloatingBarPosition();
      this._updateFloatingBarVisibility();

      ui.shadow.querySelectorAll('.sheet-toggle').forEach((btn) => {
        const key = btn.getAttribute('data-key');
        btn.classList.toggle('on', Boolean(this.config[key]));
      });
      ui.shadow.querySelectorAll('[data-range]').forEach((rng) => {
        const key = rng.getAttribute('data-range');
        if (key === 'floatingBarScalePct') {
          rng.value = Math.round(clamp(Number(this.config.floatingBarScale || 1), 0.8, 1.35) * 100);
        } else if (this.config[key] !== undefined) {
          rng.value = this.config[key];
        }
      });
      if (ui.valSec) ui.valSec.textContent = String(this.config.secondsPerScreen || 90);
      if (ui.valBarW) ui.valBarW.textContent = String(this.config.floatingBarWidth || 340);
      if (ui.valBarS) ui.valBarS.textContent = String(Math.round(clamp(Number(this.config.floatingBarScale || 1), 0.8, 1.35) * 100));
    }

    _applyFloatingBarPosition() {
      if (!this.ui || !this.ui.fbar) return;
      const vw = Math.max(window.innerWidth || 360, 1);
      const targetW = clamp(Number(this.config.floatingBarWidth || 340), 220, 520);
      const scale = clamp(Number(this.config.floatingBarScale || 1), 0.8, 1.35);
      this.ui.fbar.style.width = this.config.floatingBarCollapsed ? '' : `min(92vw, ${targetW}px)`;
      this.ui.fbar.style.transform = `translate(-50%, -50%) scale(${scale.toFixed(2)})`;
      const pos = this._getActiveFloatingBarPos();
      const rawW = this.ui.fbar.offsetWidth || (this.config.floatingBarCollapsed ? 110 : Math.min(vw * 0.92, targetW));
      const barW = rawW * scale;
      const minXPct = clamp(((barW / 2 + 8) / vw) * 100, 6, 50);
      const maxXPct = 100 - minXPct;
      this.ui.fbar.style.left = `${clamp(pos.xPct, minXPct, maxXPct)}%`;
      this.ui.fbar.style.top = `${clamp(pos.yPct, 6, 93)}%`;
    }

    _updateFloatingBarVisibility() {
      if (!this.ui || !this.ui.fbar) return;
      const hasVideo = Boolean(this.activeVideo || (this.isTopFrame && this.remoteVideoState));
      const allowInThisFrame = this.isTopFrame || Boolean(getFullscreenElement());
      const show = Boolean(this.config.enabled && this.config.floatingBarEnabled && hasVideo && allowInThisFrame);
      this.ui.fbar.classList.toggle('shown', show);
    }

    _syncBarMetrics(overrideTime = null, overrideRange = null) {
      if (!this.ui || !this.ui.fbar.classList.contains('shown')) return;

      let cur = 0, min = 0, dur = 0, bufEnd = 0, paused = true;

      if (overrideTime !== null && overrideRange) {
        cur = overrideTime;
        min = overrideRange.min;
        dur = overrideRange.duration;
        bufEnd = this.activeVideo ? getBufferedEnd(this.activeVideo, cur) : cur;
        paused = this.activeVideo ? this.activeVideo.paused : true;
      } else if (this.activeVideo) {
        const range = getVideoRange(this.activeVideo);
        if (!range) return;
        cur = this.activeVideo.currentTime;
        min = range.min;
        dur = range.duration;
        bufEnd = getBufferedEnd(this.activeVideo, cur);
        paused = this.activeVideo.paused;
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
      const curStr = formatTime(cur - min);
      const durStr = formatTime(dur);

      this.ui.fbarCur.textContent = curStr;
      this.ui.fbarDur.textContent = durStr;
      this.ui.miniTime.textContent = curStr;
      this.ui.fbarFill.style.transform = `scaleX(${ratio.toFixed(4)})`;
      this.ui.fbarBuf.style.transform = `scaleX(${bufRatio.toFixed(4)})`;
      this.ui.fbarThumb.style.left = `${(ratio * 100).toFixed(2)}%`;
      this.ui.playBtn.textContent = paused ? '▶' : '❚❚';
    }

    _renderHUD(targetTime, delta, range) {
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

      this.ui.hudTime.textContent = formatTime(relCur);
      this.ui.hudDur.textContent = `/ ${formatTime(range.duration)}`;
      this.ui.hudDelta.textContent = formatDelta(delta);
      this.ui.hudFill.style.transform = `scaleX(${ratio.toFixed(4)})`;
      this.ui.hudBuf.style.transform = `scaleX(${bufRatio.toFixed(4)})`;
      this.ui.hud.classList.add('visible');
    }

    _scheduleHideHUD() {
      clearTimeout(this.hudHideTimer);
      this.hudHideTimer = setTimeout(() => {
        if (this.ui && this.gesture.state !== 'SCRUBBING') {
          this.ui.hud.classList.remove('visible');
        }
      }, 360);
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
      GM_registerMenuCommand('隐藏/恢复原生控制条', () => scrubber.toggleNativeControls());
      GM_registerMenuCommand('⚙ 打开进度条设置', () => scrubber.openSettings(true));
      GM_registerMenuCommand('↺ 重置进度条位置', () => scrubber.resetFloatingBarPosition());
    }
  } catch (_) {}
})();