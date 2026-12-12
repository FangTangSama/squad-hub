# SquadHub 0.4.1

供 2 至 8 人小队使用，支持文字聊天、多个语音房、私密频道、声音板、屏幕或摄像头直播和文件传输。每人使用独立密钥，进入语音时默认关麦。同一成员再次登录会顶掉旧连接。

**已有小队先升级 Mac，再更新客户端。** 0.4.0 首次引入 Mac 启动器和 Windows 桌面更新器，也包含此前未单独发布的直播画质分档。只用网页的队友无需安装程序。全新部署请直接看下文「Mac mini M4 上线」。版本计划见 [ROADMAP.md](ROADMAP.md)。

## 0.4.1 新功能

**从 0.4.0 过渡**。房主可以直接上传 0.4.1 更新包，无需更换启动器。这一次由旧服务安排安装，需要全员退出或房主确认立即更新。Windows 0.4.0 可在应用内点按升级。网页用户刷新一次。机主若还在用 0.3.x，请直接按下文迁移到 0.4.1。

* **Mac 自动更新**。从 0.4.1 开始，房主上传后机主无需操作。仅文字聊天和托盘挂机不再阻挡安装。有人在语音房、直播或传输文件时暂缓安装。房主可随时在「用户设置 → 本机 → Mac 服务端」确认立即更新。

* **最小化到托盘**。语音、直播、快捷键及小队连接继续工作。左键点托盘图标或再次打开 SquadHub，回到原来的窗口和频道。右键菜单可打开或退出。点窗口关闭按钮仍然退出。最小化不会退出语音房，想让服务器尽快更新时请先挂断。
* **成员信号格**。头像右下角的三格、两格、一格对应 LiveKit 报告的优秀、良好、较差。灰色表示还没有质量数据，红色短点表示连接丢失。同语音房看语音连接，其余在线成员看小队数据连接。悬停可查看详情，点队友头像也能看。底栏显示自己的路径。
* **直连和中继**。路径指该成员到 Mac 的 Tailscale 连接，文件直传另走设备间连接。服务按 Tailscale Serve 的来源地址匹配本机 `tailscale status --json` 中的活跃节点。Mac 只读现有状态，10 秒内共用一次查询，客户端每 15 秒刷新。CLI 不可用、节点不活跃或无法匹配时显示「路径未知」。不会把设备地址和节点信息发给队友。

### 每日备份与恢复

Go 服务启动 1 分钟后首次检查，之后每 15 分钟按 Mac 本地日期检查。每天用 SQLite 在线备份接口生成一份包含已提交 WAL 数据的独立数据库。通过完整性和必需表校验后，保存到 `~/Library/Application Support/SquadHub/daily-backups/hub-YYYY-MM-DD.db`。默认保留最近 7 份，手工留存的副本请放到别处。数据目录的 `daily-backup.status` 记录最近结果。失败后会重试，当天已有损坏的快照时先将它移到安全位置，服务不会覆盖它。

每日快照只含数据库。它与升级前的停服备份分开，不含成员配置、LiveKit 配置或存储盘文件。快照内有聊天内容，请私下保管，另行备份到其他磁盘。

1. 先按下方应急回滚说明停服，确认启动器和子进程均已退出，完整备份现状。恢复会丢失选定日期之后的数据库变更。
2. 选定同一小队、与当前服务兼容的快照。可用 `sqlite3 -readonly "/完整路径/hub-YYYY-MM-DD.db" "PRAGMA integrity_check;"` 确认返回 `ok`。把原 `hub.db` 和现有同名的 `-wal`、`-shm`、`-journal` 附属文件一起移到另一处保留。
3. 将快照**复制**回数据目录，副本命名为 `hub.db`，只允许服务账户读写。原来的 `hub.json`、`livekit.yaml` 和存储盘保持不动。按原方式启动，检查频道权限、聊天历史及文件列表并发一条测试消息。若不符合预期，先停服，再整套还原第 1 步的备份。

## Mac 从 0.3.0 或 0.3.1 一次性升级

在原来运行服务的 Mac 用户下操作。两个旧版本都能直接升，不必先装过渡版。**不要重跑 `Setup.command`，不要把新包覆盖到旧目录。**

1. 在下载目录运行 `shasum -a 256 SquadHub-Mac-Server-arm64.zip`，与可信的 0.4.1 `SHA256SUMS.txt` 核对。解压到新的固定目录，保留旧版目录。新版的 `launcher`、`release.zip`、`sha256` 和 `version.txt` 要放在一起，不要拆开内部 ZIP。
2. 通知全员结束传输、直播和语音，退出小队。手动启动的服务在原终端按 Control + C。登录自启动的服务用下方命令停掉，然后把 `dev.squadhub.host.plist` 移到安全的备份目录。新安装脚本不会覆盖已有登录项。若停服失败，先确认旧进程确实已退出，不要直接开第二套服务。

```sh
launchctl bootout "gui/$(id -u)" "$HOME/Library/LaunchAgents/dev.squadhub.host.plist"
```

3. 停服后把整个 `~/Library/Application Support/SquadHub` 和文件存储目录另存一份，包含 `hub.json`、`livekit.yaml`、`hub.db` 及其附属文件和隐藏标记 `.squadhub-volume`。原件留在原处，外接盘挂载路径和 Tailscale Serve 映射不变。
4. 在新版目录运行 **`InstallLogin.command`**（推荐，当前用户登录后常驻），或运行 **`Start.command`**（手动，保持终端打开），只选一种。首次启动会把版本包导入数据目录的 `versions/0.4.1`，写入 `active`，继续使用原配置和数据库。以后该目录已有 `active` 时，重跑启动脚本不会导入另一个 ZIP。
5. 打开 `~/Library/Application Support/SquadHub/launcher.log`，确认出现 `ready 0.4.1`。全员刷新原 HTTPS 页面一次，确认聊天历史、文件列表、语音和文件收发正常。0.3.0 网页没有更新提示；从 0.3.1 起，网页在加入或同步频道时发现版本变化，会提示「有新版本，点击刷新」，不会自动刷新。先保存草稿再点。

## Windows 桌面版首次安装

1. Windows 11 x64 用户先完全退出旧便携版，保留原目录作为回退备份。它没有更新器，需要手动安装一次。在下载目录用 PowerShell 运行 `Get-FileHash .\SquadHub-0.4.1-Windows-x64-setup.exe -Algorithm SHA256`，核对同版 `SHA256SUMS.txt`，再运行本次发布的 NSIS 安装程序。安装到当前用户，不要单独复制 EXE 或混用旧 DLL。SHA-256 只用于核对文件，之后应用内更新还会用内置公钥验证签名。
2. 从开始菜单打开 SquadHub，不再使用旧快捷方式。确认已连接 Tailscale；如需登录，使用小队原来的 `https://` 开头、`.ts.net` 结尾的完整地址和自己的成员密钥。进入「用户设置 → 本机」确认 Windows 客户端版本为 0.4.1。
3. 以后配置好地址后，启动时及每 4 小时只检查更新，也可在「本机」点「检查更新」。先结束文件传输、挂断语音并停止直播，等切房完成，再点「下载安装 … 并重启」。程序会校验更新签名并退出安装；若低于服务端要求的最低版本，需先更新才能加入。验签失败不要绕过，联系房主核对包和签名。

## 房主以后怎样推送更新

**打 Git 标签不会更新小队。** 首次迁移完成后，日常发布只上传一个双端更新包。Mac 完成健康检查后才会向 Windows 提供新版。独立启动器本身不随更新包替换。

1. 在发布机准备比线上更高的新版本。以 0.4.2 为例，同步 npm 的 package.json 和 package-lock.json、Cargo.toml 和 Cargo.lock、tauri.conf.json 及 Go 的 server/main.go 中的 serverVersion，按兼容性决定是否提高 `minClient`，先备份上次发布文件。源码包取自 Git HEAD，构建前先提交本次发布的改动并确认工作区干净。使用原有 Windows 发布环境（Python 3.11 或更高、已安装的 npm 依赖、项目内工具缓存、Mac arm64 LiveKit、原 Windows 更新签名私钥）。**不要重新生成密钥**，不要把私钥放进仓库或发布包。
2. 在项目根目录按顺序构建。以下用新开的 PowerShell，先构建网页再编译嵌入网页的 Mac 服务。每条命令都应成功；若报错就停下，不要打包旧产物。

```powershell
$env:GOROOT = (Resolve-Path .tools/go).Path
$env:GOPATH = (Resolve-Path .tools/gopath).Path
$env:GOCACHE = (Resolve-Path .tools/gocache).Path
$env:CARGO_HOME = (Resolve-Path .tools/cargo).Path
$env:RUSTUP_HOME = (Resolve-Path .tools/rustup).Path
$env:Path = "$env:GOROOT\bin;$env:CARGO_HOME\bin;$(Resolve-Path .tools/mingw64/bin);$env:Path"
npm run build
$env:CGO_ENABLED = '0'
$env:GOOS = 'darwin'
$env:GOARCH = 'arm64'
go -C server build -trimpath -o ../.tools/squadhub .
go -C server build -trimpath -o ../.tools/launcher ./cmd/launcher
Remove-Item Env:GOOS, Env:GOARCH, Env:CGO_ENABLED
python deploy/windows.py
python deploy/pack.py --out release/staging-0.4.2
```

3. `--out` 必须指向一个新目录。核对 `release/staging-0.4.2/SHA256SUMS.txt`，确认打包的版本、安装包和签名正确。以下命令**会向目标小队上传**。把示例域名换成自己确认过的 Tailscale HTTPS 域名（不带端口或子路径），文件名换成本次版本。只传 `-update.zip`，不要传 Mac 首装包、单独的 EXE 或源码 ZIP。

```powershell
python deploy/publish.py https://your-hub.ts.net release/staging-0.4.2/SquadHub-0.4.2-update.zip
```

4. 在隐藏输入提示中输入**房主的成员密钥**，不是 Windows 签名私钥。不要把密钥放进命令行。服务端检查版本、ZIP 结构和 SHA-256，但不验证 Mac 程序签名；掌握房主密钥的人有能力在 Mac 服务账户下运行代码。一次只接受一个待安装版本，更新包上限 192 MiB。
5. **HTTP 202 只表示已排队。** 房主在「用户设置 → 本机 → Mac 服务端」查看活动人数、文件传输状态和截止时间。如需提前更新，先通知队友，再点「立即更新 → 确认中断并更新」。此操作跳过等待，会中断语音、直播和传输。
6. 更新后核对当前版本、聊天和语音。启动器在停服后备份配置和数据库，切换版本并检查 HTTP、数据库和 LiveKit。健康检查失败时会尝试恢复上一版和停服快照，详情见 Mac 的 `launcher.log`。网页按提示刷新，Windows 用户自己决定何时点击下载安装。

### Mac 如何选择安装时间

* **平时**。每 3 秒检查一次，任何语音房内有成员都算忙，包括关麦、仅收听和私密房间。屏幕共享、摄像头直播、文件直传和离线文件传输也会阻止提前更新。查询失败先等待。电脑需保持运行，登录自启动模式要求 Mac 上的服务账户已登录。
* **空闲**。无人在线时会再次确认后交给启动器。有文字用户在线时先给约 12 秒的提示，暂停新加入和新传输，并再次核对活动。只聊天的用户不用退出。直传内容不经过 Mac，客户端仅登记会话和临时任务标识。两端都使用旧版客户端时，服务器无法感知它们之间的直传，请先让队友升级。
* **最长等待 24 小时**。截止时间从上传校验成功起计算，重启不会重新计时。若仍有活动，支持此功能的客户端顶部会在最后 5 分钟显示倒计时，最后 1 分钟加强提醒。到期即使有人在用也会开始更新。休眠或停机时无法执行，恢复运行后补做检查。倒计时指开始更新的时间，安装和检查另需时间。
* **断线恢复**。0.4.1 及以上的客户端会在服务切换后尝试重连，约 90 秒内可取消。文字用户不自动进语音房，语音用户在权限允许时关麦回到原房间。草稿只在当前程序内保留。不会自动重开摄像头或直播，文件若中断请重新选取同一文件续传。认证失效或需要强制升级时按客户端提示处理。

## 应急手动回滚

**先停服，再备份当前状态。** 用迁移第 2 步的停服方式；若使用登录项，这次只执行 `bootout`，先把 plist 留在原位。确认启动器和两个子进程均已停止。像迁移第 3 步一样另存当前数据和文件，勿覆盖旧备份。回滚会还原升级前的配置和 SQLite 快照，之后的聊天和配置修改可能丢失；文件存储不在自动快照内。

**已经通过启动器成功升级过：** 只保留当前和上一版。自启动用户在 Mac 终端执行：

```sh
state="$HOME/Library/Application Support/SquadHub"
"$state/bin/launcher" -data "$state" -rollback
```

手动模式改在含 `Start.command` 的新版目录执行 `./launcher -data "$HOME/Library/Application Support/SquadHub" -rollback`。看到 `restored` 和预期版号后，自启动用户执行下方命令，手动用户重新运行 `Start.command`。核对 `launcher.log` 里的 `ready`、网页版本、聊天和文件。若报错，先查日志与备份，不要手改版本指针。

```sh
launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/dev.squadhub.host.plist"
```

**首次从 0.3.x 迁移失败：** 此时没有启动器管理的上一版，`-rollback` 不能退到 0.3.x。将已停止的新版数据目录移至别处保留，把迁移前的原目录完整还原到原路径，核对存储盘和隐藏标记。手动模式用旧包的 `Start.command`；自启动模式先移出新版 plist，将备份的旧 plist 放回原位，再运行上面的 `bootstrap`。不要混用两次备份中的数据库和附属文件。

**Windows 不会跟随 Mac 自动降级。** 若确实需要退回，退出客户端，核对旧版校验值，再用留存的旧版安装包；如安装程序阻止降级，先从 Windows「已安装的应用」卸载新版并保留用户数据，再装旧版。退到 0.3.x 则用旧便携包及其配套 DLL。客户端不能低于当前服务要求的最低版本。

## 从 0.2.0 升级

* 请先更新 Mac 服务端，再让全员更新 Windows 客户端或刷新网页。0.3.0 需要新的频道接口。两版文件信令使用不同的 LiveKit 房间，请避免混用。
* 如果已经部署，先停掉旧服务，备份 `~/Library/Application Support/SquadHub` 及外接盘上的文件。保留原配置、密钥、数据库和存储目录。启动新服务时会自动在原 SQLite 数据库中补建频道、消息和表情回应表。不要重新初始化。
* 旧版 `hub.json` 没有房主字段。停服后，在 JSON 最外层添加 `"Owner": "你的成员昵称",`，放在 `"Members"` 前，昵称必须与成员表中的一个键完全一致。旧配置不加此项仍可聊天和进入公开房间，没人能管理频道。首次安装按下方步骤操作即可。
* 如已安装登录自启动，按维护章节先移出旧的登录项，再运行新包的 `InstallLogin.command`。Windows 用户按上文手动安装桌面版。

## Mac mini M4 上线

发行包适用 Apple Silicon 和 macOS 15 或更高版本。包括启动器、双端版本包（Go 服务、网页客户端、LiveKit 1.14.0、Windows 安装包及更新签名）和三个启动脚本。Mac 上无需编译、Docker 或 Redis。客户端机器和 Mac mini 需要登录 Tailscale。

1. 解压 Mac 服务包，放到当前用户的固定目录。打开 Tailscale，复制 Mac mini 的 100.x IPv4。确认其他成员能访问这台 Mac。无需在路由器做公网端口映射。
2. 运行 `Setup.command`。填 Mac 的 Tailscale 地址和 2 至 8 个不同昵称，用英文逗号隔开。**第一个昵称是房主**，可以管理所有频道。存储位置输入已存在的完整文件夹路径，例如 `/Volumes/Squad SSD`，空格保持原样，无需加引号。留空会用内置盘。脚本会在该目录创建 SquadHubFiles。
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

* 手动模式用 Control + C 停止。启动和更新记录在 `~/Library/Application Support/SquadHub/launcher.log`，登录自启动的错误输出另见同目录 `service.log`。登录项保存在 `~/Library/LaunchAgents/dev.squadhub.host.plist`。若要停用，运行下方命令，再用 Finder 将这一个 plist 移出 LaunchAgents 文件夹。日常版本更新使用上文发布脚本，无需重装登录项。
* 如果 M4 的 Tailscale IP 变化，同步更新 livekit.yaml 中 node_ip 和 ips.includes 两处地址后重启。重启 Mac 后还要检查用户登录、虚拟网络和外接盘。磁盘标记缺失会阻止文件读写，语音仍可运行。不要手工删除标记。
* 本版本没有自动过期或垃圾回收，离线文件和未完成上传会占用存储。预留空间并定期查看磁盘。改成员密钥后需要重启业务服务，撤销已有连接还需重启 LiveKit。管理频道使用现有小队接口，不需要额外开放端口。
* Windows 更新签名用于应用内验签，不等于 Windows Authenticode 或 Apple 公证。仅在信任来源且校验通过后运行。Mac 和 Windows 的系统安全策略可能拦截未签名程序。请保留系统保护设置。

```sh
launchctl bootout "gui/$(id -u)" "$HOME/Library/LaunchAgents/dev.squadhub.host.plist"
```

## 频道和权限

* 默认有“综合聊天”“开黑组队”两个文字频道，有“小队大厅”“排位车队”“休闲区”三个语音房。登录后自动进入小队大厅。点另一间语音房会重新申请权限、停止原直播并关麦切换，原房间的人声、画面和声音板不会跟过来。
* 房主点侧栏分类右边的加号新建频道，悬停频道点铅笔管理名称、权限和归档。默认“综合聊天”和“小队大厅”固定公开，不能修改或归档。归档的频道会从列表隐藏，记录保存在数据库中，本版没有恢复入口。
* 开启“私密频道”后勾选成员。房主始终有权进入。其他成员需要在名单内才能看到频道、读写文字或取得对应的语音凭证。公开频道允许全队访问。侧栏只向全队公布公开语音位置，未进入同一个私密房的队友只会看到对方在线。
* 每个可编辑语音房都能单独将成员切换为“仅收听”。听众可听语音、看直播、在本机试听音效，不能开麦、开播或向全房发送音效。文字频道和文件权限独立。保存语音房设置时会更换媒体房间编号，已连接的客户端收到更新后退出，获准的成员需重新加入。网络中断时旧连接可能延迟退出。
* 文字频道支持 Enter 发送、Shift + Enter 换行，每条最多 2000 个字符。悬停消息可以回复、加表情、编辑或删除自己的消息，房主也可以删除其他人的消息。每页 50 条，可翻看历史。未读标记按本机账号保存，未发出的草稿只在本次登录中保留。
* 聊天记录存放在 Mac 的 `hub.db`，不会随断开语音消失。新获授权的成员能看到该频道的历史记录。服务器管理员可以读取数据库。私密频道不提供端到端加密。
* 红色挂断按钮只离开语音，仍可聊天和收发文件。要退出整个小队，选择“用户设置 → 本机 → 退出小队”。退出会保留已记住的登录信息。

## 队友使用

* Windows 11 x64 按上文安装桌面版，首次填写 HTTPS 地址和个人密钥。macOS 可先用 Chrome 或 Edge 打开同一个地址，桌面客户端源码也在项目中。
* 默认勾选“记住此设备”，成功进入后保存最近一组地址和密钥。下次启动或刷新会自动加入，麦克风默认关闭。退出小队后可点“重新加入”。网络错误保留记忆，密钥失效会要求重新输入。浏览器如果限制自动播放，点一下“启用声音”。
* Windows 桌面版使用当前系统账户的 DPAPI 保护登录记录。网页和非 Windows 版本使用 Web Crypto 与 IndexedDB。登录记录只在本机当前应用或浏览器配置中生效。能操作同一用户环境的人也能使用已保存的登录。共用电脑请取消勾选，或打开左下角齿轮，进入“本机”，点“忘记此设备”并确认。这不会吊销服务器上的成员密钥。
* 用左侧铃铛快速静音提示音。用户设置可调提示音量、试听，分别开关进退频道、麦克风和耳机、直播和文件提示。“本机”页可减少动画。点击队友头像调整人声与游戏音量，或选择发送文件。
* “用户设置 → 快捷键”可分别设置开麦、关麦、切换麦克风、开耳机、关耳机、切换耳机和按住说话。点键位录入，Esc 取消，点叉清除。支持 F1 到 F24 或 Ctrl、Alt 与字母、数字、功能键的组合，可加 Shift。默认 Ctrl + Shift + M 切换麦克风，Ctrl + Shift + D 切换耳机，Mac 用 Command 替换 Ctrl。静音耳机不会关麦。启用按住说话模式后，默认按住 F8 才开麦，其他麦克风热键暂停。设置保存在本机。桌面版使用全局热键，网页版仅在当前页面响应，部分组合可能被系统或浏览器占用。
* 通话栏音符按钮打开声音板，有八种合成音效。可以选择“自己试听”或“全房播放”。全房播放只向当前语音房发送音效编号，每人每 1.2 秒一次。声音板有单独的本机音量，调至零或关闭耳机可静音，左侧铃铛只管理应用提示音。
* 点摄像头按钮开启或关闭摄像头直播，上限 720p30，麦克风独立控制。摄像头和屏幕共享二选一，切换前先停止当前直播。观看队友直播时打开文字频道可边看边聊。
* 点击共享画面，选择 1440p60、1080p60 或 720p30，可以调高到 25 Mbps。Windows 桌面版默认采集系统声音并排除 SquadHub 进程树。其他应用的声音和通知也会传出。只录游戏时在“声音来源”的高级选项选游戏，再选同一游戏的画面。建议先与队友确认声音，再开始游戏。
* 点击成员旁的“观看直播”切换画面。人声和游戏音量分别调节。当前只订阅所选成员的一路视频和游戏声，其他队友人声保持订阅。悬停画面可以查看播放分辨率、帧率和码率。
* 文件传输按全队登录状态判断。队友即使不在同一语音房也能直传。在线时对方需要点接收并选保存位置。双方在线但无法建直连时不会自动转存，收件人退出小队后再选择文件可走离线投递。离线时确认后存入服务器，仅发送方和收件人能在文件列表中看到。文件内容不通过 LiveKit 数据消息传输。
* 续传时发送方重选同一个源文件，接收方选择已有的未完成文件。应用会比较已存部分的 SHA-256，再从已有长度继续。大文件需要预读校验，实际吞吐取决于网络和磁盘。网页直传接收需浏览器提供文件保存接口，网页意外退出时部分写入可能尚未提交。桌面客户端直接分块写盘。
* MP4、M4V、WebM 和 MOV 会显示播放按钮，能否播放取决于设备解码支持。服务器提供 HTTP Range，不自动转码。文件传输还没有智能带宽调度，游戏时如果延迟上升可暂停传输。

## 屏幕共享画质

在“用户设置 → 本机 → 直播优先”选择策略，保存在本机，下次共享时生效。先选开播预设和码率上限。主播在顶部看目标档位及网络或 CPU 受限状态，观众悬停画面看实际解码尺寸、帧率和码率。摄像头不参与切档。

| 开播预设 | 流畅优先，默认 | 清晰优先 |
| --- | --- | --- |
| 1440p60 | 1440p60 → 1080p60 → 720p60 → 720p30 → 540p30 → 360p30 | 1440p60 → 1440p30 → 1080p30 → 720p30 → 540p30 → 360p30 |
| 1080p60 | 1080p60 → 720p60 → 720p30 → 540p30 → 360p30 | 1080p60 → 1080p30 → 720p30 → 540p30 → 360p30 |
| 720p30 | 720p30 → 540p30 → 360p30 | 720p30 → 540p30 → 360p30 |

以源高度和预设中较低的一项选起始档。高度固定在档位上，宽度按源比例取最近偶数。比如 16:9 的 360p 是 640×360，其他比例的宽度会不同。小于 360p 的源放大到 360p，无法恢复原本就缺失的细节。开播时使用 `maintain-resolution`，切档时给采集轨道应用 `applyConstraints`。Chrome 上用 VideoFrame 在编码前校正偏离档位的帧，缺少相应接口时使用画布。单用 [WebRTC 缩放因子](https://www.w3.org/TR/webrtc/#dom-rtcrtpencodingparameters-scaleresolutiondownby) 的本机试验中，1299×891 的窗口要求 540p 时实际解码为 786×538。

### 自动切档规则

每秒从屏幕共享发送器读取一次 [WebRTC 统计](https://www.w3.org/TR/webrtc-stats/)。用 outbound-rtp 的 `qualityLimitationReason`、实际帧率和发送字节增量计算压力，优先读取当前传输选中的候选对的 `availableOutgoingBitrate`。码率用指数平滑，每次新样本占 20%。各档参考带宽按 16:9 估算，单位为 bit/s，公式为 `高度² × 16/9 × 目标帧率 × 0.04`。这是本机调试用的判断门槛，不会给编码器强加最低码率。

* **降一档**。连续 3 次满足任一条件就降一级。浏览器明确报告受限，或实际帧率低于目标的 75%，或可用带宽同时低于本档参考带宽和当前平滑码率的 1.15 倍。若源帧率已知且低于 5 FPS，忽略单纯的低帧率，避免静止桌面误降。360p30 触底后不再缩小，网络仍受限时提示“网络不足，直播可能卡顿”。CPU 受限单独提示。
* **升一档**。连续 15 次无受限、实发帧率至少达到目标的 80%，且可用带宽同时达到上一级参考带宽的 1.30 倍和当前平滑码率的 1.15 倍。缺少带宽估计时不升档，跳过设备帧率上限无法支撑的升级。切档或采样中断后重新计数。
* **能力边界**。30 和 60 是帧率目标。带宽极低时可能掉帧或停留在上一个可解码画面，观众看到的档位会滞后。当前单路发布，只根据主播到 LiveKit 的上行调整。个别观众下行慢仍可能卡顿。

### 本机复测

运行 `node --test tests/quality.test.mjs` 检查两套阶梯、采样和防抖。安装本机 Chrome 后，在 PowerShell 中设 `$env:SQUAD_QUALITY='1'`，运行 `node --test tests/quality-network.test.mjs`。脚本用合成窗口与两个 H.264 端点，测试流量只走回环 UDP，不采集真实屏幕或声音。上行限速 190 kbps，双向各增加 90 ms 延迟，限制排队时间，检查实际编码尺寸、接收尺寸、下限告警及恢复间隔。

Windows Chrome 158 实测，1299×891 的画面从 1050×720 降到 788×540、524×360，再逐档恢复。恢复期观测到 25 至 30 FPS 和码率尖峰，原先要求 90% 帧率、比瞬时码率多 30% 的条件会频繁重置计时，现采用上面的平滑门槛。跨区网络、真实游戏和其他浏览器仍需实测。

## 容量与已知边界

按 M4 上行 400 Mbps 规划。8 人每人只看一路 25 Mbps，服务器视频出站约 200 Mbps，未计音频、网络封装、丢包重传和离线下载。8 人都开播时服务器还需接收约 200 Mbps 视频。实际吞吐和跨区延迟未测。视频编码、解码和拥塞控制交给 WebRTC，指定码率和帧率都是上限，未锁定硬件编码器。未实测游戏帧时间、后台资源占用和极端弱网。

直传使用独立 WebRTC DataChannel，只使用本机可见的 ICE 候选地址，不配置公共 STUN 或 TURN。浏览器隐私设置、网络隔离及跨 NAT 可能让直连失败。全队通过一个仅传数据的 LiveKit 房间交换文件邀请和在线状态，加入语音时另有一个媒体连接。LiveKit 单节点由 Mac 托管，未额外启用媒体端到端加密。此版本不面向公网暴露。

## 源码与复测

### 本机复测 Mac 自动更新

仅在独立的 Windows 测试环境运行。按发布环境设置 Go 路径，先构建网页，在项目根目录执行下列命令。需要本机 Chrome、Node、`.tools/lkwin/livekit-server.exe` 和空闲的回环端口 7460、7880、7881、7882。测试使用独立目录，不读取小队的实际配置。0.4.2 和 0.4.3 均为测试版本号。

```powershell
npm run build
$env:CGO_ENABLED = '0'
go -C server build -trimpath -ldflags="-X main.serverVersion=0.4.1" -o ../.tools/hub-041.exe .
go -C server build -trimpath -ldflags="-X main.serverVersion=0.4.2" -o ../.tools/hub-042.exe .
$env:SQUAD_RELEASE_TEST = '1'
go -C server test ./cmd/launcher -run '^TestLocalRelease$' -count=1 -v -timeout 7m
Remove-Item Env:SQUAD_RELEASE_TEST
```

测试会让两位模拟成员进入语音、发送直传邀请并留下文字草稿，检查更新等待和恢复。随后只缩短临时队列的截止时间，检查两次提醒、到期强更、房主强更、启动失败自动回滚和关麦重连。没有修改电脑时钟。它不能代替在 Mac 上验证 launchd 和真实 Tailscale 路径。

### 通用构建与联调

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

在 Windows 下编译好发布版并设置上述两个变量后，可单独运行 `node tests/desktop.mjs`。不要与浏览器测试同时运行。此测试会启动本机服务和三次桌面进程，使用新建的临时 WebView2 配置与回环调试端口，结束后关闭测试进程。两种测试均在本地 `.tools` 内产生测试账号及数据，请勿分享此目录。

0.3.0 已在 Windows 通过前端构建、Go test/vet、Rust 离线发布构建、三浏览器联调和桌面重启测试。浏览器使用合成媒体，覆盖私密频道、仅收听、切房静音、声音板范围、摄像头与双主播切换、聊天和跨房文件续传。Windows 桌面验证了登录记录加密、私密文字频道、发消息、热键注册与保存、重启自动关麦进房、忘记后重启停留在登录页。未验证真实游戏后台热键、实际摄像头和 WASAPI、几十 GB 文件、M4 真机或跨区 1440p60 表现。

## 待真人验证的共享声音

共享声音的回声情况待真人确认。单机上其他浏览器进程的播放也可能被采集，已有结果无法判断异机表现。遇到回声可先改用仅画面，或只选择指定游戏进程。

## 回声检测

Windows 桌面端按 [Microsoft 的进程环回模式定义](https://learn.microsoft.com/en-us/windows/win32/api/audioclientactivationparams/ne-audioclientactivationparams-process_loopback_mode) 和本地 wasapi 0.28.0 源码选择排除模式。运行桌面测试时额外设置 SQUAD_ECHO=1 可启用本机三端测试。测试会短暂播放测试音并共享除 SquadHub 外的系统声音到本机观众端，请先暂停其他音频。

## 浏览器共享音频实测

Windows 上用独立浏览器配置和真实 getDisplayMedia 自动选择共享源，未强制勾选声音。下表只反映该次选择器的返回结果，零音轨不能证明手动勾选后也拿不到声音。

| 环境 | restrictOwnAudio 支持 | 窗口 | 整屏 |
| --- | --- | --- | --- |
| Windows Chrome 158.0.8127.109 | true | 0 条音轨 | 0 条音轨 |
| Windows Edge 159.0.4402.55 | true | 0 条音轨 | 0 条音轨 |
| macOS Chrome | 未取得测试设备 | 待测 | 待测 |

用 Chrome 打开源码中的 `tests/display-probe.html`，点检测并分别选择窗口、整屏和其他标签页。有音频选项时勾选。页面只读取设置并立即停止采集。audio 为空数组表示没有音轨，unset 表示设置未返回该字段，true 表示确认排除本页声音。窗口和整屏只有支持且返回 true 时才会发布音轨，否则只发画面。共享其他浏览器标签页可正常发送标签页声音。
