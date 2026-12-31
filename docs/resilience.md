# SquadHub 本地开发日志

工作树 C:\Users\sunru\Documents\ChatGPT\squad_resilience_080，分支 dev/resilience-080，基线 master 64cc889（0.7.9）。原始 squad_dc 和独立 squad_design 不改动。src/screen.ts 是从主工作区复制的未提交版本（删除编码器动态缩放），不纳入本轮提交。node_modules 是指向原依赖目录的 junction，不在这里安装依赖。未读取或复制 .env.local。

## 基线
- npm.cmd test → pass 15, fail 0, skipped 3（.tools/baseline.log）
- npm.cmd run build → built in 3.77s，大包警告（.tools/build.log）
- server 下 go test -count=1 ./... → ok squadhub 5.746s, cmd/launcher 0.951s, internal/rooms 0.696s（.tools/go-test.log）
- server 下 go build -o ../.tools/hub.exe . 成功。Go 1.27.5，GOPROXY=off，复用原 .tools 下 go/bin、gopath、gocache。

## 路线
1. 频道长轮询失败时避免固定频率重试，恢复网络或手动重试时立刻刷新，保持语音。用本地 Hub、LiveKit、Chrome 从登录入口验收。
2. 处理共享声音切换和停止并发，保护麦克风，验证资源释放。
3. 回归私聊、音视频、存储，交付独立本地构建、限制和回滚步骤。

## 频道恢复
- 失败后 1.5–30 秒带随机偏移的指数退避。重试时直接读目录，避免等待 22 秒长轮询。恢复网络和点击重试共用入口，注销移除监听。防止旧请求覆盖新目录。
- npm.cmd run build → built in 2.89s。重建 Hub 后 node --test tests/channel-recovery.test.mjs → pass 1, fail 0, skipped 0, duration_ms 7926.6105（.tools/recovery.log）。随后改名 tests/channel-recovery.mjs 以免和默认测试并发占用 LiveKit 端口。HUB_BIN 设为本工作树 .tools/hub.exe 绝对路径，LIVEKIT_BIN 设为原 .tools/lkwin/livekit-server.exe。仅回环地址，临时账号，Chrome 合成设备，模拟 HTTP 503 与 online 事件。

## 音频采集与回归
- 3ca5188 后新增 WASAPI 采集编号、取消初始化、结束 Web Audio 轨。Rust 和 TS 需一同构建。npm.cmd test → pass 17, fail 0, skipped 3。cargo test --locked --offline -j 4 → 20 passed, 0 failed。音源编号与资源释放为模拟测试，未采集真实系统声音。
- SQUAD_OVERLOAD_SCREEN=1 node --test --test-concurrency=1 tests/channel-recovery.mjs tests/direct-chat.mjs tests/offline-inventory.mjs tests/overload.mjs → pass 4, fail 0, skipped 0, duration_ms 110133.8527。screen video muted; microphone and screen-share audio remained published and playing。合成压力和标签页音频，浏览器输出静音。详见 .tools/integration.log。
- 原 .tools/cargo、rustup、mingw64/bin；CARGO_PROFILE_DEV_DEBUG=0、CARGO_PROFILE_TEST_DEBUG=0。src-tauri 下设置 TAURI_CONFIG={"identifier":"dev.squadhub.resilience080","productName":"SquadHub Local QA"} 后 cargo build --locked --offline -j 4 → Finished dev profile in 45.28s。开发版独立应用标识，非安装包。

## 聊天、画质与原生客户端

- ffc5291 把封面提取纳入可取消的上传流程，视频慢编码期间重复按 Enter 不会额外发送，取消后保留草稿。node --test --test-concurrency=1 tests/chat-local.test.mjs tests/e2e.test.mjs → pass 2, fail 0, skipped 0, duration_ms 66811.5383（.tools/entry.log）。包括 5 MiB 点对点、离线文件、双路直播切换、聊天输入法、权限撤销与设备记忆。
- 519bb71 在独立树将原工作区行为作为默认，保留 Git 基线的编码器自动降档作为显式可选项。原文件逐字节副本为 .tools/screen-local-original.ts，原工作区未写入。开启后上行/编码受限会影响所有观看者，和单独观众的省流层是两个选项。未勾选时仍有 WebRTC 自身的拥塞控制。
- SQUAD_QUALITY=1 SQUAD_WEAK_VOICE=1 node --test tests/quality-network.test.mjs → pass 1, fail 0, skipped 0, duration_ms 97002.7763（.tools/weak.log）。Chrome 双端合成流、回环 UDP，240 kbps 限速时 RTT 233 ms，720→540→360，解除后 540→720，最后接收 718 行。额外丢包阶段主动丢弃 140 个上行数据报，音频继续解码 629280 采样，含 53575 隐藏丢失采样。存在损失，不能据此推断实机主观音质。
- dfcf6e8 增加可指定 SQUAD_DESKTOP_BIN 的桌面测试。node tests/desktop.mjs 在本机没有取得 WebView2 DevToolsActivePort，指定临时回环端口诊断仍 ECONNREFUSED（.tools/desktop.log），完整的托盘、二次启动和快捷键场景尚未复测。替代测试 tests/native-smoke.ps1 仅使用新实例窗口的 UI Automation，独立 WebView2 目录与临时账号，未用键盘或剪贴板。结果见 .tools/native.log。
- 最后一次 npm.cmd run build → built in 3.00s，主包 1062.79 kB，gzip 313.07 kB，仍有大包告警。npm.cmd test → pass 17, fail 0, skipped 3（需环境变量的用例另行运行）。cargo build --locked --offline -j 4 → Finished dev profile in 4.15s。server 下 go vet ./... 和 GOOS=darwin GOARCH=arm64 CGO_ENABLED=0 go build -o ../.tools/hub-darwin-arm64 . 均 exit 0。Mac 仅交叉编译。

## 开发包和复测

本机 release/QA-dfcf6e8/windows/squadhub.exe 与旁边的 WebView2Loader.dll 一起使用。server/hub.exe 是 Windows 本地测试服务，server/hub-darwin-arm64 为 Mac 服务。SHA256SUMS 逐文件校验。产物未签名，沿用 0.7.9 版本号，独立 QA 标识。不接入线上或生产升级链。LiveKit 使用原工作区现有二进制，不包含在包中。

从本工作树根目录运行下列 PowerShell 命令。仅用于本机回环测试，需先保证未运行 SquadHub 和 LiveKit。请在单独的 PowerShell 进程中执行以隔离环境变量。

```powershell
$base = (Resolve-Path ../squad_dc).Path
$env:Path = "$base\.tools\go\bin;$base\.tools\cargo\bin;$base\.tools\mingw64\bin;" + $env:Path
$env:GOPATH = "$base\.tools\gopath"
$env:GOCACHE = "$base\.tools\gocache"
$env:GOPROXY = "off"
$env:CARGO_HOME = "$base\.tools\cargo"
$env:RUSTUP_HOME = "$base\.tools\rustup"
$env:CARGO_PROFILE_DEV_DEBUG = "0"
$env:CARGO_PROFILE_TEST_DEBUG = "0"
$env:TAURI_CONFIG = '{"identifier":"dev.squadhub.resilience080","productName":"SquadHub Local QA"}'
$env:HUB_BIN = (Resolve-Path release/QA-dfcf6e8/server/hub.exe).Path
$env:LIVEKIT_BIN = "$base\.tools\lkwin\livekit-server.exe"
$env:SQUAD_DESKTOP_BIN = (Resolve-Path release/QA-dfcf6e8/windows/squadhub.exe).Path
& ./tests/native-smoke.ps1
$env:SQUAD_SOFTWARE_CAMERA = "1"
node --test --test-concurrency=1 tests/avatars.mjs tests/nicknames.mjs tests/game-status.mjs tests/member-capacity.mjs tests/voice-move.mjs tests/channel-recovery.mjs tests/chat-local.test.mjs tests/direct-chat.mjs tests/offline-inventory.mjs
```

## 回滚与交接

直接关闭 QA 客户端并使用原版本。master 的 64cc889 和原有未提交文件均保留，未迁移真实用户数据。需要重建旧代码可在主仓库另建工作树 git worktree add --detach ../squad_baseline_64cc889 64cc889。勿在主工作树覆盖 src/screen.ts。测试临时账号和 WebView2 数据位于被忽略的 .tools 子目录，不应随包复制。后续重点为真实耳机回声、混合显卡、Steam/Epic 前台游戏、Mac 运行和签名安装升级演练。

## 交付目录复验
- release/QA-dfcf6e8 下 SHA256SUMS 四项与 Get-FileHash 一致。squadhub.exe 为 f262b69cb0960d35f5db46cce7d7b3739a2eb401b09c1fc829b81db84c88fed3。原工作区 screen.ts 与 .tools/screen-local-original.ts 的 SHA256 均为 F86742C6BBA3B39431FB208551DB639680BC81853BDBC6BD7FC74853204DFCD1。
- 上述 tests/native-smoke.ps1 直接使用交付目录的 EXE，输出 Native isolated login and muted join passed / Native default and adaptive toggle passed / Native restart and muted rejoin passed（.tools/packaged.log）。
- 上述九项串行复测首次 pass 8, fail 1, skipped 0, duration_ms 171156.9415（.tools/matrix.log）。头像、昵称、游戏状态、频道恢复、私聊、附件、文件清单和语音移动成功。第九人正常加入、权限和开麦通过，最后播放合成画面时超时。对齐 e2e 的软件渲染设置并将观看者置前后，node --test tests/member-capacity.mjs → pass 1, fail 0, duration_ms 21078.9657（.tools/capacity-retest.log）。保留原 12 秒播放断言，再按渲染模式分别复验。

- 随后均单独运行 node --test tests/member-capacity.mjs。Chrome 内置模拟摄像头与默认渲染组合再次超时（.tools/capacity-default.log，34552.6149 ms），诊断显示超时时两页均没有 video 元素（.tools/capacity-diag.log），无法确认具体根因。只设置 SQUAD_SOFTWARE_CAMERA=1 后两次通过（.tools/capacity-software.log 21445.2383 ms，.tools/capacity-final.log 22185.8895 ms）。只设置 SQUAD_CANVAS_CAMERA=1，保留默认渲染并使用合成 640×360 画布作为摄像头，pass 1, fail 0, duration_ms 23700.1304（.tools/capacity-canvas.log）。两个开关均仅影响测试。未验证真实摄像头、多机或 16 人负载。
- 当前分支状态以 git status -sb、git log -10 --oneline 为准。dfcf6e8 后仅涉及测试与文档。恢复工作可在新 PowerShell 进程中使用上面环境变量；Git 位于用户目录下 .cache/codex-runtimes/codex-primary-runtime/dependencies/native/git/cmd/git.exe。提交使用进程级 git -c user.name=Codex -c user.email=codex@localhost commit，未修改 Git 配置。下一步优先在另一台 Windows 物理摄像头环境复核首次出帧和实际音频切换取消，之后进行 Mac 启动与隔离升级验收。

## 第二轮 · 可取消的登录和重连
- 续接 dev/resilience-080 的 0cbe054，已复核 QA-dfcf6e8 四个 SHA256 与原 master 64cc889、原 screen.ts。文件和进程仅使用本机隔离目录。
- 基线 node --test tests/connect-cancel.mjs 在等待“取消连接”时超时（.tools/connect-before.log）。手动登录和已保存登录新增取消，维护重连取消传递至 join、频道、语音及重试等待。凭据写入阶段不提供取消。保留同账号被顶下线时不自动抢回的规则。
- npm.cmd run build → built in 3.03s。server 下 go build -o ../.tools/hub2.exe .，设置 HUB_BIN 为该绝对路径，LIVEKIT_BIN 同上。node --test tests/connect-cancel.mjs → pass 1, fail 0, skipped 0, duration_ms 19349.9156（.tools/connect-after.log）。本机 Chrome 真实登录入口，模拟维护 boot 切换，挂起 API 后用户取消，正常恢复时关麦且保留文字草稿。
- 下一项为离线文件分块回执丢失后的安全续传，继续使用临时成员和回环 Hub。

## 第二轮 · 离线分块恢复
- 9394540 后，node --test tests/file-recovery.mjs 旧版在服务端已保存分块、回执丢失时等待投递成功超时（.tools/file-before.log）。现用 HEAD 核对总长和偏移再续传，下载仅在 206、范围与长度匹配后落盘，保留完整 SHA 校验。只对网络故障和有限临时状态重试 3 次，间隔 750/1500/3000 ms，用户暂停可打断等待，413 立即报错。初次创建请求和本地磁盘写入不自动重试。
- npm.cmd run build → built in 3.02s，重建 hub2.exe。node --test tests/file-recovery.mjs → pass 1, fail 0, skipped 0, duration_ms 22850.1426（.tools/file-after.log）。临时两段文件，首尾回执丢失、中间 502、范围下载中断、暂停、限额及连续 503 均通过。使用 Chrome 隔离存储。
- 下一步为文件列表错误恢复、搜索及长列表渲染。

## 第二轮 · 查找文件
- 4a40be1 后提取 FileInbox 与 useFileList，按收发、文件名、成员或昵称搜索，在所有已授权记录中筛选，首次仅渲染 40 条。延迟下次轮询到本次结束，离开页面会取消，失败时标示上次结果和重试。API 仍发送完整清单，分页仅减少 DOM 成本。
- npm.cmd run build → built in 3.05s。node --test tests/file-inbox.mjs → pass 1, fail 0, duration_ms 6470.1571。84 条模拟记录，首次及后续 503，搜索末页，筛选恢复。1176、820、390 像素宽均 overflow 0，搜索输入区分别为 618.47、295.81、309 像素（.tools/inbox.log）。node --test tests/file-recovery.mjs → pass 1, fail 0, duration_ms 22328.7634。
- 下一步检查隐私、跨账号本地文件缓存与升级边界，再制作本轮隔离构建。

## 第二轮 · 附件缓存隔离
- 中断后确认 HEAD e763a54，原 master 64cc889 和 screen.ts SHA256 未变。旧版模拟缓存复现 7 像素错图覆盖 42 像素原图。新键区分小队、成员、频道完整路径、消息时间和附件元数据，旧文件保留，归属不明的旧副本不再自动用于回放。不会给共享 Windows 用户提供文件系统级隔离。
- node --test tests/media-keys.test.mjs → pass 2。node --test tests/attachment-cache.mjs → pass 1, fail 0, duration_ms 10181.7827（.tools/attachment-after.log）。用同一隔离浏览器轮换临时账号。下一步优先按 Henry 21:16 新要求取消主播自动降分辨率，让观众独立适配。

## 第三轮 · 主播固定目标与独立订阅
- C:\Users\sunru\Documents\ChatGPT\squad_resilience_080，dev/resilience-080，49e0064 → fb86041。原 master 64cc889 仍仅 M src/screen.ts，SHA256 F86742C6BBA3B39431FB208551DB639680BC81853BDBC6BD7FC74853204DFCD1。旧 519bb71 的自动切档选项及阶梯测试已移除。遵循 Henry 21:16 要求。单层目标固定，双层由浏览器分配码率，拥塞或刚开播可能暂时只发低层，无法保证主层一直有帧。H.264 默认额外 360p 或 540p，最多 15 FPS。VP9/AV1 在此 SDK 的屏幕共享可能只有单空间层。没有多个可用层时不提供切换。
- node --test tests/quality.test.mjs → pass 4，含 16:9 与 16:10 共八档。SQUAD_QUALITY=1 SQUAD_WEAK_VOICE=1 node --test tests/quality-network.test.mjs → pass 1, fail 0, duration_ms 89042.6288（.tools/weak3.log）。本地 Chrome 真实 WebRTC、单层合成源 720p30，在 240 kbps 上行和 180 ms 附加往返延迟时，保持 maintain-resolution 和 scale 1。受限统计窗内解码 23 帧，语音收 881 包丢 96 包，RTT 217 ms。恢复窗解码 329 帧，末样本 24 FPS，丢音频包 0。额外丢包阶段解码 68 帧，音频收 589 丢 73。全程解码尺寸 1280×720。
- 设置 HUB_BIN 和 LIVEKIT_BIN 为本地绝对路径，node --test tests/viewer-network.mjs。初次中继被 ICE 直连绕过，已在测试浏览器隔离候选并强制检查媒体流量与丢包。临时 Hub、LiveKit、三页 Chrome 登录和点击开播、观看。合成画布与虚拟麦克风。4 Mbps 首测 pass 1, duration_ms 114438.5078（.tools/view3.log）。2 Mbps 复测 pass 1, duration_ms 82211.4487（.tools/view4.log）。Sol 独立下行 760 kbps，单向 +25 ms，队列约 100 ms，复测中继丢 677 包。Sol 自动从 720p 转为 360p，解除限速后第 34 号采样回到 720p。Luna 限速期始终 720p，双方音频计数和画面继续增长。Sol 手动省流再返回自动也通过。切换和探测需要时间，不能外推到真实跨区或硬件。
- npm.cmd run build → built in 27.96s（分块警告），server 下 go build -o ../.tools/hub3.exe .，npm.cmd test 无集成变量 → pass 15, fail 0, skipped 3。go vet ./... → exit=0，go test -count=1 ./... → ok squadhub 14.699s, cmd/launcher 3.479s, internal/rooms 2.449s。src-tauri 复用上文隔离标识，cargo test --locked --offline -j 4 → 20 passed，cargo build --locked --offline -j 4 → Finished dev 13.74s。GOOS=darwin GOARCH=arm64 CGO_ENABLED=0 go build → exit=0，仅交叉编译。release/QA-fb86041 四文件已核对 SHA256SUMS，Windows EXE 269559a72c5aa831d118328a77f6a74c636d6e11fef081644addd6bbda8c699f。下一步核对 .tools/regression3.log（PID 5116）及新包原生入口。关闭测试包即可退回原安装，保留 QA-dfcf6e8 仅供比较。

## 第四轮 · 房主盘点和交付包
- 7726197 是双观众测试提交。SQUAD_OVERLOAD_SCREEN=1，node --test --test-concurrency=1 tests/e2e.test.mjs tests/overload.mjs tests/attachment-cache.mjs tests/channel-recovery.mjs tests/chat-local.test.mjs tests/connect-cancel.mjs tests/direct-chat.mjs tests/file-inbox.mjs tests/file-recovery.mjs → pass 9, fail 0, skipped 0, duration_ms 293073.9877（.tools/regression3.log，fb86041 的 Hub）。首轮单独 e2e 等待无观众时主层满分辨率超时，真实统计仅发低层。改为先断言手选目标和有效发送尺寸，另由双观众测试验证主层。模拟过载只暂停目标视频，麦克风和共享音频保持播放，恢复后视频未自行开启。
- 8671c58 服务端按大小及行序分页，同大小和零字节文件保持顺序，旧版本仍按登记顺序。e32700f 房主可估算当页已核对文件大小。翻页刷新清空勾选，401/403 时清空清单，不开放下载或删除权限。只用临时目录、虚拟账号和合成文件。server 下 go test -run TestOfflineInventory -count=1 . → ok 5.401s。node --test tests/offline-inventory.mjs → pass 1, fail 0, duration_ms 15004.7278（.tools/inventoryUI4.log），含成员拒绝、分页、权限丢失、房主不能下载他人文件。
- npm.cmd run build → built in 17.17s，仍有大包警告。server 下 go build -o ../.tools/hub4.exe .，go vet ./... → exit=0，go test -count=1 ./... → ok squadhub 10.052s, cmd/launcher 0.493s, internal/rooms 0.185s，GOOS=darwin GOARCH=arm64 CGO_ENABLED=0 go build -o ../.tools/hub4-darwin-arm64 . → exit=0。src-tauri 下 cargo build --locked --offline -j 4 → Finished dev 19.75s。日志 .tools/{build4,go4,vet4,gotest4,mac4,desktop4}.log。
- 最新可运行 Windows 调试包 release\QA-e32700f\windows\squadhub.exe，保留旁边 WebView2Loader.dll。与 server\hub.exe 和 server\hub-darwin-arm64 共四个文件，见 release\QA-e32700f\SHA256SUMS。Windows SHA256 c787c1ca30f5c50072391bf547ce815376ea12ae2a10d41a6b6cf7b1c883606a，独立应用标识 dev.squadhub.resilience080。HUB_BIN 和 SQUAD_DESKTOP_BIN 指向此交付包，LIVEKIT_BIN 指向原开发工具，& ./tests/native-smoke.ps1 → Native isolated login and muted join passed / Native default and viewer layer toggle passed / Native restart and muted rejoin passed（.tools/packaged4.log）。应用版本号仍为 0.7.9，没有签名、发布、安装或生产升级。回退时退出本地 QA 客户端，使用原安装。若仅回退盘点功能，使用保留的 QA-fb86041。没有修改原目录的配置和数据。下一步核对 .tools/uplink4.log 双层上行实测。

## 恢复检查 · 双层上行
12 月 27 日 02:44 Vancouver 获 Henry 明确授权后恢复。dev/resilience-080 仍在 e32700f，原 master 64cc889 的 screen.ts 哈希未变。仅 docs/resilience.md、tests/viewer-network.mjs 两项暂停前修改。上次 HUB_BIN=release/QA-e32700f/server/hub.exe，SQUAD_SFU_UPLINK=1 node --test tests/viewer-network.mjs → pass 1, fail 0, duration_ms 57827.8306（.tools/uplink4.log，复核原日志，未重跑）。610 kbps 上行下 h 保持 2 Mbps 上限、30 FPS、缩放 1，q 400 kbps、15 FPS、缩放 2。浏览器报告 bandwidth，h 编码计数停在 176，q 从 102 到 355，两人均转 360p，音频计数持续增加。解除后采样 12 两人回到 720p，采样 16 主播 21 FPS。不能保证所有时刻均发送主层。下一步处理主层统计滞后与手选设置恢复。

## 12 月 27 日 · Windows QA-606c6a1 验收
- C:\Users\sunru\Documents\ChatGPT\squad_resilience_080，dev/resilience-080。交付基于 606c6a1，之后只有记录和交接。master 64cc889 的 M src/screen.ts 仍是 F86742C6BBA3B39431FB208551DB639680BC81853BDBC6BD7FC74853204DFCD1，squad_design 未改。无发布、推送、生产访问和用户数据迁移。
- 283aca5 保留上轮双层上行测试。9378906 对比同一发端相邻 RTP 帧计数，避免暂停主层时把残留的尺寸当作仍有主层画面。按 .tools/uplink4.log 每秒一行重放 h/q，20 行首行建立基线，19 行识别到省流层独自出帧。93cc9ee 本机按长宽比记住目标档位、主层码率和额外图层选择，无效值安全回退，不保存采集权限。node --test tests/quality.test.mjs → pass 6。node --test tests/share-choice.mjs → pass 1, duration_ms 13958.6934，单页、取消选择窗口、刷新和编码提示（.tools/share5.log）。上一版 QA-93cc9ee 原生重启也通过。
- 606c6a1 文件准备、等待接收、传输和下载期间阻止 Windows 客户端重启安装，点击再检查，安装中拒绝新文件。仅适用于文件传输面板，不覆盖聊天附件或外部安装器。node --test tests/update-activity.mjs 先复现 must not restart during a transfer，再 pass 1, duration_ms 3544.1027。使用真实 React 更新组件与模拟桌面接口，未发起真实下载和安装（.tools/gate-before.log、gate-after.log）。
- 低负载串行测试，HUB_BIN=.tools/hub6.exe、LIVEKIT_BIN=原开发工具下的本机 LiveKit，均为绝对路径。node --test tests/file-recovery.mjs → pass 1, duration_ms 27521.9479。SQUAD_TRANSFER_SMOKE=1 node --test tests/e2e.test.mjs → pass 1, duration_ms 16060.6559，直传 5 MiB 续传后服务端清单为空，继续离线投递成功（.tools/file6.log、direct6.log）。清除集成变量后 node --test --test-concurrency=1 tests/*.test.mjs → 17 passed, 0 failed, 3 skipped（.tools/unit6.log）。完整多路视频、私密频道媒体和弱网压测复用前一轮证据，未对最终包重复高负载测试。
- 构建使用 GOMAXPROCS=2，npm.cmd run build → built in 7.04s（Vite 大包提醒）。server 下 go build -o ../.tools/hub6.exe .，GOOS=darwin GOARCH=arm64 CGO_ENABLED=0 go build -o ../.tools/hub6-darwin-arm64 .。src-tauri 下用此前 TAURI_CONFIG 独立标识 dev.squadhub.resilience080，cargo build --locked --offline -j 1 → Finished dev 7.14s, exit=0。见 .tools/{build6,go6,mac6,desktop6}.log。Go、Rust 源码自上轮验证后无变化。
- 运行 release\QA-606c6a1\windows\squadhub.exe，保留同目录 WebView2Loader.dll。SHA256SUMS 包含四文件，Windows EXE c4491ab40c8c4c5366dc86e7d554448da480e125a887141816b91f35c64f4867。服务端另放 server 子目录。版本号保留 0.7.9，未签名的本地调试包。回退时关闭 QA 版，使用原安装。仅回退更新保护可使用 QA-93cc9ee，回退本次恢复后的代码用 QA-e32700f。均无需覆盖工作树。
- 后续优先对有授权的真实硬件测双层硬编码负载、长时恢复和跨区听感。暂未验证 Mac 实机、签名安装与生产升级。直播目标不保证物理带宽或强制浏览器持续发主层。
- 最终包入口：HUB_BIN 与 SQUAD_DESKTOP_BIN 指向 QA-606c6a1，& ./tests/native-smoke.ps1。第一次重启后 UI Automation 未找到复选框，已调整测试等待并先检查选择窗口按钮。不改应用代码。复测 exit 0（21.30s，.tools/packaged6b.log）输出 Native isolated login and muted join passed / Native default and viewer layer toggle passed / Native restart and muted rejoin passed / Native share dialog reopened / Native manual viewer layer preference restored。首次失败根因未完全确定。QA-e32700f、QA-93cc9ee、QA-606c6a1 各四项 SHA256 已重读核对，最终目录另有本地试用说明.txt。

## 12 月 27 日 · QA-45633dc 房主更新面板
- 工作树 C:\Users\sunru\Documents\ChatGPT\squad_resilience_080，dev/resilience-080，起点 d22bd01，应用提交 45633dc。原 master 64cc889 仍仅 M src/screen.ts，SHA256 F86742C6BBA3B39431FB208551DB639680BC81853BDBC6BD7FC74853204DFCD1。本阶段未改直播策略、服务器安装逻辑或生产设置。
- 房主打开「用户设置 → 本机」时，旧版每 4 秒轮询，超时为 8 秒，慢请求重叠。改为收到结果后再等 4 秒，错误后等 8、16、32 秒，提供手动重试，卸载中止读取。读取失败、启动实例、版本、期限、计划时间、语音人数、直播或传输状态变化会撤销旧确认。安装中不显示再次安装入口。保护基于最新收到的状态，不保证两次轮询之间活动没有变化。
- node --test tests/maintenance-panel.mjs → 修复前 .tools/panel-red.log 同时读取 2 次，预期 1 次。修复后 .tools/panel7b.log → pass 1, fail 0, duration_ms 4004.3996。使用模拟时钟和内存接口，验证慢读、退避、手动重试、确认撤销、模拟提交、版本切换、安装中与卸载取消。
- npm.cmd run build → built in 5.09s，有分块提醒。GOMAXPROCS=2，server 下 go build -o ../.tools/hub7.exe . 及 GOOS=darwin GOARCH=arm64 CGO_ENABLED=0 go build -o ../.tools/hub7-darwin-arm64 .，src-tauri 下 cargo build --locked --offline -j 1 → Finished dev 4.45s, exit 0。见 .tools/{build7,go7,mac7,desktop7}.log。Windows QA 标识 dev.squadhub.resilience080。三个可执行文件都检出本轮前端资源名 index-CnoaHloM.js。
- HUB_BIN 指向 release/QA-45633dc/server/hub.exe，LIVEKIT_BIN 指向原本地开发工具，node --test .tools/panel-entry7.mjs → pass 1, fail 0, duration_ms 10777.2257（.tools/entry7.log）。单页 Chrome、本地临时 Hub 与 LiveKit、虚拟账号。由登录进入房主设置，拦截管理接口模拟 503 和新直播。reads 3, posts 0。未真实触发安装。临时进程已退出。Windows 本轮仅构建与核对内嵌资源，原生登录和重启证据仍属 QA-606c6a1。
- 最新本地调试包 release\QA-45633dc\windows\squadhub.exe，保留同目录 WebView2Loader.dll。SHA256 135b7082a3d9b748f230898d8cd90072ebae53359364e19dde6a04038e0843b9。QA-45633dc 与 QA-606c6a1 各四项 SHA256SUMS 均复核。版本号仍为 0.7.9，没有签名或发布。退出 QA 后可回原安装，或用保留的 QA-606c6a1 比较，未迁移任何原始数据。

### 外部验收清单（待授权和设备，未执行）
1. Windows 真机用同一游戏场景，分别记录不开播、单层和双层各 10 分钟的帧时间 P95、编码器类型、GPU 编码负载、上行和语音断续。切出游戏再返回，检查悬浮窗、手动静音与观看恢复。
2. 在独立获准的跨区测试小队，用两个观众分别记录直连或中继、RTT、丢包和解码尺寸。先只限制一个下行，再单独限制主播上行，记录主层停发时间和恢复时间。核对手选目标不变，独立下行不应拖低另一名健康观众。
3. Mac ARM64 隔离测试机使用临时数据和测试启动器，挂载与卸载测试盘，验证存储提示、安装计划、活动变化撤销确认和重启后静音回房。用合成数据库快照检查失败回退，勿指向正式数据。
4. 签名升级仅在隔离 Windows 测试虚拟机和专用测试信任配置中验证。先快照，分别测试有效包、验签失败和断网，检查旧版可启动、文件传输阻止重启、重启后设置保留。不要用本 QA 调试包当安装器。
当前停点为本地验收完成，下一步依赖上述设备或授权。


## 声音控制与本机 RNNoise · QA-57a9e63

独立工作树 C:\Users\sunru\Documents\ChatGPT\squad_resilience_080，分支 dev/resilience-080。基线 6b86434，381b503 本机混音，ee973fc 语音门限和增益，57a9e63 本地 RNNoise（应用构建），43451ef Windows 自动验收。原 squad_dc master 64cc889 仍只有 M src/screen.ts，SHA256 F86742C6BBA3B39431FB208551DB639680BC81853BDBC6BD7FC74853204DFCD1。没有更改生产配置、直播策略、按住说话或 #8 离线清理。后两项及更新保护扩展暂缓。

- 默认沿用 LiveKit 基础麦克风。手动静音立即禁用处理轨，关闭输入门并清除历史。门限默认关闭，启用时初始 -42 dBFS，可调 -65 至 -15，关闭门限低 6 dB，保持 240 ms；增益 10% 至 200%，高峰软限幅。队友语音与共享音频按服务地址、当前账号、对端身份和来源分别记在本机。
- 高级模式默认关闭。48 kHz AudioWorklet 本机处理，加载同源固定 WASM 并校验 SHA-256。Chromium 可接受但忽略降噪约束变更，故重启同一设备采集并核实基础降噪已关闭，保留 AEC。切换时可能短暂中断。模型失败回基础模式，处理链失败时明确提示门限和增益失效。门限不是隐私开关，保密时请手动静音。
- @jitsi/rnnoise-wasm 0.2.1 原始文件与固定仓库一致，Xiph 9acc1e5 随源码的 15 组模型权重及偏置在二进制中逐组核对。BSD-3-Clause、Apache-2.0 与历史 MIT 说明、哈希及来源见 public/third-party/RNNoise-LICENSE.txt 和包内副本。无外部推理服务、API 费用或运行时第三方下载。网页由所连接的 Hub 提供静态文件。仅测试用公有领域 Dvortygirl 人声 https://commons.wikimedia.org/wiki/File:En-us-hello.ogg 。

### 隔离复测与实际输出

仅在隔离环境进行，使用仓库已有离线工具链、GOMAXPROCS=2、CARGO_PROFILE_DEV_DEBUG=0、TAURI_CONFIG='{"identifier":"dev.squadhub.resilience080","productName":"SquadHub Local QA"}'。先检查无冲突进程，不关闭其他用户程序。以下路径相对独立工作树。

1. npm.cmd run build → built in 2.97s（仍有 Vite 大块警告）。server 下 go build -o ../.tools/hub10.exe . → exit=0。日志 .tools/build10.log 和 go10.log。
2. HUB_BIN=.tools/hub10.exe，LIVEKIT_BIN=../squad_dc/.tools/lkwin/livekit-server.exe，均用绝对路径。node --test --test-concurrency=1 tests/audio-mix.mjs tests/mic-dsp.mjs tests/mic-room.mjs tests/rnnoise.mjs → .tools/audio10.log，tests 4, pass 4, fail 0, skipped 0, duration_ms 12960.6065。
   - Chrome 真实音频元素与模拟换轨事件中，语音 0.43、共享 0.27 静音、另一人 1.0，换轨及实例重建后保持隔离。44.1/48 kHz 离线音频检验字头、停顿、尾音、关门和限幅。44.1 kHz 起音峰 0.23958，稳态 0.24，关闭后 4.82e-7，极值 0.999。
   - 单 Chrome 合成设备，回环 LiveKit 临时账号，实际开麦、调增益、读取电平、注入损坏模型后回退、重新启用、手动静音再开、刷新默认不开麦、关闭 AI 恢复系统降噪及模拟创建音频节点失败。运行中 [采样率, 基础降噪, AEC] = [48000, false, true]。
   - 四秒离线样本 renderMs 62.7，相关系数 0.99447，估计处理延迟 20 ms，单一纯噪声段 -39.06 dB。非端到端延迟、实时 CPU 或真人听感测量。
3. server 下 GOOS=darwin GOARCH=arm64 CGO_ENABLED=0 go build -o ../.tools/hub10-darwin-arm64 . 和 src-tauri 下 cargo build --locked --offline -j 1 → .tools/mac10.log 与 desktop10.log 均 exit=0。release/QA-57a9e63 下 windows/squadhub.exe（未签名调试版，保留旁边 DLL）、server/hub.exe、server/hub-darwin-arm64 及许可。SHA256SUMS 已与源产物核对。两个 Hub 均包含原样 WASM。
4. SQUAD_DESKTOP_BIN 与 HUB_BIN 指向上述包的 Windows exe，LIVEKIT_BIN 同前，运行 ./tests/native-smoke.ps1 -AudioOnly → .tools/native10.log，Native isolated login and muted join passed，Native muted audio settings pass 0 / pass 1，退出码 0。首次脚本把开关识别为 CheckBox 失败，修正为查找 TogglePattern 后通过。真实 WebView2 使用临时配置，全程不开麦，确认开关默认关闭、100% 与 -42、重启保持开启选择且未开麦。测试进程已退出。

### 停点与回滚

本地交付后等待真人授权验收。先在 Windows 上用耳机和外放分别对比基础与 AI，轻声起音、句尾、键盘、双讲及回声；再热插拔 USB/蓝牙，切房和断线重连，双人确认静音无声、声音板与直播音量互不干扰，测量游戏帧时间和通话延迟。WebView2 实际采集与 WASM 运行、真实跨区、Mac 实机和签名升级均未验证。无需改动服务数据即可先点声音页恢复默认，队友本机音量单独重设。完整回滚时退出 QA 并改用保留的 release/QA-45633dc 配套客户端和 Hub。代码回溯可从 6b86434 另建工作树，不覆盖现有修改。


## 聊天工具 · QA-1ac6d37

工作树 C:\Users\sunru\Documents\ChatGPT\squad_resilience_080，分支 dev/resilience-080，从 1b5b13f 继续。eaa7285 搜索接口，271d5a5 搜索与引用定位，96b800d 表情复验和计费，1ac6d37 本机收藏和应用构建，5ffc78a 补充验收。原始 master 64cc889 仍仅 M src/screen.ts，SHA256 F86742C6BBA3B39431FB208551DB639680BC81853BDBC6BD7FC74853204DFCD1。未改语音、直播、用户数据或生产环境。

- 搜索当前文字频道或双人私聊。POST /api/channels/{channel}/messages/search 以请求体传查询词，每页重新认证并检查会话权限。复用 SQLite by_channel 索引，参数化 instr 和 lower，中文按字面匹配，ASCII 忽略大小写。1 至 80 字符，最多 20 命中，检查 500 条候选加一条探测下一页。稀疏结果可继续向前搜。只搜消息正文及附件配文，不索引附件内容。不另存历史副本。旧 Hub 不提供搜索接口。
- 原有 reply ID、同会话事务校验、动态预览、提醒和未读逻辑保留。搜索结果和引用可跳到目标消息并高亮，历史页复用 before=id+1。原文删除后不保留引用副本，附件过期仍沿用原消息的附件标识。
- 收藏使用本机 IndexedDB，按服务地址和当前账号隔离，每组最多 48 张，清理站点数据会丢失。仅处理用户在表情入口选取的静态 PNG、JPEG、WebP。输入 8 MiB、1200 万像素、单边 8192 上限，拒绝 GIF 和检测到的动画。客户端保留透明度，依次尝试 320、256、192、160 像素长边，超过 160 KiB 不发送。选用 PNG 以便离线 Go 标准库完整解码校验。新 Hub 针对 sticker 标记复查真实 PNG、动画块、尺寸、字节及权限，普通聊天图片的既有限额不变。
- 每次发送均按实际压缩字节计入现有 10 GB 滚动缓存。chat_media.object UNIQUE 且删除和淘汰都会清理独占文件，直接复用会误删。此版未做跨消息去重。后续若实施，先设计会话内引用表、事务计数、回收和旧版兼容迁移，禁止跨会话探测。删除本地收藏不会撤回消息。

### 实际验收

仅回环、临时数据和合成图片，日志在独立工作树 .tools 下。沿用上节离线工具链与隔离 QA 标识，Windows 调试版未签名。release/QA-1ac6d37 下 windows/squadhub.exe 与同目录 DLL、server/hub.exe、server/hub-darwin-arm64、RNNoise-LICENSE.txt 已逐项复核 SHA256SUMS。

1. npm.cmd run build → tsc 和 Vite 通过，大块警告仍在。server 下 go build -o ../.tools/hub11.exe .，GOOS=darwin GOARCH=arm64 CGO_ENABLED=0 go build -o ../.tools/hub11-darwin-arm64 . 和 src-tauri 下 cargo build --locked --offline -j 1 均 exit=0。build11.log、go11.log、mac11.log、desktop11.log。
2. server 下 go test -p 1 -parallel 1 -count=1 -v -run 'Test(Search|Sparse|Direct|Chat|ChannelMessages|Sticker|UnifiedMediaCache|MediaCache|OversizedUpload|Mention)' . → 12 PASS，ok squadhub 2.333s，chat-go11.log。go test -run '^TestChannelMentions$' . → ok squadhub 0.171s，mention11.log。覆盖撤权、房主私聊隔离、跨会话引用拒绝、附件预览、删除、稀疏分页、超限及无效图片、重复发送双份计费、单条删除不伤另一条、缩小临时配额后按原策略滚动和迁移。
3. 指定 HUB_BIN、SQUAD_DESKTOP_BIN 为包内 Windows 程序绝对路径，LIVEKIT_BIN 为 ../squad_dc/.tools/lkwin/livekit-server.exe 绝对路径。node --test tests/chat-tools.mjs → chat-package11.log，pass 1 fail 0 skipped 0，9067.6322 ms。Chrome 回环 17489，56 条中文消息第三页定位、引用跳转、原文删除、私聊搜索与第三人 404。合成 PNG 1227786 字节 → 100001 字节，192×144，透明像素 alpha=0。JPEG/WebP 导入、GIF 和超尺寸拒绝、刷新恢复、改名、发送前零上传、503 重试、删除收藏后另一临时账号仍可下载。
4. ./tests/native-smoke.ps1 -ChatOnly → native11.log，Native isolated login and muted join passed，Native Chinese search passed，Native local sticker picker passed，退出码 0。Windows WebView2 实际入房、发合成文字、搜索定位、开关面板；未操作系统选图器。测试 Hub、LiveKit 与客户端已退出。

### 停点和回滚

未验证 Mac 实机、真实旧客户端组合、生产规模库性能、签名升级或用户真实图片。后续可先在隔离环境测 Windows 原生选图与历史版本互通。回滚时退出 QA，改用保留的 release/QA-57a9e63 配套程序，无数据库迁移，不清理浏览器数据。代码可从 1b5b13f 另建工作树，勿覆盖现有工作。

## 文件传输记录

文件页在发送框下显示本机近期传输。每个服务器、账号组合保留最近 100 条，默认显示 4 条。记录不上传，不复制文件内容。浏览器本地存储中保存文件名、成员、大小、时间、方式和结果。Windows 接收成功后还会保存本地文件路径，便于打开所在目录。删除单条记录不会删除文件。重发要求重新选取文件，并核对文件名和大小。

直传发送成功只认对端校验、关闭文件后发来的 saved 回执。结束标记丢失后取消显示未收到回执。发送或接收中途异常退出后遗留的记录显示结果未确认。离线投递只表明已上传到服务器。交给浏览器下载时不显示校验成功。无法补回旧版客户端没有保存的历史。

隔离验收覆盖 5 MiB 断点直传、离线投递、回执缺失、双方历史、重载、重选、取消、删除、390 像素宽度和离线上传下载重试。Windows 目录打开命令仅测试拒绝非本地路径，未实际打开资源管理器。独立开发包采用 QA 标识，未部署到正式更新渠道。
