# 丝滑进度条 · Apple-Style Video Scrubber

专为安卓（含 **三星 Galaxy Z Fold 8** 等折叠屏）与桌面 Chromium 浏览器打造的视频进度条增强工具，同时提供 **Chrome 扩展 (MV3)** 与 **同内核油猴脚本 (`.user.js`)**。

## 核心特性（v2.0.0 终极电影级手摇引擎）

1. **🎬 24 秒超宽窗口「苹果手摇放映机」（`0.15× ~ 16×` 零过冲实时变速播放）**
   - 正向拖动直接驱动硬件视频解码管线连续静音播放（**0 次离散跳帧 seek**）：拖得越慢放得越慢（`0.15×` 慢动作），拖得越快放得越快（最高 `16×` 顺滑快进）；内置零过冲 PD 速度伺服与 **One-Euro 苹果零滞后防抖滤波**，慢滑稳如丝绸、快甩零延迟、停手误差 `< 0.04s` 精准刹停。
2. **⏪ 15fps 高密度倒放电影环（Rolling Reverse Ring）**
   - 借助 `requestVideoFrameCallback` 与手摇播放实时以 ~15fps 录制近 8~12 秒的 120 帧高密度倒放环，**往回倒拖最近片段时就像真电影倒放一样丝滑连续**，彻底告别 1fps 幻灯片。
3. **⚡ B 站 / YouTube 官方雪碧图直连 + 双路并行焦点预载（三层帧金字塔）**
   - 在 **YouTube** 与 **B 站** 自动直连页面官方全片雪碧图（0 视频解码、秒载全片数百帧，哪怕 3 小时未缓冲视频拖到哪 0ms 瞬出画面！）。
   - 对普通直链视频启用 **2 路并发后台离屏预载器**（吞吐量较旧版飙升 6~10 倍，覆盖 180 帧），并在你每次松手落到新位置后自动围绕新焦点加密补帧（切后台自动暂停省电，DRM 加密流自动避让零黑屏）。
4. **120Hz 纯 GPU 零重排 + 满屏不松手续滑 + 折叠屏专属优化（Galaxy Z Fold 8 等）**
   - 纯 GPU `transform: scaleX / translate3d` + `rAF` 合批 + 拖动期冻结 DOM 遍历/回流/模糊；按住进度条或屏幕横滑后 **不松手滑到屏幕任意角落都不中断**；外屏/展开内屏独立记忆位置。

---

## 安卓端安装指南

> 原版安卓 Chrome 与三星自带浏览器不支持直接加载本地 `.zip` 插件，推荐以下方式：

### 方式一：Chrome 扩展 `.zip`（推荐给狐猴 Lemur / Edge Canary / Kiwi / Yandex）
1. 在本仓库 **Releases**（或 `dist/` 目录）下载 `apple-video-scrubber-chrome.zip` 到手机。
2. 打开浏览器扩展管理页 → 开启 **开发者模式** → 选择 **从 `.zip`/`.crx` 加载** 选中该文件即可。

### 方式二：油猴脚本 `.user.js`（推荐给 Firefox Android + Tampermonkey / Via / X 浏览器）
1. 下载或直接点击安装 `dist/apple-video-scrubber.user.js`。
2. 播放任意网页视频时，点击进度条上的 `⚙` 按钮即可调整所有参数。

### 方式三：电脑端 Chrome / Edge 体验
1. 打开 `chrome://extensions/` → 开启 **开发者模式** → **加载已解压的扩展程序** → 选择本项目 `extension/` 目录。
2. 本地离线测试页：`demo/test-player.html`；三星 Z Fold 8 四形态模拟器：`demo/zfold-simulator.html`。

---

## 重新打包构建

跨平台（macOS / Linux / Windows，需 Python 3）：

```bash
python3 scripts/build.py
```

或在 Windows PowerShell 中运行（可同时重新生成图标）：

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\build.ps1
```

将自动生成 `dist/apple-video-scrubber-chrome.zip` 与 `dist/apple-video-scrubber.user.js`。
