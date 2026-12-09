$ErrorActionPreference = "Stop"

$RootDir = Split-Path -Parent $PSScriptRoot
$ExtDir = Join-Path $RootDir "extension"
$IconDir = Join-Path $ExtDir "icons"
$DistDir = Join-Path $RootDir "dist"

New-Item -ItemType Directory -Force -Path $IconDir | Out-Null
New-Item -ItemType Directory -Force -Path $DistDir | Out-Null

# 1. Generate crisp antialiased PNG icons (16, 48, 128) using System.Drawing
Add-Type -AssemblyName System.Drawing

function New-RoundedRectPath {
    param([float]$x, [float]$y, [float]$w, [float]$h, [float]$r)
    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $d = $r * 2
    $path.AddArc($x, $y, $d, $d, 180, 90)
    $path.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
    $path.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
    $path.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
    $path.CloseFigure()
    return $path
}

function Save-Icon {
    param([int]$Size, [string]$OutPath)
    $bmp = New-Object System.Drawing.Bitmap($Size, $Size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.Clear([System.Drawing.Color]::Transparent)

    $pad = [float]($Size * 0.06)
    $box = [float]($Size - $pad * 2)
    $radius = [float]($Size * 0.24)
    $bgPath = New-RoundedRectPath -x $pad -y $pad -w $box -h $box -r $radius

    $rectF = New-Object System.Drawing.RectangleF($pad, $pad, $box, $box)
    $c1 = [System.Drawing.Color]::FromArgb(255, 10, 132, 255)
    $c2 = [System.Drawing.Color]::FromArgb(255, 94, 92, 230)
    $bgBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush($rectF, $c1, $c2, 45.0)
    $g.FillPath($bgBrush, $bgPath)

    # Draw subtle play triangle in upper-center
    $whiteBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::White)
    $triPoints = @(
        (New-Object System.Drawing.PointF([float]($Size * 0.40), [float]($Size * 0.24))),
        (New-Object System.Drawing.PointF([float]($Size * 0.40), [float]($Size * 0.56))),
        (New-Object System.Drawing.PointF([float]($Size * 0.68), [float]($Size * 0.40)))
    )
    $g.FillPolygon($whiteBrush, $triPoints)

    # Draw sleek Apple-style scrub bar + glowing thumb at bottom
    $barY = [float]($Size * 0.72)
    $barH = [float][Math]::Max(2.0, $Size * 0.085)
    $barLeft = [float]($Size * 0.18)
    $barW = [float]($Size * 0.64)
    $barR = [float]($barH / 2.0)

    $trackBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(110, 255, 255, 255))
    $trackPath = New-RoundedRectPath -x $barLeft -y ($barY - $barR) -w $barW -h $barH -r $barR
    $g.FillPath($trackBrush, $trackPath)

    $fillW = [float]($barW * 0.58)
    $fillPath = New-RoundedRectPath -x $barLeft -y ($barY - $barR) -w $fillW -h $barH -r $barR
    $g.FillPath($whiteBrush, $fillPath)

    $thumbR = [float][Math]::Max(2.0, $Size * 0.095)
    $thumbX = $barLeft + $fillW
    $g.FillEllipse($whiteBrush, $thumbX - $thumbR, $barY - $thumbR, $thumbR * 2, $thumbR * 2)

    $bmp.Save($OutPath, [System.Drawing.Imaging.ImageFormat]::Png)

    $trackPath.Dispose()
    $fillPath.Dispose()
    $trackBrush.Dispose()
    $whiteBrush.Dispose()
    $bgBrush.Dispose()
    $bgPath.Dispose()
    $g.Dispose()
    $bmp.Dispose()
}

Save-Icon -Size 16 -OutPath (Join-Path $IconDir "icon16.png")
Save-Icon -Size 48 -OutPath (Join-Path $IconDir "icon48.png")
Save-Icon -Size 128 -OutPath (Join-Path $IconDir "icon128.png")
Write-Host "[OK] Icons generated in $IconDir"

# 2. Bundle Userscript (.user.js) using the exact same scrubber-core.js engine
$CorePath = Join-Path $ExtDir "src\scrubber-core.js"
$CoreCode = [System.IO.File]::ReadAllText($CorePath, [System.Text.Encoding]::UTF8)

$UserscriptHeader = @"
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

"@

$UserscriptBootstrap = @"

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
"@

$UserscriptOut = Join-Path $DistDir "apple-video-scrubber.user.js"
$Utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($UserscriptOut, $UserscriptHeader + $CoreCode + $UserscriptBootstrap, $Utf8NoBom)
Write-Host "[OK] Userscript bundled: $UserscriptOut"

# 3. Package Chrome Extension into cross-platform ZIP (using '/' entry paths for Android Kiwi/Lemur)
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

$ZipPath = Join-Path $DistDir "apple-video-scrubber-chrome.zip"
if (Test-Path $ZipPath) { Remove-Item -Force $ZipPath }

$ZipStream = [System.IO.File]::Open($ZipPath, [System.IO.FileMode]::Create)
$Archive = New-Object System.IO.Compression.ZipArchive($ZipStream, [System.IO.Compression.ZipArchiveMode]::Create)

try {
    $Files = Get-ChildItem -Path $ExtDir -Recurse -File
    foreach ($File in $Files) {
        $RelPath = $File.FullName.Substring($ExtDir.Length + 1).Replace('\', '/')
        $Entry = $Archive.CreateEntry($RelPath, [System.IO.Compression.CompressionLevel]::Optimal)
        $EntryStream = $Entry.Open()
        $FileStream = [System.IO.File]::OpenRead($File.FullName)
        try {
            $FileStream.CopyTo($EntryStream)
        } finally {
            $FileStream.Dispose()
            $EntryStream.Dispose()
        }
    }
} finally {
    $Archive.Dispose()
    $ZipStream.Dispose()
}

Write-Host "[OK] Chrome Extension ZIP created: $ZipPath"
