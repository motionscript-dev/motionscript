---
"@motionscript/server": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
"@motionscript/renderer-native-darwin-arm64": minor
"@motionscript/renderer-native-darwin-x64": minor
"@motionscript/renderer-native-linux-x64-gnu": minor
"@motionscript/renderer-native-linux-arm64-gnu": minor
"@motionscript/renderer-native-win32-x64-msvc": minor
---

`@motionscript/server` exports video about 2.5× faster. Each supersampled frame is averaged down to the output size on the GPU before it is read back (a quarter of the bytes, and ffmpeg no longer resizes on one core), the next frame draws while ffmpeg encodes the last, and `hardwareAcceleration` now picks the machine's hardware encoder where one works (VideoToolbox on a Mac, NVENC on an NVIDIA GPU; `'prefer-software'` keeps libx264, libx265 or libsvtav1). `@motionscript/renderer-native`'s `read_pixels` and `@motionscript/renderer`'s `HostRenderContext.readPixels` take an optional `downsample` factor.
