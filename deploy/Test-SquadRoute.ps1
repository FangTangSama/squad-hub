# Read-only check. The only traffic generated is Tailscale ping to the chosen peer.
param(
    [string]$Server,
    [ValidateRange(3,120)][int]$Count = 30
)
$ErrorActionPreference = 'Stop'
$cli = (Get-Command tailscale.exe -CommandType Application -ErrorAction Stop).Source
$status = & $cli status --json | ConvertFrom-Json
if ($status.BackendState -ne 'Running') { throw 'Connect Tailscale first.' }
$peers = @($status.Peer.PSObject.Properties.Value)
if (!$Server) {
    $macs = @($peers | Where-Object { $_.OS -eq 'macOS' -and $_.Online })
    if ($macs.Count -eq 1) {
        $Server = $macs[0].DNSName
        Write-Host 'Using the only online Mac. Specify -Server to choose a different peer.'
    } else {
        $Server = Read-Host 'SquadHub server URL or Tailscale IP'
    }
}
if ($Server -match '^https://') { $Server = ([uri]$Server).Host }
$Server = $Server.Trim().TrimEnd('.')
$target = @($peers | Where-Object {
    $_.DNSName.TrimEnd('.') -eq $Server -or $_.TailscaleIPs -contains $Server
})
if (!$Server -or $target.Count -ne 1) { throw 'Expected a single peer in your Tailscale network.' }
$ip = $target[0].TailscaleIPs[0]
$samples = @()
$paths = @()
$timeouts = 0
$unknown = 0
# Ignore initial NAT traversal. Never include peer names or addresses in output.
& $cli ping --c=3 --timeout=2s $ip 2>&1 | Out-Null
for ($i = 0; $i -lt $Count; $i++) {
    $clock = [Diagnostics.Stopwatch]::StartNew()
    $reply = (& $cli ping --c=1 --timeout=2s $ip 2>&1 | Out-String).Trim()
    if ($reply -match 'pong from .+ via (.+) in ([0-9.]+)(ms|s|us|µs)\s*$') {
        $route = $Matches[1]
        $ms = [double]::Parse($Matches[2], [cultureinfo]::InvariantCulture)
        if ($Matches[3] -eq 's') { $ms *= 1000 }
        if ($Matches[3] -in 'us','µs') { $ms /= 1000 }
        $samples += $ms
        if ($route -match 'DERP\(([a-z0-9-]+)\)') { $paths += "DERP-$($Matches[1])" }
        elseif ($route -match 'peer.?relay') { $paths += 'PeerRelay' }
        elseif ($route -match '^(\[.*\]|[0-9.]+):\d+$') { $paths += 'Direct' }
        else { $paths += 'Other' }
    } elseif ($reply -match 'timeout|timed out') { $timeouts++ }
    else { $unknown++ }
    Write-Progress -Activity 'SquadHub route check' -Status "$($i+1)/$Count" -PercentComplete (100*($i+1)/$Count)
    if ($i+1 -lt $Count) { Start-Sleep -Milliseconds ([math]::Max(0,1000-[int]$clock.ElapsedMilliseconds)) }
}
Write-Progress -Activity 'SquadHub route check' -Completed
"Replies $($samples.Count)/$Count | timeouts $timeouts | errors $unknown"
if ($samples.Count) {
    $sorted = @($samples | Sort-Object)
    $p50 = $sorted[[math]::Ceiling(0.5*$sorted.Count)-1]
    $p95 = $sorted[[math]::Ceiling(0.95*$sorted.Count)-1]
    "RTT ms | p50 $p50 | p95 $p95 | max $($sorted[-1])"
    $paths | Group-Object | ForEach-Object { "$($_.Name) $($_.Count)" }
}
