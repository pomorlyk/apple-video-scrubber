#!/usr/bin/env python3
"""Cross-platform bundler for Apple-Style Video Scrubber (Chrome MV3 ZIP + Userscript)."""

import json
import zipfile
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
EXT_DIR = ROOT_DIR / "extension"
DIST_DIR = ROOT_DIR / "dist"
DIST_DIR.mkdir(parents=True, exist_ok=True)

manifest = json.loads((EXT_DIR / "manifest.json").read_text(encoding="utf-8"))
version = manifest.get("version", "1.1.0")
description = manifest.get("description", "")

core_code = (EXT_DIR / "src" / "scrubber-core.js").read_text(encoding="utf-8")

userscript_header = f"""// ==UserScript==
// @name         丝滑进度条 · Apple-Style Video Scrubber
// @namespace    https://local.apple-video-scrubber/
// @version      {version}
// @description  {description}
// @match        *://*/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @run-at       document-start
// ==/UserScript==

"""

userscript_bootstrap = """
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
      GM_registerMenuCommand('🍎 隐藏/恢复原生控制条', () => scrubber.toggleNativeControls());
      GM_registerMenuCommand('⚙ 打开进度条设置', () => scrubber.openSettings(true));
      GM_registerMenuCommand('↺ 重置进度条位置', () => scrubber.resetFloatingBarPosition());
    }
  } catch (_) {}
})();
"""

userscript_out = DIST_DIR / "apple-video-scrubber.user.js"
userscript_out.write_text(
    userscript_header + core_code + userscript_bootstrap,
    encoding="utf-8",
    newline="\n",
)
print(f"[OK] Userscript bundled (v{version}): {userscript_out}")

zip_path = DIST_DIR / "apple-video-scrubber-chrome.zip"
with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
    for file_path in sorted(EXT_DIR.rglob("*")):
        if file_path.is_file() and not file_path.name.startswith("."):
            arcname = file_path.relative_to(EXT_DIR).as_posix()
            zf.write(file_path, arcname)

print(f"[OK] Chrome Extension ZIP created (v{version}): {zip_path}")
