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
