# CoGMLauncher

A Windows control panel for the [Foundry Co-GM Tools](../README.md) — install,
configure, run, and monitor the **Foundry Bridge** and **Session Recorder** from
one dark-themed window, instead of juggling terminals on the game box.

Built with **.NET 8 / WPF** (WPF-UI). Title bar: *Foundry - Claude Co-GM Control*.

## What it does

- **Manages both Node apps** (bridge + recorder) as child processes — **Start /
  Stop** each independently, with an inline status line and a progress indicator.
- **Install / update from GitHub** — pulls the monorepo (git, with a zip-download
  fallback) into a local folder, **preserving each app's `.env` and `node_modules`**
  across updates.
- **Per-app settings** — a popout window to edit each app's `.env` values, with
  dirty/unsaved-changes guarding. **Start is gated** until an app's required
  settings are valid (shows "Settings invalid" until then).
- **Live consoles** — a tab per app (**Bridge Console**, **Recorder Console**)
  streaming stdout/stderr; a console clears at the next start, keeping the last
  run visible until then.
- **Timestamped logs** — every run is written to its own log file; a button opens
  the latest one.
- **Self-update** — checks the repo's GitHub Releases and, if a newer version is
  published, downloads it, swaps the executable, and relaunches.

## Layout

- **App cards** (Bridge, Recorder): **Install** first → then **Start / Stop /
  Settings**, each with a status line.
- **Tabs:** Bridge Console · Recorder Console · Launcher Settings.

## Requirements

- **Windows** with **.NET 8**. The published release is **self-contained** (bundles
  the runtime), so end users don't need .NET installed; building from source needs
  the **.NET 8 SDK**.
- **Node.js** on the machine to actually run the bridge/recorder (the Node path is
  configurable; defaults to `node` on PATH).
- For a **private** repo, a **GitHub Personal Access Token** (set in Launcher
  Settings) so it can download code and releases.

## Install & run

**Option A — release build (recommended):** download the latest
`CoGMLauncher-win-x64.zip` from the repo's Releases, unzip, run
`CoGMLauncher.exe`. It self-updates from later releases.

**Option B — from source:**

```bash
cd CoGMLauncher
dotnet run                       # dev run
# or a self-contained single-file exe (what CI builds):
dotnet publish CoGMLauncher.csproj -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true
```

## First run

1. Open **Launcher Settings** — confirm the repo owner/name, add a **GitHub PAT**
   if the repo is private, set the **Node path** if `node` isn't on PATH, and
   adjust the repo/logs folders if desired.
2. **Install** each app (Bridge, Recorder) — pulls its code from the repo.
3. Open each app's **Settings** and fill in its `.env` (bridge: Foundry login +
   API keys; recorder: Discord + Deepgram). **Start** unlocks once the required
   fields are valid.
4. **Start** the app, watch its **Console** tab, and open the **log** for the full
   run history.

> If an app fails to start with a missing-module error, run `npm install` once in
> its folder under the repo dir (see below).

## Where things live

- Launcher config: `%APPDATA%\CoGMLauncher\config.json`
- Cloned repo (apps): `%LOCALAPPDATA%\FoundryCoGM\repo\` — bridge in
  `foundry-claude-bridge\`, recorder in `session-recorder\`
- Per-run logs: `%LOCALAPPDATA%\FoundryCoGM\logs\`

## Releases / CI

[`.github/workflows/build.yml`](../.github/workflows/build.yml) publishes a
self-contained `win-x64` single-file build on every push to `main`, and attaches
it to a **GitHub Release** when a `v*` tag is pushed — which is what the in-app
self-updater looks for.
