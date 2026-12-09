# 丝滑进度条 · Apple-Style Video Scrubber

专为安卓（含 **三星 Galaxy Z Fold 8** 等折叠屏）与桌面 Chromium 浏览器打造的视频进度条增强工具，同时提供 **Chrome 扩展 (MV3)** 与 **同内核油猴脚本 (`.user.js`)**。

## 核心特性（v1.3.0 苹果手摇放映机 + 预加载帧磁带版）

1. **🎬 苹果手摇放映机（实时变速连续播放 `0.15× ~ 16×`）**
   - 告别“拖到哪就当场跳一张静态截图”的 PPT 感！正向拖动时直接驱动浏览器真实硬件解码管线进行**连续静音播放**，内置 60~120Hz PD 速度伺服环：**拖得越慢它放得越慢（低至 `0.15×` 慢动作），拖得越快它放得越快（最高 `16×` 顺滑快放），手指停住瞬间丝滑刹停，松手精准恢复原倍速与声音**！
2. **🎞 预加载帧磁带 + 实时观看帧缓存（倒拖与大跨度飞甩同样像视频）**
   - 对普通直链网页视频在后台空闲时悄悄按“从当前位置向外扩散”的优先级预加载全片帧磁带（拖动时自动暂停绝不抢带宽），并对包括 B 站/YouTube 在内的全站视频实时缓存已看/已拖帧。
   - **往回倒拖**或**超高速跨十几分钟猛甩**时，0ms 贴合视频真实画面框以 60~120fps 播放磁带电影流，底层零空等解码追上瞬间无缝切回 100% 原生超清画面（自动检测 DRM 加密流保证绝不黑屏）。
3. **120Hz 纯 GPU 零重排渲染 + 零后台顿卡**
   - 所有进度条与滑块圆点 100% 走 GPU 合成层 `transform: scaleX / translate3d` + `rAF` 合批提交 + 文本脏检查；拖动期自动冻结后台 DOM 遍历、冻结 120Hz 布局回流、临时释放 `backdrop-filter` 模糊带宽。
4. **真·苹果按住不松手满屏续滑 + 折叠屏专属优化（Galaxy Z Fold 8 等）**
   - 按住进度条或屏幕横滑后由 `window` 全局接管 + 触摸防抢断锁，**不松手滑到屏幕任何角落都不中断**；智能自适应灵敏度 + 快滑加速 + 底部进度条上下远离进入 `0.5× → 0.25× → 0.08×` 精细微调；外屏/展开内屏独立记忆位置。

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
