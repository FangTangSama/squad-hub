# SquadHub 交接说明（2026-12-24）

本次改造直接在主开发目录 `squad_dc` 完成，未新建分叉目录，也未触碰任何密钥文件、发版配置或 `Cargo.lock`。完整改造前备份保留在 `.tools\backup-before-ali-20261224`。

## 本轮已合入与实现（开发版）

1. **双分支合龙（Shell v2 + 6 套皮肤 ∩ `squad_dc` 全部新业务）**
   - 将 `squad_design` 的 Shell v2 布局与 6 套皮肤（Obsidian / Tactical Studio / Darkroom / Atelier / Signal / Nebula）完整合入 `squad_dc/src/`（新增 `themes.ts`、`theme.css`、`shell.css`、`resize.tsx`，合并 `style.css`、`lobby.css`、`channels.css`、`controls.css`、`art.tsx`、`account.tsx`、`main.tsx`、`lobby.tsx`、`options.tsx`）。
   - 完整保留 `squad_dc` 既有业务与全部后端/测试：一对一私聊、8 至 16 成员扩容、Steam/Epic 手动扫描与战网/拳头游戏识别、游戏状态分享、自定义头像与昵称、跨语音房拖人、房主成员与存储盘管理、离线文件只读清单、服务端视频过载保护，并将新增面板样式统一对齐到 `theme.css` 变量（含浅色 `Atelier`）。

2. **Windows 原生说话悬浮窗 2.0（`src-tauri/src/overlay.rs` + `src/speakers.ts` + `src/session.ts` + `src/options.tsx`）**
   - 维持纯 Win32 GDI 独立置顶穿透窗口架构（`WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TOPMOST`，无 WebView、无游戏注入、无全局输入钩子、无轮询）。
   - `speaker_overlay(app, names, style)` 新增可选参数 `style`（`Option<serde_json::Value>`，不传时 100% 向后兼容旧调用）：
     - `corner`: `"top-left" | "top-right" | "bottom-left" | "bottom-right"`（底角按 `rcWork` 避开任务栏）
     - `opacity`: `u8`（钳制 `110..=255`，前端偏好 `50%..=100%` 映射到 `128..=255`）
     - `bg`, `border`, `accent`, `ink`, `muted`: Win32 `COLORREF` (`0x00BBGGRR`，按当前皮肤自动同步)
     - `selfStatus`: `null | "mic" | "muted" | "deaf"`（可选在顶部显示紧凑自身开麦 / 已闭麦 / 已关耳机状态行）
   - 绘制升级为 DPI 缩放圆角卡片（`CreateRoundRectRgn` + `SetWindowRgn` + 1px `RoundRect` 描边），全部 GDI 句柄显式释放。

3. **自定义声音板 + 4 组音效全局热键**
   - **Go 后端**（`server/soundboard.go`、`server/soundboard_test.go`、`server/main.go`）：
     - SQLite 幂等建表 `soundboard_clips(id, name, board_name, mime, size, sha256, file_name, created_by, created_at)`。
     - 音频存小队存储盘，文件名 `sound-<id>.<ext>`，临时文件 + `Sync` + `os.Rename` 原子落盘；严格限制 `1..=524288` 字节（512 KiB），按魔数识别 MP3 / OGG / WAV / WEBM（不信客户端后缀与 Content-Type）。
     - REST 契约：
       - `GET /api/soundboard` -> `{ clips: [{ id, name, boardName, mime, size, sha256, createdBy, createdAt }] }`
       - `POST /api/soundboard` (`multipart/form-data`: `file`, `name`, optional `boardName`) -> `201 { clip }`
       - `GET /api/soundboard/{id}/audio` -> 二进制音频，附 `ETag: "<sha256>"`（支持 `If-None-Match` 304）、`Cache-Control: private, max-age=31536000, immutable`、`X-Content-Type-Options: nosniff`
       - `PATCH /api/soundboard/{id}` -> 仅上传者、房主或管理员可重命名
       - `DELETE /api/soundboard/{id}` -> 仅上传者、房主或管理员可删库并删文件，返回 `204`
   - **前端与热键**（`src/board.ts`、`src/room.ts`、`src/channels.tsx`、`src/keys.ts`、`src/options.tsx`）：
     - 保留原有 8 个内置合成音效（`squadhub-pads-v1`）与 1200ms 冷却。
     - 新增自定义音效广播 topic `squadhub-custom-pad-v1`（仅传 clip `id`），接收端按 `id:sha256` 缓存解码后的 `AudioBuffer`，走统一 `GainNode` 受耳机静音与音量滑块控制；前端上传前校验 ≤ 512 KiB、格式与时长 ≤ 5.5s，支持本地试听、重命名与删除。
     - `src/keys.ts` 新增 4 组可选音效热键槽 `pad1`..`pad4`（默认空），可在「用户设置 → 快捷键」绑定内置或自定义音效，在游戏内直接按热键公放。

4. **UI 动效与中文排版精修（前端）**
   - 清理 `style.css` / `lobby.css` / `channels.css` / `shell.css` 中对中文标题套用的负字距，正文基础行高调至 `1.65`。
   - `themes.ts` 封装 `withViewTransition`（自动降级并尊重 `prefers-reduced-motion` 与应用内 `.reduce`），用于切主视图与切 6 套皮肤。
   - `shell.css` 增加 `50ms` 错峰轻滑入场动画（列表与面板，支持减少动态关闭）。
   - `lobby.tsx` 的 `Bars` 改为由 LiveKit `participant.audioLevel` 实时平滑驱动，替代原固定循环假波形。

## 明确未做（按用户确认排除）

- 未添加鼠标侧键按住说话（PTT）与低层鼠标钩子。
- 未添加 WASM RNNoise 降噪。
- 未添加一键「召集队友 / 摇人」通知与快捷状态按钮。

## 本地验证命令

使用项目自带 `.tools` 工具链（Go 1.27.5、Cargo 1.100.1、Node 24.22.3）：

```powershell
$root = (Get-Location).Path
$env:PATH = "$root\.tools\go\bin;$root\.tools\cargo\bin;$root\.tools\mingw64\bin;$env:PATH"
$env:CARGO_HOME = "$root\.tools\cargo"
$env:RUSTUP_HOME = "$root\.tools\rustup"
$env:GOPATH = "$root\.tools\gopath"
$env:GOCACHE = "$root\.tools\gocache"

npm run build
Push-Location server; go test ./...; Pop-Location
cargo test --locked --offline --manifest-path src-tauri/Cargo.toml
node --test tests/chat-local.test.mjs tests/chat-text.test.mjs tests/games.test.mjs tests/speakers.test.mjs tests/quality.test.mjs
```

## 待真机与后续验证

- 真实游戏前台下的 Win32 圆角浮窗 2.0 四角定位、主题切换联动与自麦状态灯目视验收（`SQUAD_OVERLAY_TEST=1` / 实战游戏）。
- 真人多端同房测试自定义声音板上传、缓存命中、全局热键公放与权限删除。
- 若需回滚本次全部改动，可直接用 `.tools\backup-before-ali-20261224` 覆盖还原。

## 0.7.0 Follow-Up (2026-12-25)

Built and shipped on top of `0.6.0` in `squad_dc`:

1. **Built-in Default Server Address (Local Build-Time Env)**
   - `.env.local` (gitignored via `*.local`) sets `VITE_DEFAULT_SERVER` so compiled desktop builds pre-fill the fixed hub address without committing the host into git or `SquadHub-Source.zip`.
   - `src/device.ts` (`defaultServer`), `src/account.tsx` (pre-filled editable URL input + `autoFocus` on key input), `src/updates.tsx` (auto-checks `/updates/latest.json` even before first sign-in or after `forgetLogin`).
2. **Unified 10 GiB Rolling Media Cache Pool (Go Backend)**
   - `server/media_cache.go`, `server/main.go` (`MediaCacheGiB`, default `10`), `server/chat.go`, `server/chat_media.go`, `server/files.go`, `server/storage_status.go`.
   - Covers public chat media, DM chat media, and completed offline `files`; excludes `messages`, avatars, and `soundboard_clips`.
   - Evicts oldest FIFO across the unified pool when total bytes exceed the limit, removing blobs and video posters from `Storage`, setting `chat_media.expired = 1`, and returning `410 Gone` while preserving text messages permanently.
   - `GET /api/storage-status` adds `mediaCacheUsed` and `mediaCacheLimit`.
3. **Video Preview Posters & Chat Drag-and-Drop**
   - `src/chatMedia.tsx` (`captureVideoPoster`), `src/chat.tsx` (drag-and-drop overlay ignoring `application/x-hubspace-member` + video poster upload), `server/chat_media.go` (optional `poster` part ≤ 256 KiB + `duration`, `GET /api/channels/{channel}/messages/{message}/poster`).
4. **Windows Persistent Local Media Cache & Expired Placeholder**
   - `src-tauri/src/media_cache.rs` + `src-tauri/src/main.rs`: zero-copy raw binary IPC (`media_cache_has`, `media_cache_read`, `media_cache_write`, `media_cache_stats`, `media_cache_clear`, `media_cache_open`) storing viewed/played media under `%LOCALAPPDATA%\dev.squadhub.desktop\media-cache\` (no Cargo dependency changes).
   - `src/mediaCache.ts`, `src/chatMedia.tsx`, `src/options.tsx`: checks local cache before server so previously viewed/played items stay viewable after server eviction, and renders a clean expired card (`文件已过期`) when neither server nor local copy exists.
5. **Stream Quality Fix & Clean 16:9 / 16:10 Resolution Snapping**
   - `src/quality.ts`, `src/screen.ts`, `src/room.ts`, `tests/quality.test.mjs`: fixed VFR desktop capture false `lowFps` downgrades to 360p, relaxed 60 fps frame-pacing jitter gate (`700000 / fps`), added 5-sample GCC warmup grace and static-screen recovery, and added `screenAspect()` snapping (`16:9` -> `2560/1920/1280/960/640`, `16:10` -> `2304/1728/1152/864/576`).

## 0.7.1 Follow-Up (2026-12-25)

- **Categorized Local Media Storage Manager**:
  - `src-tauri/src/media_cache.rs`: upgraded to 1-or-2-segment Unicode-safe relative cache keys (`<folder>/<messageId>_<filename>`), percent-decoded `x-cache-key` header, Windows reserved-name validation, per-folder stats breakdown (`folders: [{ name, files, bytes }]`), `media_cache_open(folder?: string)` opening either the root `media-cache` folder or a specific channel/DM subfolder in Explorer, and recursive 1-level clear.
  - `src/mediaCache.ts`, `src/chatMedia.tsx`, `src/chat.tsx`, `src/options.tsx`, `src/channels.css`: stores cached images/videos into human-readable folders (`频道 - <name>` / `私聊 - <member>`) with original extensions, keeps tiny video posters under `_posters/`, preserves backward-compatible read fallback to `0.7.0` flat keys, and displays per-folder cache usage + quick Explorer open buttons in「用户设置 → 本机 → 本机媒体存储管理」.

## 0.7.2 Follow-Up (2026-12-25)

- **Publisher Full-Resolution Lock + Per-Subscriber LiveKit Simulcast & Dynacast**:
  - `src/screen.ts`, `src/quality.ts`, `src/main.tsx`, `tests/quality.test.mjs`: stopped forced publisher-side resolution downgrades to 360p; publisher stays locked at the chosen full resolution (snapped to clean 16:9 / 16:10 width) with WebRTC native ABR (`degradationPreference: 'maintain-resolution'`). Top stream bar now displays live primary-layer telemetry (`width×height · fps · Mbps`), and `readStats()` selects the highest-resolution active `outbound-rtp` simulcast layer.
  - `src/room.ts`, `src/lobby.tsx`, `src/shell.css`: enabled `dynacast: true` on `Voice.room` and `simulcast: true` with a single low-bandwidth fallback `VideoPreset` (`540p30 @ 1.5 Mbps`, or `360p30` for 720p shares) on `ScreenShare`. Slow viewers drop independently via LiveKit SFU without degrading the publisher or healthy viewers, and `dynacast` pauses the low layer when all viewers watch high quality. Added a per-viewer `原画 · 自动` / `省流` toggle pill in `Player` overlay (`setWatchQuality`).

## 0.7.3 – 0.7.6 Follow-Up (2026-12-25)

- **Settings & Sidebar CSS Alignment (`0.7.3`)**: fixed inline label wrapping/misalignment in `.gameList` and `.roleSettings`, refined secondary/disabled button contrast on dark themes, and allowed `.clientUpdate button` text to wrap cleanly in narrow sidebars.
- **Zero-Copy Native Capture & Encoder Telemetry (`0.7.4`–`0.7.6`)**:
  - `src/screen.ts`: removed JS main-thread `MediaStreamTrackProcessor` / `MediaStreamTrackGenerator` frame-pumping wrapper so raw DXGI/WGC `MediaStreamTrack` feeds WebRTC directly without GPU-to-CPU copy. Added `encoder` (`encoderImplementation`) and `hardware` detection to `StreamTelemetry`.
  - `src/room.ts`, `src/main.tsx`, `src/options.tsx`: defaulted screen sharing to pure single-layer hardware H.264 (`simulcast: false`, `dynacast: false`) with an optional unchecked 540p simulcast toggle; removed the unused `直播优先` placeholder from device settings; added native `16:10` presets (`1600p60 / 1200p60 / 800p30`) alongside `16:9` (`1440p60 / 1080p60 / 720p30`), omitting `width`/`height` caps on `getDisplayMedia` whenever the selected tier matches or exceeds the monitor's physical height so Chromium WGC bypasses single-threaded CPU `libyuv` downscaling (`2560×1600 -> 2304×1440` had pegged `msedgewebview2` at 93% CPU and capped capture at 24 FPS).

## 0.7.7 – 0.7.9 Follow-Up (2026-12-25)

- **Codec Selector, 2K30 Preset & DPI Tolerance (`0.7.7`–`0.7.8`)**:
  - `src/room.ts`, `src/main.tsx`: added persisted video codec selector (`H.264` / `AV1` / `VP9`) in the Share modal, added `1600p30` / `1440p30` (`12 Mbps`) presets for low-CPU 2K30 streaming on Hybrid GPU laptops, and added `height + 32 >= physicalH` DPI rounding tolerance for `nativeCapture` (fixes `1067 * 1.5 = 1601` vs `1600` on 150% DPI displays).
- **WASAPI Self-Audio Exclusion Fix, Per-App Audio Discovery & Live Switcher (`0.7.9`)**:
  - **Root cause verified on Windows 11 24H2 (`26100.4351`)**: `PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE` does not exclude a Chromium/WebView2 `AudioService` child two hops below the Tauri host (`squadhub.exe -> msedgewebview2.exe browser -> AudioService`, measured `-37.2 dB` full leak when targeting host vs `-240.0 dB` / `0.00000` digital silence when targeting the WebView2 browser process 1 hop above `AudioService`).
  - `src-tauri/src/audio.rs`, `src-tauri/Cargo.toml`: added `Win32_System_Diagnostics_ToolHelp`; `self_exclude_target()` now resolves our own WebView2 browser child process (`msedgewebview2.exe`) for self-audio exclusion; `audio_windows()` now merges active/recent `IAudioSessionManager2` render sessions with visible windows, resolves UWP `ApplicationFrameHost.exe` child PIDs, maps `steamwebhelper.exe -> steam.exe`, steps browser `AudioService` sessions 1 hop up to their browser parent, filters system/overlay clutter, and ranks actively playing apps first (`[正在出声]`).
  - `src/room.ts`, `src/main.tsx`, `src/lobby.css`: added `Voice.switchShareAudio(nextPid)` and an inline `.streamAudioPick` selector on the live stream bar so Windows desktop streamers can hot-swap between system audio (excluding SquadHub), a specific application, or muted without interrupting video.
  - Verification: `cargo test --locked --offline` (`19/19`), `npm test` (`14/14`), `npm run build` (`0 errors`), `go test -count=1 ./...` (`all ok`).
