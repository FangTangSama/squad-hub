#!/bin/bash
set -eu
umask 077
cd "$(dirname "$0")"
state="$HOME/Library/Application Support/SquadHub"
if [ ! -f "$state/livekit.yaml" ]; then
    echo '请先运行 Setup.command。'
    exit 1
fi
if [ ! -f "$state/active" ]; then
    ./launcher -data "$state" -bootstrap "$PWD"
fi
exec ./launcher -data "$state"
