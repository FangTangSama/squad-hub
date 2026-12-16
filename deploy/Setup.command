#!/bin/bash
set -eu
umask 077
cd "$(dirname "$0")"
state="$HOME/Library/Application Support/SquadHub"
mkdir -p "$state"
if [ ! -f "$state/active" ]; then
    ./launcher -data "$state" -bootstrap "$PWD"
fi
if [ ! -f "$state/hub.json" ]; then
    printf 'Mac mini 的 Tailscale IPv4 地址，形如 100.x.y.z  '
    read -r ip
    printf '小队成员昵称，第一个是房主。用英文逗号分隔，例如 North,West,East  '
    read -r names
    printf '登记人数上限，8 至 16，仅决定可发多少密钥；回车保留默认 8  '
    read -r member_limit
    member_limit="${member_limit:-8}"
    if [[ ! "$member_limit" =~ ^([89]|1[0-6])$ ]]; then
        echo '登记人数只能是 8 至 16。'
        exit 1
    fi
    printf '已挂载的存储目录，可将文件夹拖到终端后去掉转义符，直接回车使用内置磁盘  '
    read -r storage
    if [ -z "$storage" ]; then
        storage="$state"
    fi
    if [ ! -d "$storage" ] || [ ! -w "$storage" ]; then
        echo '该目录未挂载或不可写，已停止。'
        exit 1
    fi
    if [ -z "$names" ] || [ -z "$ip" ] || [ "$ip" = 127.0.0.1 ]; then
        echo '请填写有效的小队昵称和 Tailscale 地址。'
        exit 1
    fi
    version="$(cat "$state/active")"
    [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || exit 1
    "$state/versions/$version/squadhub" -data "$state" -ip "$ip" -init "$names" -member-limit "$member_limit" -storage "$storage/SquadHubFiles"
fi
echo '请在本机保管配置文件。只给每人单独发送 Members 中他自己的密钥，切勿分享整个文件。'
echo "$state/hub.json"
echo '下一步请启动 Start.command 或 InstallLogin.command，再按说明配置 Tailscale Serve。'
