# SquadHub 0.2.0 试用版

2 至 8 人私有语音、屏幕共享与文件传输。整队共用一个频道，每位成员用独立密钥登录，默认关闭麦克风。同一成员再次连接会顶掉旧连接。

## Mac mini M4 上线

发行包适用 Apple Silicon 和 macOS 15 或更高版本。包括 Go 服务、网页客户端、LiveKit 1.14.0 和三个启动脚本。Mac 上无需编译、Docker 或 Redis。客户端机器和 Mac mini 需要登录 Tailscale。

1. 解压 Mac 服务包，放到当前用户的固定目录。打开 Tailscale，复制 Mac mini 的 100.x IPv4。确认其他成员能访问这台 Mac。无需在路由器做公网端口映射。
2. 运行 `Setup.command`。填 Mac 的 Tailscale 地址和 2 至 8 个不同昵称，用英文逗号隔开。存储位置输入已存在的完整文件夹路径，例如 `/Volumes/Squad SSD`，空格保持原样，无需加引号。留空会用内置盘。脚本会在该目录创建 SquadHubFiles。
3. 第一次建议先运行 `Start.command`，保持终端窗口打开。浏览器访问 `http://127.0.0.1:7460` 可以检查登录页。正式使用时先停止手动进程，再运行 `InstallLogin.command`，由 launchd 在**该用户登录后**启动和重启服务。两种方式不要同时运行。外接盘如遇系统权限请求，只允许选定存储位置。让 Mac 保持联网并避免系统自动睡眠。
4. 在 Mac 终端查看 `tailscale serve status`，确认 443 的根路径没有被其他服务占用，再运行下面的命令。若找不到 tailscale，可以用 Tailscale 客户端提供的命令行工具路径。首次启用 HTTPS 时按 Tailscale 的授权提示操作。

```sh
tailscale serve --bg http://127.0.0.1:7460
```

5. 复制输出的完整 HTTPS 地址给队友。只开放小队需要的端口，HTTPS 和 WebSocket 信令使用 TCP 443，LiveKit 媒体在 Tailscale 网络内使用 UDP 7882，备用 TCP 7881。把 macOS 防火墙和 Tailscale 授权范围限制在小队设备。不要启用 Funnel。若能看到登录页却进不了房，先确认 7882 可达、配置中的 Tailscale IP 正确、LiveKit 在运行。
6. 在 Finder 按 Command + Shift + G，打开 `~/Library/Application Support/SquadHub`。用文本编辑器查看 hub.json，单独发给每个人 Members 下面属于自己的值。**不要分享整个配置、截图、数据库或 livekit.yaml**。文件访问链接有效 4 小时，持有者在可访问服务的网络中可读取该文件。服务端管理员可以访问磁盘上的内容。
7. 用独立设备登录并测试两人开麦、窗口共享与文件收发。检查 `tailscale status` 中和 M4 的连接是 direct 还是 relay。跨地区或中继路径需要单独实测。仅共享 Mac 节点不能保证队友之间可直连。

个人免费网络目前最多 6 个用户。7 至 8 人可共享 Mac 节点，或使用能容纳全员的方案。参考 [Tailscale 套餐](https://tailscale.com/pricing)、[节点共享](https://tailscale.com/docs/features/sharing)、[Serve](https://tailscale.com/docs/reference/tailscale-cli/serve)、[LiveKit 媒体端口](https://docs.livekit.io/transport/self-hosting/ports-firewall/)。

### 维护

* 手动模式用 Control + C 停止。登录自启动日志在 `~/Library/Application Support/SquadHub/service.log`。登录项保存在 `~/Library/LaunchAgents/dev.squadhub.host.plist`。若要停用，运行下方命令，再用 Finder 将这一个 plist 移出 LaunchAgents 文件夹。升级前同样先停旧服务，保留 hub.json、livekit.yaml、hub.db 及存储盘，使用新包的 InstallLogin.command 安装新版程序。
* 如果 M4 的 Tailscale IP 变化，同步更新 livekit.yaml 中 node_ip 和 ips.includes 两处地址后重启。重启 Mac 后还要检查用户登录、虚拟网络和外接盘。磁盘标记缺失会阻止文件读写，语音仍可运行。不要手工删除标记。
* 本版本没有自动过期或垃圾回收，离线文件和未完成上传会占用存储。预留空间并定期查看磁盘。改成员密钥后需要重启业务服务，撤销已有连接还需重启 LiveKit。首版没有远程管理端口。
* 包未做开发者签名或 Apple 公证。仅在信任来源且校验通过后运行。Mac 和 Windows 的系统安全策略可能拦截未签名程序。请保留系统保护设置。

```sh
launchctl bootout "gui/$(id -u)" "$HOME/Library/LaunchAgents/dev.squadhub.host.plist"
```

## 队友使用

* Windows 11 x64 解压后保留 WebView2Loader.dll 和 SquadHub.exe 在同一目录。运行 EXE，首次填写 HTTPS 地址和个人密钥。macOS 可先用 Chrome 或 Edge 打开同一个地址，桌面客户端源码也在项目中。
* 默认勾选“记住此设备”，成功进入后保存最近一组地址和密钥。下次启动或刷新会自动加入，麦克风默认关闭。主动离开后可点“重新加入”。网络错误保留记忆，密钥失效会要求重新输入。浏览器如果限制自动播放，点一下“启用声音”。
* Windows 桌面版使用当前系统账户的 DPAPI 保护登录记录。网页和非 Windows 版本使用 Web Crypto 与 IndexedDB。登录记录只在本机当前应用或浏览器配置中生效。能操作同一用户环境的人也能使用已保存的登录。共用电脑请取消勾选，或打开左下角齿轮，进入“本机”，点“忘记此设备”并确认。这不会吊销服务器上的成员密钥。
* 用左侧铃铛快速静音提示音。用户设置可调提示音量、试听，分别开关进退频道、麦克风和耳机、直播和文件提示。“本机”页可减少动画。点击队友头像调整人声与游戏音量，或选择发送文件。
* 桌面快捷键用 Ctrl + Shift + M 开关麦克风，Ctrl + Shift + D 开关耳机。Mac 用 Command 替换 Ctrl。需要按住说话时，在快捷键面板启用 F8。静音耳机不会关麦。浏览器没有全局按键。
* 点击共享画面，选择 1440p60、1080p60 或 720p30，可以调高到 25 Mbps。Windows 原生采集在“声音来源”中选游戏窗口，再在系统选择框中选同一游戏画面。WASAPI 采集游戏进程及子进程，同进程其他窗口可能一起出声。选择“跟随系统窗口选择”时取决于浏览器和 WebView 支持，无法获取声音会提示仅画面。建议先与队友确认声音，再开始游戏。
* 点击成员旁的“观看直播”切换画面。人声和游戏音量分别调节。当前只订阅所选成员的一路视频和游戏声，其他队友人声保持订阅。悬停画面可以查看播放分辨率、帧率和码率。
* 文件传输按频道在线状态判断。在线时对方需要点接收并选保存位置。双方在线但无法建直连时不会自动转存，收件人退出房间后再选择文件可走离线投递。离线时确认后存入服务器，仅发送方和收件人能在文件列表中看到。文件内容不通过 LiveKit 数据消息传输。
* 续传时发送方重选同一个源文件，接收方选择已有的未完成文件。应用会比较已存部分的 SHA-256，再从已有长度继续。大文件需要预读校验，实际吞吐取决于网络和磁盘。网页直传接收需浏览器提供文件保存接口，网页意外退出时部分写入可能尚未提交。桌面客户端直接分块写盘。
* MP4、M4V、WebM 和 MOV 会显示播放按钮，能否播放取决于设备解码支持。服务器提供 HTTP Range，不自动转码。文件传输还没有智能带宽调度，游戏时如果延迟上升可暂停传输。

## 容量与已知边界

按 M4 上行 400 Mbps 规划。8 人每人只看一路 25 Mbps，服务器视频出站约 200 Mbps，未计音频、网络封装、丢包重传和离线下载。8 人都开播时服务器还需接收约 200 Mbps 视频。实际吞吐和跨区延迟未测。视频编码、解码和拥塞控制交给 WebRTC，指定码率和帧率都是上限，未锁定硬件编码器。未实测游戏帧时间、后台资源占用和极端弱网。

直传使用独立 WebRTC DataChannel，只使用本机可见的 ICE 候选地址，不配置公共 STUN 或 TURN。浏览器隐私设置、网络隔离及跨 NAT 可能让直连失败。房间服务必须在线才能交换邀请。LiveKit 单节点由 Mac 托管，未额外启用媒体端到端加密。此版本不面向公网暴露。

## 源码与复测

仓库包含 React + TypeScript 界面、Tauri 2 桌面层、Windows WASAPI 原生插件、Go + SQLite 服务和测试。使用 Node.js 24、Go 1.26 以上及 Rust 稳定版。按 [Tauri 桌面开发依赖](https://v2.tauri.app/start/prerequisites/) 准备对应系统的编译环境。

```sh
npm ci
npm run build
cd server
go test ./...
go vet ./...
CGO_ENABLED=0 GOOS=darwin GOARCH=arm64 go build -trimpath -o ../squadhub .
cd ..
npm run bundle
```

先构建前端再构建服务端，网页资源会嵌入二进制。在 macOS 上可运行 `npm run bundle -- --bundles dmg` 构建 Mac 桌面端。端到端测试需要本机 Chrome，项目下的 .tools 临时目录，以及指向当前平台二进制的 HUB_BIN 和 LIVEKIT_BIN 环境变量。运行 `npm test`。未设变量时该测试会跳过。默认占用回环 17460、7880、7881 和 7882。

已在 Windows 上完成 Go 测试、DPAPI 测试和三浏览器联调。浏览器联调包含自动登录、断网后重试、失效密钥清除、忘记设备、提示音开关和原有音视频及文件传输。测试使用合成画面、模拟音频和浏览器私有文件系统。Mac 服务端已交叉编译，尚未在真机运行。
