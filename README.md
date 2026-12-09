# 丝滑进度条 · Apple-Style Video Scrubber

专为安卓（含 **三星 Galaxy Z Fold 8** 等折叠屏）与桌面 Chromium 浏览器打造的视频进度条增强工具，同时提供 **Chrome 扩展 (MV3)** 与 **同内核油猴脚本 (`.user.js`)**。

## 核心特性（v1.2.0 120Hz 极限流畅版）

1. **120Hz 纯 GPU 零重排渲染 + 彻底消除主线程顿卡**
   - 进度条与滑块全面改为纯 GPU 合成层 **`transform: scaleX / translate3d`** + **`requestAnimationFrame` 合批提交** + **文本脏检查**，240Hz 触控采样下 `touchmove` 零 DOM 重排。
   - 拖动期间自动冻结后台 DOM 扫描（告别每半秒全页 `querySelectorAll('*')` 顿卡）、冻结 120Hz `getBoundingClientRect` 布局抖动，并临时释放高耗电 `backdrop-filter` 高斯模糊，把 100% 手机 GPU 带宽让给视频硬解码出帧。
2. **零空等背靠背实时解码引擎**
   - 等待真实 `seeked` + 1 帧 GPU 上屏后**立即 0 延迟背靠背发射下一帧**（已缓冲区域内直逼硬件解码极限 60fps；未缓冲网络分片紧凑合并，帧率提升 3 倍且不打断正在解码的帧）。
   - 起手先静音再暂停避免安卓音轨 flush 卡顿、自动升级 `preload="auto"` 预缓冲、松手误差 `< 0.04s` 免二次冗余 seek 瞬间无感复播。
3. **真·苹果按住不松手全屏续滑 + 高灵敏度自适应**
   - 按住进度条或屏幕任意位置进入拖动后，由 `window` 全局接管 + 触摸锁（`touch-action: none`），**只要手指不松开，滑到屏幕任何角落都不会断触**。
   - 默认「苹果智能自适应」按视频时长自动放大跨度 + **⚡ 快滑自动加速** + `0.5× ~ 3.0×` 灵敏度倍率；宽死区防大拇指误降速；拖动底部进度条时上下远离均可平滑切入 `0.5× → 0.25× → 0.08×` 微调。
4. **唯一可移动苹果进度条 + 折叠屏专属优化（Galaxy Z Fold 8 等）**
   - 智能模式自动隐藏普通网页原生 `<video controls>`（B 站/YouTube 等大站自动保留弹幕清晰度按钮），点 `🍎` 随时切换；按住 `⋮⋮` 拖到任意角落，点 `⚙` 调宽度/缩放/一键停靠并可开启 **🔒 固定位置**；外屏与展开内屏独立记忆位置。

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
