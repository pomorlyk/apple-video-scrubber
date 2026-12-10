# 丝滑进度条 · Apple-Style Video Scrubber (v3.0 极简流畅版)

专为安卓（含 **三星 Galaxy Z Fold 8** 等折叠屏）与桌面浏览器打造的视频进度条增强插件，同时提供 **Chrome 扩展 (`.zip`)** 与 **同内核油猴脚本 (`.user.js`)**。

## v3.0 极简重构亮点

彻底移除臃肿的帧磁带缓存、多解码器预载、PD 变速伺服、上下滑多档切速与花哨设置，回归**流畅、稳定、高容错**：

1. **拖动绝不卡暂停**：播放中拖动只临时静音、**不调用 `video.pause()`**，松手瞬间同步恢复声音，彻底杜绝安卓端滑完卡暂停。
2. **快滑绝不黑屏**：严格等待上一帧解码上屏（`seeked` + `requestVideoFrameCallback`）后再派发下一次寻址，按实际解码耗时自动限频，高速甩动自动合批只跳最新位置，绝不冲空手机硬解缓冲区。
3. **高容错纯线性手势**：`18px` 死区 + 明确横向（`1.8×`）才触发拖动，彻底避免上下划网页误触；拖动中完全忽略手指上下晃动，横滑多少走多少，稳定可预测。
4. **唯一可移动进度条 + 极简 5 项设置**：
   - 按住左侧 `⋮⋮` 手柄拖到屏幕任意角落（Z Fold 8 外屏 / 展开内屏各自独立记忆，展开默认偏右方便右手拇指）。
   - 点 `⚙` 只保留真正有用的选项：任意横滑开关、隐藏原生控制条、横滑灵敏度、宽度/大小缩放、**🔒 固定位置** + 一键 `靠左 / 居中 / 靠右`。

---

## 安卓端安装

- **狐猴 (Lemur) / Edge Canary / Kiwi 浏览器**：下载 [Releases](https://github.com/pomorlyk/apple-video-scrubber/releases) 中的 `apple-video-scrubber-chrome.zip`，在扩展页开启开发者模式导入。
- **Firefox + Tampermonkey / Via / X 浏览器**：直接安装 `dist/apple-video-scrubber.user.js`。

## 本地打包

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\build.ps1
```
