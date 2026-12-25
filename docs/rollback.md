# SquadHub 版本恢复索引

本次归档日期为 2026 年 12 月 25 日。标签用于找回文件，不能据此判断版本已上线或已通过验收。

## 取回源码

| Git 标签 | 来源 |
| --- | --- |
| `v0.1.0` | 从原始源码 ZIP 导入的独立根提交，逐文件比对原件 |
| `v0.2.0`、`v0.3.0`、`v0.3.1`、`v0.4.0` | 已有标签，与对应源码 ZIP 核对 |
| `v0.4.1`、`v0.4.2`、`v0.5.0`、`v0.5.1` | 以源码 ZIP 匹配历史提交，文本换行归一化 |
| `backup/pre-ali-20261224` | 12 月 24 日改造前备份。以 1159ecf 补齐未备份文件，恢复备份中的路线图，排除构建输出和测试截图 |
| `v0.7.9` | 12 月 25 日开发现场源码，交接说明中的个人目录已改成相对路径 |

在仓库根目录运行以下命令，在新目录检查历史版本，不改动当前工作区。

```powershell
git fetch origin --tags
git worktree add --detach ../squad-check-051 v0.5.1
```

## 取回原始安装包

本机另有独立 Git 裸仓库 `.tools/rollback-packages.git`。它包含上表各正式版本号的发布目录、0.6.0、0.7.0 到 0.7.9 的暂存目录，以及 0.3.1 的独立回声预览包。预览包标签为 `packages/0.3.1-echo-preview`。0.6.0 和 0.7.0 到 0.7.8 没有可核对的源码快照，只保留原始成品。

安装包可能带有预填地址或房主配置。裸仓库留在本机，未推送。远端仅保存[文件校验清单](rollback-packages.sha256)，重新克隆源码不会恢复这些二进制文件。备份电脑时应将裸仓库和发布凭据分别保存在受控位置。

以下示例将 0.7.8 提取到全新目录，校验文件再决定是否使用。命令不会启动安装或连接服务器。

```powershell
$version = '0.7.8'
$archive = '.tools/rollback-packages.git'
$dir = New-Item -ItemType Directory -Path (Join-Path $env:TEMP ("squad-restore-" + [guid]::NewGuid()))
git --git-dir=$archive archive --format=zip --output="$dir/restore.zip" "packages/$version"
if ($LASTEXITCODE -ne 0) { throw 'Archive failed' }
Expand-Archive -LiteralPath "$dir/restore.zip" -DestinationPath "$dir/files"
$rows = Get-Content docs/rollback-packages.sha256 | Where-Object { $_ -match ('  release/(staging-)?' + [regex]::Escape($version) + '/') }
if (!$rows) { throw 'Missing manifest' }
foreach ($row in $rows) {
    $hash, $path = $row -split '  ', 2
    $file = Join-Path "$dir/files" (Split-Path $path -Leaf)
    if ((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $hash) { throw $path }
}
$dir.FullName
```

恢复程序文件不会恢复数据库、已淘汰附件、登录状态或签名密钥。服务端降级前应单独备份现有数据和配置，在副本上检查旧版对数据库结构与客户端版本的兼容性。不要把发布包直接覆盖到在线数据目录。
