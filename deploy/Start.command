#!/bin/bash
set -eu
umask 077
cd "$(dirname "$0")"
state="$HOME/Library/Application Support/SquadHub"
if [ ! -f "$state/livekit.yaml" ]; then
    echo '请先运行 Setup.command。'
    exit 1
fi
./livekit-server --config "$state/livekit.yaml" &
lk=$!
./squadhub -data "$state" &
hub=$!
cleanup() {
    kill "$lk" "$hub" 2>/dev/null || true
    wait "$lk" "$hub" 2>/dev/null || true
}
trap cleanup EXIT
trap 'exit 0' INT TERM HUP
while kill -0 "$lk" 2>/dev/null && kill -0 "$hub" 2>/dev/null; do
    sleep 3
done
echo '服务退出，请检查网络、配置和端口是否被占用。'
exit 1
