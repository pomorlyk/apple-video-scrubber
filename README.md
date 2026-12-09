# 丝滑进度条 · Apple-Style Video Scrubber

专为安卓（含 **三星 Galaxy Z Fold 8** 等折叠屏）与桌面 Chromium 浏览器打造的视频进度条增强工具，同时提供 **Chrome 扩展 (MV3)** 与 **同内核油猴脚本 (`.user.js`)**。

## 核心特性

1. **苹果播放器级实时画面预览**
   - 拖动时默认自动暂停音频解码并优先渲染视频帧，松手自动恢复播放。
   - 内置自适应寻址调度器（跟踪 `seeked` 状态队列 + 优先 `fastSeek` 关键帧预览），避免高频拖动导致解码卡死；松手瞬间执行精确 `currentTime` 定格。
2. **屏幕任意位置单指横滑 + 苹果可变精细度**
   - 有视频的页面上，手指放在屏幕**任何位置**横向滑动即可实时拖进度（竖滑正常滚网页、不抢占双指缩放和输入框）。
   - 横滑时不松手：
     - 手指**上移**：切换至 **快速 (2.5× ~ 8×)**。
     - 保持水平：**标准 1×**。
     - 手指**下移**：依次切换 **精细 0.5× → 超精 0.2× → 逐帧 0.06×**（增量累加算法，切档位零跳变，支持高度自适应与轻震动提示）。
3. **唯一可移动苹果进度条 + 原生控件一键隐藏/恢复**
   - **合二为一不重叠**：智能模式自动隐藏普通网页丑陋的原生 `<video controls>`（对 B 站/YouTube 等大站自动保留弹幕清晰度按钮），屏幕上始终只有**一根可移动实时进度条**，点击进度条上的 `🍎` 可随时零刷新隐藏/恢复原生控制条。
   - **位置/宽度/大小全自定义 + 🔒 一键固定**：按住左侧 `⋮⋮` 手柄拖到屏幕任意角落，点 `⚙` 可调宽度 (`220~520px`)、整体缩放 (`80%~135%`)、一键停靠 (`靠左单手 / 居中 / 靠右单手`)，调顺手后开启 **🔒 固定位置** 隐藏手柄防误拖。
   - **折叠屏专属优化（适配 Galaxy Z Fold 8 等）**：外屏 (`10:16`) 与展开内屏 (`4:3`) 各自独立记忆停靠位置；展开内屏默认偏右停靠适配右手单手拇指区；支持全屏自动挂载、跨 `iframe` 视频穿透与横屏可见交集防裁切。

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

在 Windows PowerShell 中运行：

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\build.ps1
```

将自动重新生成图标、`dist/apple-video-scrubber-chrome.zip` 与 `dist/apple-video-scrubber.user.js`。
