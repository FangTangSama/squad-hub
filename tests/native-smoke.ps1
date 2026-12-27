# Local UI Automation fallback for WebView2 installations without a CDP endpoint.
param([switch]$AudioOnly,[switch]$ChatOnly)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
if (Get-Process squadhub,livekit-server -ErrorAction SilentlyContinue) { throw 'Close conflicting test processes first' }
$dir = New-Item -ItemType Directory -Path (Join-Path $PWD ('.tools\native-' + [Guid]::NewGuid()))
$env:WEBVIEW2_USER_DATA_FOLDER = Join-Path $dir 'profile'
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--mute-audio --force-renderer-accessibility --disable-background-networking --use-fake-device-for-media-stream'
$bin = (Resolve-Path $env:SQUAD_DESKTOP_BIN).Path
$init = Start-Process $env:HUB_BIN -ArgumentList ('-data "' + $dir.FullName + '" -init Orion,Luna,Sol') -WindowStyle Hidden -Wait -PassThru
if ($init.ExitCode) { throw 'Hub initialization failed' }
$key = (Get-Content (Join-Path $dir 'hub.json') -Raw | ConvertFrom-Json).Members.Orion
function Find-SquadControl($kind, $label) {
  for ($i = 0; $i -lt 32; $i++) {
    Start-Sleep -Milliseconds 350
    $client.Refresh()
    if ($client.HasExited) { throw 'Client exited' }
    if (!$client.MainWindowHandle.ToInt64()) { continue }
    $window = [Windows.Automation.AutomationElement]::FromHandle($client.MainWindowHandle)
    $elements = $window.FindAll([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.Condition]::TrueCondition)
    foreach ($el in $elements) {
      if (($kind -eq "Switch" -or $el.Current.ControlType.ProgrammaticName -eq "ControlType.$kind") -and $el.Current.Name -like $label) { return $el }
    }
  }
  throw "Missing $kind $label"
}
function Start-SquadTestClient {
  Start-Process $bin -PassThru
}
function Close-SquadTestClient {
  if ($client -and !$client.HasExited) {
    [void]$client.CloseMainWindow()
    if (!$client.WaitForExit(6000)) { throw 'Client still running' }
  }
}
try {
  $lk = Start-Process $env:LIVEKIT_BIN -ArgumentList ('--config "' + (Join-Path $dir 'livekit.yaml') + '"') -WindowStyle Hidden -PassThru
  $hub = Start-Process $env:HUB_BIN -ArgumentList ('-data "' + $dir.FullName + '" -listen 127.0.0.1:17484') -WindowStyle Hidden -PassThru
  Start-Sleep -Seconds 2
  if ($lk.HasExited -or $hub.HasExited) { throw 'Test ports unavailable' }
  $client = Start-SquadTestClient
  $address = (Find-SquadControl Edit '服务器地址').GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern)
  if ($address.Current.Value) { throw 'Expected empty server' }
  $address.SetValue('http://127.0.0.1:17484')
  $password = (Find-SquadControl Edit '个人密钥*').GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern)
  $password.SetValue($key)
  (Find-SquadControl Button '加入小队').GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
  [void](Find-SquadControl Button '开麦*')
  'Native isolated login and muted join passed'
  if ($ChatOnly) {
    Start-Sleep -Milliseconds 1000
    function Invoke-ChatButton($name) {
      (Find-SquadControl Button $name).GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
    }
    Invoke-ChatButton '打开文字频道 综合聊天'
    $text = (Find-SquadControl Edit '输入消息').GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern)
    $text.SetValue('合成中文检索')
    Start-Sleep -Milliseconds 400
    Invoke-ChatButton '发送消息'
    [void](Find-SquadControl Text '合成中文检索')
    Invoke-ChatButton '搜索聊天记录'
    (Find-SquadControl Edit '搜索当前会话').GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).SetValue('中文检索')
    Start-Sleep -Milliseconds 400
    Invoke-ChatButton '搜索'
    Invoke-ChatButton '*合成中文检索*'
    'Native Chinese search passed'
    Invoke-ChatButton '本地表情包'
    [void](Find-SquadControl Button '*添加静态图片*')
    Invoke-ChatButton '关闭表情包'
    'Native local sticker picker passed'
    return
  }
  if ($AudioOnly) {
    foreach ($pass in 0,1) {
      if ($pass) {
        Close-SquadTestClient
        Start-Sleep -Seconds 2
        $client = Start-SquadTestClient
        [void](Find-SquadControl Button '开麦*')
      }
      Start-Sleep -Milliseconds 1200
      (Find-SquadControl Button '声音设置').GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
      $gain = (Find-SquadControl Slider '麦克风增益').GetCurrentPattern([Windows.Automation.RangeValuePattern]::Pattern)
      if ($gain.Current.Value -ne 100) { throw 'Unexpected gain' }
      foreach ($label in '语音激活','本地 AI 降噪') {
        $control = Find-SquadControl Switch $label
        $control.Current.ControlType.ProgrammaticName
        $toggle = $control.GetCurrentPattern([Windows.Automation.TogglePattern]::Pattern)
        if (!$pass) {
          if ($toggle.Current.ToggleState -ne 'Off') { throw "Expected default off for $label" }
          $toggle.Toggle()
          Start-Sleep -Milliseconds 400
        }
        if ($toggle.Current.ToggleState -ne 'On') { throw "Expected enabled $label" }
      }
      $threshold = (Find-SquadControl Slider '激活门限').GetCurrentPattern([Windows.Automation.RangeValuePattern]::Pattern)
      if ($threshold.Current.Value -ne -42) { throw 'Unexpected threshold' }
      [void](Find-SquadControl Text '*开麦后尝试启用 RNNoise*')
      "Native muted audio settings pass $pass"
    }
    return
  }
  (Find-SquadControl Button '共享画面*').GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
  $layer = (Find-SquadControl CheckBox '*为弱网观众增加省流层*').GetCurrentPattern([Windows.Automation.TogglePattern]::Pattern)
  if ($layer.Current.ToggleState -ne 'On') { throw 'Expected per-viewer layer by default' }
  $layer.Toggle()
  Start-Sleep -Milliseconds 500
  if ($layer.Current.ToggleState -ne 'Off') { throw 'Cannot opt out of simulcast' }
  'Native default and viewer layer toggle passed'
  Close-SquadTestClient
  Start-Sleep -Seconds 2
  $client = Start-SquadTestClient
  [void](Find-SquadControl Button '开麦*')
  'Native restart and muted rejoin passed'
  # The recovered WebView may still replace the footer after the first accessible frame.
  Start-Sleep -Milliseconds 1200
  $share = Find-SquadControl Button '共享画面*'
  if (!$share.Current.IsEnabled) { throw 'Share button unavailable after rejoin' }
  $share.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
  [void](Find-SquadControl Button '选择窗口*')
  'Native share dialog reopened'
  $restored = (Find-SquadControl CheckBox '*为弱网观众增加省流层*').GetCurrentPattern([Windows.Automation.TogglePattern]::Pattern)
  if ($restored.Current.ToggleState -ne 'Off') { throw 'Lost manual layer choice on restart' }
  'Native manual viewer layer preference restored'
} finally {
  try { Close-SquadTestClient } finally {
    foreach ($child in @($hub,$lk)) {
      if ($child -and !$child.HasExited) { $child.Kill() }
    }
  }
}
