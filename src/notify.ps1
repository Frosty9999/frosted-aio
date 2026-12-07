# Watches Windows notifications for the notification banner on the pump screen (main.js).
# Prints one JSON line per new notification: {"app":"Discord","title":"...","body":"..."}.
# The first line is {"status":"Allowed","apps":[...]} with the apps that have notifications right now,
# so the app list in Frosted-AIO isn't empty. Notifications already there at start are not shown.
# Windows asks once (Settings > Privacy & security > Notifications) whether apps may read notifications.
# Exits when Frosted-AIO (ParentPid) is gone.
param([int]$ParentPid = 0)
$ErrorActionPreference = 'Stop'
function Out-Line($o) { [Console]::Out.WriteLine(($o | ConvertTo-Json -Compress)); [Console]::Out.Flush() }
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
  function Wait-Op($op, [Type]$t) { $task = $asTask.MakeGenericMethod($t).Invoke($null, @($op)); $task.Wait(-1) | Out-Null; $task.Result }
  [Windows.UI.Notifications.Management.UserNotificationListener, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
  [Windows.UI.Notifications.UserNotification, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
  $listener = [Windows.UI.Notifications.Management.UserNotificationListener]::Current
  $status = Wait-Op ($listener.RequestAccessAsync()) ([Windows.UI.Notifications.Management.UserNotificationListenerAccessStatus])
} catch {
  Out-Line @{ status = 'Error'; error = $_.Exception.Message }
  exit 1
}
$listType = [System.Collections.Generic.IReadOnlyList[Windows.UI.Notifications.UserNotification]]
function Get-All {
  Wait-Op ($listener.GetNotificationsAsync([Windows.UI.Notifications.NotificationKinds]::Toast)) $listType
}
function Get-AppName($n) { try { $n.AppInfo.DisplayInfo.DisplayName } catch { '' } }

if ("$status" -ne 'Allowed') { Out-Line @{ status = "$status" }; exit 2 }

$seen = New-Object 'System.Collections.Generic.HashSet[uint32]'
$apps = New-Object 'System.Collections.Generic.HashSet[string]'
foreach ($n in (Get-All)) { [void]$seen.Add($n.Id); $a = Get-AppName $n; if ($a) { [void]$apps.Add($a) } }
Out-Line @{ status = 'Allowed'; apps = @($apps) }

$tick = 0
while ($true) {
  Start-Sleep -Milliseconds 1000
  $tick++
  try {
    foreach ($n in (Get-All)) {
      if (-not $seen.Add($n.Id)) { continue }
      $texts = @()
      try {
        $b = $n.Notification.Visual.GetBinding([Windows.UI.Notifications.KnownNotificationBindings]::ToastGeneric)
        if ($b) { $texts = @($b.GetTextElements() | ForEach-Object { $_.Text }) }
      } catch { }
      $title = if ($texts.Count -gt 0) { [string]$texts[0] } else { '' }
      $body = if ($texts.Count -gt 1) { ($texts[1..($texts.Count - 1)] -join ' ') } else { '' }
      Out-Line @{ app = (Get-AppName $n); title = $title; body = $body }
    }
  } catch { }
  if ($ParentPid -and (($tick % 10) -eq 0) -and -not (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue)) { exit }
}
