# Isolated short-lived stand-in for a game, with no global setting changes.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -Name Foreground -Namespace SquadTest -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll")]
public static extern IntPtr GetForegroundWindow();
[System.Runtime.InteropServices.DllImport("user32.dll")]
public static extern bool SetForegroundWindow(IntPtr handle);
'@
$window = New-Object System.Windows.Forms.Form
$window.Text = 'SquadHub foreground test'
$window.Width = 290
$window.Height = 100
$window.ShowInTaskbar = $false
$window.TopMost = $true
$window.Add_Shown({
    $window.Activate()
    [void][SquadTest.Foreground]::SetForegroundWindow($window.Handle)
    if ([SquadTest.Foreground]::GetForegroundWindow() -eq $window.Handle) {
        [Console]::WriteLine('game window in foreground')
    } else {
        [Console]::WriteLine('test window not in foreground')
    }
})
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 6500
$timer.Add_Tick({ $window.Close() })
$timer.Start()
try { [System.Windows.Forms.Application]::Run($window) }
finally { $timer.Dispose(); $window.Dispose() }
