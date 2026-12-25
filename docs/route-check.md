# 语音和直播卡顿怎么查

队友电脑 → VPN 出口（若承载 Tailscale 流量）→ Tailscale 直连或中继 → 多伦多 Mac 上的 LiveKit。主播也单独连这台 Mac。两端中任意一段不稳都可能让观众卡顿。应用显示的「直连」只描述 Tailscale 这一层。

## 半分钟测一条线路

在卡顿那台 Windows 电脑上保持 Tailscale 和 VPN 连接。把 [Test-SquadRoute.ps1](../deploy/Test-SquadRoute.ps1) 保存到本地，在文件所在文件夹打开 PowerShell。把下面举例的地址换成登录页的服务器地址，别填成员密钥。

```powershell
.\Test-SquadRoute.ps1 -Server https://your-mac.example.ts.net
```

省略参数会选唯一在线的 Mac，多个候选时会询问。脚本只读取本机 Tailscale 状态并向选中的设备发探测包，预热后默认测 30 次。脚本无法运行时可直接在终端使用下面的命令，手动替换主机名。原始输出含设备和地址信息，请只分享汇总。

```sh
tailscale ping --c=30 --until-direct=false --timeout=2s your-mac.example.ts.net
```

## 同一场景对比

1. 先测常用出口，再试多伦多、美西或温哥华、香港或东京。保持同一主播和动态画面，分别试一分钟纯语音和两分钟边说边看。主播先用 H.264、720p30 或 16:10 的 800p30，码率上限先试 4 Mbps，开省流层。观众分别试省流和自动。
2. 每条线路记一行。先看语音断续和画面冻结，再看超时和较慢样本的往返延迟 p95。p50 是中位数。errors 和 Other 表示探测或解析异常，不能算成丢包。探测只反映 Tailscale 路径，不能测视频吞吐、媒体丢包或确认 VPN 是否承载这段流量。
3. 选最好的两条在当地晚高峰交替复测。换出口没变化时，核对 [VPN 分流和地址冲突](https://tailscale.com/docs/reference/faq/other-vpns)。若所有人同时卡，先查主播上行和 Mac 的出口带宽。

| 时段和出口 | Direct / DERP 区域 / PeerRelay 次数 | 超时 | p50 / p95 毫秒 | 纯语音 | 省流 | 自动 |
| --- | --- | --- | --- | --- | --- | --- |
| | | | | | | |

## 什么时候值得租机器

* Direct 占多数时，[Peer Relay](https://tailscale.com/docs/features/peer-relay) 通常不会接管已有直连。优先比较不同线路，确认 VPN 支持稳定的 UDP。语音正常且省流有效时，先用省流。
* 持续走公共中继 DERP 且很卡时，确认双方可通过 UDP 访问候选节点，三台设备的 Tailscale 至少为 1.86，再按小时短测 Peer Relay。按实际出口选候选地区，例如香港出口试香港，北美出口先试靠近出口或多伦多的节点。测两段总效果，确认实际走 PeerRelay 后再评估。仅使用已有权限范围，勿向公网开放应用管理端口。
* 如果 UDP 不通，Peer Relay 也可能用不上。先排查 [Tailscale 连接类型](https://tailscale.com/docs/reference/connection-types) 和 [LiveKit 媒体传输](https://docs.livekit.io/transport/self-hosting/ports-firewall/)。本项目媒体用 UDP 7882 或 TCP 7881，单独加速网页登录入口无法覆盖媒体。
* 若多条路径都不稳，可另建测试房间对比美西媒体节点。[LiveKit 同一房间由一个节点承载](https://docs.livekit.io/transport/self-hosting/distributed/)，增加节点不会自动让同房双方各连最近节点。迁移前需验证所有成员体验以及服务端对本机 LiveKit 的依赖。
