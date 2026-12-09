# 丝滑进度条 · Apple-Style Video Scrubber

专为安卓（含 **三星 Galaxy Z Fold 8** 等折叠屏）与桌面 Chromium 浏览器打造的视频进度条增强工具，同时提供 **Chrome 扩展 (MV3)** 与 **同内核油猴脚本 (`.user.js`)**。

## 核心特性（v1.1.0 重磅升级）

1. **快滑也不卡顿的苹果级实时解码引擎**
   - 彻底修复高速滑动时解码管线被频繁打断导致的画面冻住/黑屏：等待真实 `seeked` + 合成上屏帧（`requestAnimationFrame`）后再发射下一次跳转，绝不提前强杀正在解码的帧。
   - 内置**解码耗时自适应 + 缓冲感知 + 手指速度合并**：已缓冲片段满帧预览、未缓冲网络分片智能合并防 Range 拥塞；拖动期间自动临时静音防破音，松手精准帧定格并恢复播放。
2. **真·苹果按住不松手全屏续滑**
   - 按住进度条或屏幕任意位置进入拖动后，自动启用 `window` 全局捕获 + 触摸防抢断锁（`touch-action: none`），**只要手指不松开，滑到屏幕任何角落都不会断触**。
   - 放宽斜滑起手容错，支持全屏零死角直滑与长按即滑，并在苹果接管层空白处直接放行手势。
3. **高灵敏度自适应 + 防误触苹果微调**
   - 告别旧版固定 90 秒/屏的龟速体验！默认 **「苹果智能自适应」** 会按视频总时长自动缩放跨度（1 分钟短视频一屏拉满，45 分钟剧集一屏跨约 30 分钟），并支持 **⚡ 快滑自动加速** 与 `0.5× ~ 3.0×` 灵敏度倍率自由调节。
   - 大幅加宽标准 `1×` 垂直死区，单手拇指自然弧线不再误掉进慢速档；拖动底部进度条时支持**向上或向下远离进度条**平滑切入 `0.5× → 0.25× → 0.08×` 精细微调（还原真实 iPhone 体验）。
4. **唯一可移动苹果进度条 + 折叠屏专属优化（Galaxy Z Fold 8 等）**
   - 智能模式自动隐藏普通网页原生 `<video controls>`（B 站/YouTube 等大站自动保留弹幕清晰度按钮），点 `🍎` 随时切换；按住 `⋮⋮` 拖到任意角落，点 `⚙` 调宽度/缩放/一键停靠并可开启 **🔒 固定位置**。
   - 外屏 (`10:16`) 与展开内屏 (`4:3`) 独立记忆停靠位置；支持全屏自动挂载与跨 `iframe` 视频穿透。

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
