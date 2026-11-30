---
"@motionscript/headless": minor
"@motionscript/renderer": minor
"@motionscript/browser": minor
"@motionscript/renderer-node": minor
---

`@motionscript/headless` renders stills and video in its own process on the machine's GPU (Metal, Vulkan or DX12) through the renderer's native build, with no browser, and encodes video (and decodes video clips and audio) with the host's ffmpeg, found on `PATH` or given as `ffmpegPath`. A host without a GPU installs Mesa's Vulkan driver (`mesa-vulkan-drivers`) and sets `softwareRender`, which picks wgpu's software adapter (lavapipe on Linux, WARP on Windows; macOS has none). `hardwareAcceleration` is accepted and ignored. Playwright and Chromium leave the package, and with them `bundlePage`, the page bridge types (`Bridge`, `ScreenshotRequest`, `ExportRequest`, `ConcatRequest` and their results), the `headed` option and the `BRIDGE_TIMEOUT` and `BRIDGE_INCOMPATIBLE` codes; `listTracks`, `projectName` and `fps` read the loaded entry. `@motionscript/renderer` adds `createHostRenderer`, the page's storage, adapter and backend over a renderer, text shaper, image decoders and video opener a host supplies; `@motionscript/browser` exports `drawFrameAt`, `renderTimeline` and `exportGeometry`, lets `mixAudio` and `mixTimelineAudio` take a host's audio context, decoder and byte source, and loads in plain Node. `@motionscript/renderer-node` is new: the renderer's native build as a Node addon, its prebuilt binary in a platform package npm picks (macOS arm64 and x64, Linux x64 and arm64 with glibc, Windows x64).
