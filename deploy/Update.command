#!/bin/bash
# First migration from a launcher-managed Mac. Run on that Mac only.
set +x
set -eu
set -o pipefail
cd "$(dirname "$0")"
base=http://127.0.0.1:7460
version=$(cat version.txt)
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || exit 1
fail() { printf '%s\n' "$1" >&2; exit 1; }
request() {
  curl -q --silent --noproxy '*' --proto '=http' --connect-timeout 3 "$@"
}
ready() {
  request --fail --max-time 5 "$base/health/ready" | tr -d '[:space:]'
}
installed() {
  local health feed
  health=$(ready) || return 1
  [[ "$health" == *"\"version\":\"$version\""* ]] || return 1
  feed=$(request --fail --max-time 5 "$base/updates/latest.json" | tr -d '[:space:]') || return 1
  [[ "$feed" == *"\"version\":\"$version\""* && "$feed" == *"/updates/$version/SquadHub-setup.exe"* ]]
}
finish() {
  echo "服务端已就绪，Windows 更新清单已切换到 $version。"
  echo '请刷新小队网页，用当前房主账号打开「用户设置 → 本机 → 小队权限」。'
  echo '核对交接说明里的接任成员和公开校验码，确认后才会交接。'
  exit 0
}
echo "SquadHub   本机 Mac 更新至 $version"
installed && finish
health=$(ready) || fail '未检测到本机服务。请先启动已安装的 SquadHub。'
[[ "$health" == *'"version":"0.4.2"'* ]] || fail '仅用于从 0.4.2 首次升级。未上传。'
hash=$(shasum -a 256 release.zip)
hash=${hash%% *}
[[ "$hash" == "$(cat sha256)" ]] || fail '更新包不完整，请重新取得。'
echo "请与发布者核对更新包 SHA-256   $hash"
echo '只会提交给本机已运行的服务。安装时通话可能短暂中断。'
echo '现在不会转让房主。只有你在应用内确认，权限才会变更。'
read -r -p '同意安装请输入 YES，其他输入退出   ' answer
[[ "$answer" == YES ]] || exit 0
read -rs -p '请输入你自己的房主成员密钥，输入不显示   ' ownerKey
printf '\n'
[[ "$ownerKey" =~ ^[A-Za-z0-9_-]{32,128}$ ]] || fail '密钥格式不正确。'
# Keep the credential out of command-line arguments, files and logs.
status=$(printf 'Authorization: Bearer %s\n' "$ownerKey" |
  request --max-time 180 --output /dev/null --write-out '%{http_code}' \
    --header @- --header "X-SHA256: $hash" --header 'Content-Type: application/zip' \
    --data-binary @release.zip "$base/api/admin/updates/$version") || fail '无法确定是否上传成功，请在应用内检查。'
unset ownerKey
case "$status" in
  202) echo '已排队，正在等服务自动安装。' ;;
  401|403) fail '只有当前房主才能完成首次升级，请检查成员密钥。' ;;
  409) fail '已有排队版本或版本重复，请看本机更新状态。' ;;
  *) fail "本机服务拒绝更新，HTTP $status。请查看启动器日志。" ;;
esac
for ((i=0;i<60;i++)); do
  sleep 3
  installed && finish
done
fail '三分钟内尚未确认完成。直播、文件传输可能延迟安装。请检查应用内排队状态和 launcher.log，不必反复上传。'
