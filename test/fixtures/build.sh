#!/bin/bash
# Builds one small test program per platform into dist/fixtures, packed the way
# itch uploads are. Needs Docker, a JDK and the Android SDK (build-tools, android-34).
set -euo pipefail
cd "$(dirname "$0")/../.."
src=$PWD/test/fixtures out=$PWD/dist/fixtures sdk=${ANDROID_HOME:-$HOME/Android/Sdk}
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
mkdir -p "$out"

web() { mkdir "$work/web"; cp "$src/web-index.html" "$work/web/index.html"; cp "$src/web-game.js" "$work/web/game.js"; rm -f "$out/web.zip"; (cd "$work/web" && zip -qr "$out/web.zip" .); }

# Ubuntu 20.04 has the same glibc as Steam Linux Runtime 3.0 (sniper).
linux() { # docker-arch name
  mkdir -p "$work/$2/Linux Test"
  docker run --rm --platform "linux/$1" -v "$src:/src:ro" -v "$work/$2:/out" ubuntu:20.04 sh -euc "
    apt-get update -qq >/dev/null; apt-get install -y -qq --no-install-recommends gcc libc6-dev libx11-dev libgl-dev >/dev/null 2>&1
    gcc -O2 /src/window-linux.c -o '/out/Linux Test/Linux Test' -lGL -lX11; chown -R $(id -u):$(id -g) /out"
  tar -czf "$out/$2.tar.gz" -C "$work/$2" "Linux Test"
}

windows() {
  mkdir -p "$work/windows"
  docker run --rm -v "$src:/src:ro" -v "$work/windows:/out" debian:12 sh -euc "
    apt-get update -qq >/dev/null; apt-get install -y -qq gcc-mingw-w64-x86-64-win32 >/dev/null 2>&1
    x86_64-w64-mingw32-gcc -O2 -static -mwindows /src/window-windows.c -o '/out/Windows Test.exe' -lopengl32 -lgdi32; chown -R $(id -u):$(id -g) /out"
  rm -f "$out/windows.zip"; (cd "$work/windows" && zip -qr "$out/windows.zip" .)
}

apk() {
  local tools; tools=$(ls -d "$sdk"/build-tools/* | sort -V | tail -1); local jar=$sdk/platforms/android-34/android.jar a=$work/apk
  mkdir -p "$a/classes"
  javac -source 8 -target 8 -nowarn -classpath "$jar" -d "$a/classes" "$src/apk/Main.java" 2>/dev/null
  "$tools/d8" --min-api 26 --lib "$jar" --output "$a" "$a"/classes/io/itch/frametest/*.class
  "$tools/aapt2" link -o "$a/base.apk" --manifest "$src/apk/AndroidManifest.xml" -I "$jar" --min-sdk-version 26 --target-sdk-version 30
  (cd "$a" && zip -q base.apk classes.dex)
  sign "$a" android.apk
}

sign() { # folder-with-base.apk output-name
  local tools; tools=$(ls -d "$sdk"/build-tools/* | sort -V | tail -1)
  "$tools/zipalign" -f 4 "$1/base.apk" "$1/aligned.apk"
  keytool -genkeypair -keystore "$1/test.jks" -storepass testonly -keypass testonly -alias t -keyalg RSA -dname CN=itch-frame-test >/dev/null 2>&1
  "$tools/apksigner" sign --ks "$1/test.jks" --ks-pass pass:testonly --out "$out/$2" "$1/aligned.apk" 2>/dev/null
}

# Khronos' own sample as an Android app, the way standalone headset games are packed.
vr_apk() {
  local tools ndk; tools=$(ls -d "$sdk"/build-tools/* | sort -V | tail -1); ndk=$(ls -d "$sdk"/ndk/* | sort -V | tail -1)
  local jar=$sdk/platforms/android-34/android.jar a=$work/vr-apk
  mkdir -p "$a/lib/arm64-v8a"
  git clone -q --depth 1 --branch release-1.1.47 https://github.com/KhronosGroup/OpenXR-SDK-Source "$a/s" 2>/dev/null
  sed -i 's/std::string GraphicsPlugin;/std::string GraphicsPlugin{"Vulkan2"};/' "$a/s/src/tests/hello_xr/options.h"
  grep -q 'GraphicsPlugin{' "$a/s/src/tests/hello_xr/options.h"
  sed -i 's/ALooper_pollAll/ALooper_pollOnce/' "$a/s/src/tests/hello_xr/main.cpp" # gone from current NDKs
  cmake -S "$a/s" -B "$a/b" -G Ninja -DCMAKE_BUILD_TYPE=Release -DCMAKE_TOOLCHAIN_FILE="$ndk/build/cmake/android.toolchain.cmake" \
    -DANDROID_ABI=arm64-v8a -DANDROID_PLATFORM=android-26 -DANDROID_STL=c++_shared -DBUILD_TESTS=ON -DBUILD_API_LAYERS=OFF \
    -DBUILD_CONFORMANCE_TESTS=OFF -DGLSLANG_VALIDATOR= -DGLSL_COMPILER="$ndk/shader-tools/linux-x86_64/glslc" >"$a/log" 2>&1 || { tail -20 "$a/log"; return 1; }
  ninja -C "$a/b" hello_xr openxr_loader >>"$a/log" 2>&1 || { grep -A8 -m2 "error:" "$a/log"; return 1; }
  find "$a/b" -name libhello_xr.so -exec cp {} "$a/lib/arm64-v8a/" \; ; find "$a/b" -name libopenxr_loader.so -exec cp {} "$a/lib/arm64-v8a/" \;
  cp "$ndk"/toolchains/llvm/prebuilt/linux-x86_64/sysroot/usr/lib/aarch64-linux-android/libc++_shared.so "$a/lib/arm64-v8a/"
  "$ndk"/toolchains/llvm/prebuilt/linux-x86_64/bin/llvm-strip "$a"/lib/arm64-v8a/*.so
  "$tools/aapt2" link -o "$a/base.apk" --manifest "$src/apk/VrManifest.xml" -I "$jar" --min-sdk-version 26 --target-sdk-version 30
  (cd "$a" && zip -q base.apk lib/arm64-v8a/*.so)
  sign "$a" vr-android.apk
}

# Khronos' own sample: a native OpenXR program that draws cubes in the headset.
# Games are started without arguments and with an empty stdin, so its graphics choice
# becomes a default and end-of-file no longer counts as the key press that ends it.
vr() {
  mkdir -p "$work/vr/hello_xr"
  docker run --rm --platform linux/arm64 -v "$work/vr/hello_xr:/out" ubuntu:24.04 sh -euc "
    apt-get update -qq >/dev/null; apt-get install -y -qq git cmake ninja-build g++ python3 libvulkan-dev glslang-tools libx11-dev libx11-xcb-dev libxxf86vm-dev libxrandr-dev libxcb-keysyms1-dev libxcb-randr0-dev libxcb-glx0-dev libxcb-dri2-0-dev libgl-dev mesa-common-dev ca-certificates >/dev/null 2>&1
    git clone -q --depth 1 --branch release-1.1.47 https://github.com/KhronosGroup/OpenXR-SDK-Source /s
    sed -i 's/std::string GraphicsPlugin;/std::string GraphicsPlugin{\"Vulkan2\"};/' /s/src/tests/hello_xr/options.h; grep -q 'GraphicsPlugin{' /s/src/tests/hello_xr/options.h
    sed -i 's/(void)getchar();/while (getchar() == EOF) std::this_thread::sleep_for(std::chrono::seconds(1));/' /s/src/tests/hello_xr/main.cpp; grep -q 'getchar() == EOF' /s/src/tests/hello_xr/main.cpp
    cmake -S /s -B /b -G Ninja -DCMAKE_BUILD_TYPE=Release -DDYNAMIC_LOADER=OFF -DBUILD_TESTS=ON -DBUILD_CONFORMANCE_TESTS=OFF >/dev/null
    ninja -C /b hello_xr >/dev/null; cp /b/src/tests/hello_xr/hello_xr /out/; cp /s/LICENSE /out/; chown -R $(id -u):$(id -g) /out"
  tar -czf "$out/vr-arm64.tar.gz" -C "$work/vr" hello_xr
}

for part in ${*:-web linux-x64 linux-arm64 windows apk vr vr_apk}; do
  case $part in linux-x64) linux amd64 linux-x64;; linux-arm64) linux arm64 linux-arm64;; *) "$part";; esac
  echo "built $part"
done
ls -la "$out"
