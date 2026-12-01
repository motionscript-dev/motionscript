---
"@motionscript/renderer-native": minor
"@motionscript/renderer-native-darwin-arm64": minor
"@motionscript/renderer-native-darwin-x64": minor
"@motionscript/renderer-native-linux-x64-gnu": minor
"@motionscript/renderer-native-linux-arm64-gnu": minor
"@motionscript/renderer-native-win32-x64-msvc": minor
"@motionscript/renderer": minor
"@motionscript/server": minor
---

`@motionscript/renderer-native` exports video itself: `exportBegin`, `exportFrame`, `exportFinish` and `exportAbort` draw each frame, average it down and convert it to NV12 on the GPU, and pipe it into ffmpeg from a thread of the addon's, choosing the GPU's own encoder where ffmpeg can open it (NVENC, AMF, Quick Sync, VideoToolbox) and the CPU's otherwise; `videoEncoder` says which. On an NVIDIA GPU under Vulkan (Windows, Linux), H.264 and HEVC are encoded by NVENC straight from GPU memory (`lanes`, `direct`). `@motionscript/server` encodes through it (a 10 s 1080p export on an M4 takes 1.3 s with libx264, 1.7 s with VideoToolbox) and adds `videoEncoder()` for a host choosing between routes. `read_pixels` and `HostRenderContext.readPixels` lose the `downsample` argument the previous pipeline used; `HostRenderContext.hostSurface` gives a host the surface it draws on.
