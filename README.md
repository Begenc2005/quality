<p align="center"><img src="docs/icon.png" width="112" alt=""></p>
<h1 align="center">Safelight</h1>
<p align="center">An AI photo enhancer for Windows and Android.<br>
It works completely offline: no server, no account, no ads, no tracking.</p>

![The start screen: a lake at dusk, sharp inside the frame and out of focus around it](docs/desktop-start.jpg)

| | |
| --- | --- |
| ![Choosing the model and the size](docs/desktop-options.jpg) | ![The photo comes into focus tile by tile](docs/desktop-enhancing.jpg) |
| ![Comparing the original and the result](docs/desktop-result.jpg) | ![The library, in the light theme](docs/desktop-library.jpg) |

<p align="center">
<img src="docs/phone-start.jpg" width="19%" alt="Phone: start">
<img src="docs/phone-options.jpg" width="19%" alt="Phone: a photo with its options">
<img src="docs/phone-enhancing.jpg" width="19%" alt="Phone: enhancing">
<img src="docs/phone-result.jpg" width="19%" alt="Phone: the result">
<img src="docs/phone-library.jpg" width="19%" alt="Phone: the library">
</p>

### Or develop your photos in a darkroom

The button at the top right changes the look: light, dark, like the system, or *Darkroom*, where the same app is a
room with a red lamp, trays and a drying line.

| | | |
| --- | --- | --- |
| ![The bench under a red light](docs/desktop-bench.jpg) | ![A photo develops in the tray](docs/desktop-tray.jpg) | ![Finished prints on the drying line](docs/desktop-line.jpg) |

## Install

Download the newest version from the [Releases](../../releases/latest) page.

**Windows 10 and 11 (64-bit).** Download `Safelight.exe` and double-click it. It is one file with everything
inside, and nothing is installed. The program has no paid signature, so Windows may show "Windows protected
your PC": choose *More info*, then *Run anyway*. The first start puts the AI engine (about 50 MB) into
`%LOCALAPPDATA%\Safelight`, where the finished prints are kept too. To remove Safelight completely, delete
that folder and the program. You need a graphics driver with Vulkan (AMD, Intel
or NVIDIA, from about 2016 on) and the WebView2 Runtime, which Windows 11 has built in.

**Android 8 and newer (64-bit).** Open `Safelight-Android.apk` on the phone and allow the installation. If the
phone says that the app conflicts with an installed one, the old version was signed with another key: remove
it first. Its library is deleted with it, so save the photos you want to keep.

## What it does

- Opens JPG, PNG, WebP and BMP, and HEIC on Android. Turns phone photos the right way up, converts wide
  colours to sRGB and keeps transparency.
- **Camera:** take a photo in the app and it is enhanced at once. Uses the full still-photo resolution.
- **Three models:** *Photo* (`realesrgan-x4plus`), *Illustration* (`realesrgan-x4plus-anime`) and *Fast*
  (`realesr-animevideov3`).
- **Three sizes:** same size but cleaner, 2x and 4x.
- Several photos at once, real progress per tile, time left, and a cancel button.
- Saves PNG, JPG or WebP. The original file is never changed. Shares to other apps, and on Android also
  receives photos from them.
- The library keeps the last 60 results, with undo when you delete one.

### Large photos

A phone photo has hundreds of times more pixels than the AI can read in a few seconds. Safelight therefore
measures your device once, shows an estimate before it starts, and by default gives the AI as much of the
photo as fits into about three minutes. The fine detail that the AI did not see is taken from your original
wherever it is real structure and not noise. *More detail* removes the time limit. A result never has
fewer pixels than the original.

## How it works

```
ui/        the shared interface: TypeScript, WebGL2 and hand-written GLSL, no framework
core/      shared C++: size and time planning, scaling, joining tiles, PNG writing, ncnn tiler
windows/   C++20 host with WebView2; one .exe with the interface, engine and models inside
android/   Kotlin host, CameraX, foreground service; runs ncnn through JNI
models/    the model files (downloaded, not in git)
scripts/   downloads with pinned hashes, tests, icons
```

The interface has two looks that share everything but the drawing. In the modern one ([`ui/src/modern`](ui/src/modern))
a single frame on one canvas moves through all screens, and blur has a meaning: what the AI has not read yet is out
of focus. The darkroom is one 3D scene with one camera. Devices that draw slowly lose the costly effects first and
keep the movement. Both hosts answer the same small set of messages
([`ui/src/bridge.ts`](ui/src/bridge.ts)). Pictures never pass through that bridge; they travel as files behind
a local address that only the app's own page can open.

Every tile is computed with at least 10 real neighbouring pixels around it, and overlaps the next one by a few
pixels, where they fade into each other. On Windows each tile goes to the engine as its own small file, so it
appears on the screen at the moment it is really finished.

## Build

GitHub Actions builds and tests everything on each push ([`build.yml`](.github/workflows/build.yml)).
To build by hand you need Python 3.12 or newer and Node 22:

```sh
cd ui && npm ci && npm run build && cd ..
```

**Windows** (Visual Studio 2022 or newer with C++, CMake):

```sh
python scripts/fetch_components.py engine webview2 libwebp zlib
cmake -S windows -B build/windows -A x64
cmake --build build/windows --config Release      # result: build/windows/Release/Safelight.exe
```

**Android** (JDK 17, Android SDK 36, NDK 30.0.16248370, CMake 3.31.6):

```sh
python3 scripts/fetch_components.py engine ncnn-android
cd android && ./gradlew assembleRelease
```

The NDK must be r30: ncnn 20261020 was built with it and does not link with older ones.

To sign releases with your own key, add these repository secrets: `SAFELIGHT_KEYSTORE_BASE64`,
`SAFELIGHT_KEYSTORE_PASSWORD`, `SAFELIGHT_KEY_ALIAS`, `SAFELIGHT_KEY_PASSWORD`. Without them each build makes a
temporary key.

## Tests

| What | How |
| --- | --- |
| Core: planning, scaling, joining, PNG | `core/tests/core_test.cpp` on Linux |
| Engine: colours, seams, cancel | `scripts/test_engine.py`, on the processor and on software Vulkan |
| Interface: behaviour and screenshots | `ui/tests`, Chromium with a stand-in host that is never shipped |
| Android: pictures, camera, gallery, window | `android/app/src/androidTest` in an emulator, plus a start of the signed APK |
| Windows: the finished app with the real engine | `scripts/windows_test.mjs` with Mesa's software Vulkan driver |

The test photo of the cat Chelsea is by Stéfan van der Walt (CC0). The coffee cup, the rocket and the
stars come with scikit-image and are CC0 or public domain.

## Licences

Safelight uses Real-ESRGAN, realesrgan-ncnn-vulkan, ncnn and other free software and fonts. All licences are in
[THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md); the same file is packed into both apps.
