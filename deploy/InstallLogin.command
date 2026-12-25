#!/bin/bash
set -eu
umask 077
cd "$(dirname "$0")"
state="$HOME/Library/Application Support/SquadHub"
domain="gui/$(id -u)"
if [ ! -f "$state/livekit.yaml" ]; then
    echo '请先运行 Setup.command。'
    exit 1
fi
dir="$HOME/Library/LaunchAgents"
label=dev.squadhub.host
plist="$dir/$label.plist"
if [ -e "$plist" ]; then
    echo "已有配置 $plist ，不覆盖。"
    exit 1
fi
mkdir -p "$dir" "$state/bin"
install -m 700 ./squadhub ./livekit-server ./Start.command "$state/bin/"
plutil -create xml1 "$plist"
plutil -insert Label -string "$label" "$plist"
plutil -insert ProgramArguments -json '[]' "$plist"
plutil -insert ProgramArguments.0 -string /bin/bash "$plist"
plutil -insert ProgramArguments.1 -string "$state/bin/Start.command" "$plist"
plutil -insert RunAtLoad -bool true "$plist"
plutil -insert KeepAlive -bool true "$plist"
plutil -insert ThrottleInterval -integer 30 "$plist"
plutil -insert StandardErrorPath -string "$state/service.log" "$plist"
plutil -lint "$plist"
launchctl bootstrap "$domain" "$plist"
echo "已启用当前用户登录自启动。日志保存在 $state/service.log"
