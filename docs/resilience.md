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
