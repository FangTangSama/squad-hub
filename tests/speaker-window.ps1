param([int]$ClientId, [int]$Visible)
$ErrorActionPreference = "Stop"
Add-Type -Name SpeakerWindow -Namespace SquadTest -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll", CharSet=System.Runtime.InteropServices.CharSet.Unicode)]
public static extern IntPtr FindWindowW(string cls, string name);
[System.Runtime.InteropServices.DllImport("user32.dll")]
public static extern bool IsWindowVisible(IntPtr hwnd);
[System.Runtime.InteropServices.DllImport("user32.dll")]
public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint owner);
'@
if ((Get-Process -Id $ClientId).ProcessName -ne "squadhub") { throw "Unexpected process" }
for ($i=0; $i -lt 100; $i++) {
    $window=[SquadTest.SpeakerWindow]::FindWindowW("SquadHubSpeakerOverlay","SquadHub Speakers")
    [uint32]$owner=0
    if ($window -ne [IntPtr]::Zero) {
        [void][SquadTest.SpeakerWindow]::GetWindowThreadProcessId($window,[ref]$owner)
        if ($owner -ne $ClientId) { throw "Unexpected overlay owner" }
    }
    if ($Visible -and $window -ne [IntPtr]::Zero -and [SquadTest.SpeakerWindow]::IsWindowVisible($window)) {exit 0}
    if (!$Visible -and ($window -eq [IntPtr]::Zero -or ![SquadTest.SpeakerWindow]::IsWindowVisible($window))) {exit 0}
    Start-Sleep -Milliseconds 75
}
throw "Unexpected overlay visibility"
