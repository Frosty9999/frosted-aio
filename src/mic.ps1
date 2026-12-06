# Watches whether Windows' default microphone is muted, for the "MIC MUTED" banner (main.js).
# Prints 1 (muted), 0 (on) or -1 (no microphone) when it changes, and every 5 s anyway.
# Exits when Frosted-AIO (ParentPid) is gone.
param([int]$ParentPid = 0)
$ErrorActionPreference = 'SilentlyContinue'
Add-Type @'
using System;
using System.Runtime.InteropServices;

[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class FrostedMMDeviceEnumerator { }

[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IFrostedDeviceEnumerator {
  int EnumAudioEndpoints(int dataFlow, int stateMask, out IntPtr devices);
  int GetDefaultAudioEndpoint(int dataFlow, int role, out IFrostedDevice endpoint);
}

[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IFrostedDevice {
  int Activate(ref Guid iid, int clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object iface);
}

[Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IFrostedEndpointVolume {
  int RegisterControlChangeNotify(IntPtr notify);
  int UnregisterControlChangeNotify(IntPtr notify);
  int GetChannelCount(out uint count);
  int SetMasterVolumeLevel(float level, ref Guid ctx);
  int SetMasterVolumeLevelScalar(float level, ref Guid ctx);
  int GetMasterVolumeLevel(out float level);
  int GetMasterVolumeLevelScalar(out float level);
  int SetChannelVolumeLevel(uint channel, float level, ref Guid ctx);
  int SetChannelVolumeLevelScalar(uint channel, float level, ref Guid ctx);
  int GetChannelVolumeLevel(uint channel, out float level);
  int GetChannelVolumeLevelScalar(uint channel, out float level);
  int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, ref Guid ctx);
  int GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
}

public static class FrostedMic {
  static IFrostedEndpointVolume vol;
  // Default recording device (eCapture = 1, eConsole = 0).
  public static void Refresh() {
    vol = null;
    try {
      var en = (IFrostedDeviceEnumerator)new FrostedMMDeviceEnumerator();
      IFrostedDevice dev;
      if (en.GetDefaultAudioEndpoint(1, 0, out dev) != 0 || dev == null) return;
      var iid = typeof(IFrostedEndpointVolume).GUID;
      object o;
      if (dev.Activate(ref iid, 23, IntPtr.Zero, out o) == 0) vol = (IFrostedEndpointVolume)o;
    } catch { vol = null; }
  }
  public static int State() {
    if (vol == null) return -1;
    try { bool m; return vol.GetMute(out m) == 0 ? (m ? 1 : 0) : -1; } catch { return -1; }
  }
}
'@
$last = $null
$n = 0
while ($true) {
  if (($n % 10) -eq 0) { [FrostedMic]::Refresh() } # the default microphone may change
  $state = [FrostedMic]::State()
  if ($state -ne $last -or ($n % 17) -eq 0) {
    [Console]::Out.WriteLine($state)
    [Console]::Out.Flush()
    $last = $state
  }
  if ($ParentPid -and (($n % 20) -eq 0) -and $n -gt 0 -and -not (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue)) { exit }
  $n++
  Start-Sleep -Milliseconds 300
}
