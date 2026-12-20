# Frosted-AIO: Windows downloads in progress (Windows Update, Microsoft Store), from Delivery Optimization.
# Every 3 seconds prints one JSON line: { count, size, done, callers } summed over the active jobs.
# Needs no administrator rights. Exits when Frosted-AIO (ParentPid) is gone.
param([int]$ParentPid = 0)
$ErrorActionPreference = 'Stop'
function Out-Line($o) { [Console]::Out.WriteLine(($o | ConvertTo-Json -Compress)); [Console]::Out.Flush() }

while ($true) {
  if ($ParentPid -and -not (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue)) { exit }
  try {
    $jobs = @(Get-DeliveryOptimizationStatus | Where-Object { $_.Status -eq 'Downloading' -and $_.FileSize -gt 0 })
    $size = 0.0; $done = 0.0
    foreach ($j in $jobs) { $size += [double]$j.FileSize; $done += [double]$j.TotalBytesDownloaded }
    $callers = @($jobs | ForEach-Object { [string]$_.PredefinedCallerApplication } | Where-Object { $_ } | Sort-Object -Unique)
    Out-Line ([pscustomobject]@{ count = $jobs.Count; size = $size; done = $done; callers = $callers })
  } catch {
    Out-Line ([pscustomobject]@{ error = $_.Exception.Message })
  }
  Start-Sleep -Seconds 3
}
