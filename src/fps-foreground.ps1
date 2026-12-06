# Prints the process ID that owns the window in front, once a second, for the FPS counter (fps.js).
# Exits when Frosted-AIO (ParentPid) is gone.
param([int]$ParentPid = 0)
$ErrorActionPreference = 'SilentlyContinue'
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class FrostedForeground {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
}
'@
$n = 0
while ($true) {
  $procId = [uint32]0
  [void][FrostedForeground]::GetWindowThreadProcessId([FrostedForeground]::GetForegroundWindow(), [ref]$procId)
  [Console]::Out.WriteLine($procId)
  [Console]::Out.Flush()
  if ($ParentPid -and ((++$n % 10) -eq 0) -and -not (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue)) { exit }
  Start-Sleep -Milliseconds 1000
}
