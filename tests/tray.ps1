# Exercise only the isolated desktop.mjs process and its original main window.
param([int]$ClientId, [long]$Handle = 0)
$ErrorActionPreference = 'Stop'
Add-Type -Name NativeWindow -Namespace SquadTest -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll")]
public static extern bool ShowWindowAsync(IntPtr window, int command);
[System.Runtime.InteropServices.DllImport("user32.dll")]
public static extern bool IsWindowVisible(IntPtr window);
[System.Runtime.InteropServices.DllImport("user32.dll")]
public static extern bool IsIconic(IntPtr window);
'@
$process = Get-Process -Id $ClientId
if ($process.ProcessName -ne "squadhub") { throw "Unexpected process" }
if (!$Handle) {
    $window = $process.MainWindowHandle
    if (!$window -or ![SquadTest.NativeWindow]::ShowWindowAsync($window, 6)) {
        throw "Cannot minimize the test window"
    }
    for ($i = 0; $i -lt 50; $i++) {
        Start-Sleep -Milliseconds 100
        if (!$process.HasExited -and ![SquadTest.NativeWindow]::IsWindowVisible($window)) {
            Write-Output $window.ToInt64()
            exit 0
        }
    }
    throw "Minimized window stayed on the taskbar"
}
for ($i = 0; $i -lt 50; $i++) {
    $process.Refresh()
    if ($process.MainWindowHandle.ToInt64() -eq $Handle -and
        [SquadTest.NativeWindow]::IsWindowVisible([IntPtr]$Handle) -and
        ![SquadTest.NativeWindow]::IsIconic([IntPtr]$Handle)) { exit 0 }
    Start-Sleep -Milliseconds 100
}
throw "The original window did not return"
