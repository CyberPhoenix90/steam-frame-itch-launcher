# What we found on the Frame

Measured on one Frame on 2026-12-16: SteamOS 0.5.11 (build 20261201.6121205), glibc 2.43, SteamVR 2.19.5.

## Starting a game

Steam is always started with `-cef-enable-debugging` (`/usr/share/deckard/RUNSTEAM.sh`), so its UI can be reached on
`127.0.0.1:8080`, with or without Developer Mode. In the page `SharedJSContext`, the calls Steam's own UI uses make an
ordinary non-Steam title and start it:

```js
appid = await SteamClient.Apps.AddShortcut(name, program, '', '')   // then SetShortcutName, …Exe, …StartDir, …LaunchOptions, …IsVR
await SteamClient.Apps.SpecifyCompatTool(appid, tool)
SteamClient.Apps.RunGame(gameid, '', -1, 100)                       // TerminateApp, RemoveShortcut, SetCustomArtworkForApp
```

These are not a public interface; a Steam update can change them. Developer Mode was on during all tests.

| Type | Tool | Command Steam built |
|---|---|---|
| Windows | `proton-stable` | `SteamLinuxRuntime_4-arm64/_v2-entry-point -- Proton 11.0 (ARM64)/proton waitforexitandrun GAME` |
| Linux x86-64 | `SteamLinuxRuntime_sniper` | `FEX-Emu/fex-compat-tool waitforexitandrun -- SteamLinuxRuntime_sniper/_v2-entry-point -- GAME` |
| Linux ARM64 | `steamlinuxruntime_steamrt4-arm64` | `SteamLinuxRuntime_4-arm64/_v2-entry-point -- GAME` |
| Android | `lepton` | `Lepton/lepton waitforexitandrun -- GAME.apk` |

- **Always name a tool.** Without one Steam takes Proton, even for an ARM64 Linux program. That runs, but with a needless
  390 MB Windows folder. With an unknown name Steam refuses (`AppError_51` in `console_log.txt`). `compat_log.txt` lists the names.
- **x86-64 Linux games work**, with the GPU. Public notes say they do not start; those used `SteamLinuxRuntime_4`, which
  is not installed. Runtime 3.0 (sniper) is, and Steam ties it to FEX.
- **No tool starts a program directly on the system.** `SteamLinuxRuntime_4-arm64` (the name the developer kit uses) does so
  for a moment after it is set; later Steam refuses it (`AppError_51`, "Tool 0 is unknown" in `compat_log.txt`). `native` is
  refused at once. The launcher needs the system, as the containers have no `libgtk-3.so.0` and Electron ends without it. So
  it uses the real ARM64 runtime, and `itch-frame.sh` leaves that container with
  `steam-runtime-launch-client --alongside-steam --host -- PROGRAM`. Steam still sees the title as running.
- Saves are in `steamapps/compatdata/<appid>`. Steam leaves that folder and custom artwork behind when a title is removed.
- Games get an empty stdin. Their output is in `~/.local/share/Steam/logs/steam_output.log`.
- Started from Steam's library, these titles show Steam's overlay with Resume while they load; it goes away once
  the game's panel is up (`AutoHideDashboardForOverlay` in `vrwebhelper_systemui.txt`).

The launcher first used the channel of Valve's devkit client (`devkit-1 steam://devkit-1/…` in `~/.steam/steam.pipe`). It needs
Developer Mode, starts games only from `~/devkit-game` and names them `Devkit Game: <id>`.

## Installing without root

`/home` is a partition of its own, which system updates do not touch; the rest of the system is read-only. The
desktop is not a separate mode as on the Steam Deck: "Desktop" in the Frame's app launcher runs `steamos-nested-desktop`, a
1280x800 Plasma session in a window, while Steam and gamescope keep running. So the installer reaches Steam from there as from anywhere.
Programs in that window inherit Steam's environment for games, but have a session bus and an `XDG_RUNTIME_DIR` of their own
(`$XDG_RUNTIME_DIR/nested_plasma`), so `systemctl --user` does not reach the headset's services.

Steam's UI answers before its library is loaded, and `appStore` is then empty. Anything that looks for an existing title
first has to wait for `App.GetServicesInitialized()`.

## VR

A native OpenXR program needs nothing special: `~/.config/openxr/1/active_runtime.json` points at SteamVR.
Started this way it became `VRApplication_OpenXRScene` with the key `steam.app.<appid>`, at 1728x1728 per eye.

Starting a VR game from another app's panel leaves the SteamVR dashboard open over it: 0.3 s after the scene starts,
SteamVR moves that panel into the dashboard (`SetDockLocation`) and opens it. Unlike for flat games, nothing closes
it. So the launcher calls `SteamClient.OpenVR.VROverlay.HideDashboard()`, which is what Steam's Resume button does,
for the first 1.5 s of a scene. The moment comes from `StartSceneApplicationTransitionFromProcess(..., steam.app.<appid>)`
in SteamVR's `vrserver.txt`, also written for Windows games under Proton. `RegisterForVRSceneAppChange` did not
report the non-Steam title (headset in standby).

## Android

Lepton is Android 11 (API 30), arm64-v8a only; other APKs are refused at install. A flat app has to have an
empty `lepton-show-flatscreen` file beside the APK. Known from others' tests, not ours: it has no clipboard
service, so older Godot (4.3), SDL2 and Jetpack Compose (before 1.11) apps crash.

## itch.io

A browser whose user agent contains "itch" is taken for itch's own app and gets `itch://install` links in
place of downloads, so the itch.io view calls itself FrameLauncher.

## Why Electron and not Mirage

Browser games need a Chromium on the headset anyway, and Mirage cooks its fonts ahead of time while itch
titles can be in any script. Electron also uses SteamOS's own GPU driver, unlike the Chromium Flatpak, whose
driver is linked to GPU hangs in the Aurora notes. Mirage remains the natural choice for an immersive
library: everything in `src/core` is usable from outside the window through `bin/cli.js`.

### Quest games

Khronos' OpenXR sample, packed as a Quest-style APK, became the VR scene through Lepton. SteamVR's own OpenXR runtime
is mounted into the container, so an OpenXR APK with the standard loader needs no changes. Other games may need some, which the
launcher makes in the installed copy (`src/core/apk-adapt.js`) and then signs with a key of its own (`apk-sign.js`):

- **Meta's OpenXR loader.** Games made with Meta's SDK carry a `libopenxr_loader.so` that only looks for Meta's driver
  (`com.oculus.systemdriver`), so the game starts but not in VR. Replaced by SteamVR's `bin/androidarm64/libopenxr_loader.so`.
- **No clipboard.** Lepton's Android has no clipboard service. Godot 4.3 and 4.4 require it as they start and crash
  (`null cannot be cast to non-null type android.content.ClipboardManager`); 4.2 and 4.5 do not. The check is taken out of
  the game's code. Such a game may still fail at the moment it copies or pastes text.

- **The start screen.** Lepton only takes an `<activity>` with `MAIN` and `LAUNCHER`, and otherwise exits at once ("malformed .apk
  metadata"). Godot 4.7 puts `LAUNCHER` on an `<activity-alias>`, and builds for Meta's store can carry `INFO` instead. An intent
  filter is added to the real activity. This and the clipboard also concern flat games.

Open Saber 0.5.0 (Godot 4.3) needed the first two and was then played in the headset. WolfSharp 1.2026.10.17 (Godot 4.7, already
with the standard loader) needed the third and then became the VR scene, started over SSH.

### Flat games

With `lepton-show-flatscreen` Lepton shows the whole Android screen (1920x1080), as on a tablet. Left alone, that is the
home screen for 4 seconds (15 on a game's first start, while it is installed), then the game in a window with a title bar,
and Android's buttons below it. What the launcher does about it:

- **Window.** Lepton's Android opens every app as a floating window (`ActivityManagerService.startActivityAsUserWithFeature`
  always asks for windowing mode 5). An app that cannot be resized gets the whole screen, so the launcher writes
  `android:resizeableActivity="false"` into the manifest. Portrait games then stand upright in the middle.
- **Buttons.** `setprop qemu.hw.mainkeys 1`, before Android's window manager starts.
- **Home screen.** `com.android.launcher3` and System UI's `ImageWallpaper` are disabled once Android has booted. Before
  that, `pm` upsets the installation and the container ends. The wallpaper can show for half a second.
- `src/core/android-screen.sh` does the last two from outside with `podman exec`. It is in the title's launch options, so it
  also works when the game is started from Steam's library.
- Did not work: `policy_control` (ignored), `enable_freeform_support` (the feature is built in), killing System UI (restarts),
  and `waydroid.active_apps`, which shows one app only: gamescope disconnects Lepton when it opens its second window.

`gamescopectl screenshot FILE` with `GAMESCOPE_WAYLAND_DISPLAY=gamescope-0` saves what a flat game shows in the headset.

### Changed games

A changed APK no longer has its developer's signature; a game that checks it would notice. Lepton keeps Android's log
of a game that ends early in `~/.local/share/Steam/logs/lepton-logcats/steamlaunch-<appid>/`.

What else decides whether one runs:

- **OpenXR, not VrApi.** There is no VrApi runtime. An APK with `libvrapi.so` and no `libopenxr_loader.so` gets a warning.
- **Android 11.** `minSdkVersion` above 30 is refused, by Lepton too.
- **One APK at the top of the folder, expansion files in `obb/` beside it.** The launcher lays downloads out this way, and
  adds `.obb` files downloaded separately. The game then finds them in `/sdcard/Android/obb/<package>`.
- **Extensions.** The runtime names Touch controller bindings, hand tracking, foveation, SpaceWarp and refresh rate. It does
  not name `XR_FB_passthrough`, so mixed-reality games will lack their view of the room. Not tested: Meta's platform
  services (accounts, entitlement checks, some multiplayer), which are not part of Lepton.

Lepton shares the user's Documents, Downloads and Videos folders with every Android app it runs.

## Following a game

Steam does not tell us how a start goes, but its logs in `~/.local/share/Steam/logs` do, for every type (`src/core/watch.js`):

| What | Where |
|---|---|
| began, ended | `steam_output.log`: `Adding process N for gameID G`, `game stopped [gameid=G]`; G is `appid << 32 | 0x02000000` |
| what the game printed, and Lepton's and Proton's steps | `steam_output.log`, between those two |
| its window is there | `vrwebhelper_systemui.txt`: `[Overlays] Created: valve.steam.desktopgame.<appid>` |
| it is in VR | `vrserver.txt`: `StartSceneApplicationTransitionFromProcess(..., steam.app.<appid>)` |
| why an Android game crashed | `lepton-logcats/steamlaunch-<appid>/logcat-crash.log` |
| Steam refused | `console_log.txt`: `[AppID <appid>, …] : LaunchApp failed with AppError_N` |

- Proton hides Wine's messages. The launch option `WINEDEBUG=-all,err+module,err+seh %command%` brings back the ones that name a
  missing DLL. 
- Ending a flat Android game through Steam (`TerminateApp`) can leave its Lepton container running, so the launcher removes
  `lepton-steamlaunch-<appid>` itself.
