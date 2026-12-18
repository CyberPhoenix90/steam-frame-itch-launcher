#!/bin/bash
# Steam runs this with Lepton's command line when it starts an Android game that plays on a screen.
# Lepton then shows all of Android: its home screen until the game opens, and its buttons below the game.
# This turns them off in the game's own Android, from outside, while that starts. Without a home screen
# Android shows a black one that says it is starting.

inside='
setprop qemu.hw.mainkeys 1 # "has real buttons": Android reads this within its first second
until [ "$(getprop sys.boot_completed)" = 1 ]; do sleep 0.05; done # sooner, the rest would upset the installation
pm disable com.android.launcher3
pm disable com.android.systemui/com.android.systemui.ImageWallpaper
true
'
clean_up() {
  unset LD_PRELOAD LD_LIBRARY_PATH
  for ((i = 0; i < 600; i++)); do # Android is up within seconds
    podman exec "lepton-steamlaunch-$SteamAppId" sh -c "$inside" && return
    sleep 0.05
  done
}
clean_up </dev/null >/dev/null 2>&1 &
exec "$@"
