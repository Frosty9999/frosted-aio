# Frosted-AIO

An unofficial Windows control app for **TRYX Panorama AIO coolers** with the curved 2240×1080 pump screen.
It replaces the official KANALI app with a minimal dark interface and talks to the cooler directly. No TRYX
software is needed or included.

> **Not affiliated with TRYX.** TRYX, KANALI and Panorama are trademarks of their owner. This is a
> community project, tested on a **Panorama SE (PASE_1021)**. Other Panorama models use the same USB
> protocol and may work, but are untested. Use at your own risk.

## Features

- **Live dashboard:** CPU and GPU temperature, load, clock and power, with a 60-second graph.
- **Pump screen:**
  - On/off, brightness and the standby animation.
  - Full-screen video, split screen with a separate image, GIF or video on each side, or **kaleidoscope**
    (the cooler mirrors the left or right half of a full-screen video). Click a video's name to give it your own name.
  - Uploading converts your files to the cooler's format, after you choose the part of the picture to use
    (drag and zoom a frame the shape of the screen) and, for videos, where it starts and ends. Delete files
    stored on the cooler.
  - Your own boot and standby videos, an idle video while you're away, and turning the video upside down.
- **Stats overlay:** up to 8 items, including temperatures, usage, clocks, power, RAM, network speed, disk,
  fan %, clock, date, custom text, the game's FPS and frame time, the battery of a Bluetooth controller or
  headset, uptime, game time, microphone state, Twitch viewers and followers (or YouTube subscribers), and up
  to 8 of any sensor LibreHardwareMonitor can read (SSD, motherboard, RAM, case fans...). Stats are picked
  per slot from a grouped dropdown, and any slot can be left empty (L1, L2 and L4, say). Choose a layout preset
  (or **Free**, with up to 16 stats you drag anywhere on the preview with snap guides and arrow-key nudging, and give
  each stat its own colour and size), **Smart** stats that show one thing while a game runs, music plays or the
  GPU is busy and another the rest of the time, 12/24-hour clock with optional seconds and five date styles, a text shadow or dark box for busy videos, any of the cooler's 34 built-in fonts (Roboto in 9 weights with italics, Roboto Condensed, Orbitron), size and any colour,
  plus CPU/GPU brand badges. Temperatures can fade from cool to hot colours, and up to 5 stat pages can take
  turns on the screen.
- **Game summary:** when a game closes, the pump screen shows time played, average and 1% low FPS and the
  hottest CPU and GPU for 30 seconds. Every session is listed in the History tab and saved to games.csv.
- **Now Playing:** the song Windows' media controls report (Spotify, browsers and more), as a centred line at
  the top or bottom, with play/pause and skip buttons.
- **Fan curve:** drag the points, or set a fixed speed. **Automatic tuning** loads the CPU, steps the fans down
  and builds the quietest curve that keeps it under your target temperature.
- **Profiles:** named setups of screen media, brightness, overlay, Now Playing and fan curve. Each can switch
  on automatically while a chosen game or program runs, and switches back when it closes.
- **Temperature alerts:** a Windows notification, fans at 100% and red overlay text when the CPU or GPU stays
  over your limit. A **pump warning** does the same, with "PUMP STOPPED" on the screen, if the pump stops.
  A 0 RPM reading only counts if the CPU stays at 90 °C or more too, because some coolers leave the speed out under load.
- **Drive health:** a warning when Windows reports a drive failing, heavily worn or with uncorrected errors.
- **Mic muted banner:** a red "MIC MUTED" on the pump screen while Windows' microphone is muted.
- **Notification banner:** Windows notifications from the apps you pick (Discord, say) flash on the pump screen
  for a few seconds, with the app and title (and the message, if you want).
- **Colour rules:** any stat's number turns a colour above or below a limit, like GPU usage red above 90%.
- **Number formats:** decimals and units per stat, like GHz instead of MHz or Mbps instead of MB/s.
- **Text from a file:** a stat that shows the first line of any text file, re-read every second.
- **Layout gallery:** six ready-made looks (Classic, Minimal, Gamer, Big temps, Clock only, Streamer), each shown live
  with your own stats. One click applies it, and Undo look puts your old layout back.
- **Save a pump screenshot:** saves exactly what the pump shows, video frame and stats, as a 2240×1080 PNG.
- **Download progress:** while a Steam game or Windows Update downloads, a bar on the pump screen shows the percentage,
  speed and time left, and a green banner says when a game is ready to play. Or add the "Download %" stat to a page.
- **Languages:** English, Spanish, French, German and Portuguese. Follows Windows' language, or pick one in Settings.
  Text on the pump screen stays in English.
- **Case lighting with Lumina:** your case lights flash red during temperature alerts and when the pump stops, flash with
  notifications and colour rules, and can follow the video's or the text's colour. Uses Lumina's local API with a key you make in Lumina.
- **Match video:** picks a readable text colour from the video on the screen, and can keep doing it when the video changes.
- **Keyboard shortcuts:** system-wide keys for screen on/off, next profile, night mode, fan boost, brightness,
  play/pause, peeking at a stat page for a few seconds, and each profile.
- **Phone remote:** a page for your phone's browser on the home network (scan the QR code, sign in with a
  6-digit PIN) to switch profiles and videos, change brightness, and toggle night mode and fan boost.
- **Night mode:** dim or turn off the screen on a schedule, when the PC is idle, or while Windows is locked
  (optionally showing only the time and date).
- **Stats history:** one CSV per day in `Documents\Frosted-AIO\History`, with charts in the app.
- **Backup & restore:** save every setting and profile (and optionally your media library) to one .zip.
  Restoring on a new PC can re-upload anything your profiles use that isn't on the cooler.
- **Runs quietly:** system tray, start at sign-in, no administrator prompt after install, and in-app updates
  from GitHub Releases.

## Install

1. Download `Frosted-AIO-Setup-<version>.exe` from [Releases](https://github.com/Frosty9999/frosted-aio/releases)
   and run it. The installer isn't code-signed, so Windows SmartScreen may warn. Choose **More info**, then
   **Run anyway**.
2. If KANALI is installed, quit it, and turn off its startup in Frosted-AIO's Settings (or uninstall KANALI).
   Only one app can drive the cooler at a time.

**Requirements:**
- Windows 10 or 11, 64-bit.
- **[PawnIO](https://pawnio.eu/)**, the driver LibreHardwareMonitor uses to read CPU temperature, clock and
  power. KANALI installs it. Without it, CPU readings show 0.

## How it works

| Part | What it does |
|---|---|
| `src/cooler.js`, `src/usbio.ps1` | Talks to the cooler over USB through Windows' built-in driver. Each message is `"TRYX"` + a 4-byte little-endian length + a protobuf message. |
| `src/protocol/*.proto` | Message definitions for the cooler's USB protocol. |
| `src/sensors.ps1` | Reads PC sensors with [LibreHardwareMonitor](https://github.com/LibreHardwareMonitor/LibreHardwareMonitor). |
| `src/media.js` | Converts videos, GIFs and images to the cooler's H.264 format with FFmpeg. |
| `src/overlay.js` | Lays out the stats overlay. The same code drives the cooler and the in-app preview. |
| `src/nowplaying.ps1` | Reads Windows' media controls for Now Playing. |
| `src/updater.js` | Checks this repo's latest release and installs it. |
| `src/backup.js` | Backup .zip files (via Windows' built-in .NET zip support) and safe restore. |
| `src/profiles.js` | Profiles and the running-program check for auto-switching. |
| `src/fps.js` | FPS counter (Intel PresentMon) and Bluetooth battery levels. |
| `src/fantune.js` | Automatic fan-curve tuning. |
| `src/drives.js` | Drive health from Windows' Storage cmdlets. |
| `src/stream.js` | Twitch stats (via decapi.me) and YouTube subscribers (YouTube Data API, your own key). |
| `src/remote.js`, `src/remote/` | The phone remote's web server and page. It only answers devices on the local network, and needs the PIN. |

Connecting is three requests: `get_device_info`, `get_sys_config`, then `get_device_auth`, which the cooler
answers with `"ok"`. Uploads go `file_transmit_begin`, then 256 KB `file_transmit_data` pieces, then
`file_transmit_end` with a CRC-32C of the whole file.

## Build

Requirements: Node.js 20+ and Windows PowerShell 5.1.

```bash
npm install
```
```bash
npm run vendor
```
```bash
npm run dist
```

- `npm run vendor` downloads FFmpeg 8.1 (BtbN GPL build), LibreHardwareMonitorLib 0.9.6 and PresentMon 2.6.0 into `vendor\`.
- `npm run dist` builds `dist\Frosted-AIO-Setup-<version>.exe`. After editing `build/icon.svg`, run `npm run icon` to regenerate every icon size.
- For development, `npm start` runs the app from source (as administrator, for sensors and the cooler).
- `npm start -- --ui-test` runs the interface without touching the cooler, with sample data and throwaway settings.

## Releasing

1. Bump `version` in `package.json`.
2. Run `npm run dist`.
3. Create a GitHub release tagged `v<version>` with the installer attached. Installed copies offer the
   update in **Settings → Updates**.

## Licence

MIT, see [LICENSE](LICENSE). Bundled components keep their own licences:
- FFmpeg: GPL-3.0
- LibreHardwareMonitor: MPL-2.0
- PresentMon: MIT (Intel)
- qrcode-generator: MIT
- Roboto and Orbitron fonts: OFL-1.1
