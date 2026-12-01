# Server rendering without Chromium: plan

On 2026-11-30 `headless` was renamed `server` and `renderer-node` `renderer-native`; `server` now imports `runtime` instead of `browser`.

Status: all six phases done (2026-11-30, uncommitted). What is left needs CI and npm: see phase 6.

`@motionscript/server` stops driving a headless Chromium page through
Playwright. It renders in the Node process with the Rust renderer built
natively (wgpu on Metal, Vulkan or DX12) and encodes with the user's `ffmpeg`.
There is no browser fallback. The package stays Apache-2.0.

## Decisions

- **No Chromium, no fallback.** Playwright leaves `dependencies`. `headed` goes.
- **Encoding and video decoding use the user's ffmpeg.** It is found on `PATH`
  or given as `ffmpegPath`, and a missing one is a `START_FAILED` that names
  the fix. Nothing GPL and no patent-encumbered codec ships in the package.
- **Software rendering uses wgpu's fallback adapter:** lavapipe (Mesa Vulkan)
  on Linux, WARP on Windows. `softwareRender` keeps its meaning. Baselines
  recorded on SwiftShader are re-recorded.
- **The public API stays put:** `createServerEngine`, `renderImage`,
  `renderVideo`, segments and concat. `bundlePage` and the page bridge types
  leave the exports, which is a breaking change while the engine is in alpha.

## What already exists

- `ms-renderer` feature `native` (`crates/renderer/src/native.rs`) draws the
  same scene, protocol and frame builder on a native wgpu device.
- `ms-text` builds for native targets, and naga validates user WGSL natively.
- `WgpuBackend.attach(renderer, memory, w, h)` drives any object with the WASM
  `Renderer`'s methods. `RecordingRenderer` proves that seam.
- `renderTimeline` (`browser/src/frame-loop.ts`) takes its render context,
  storage adapter, mixer and sink as parameters, and `core` runs in Node as it
  is.

## What a browser supplies today, and its replacement

| Need | Today (in the page) | In Node |
| --- | --- | --- |
| Drawing, readback | WASM `Renderer` on WebGPU | The addon's `Renderer`, over `NativeRenderer` |
| Text shaping, shader validation | `ms-text` / naga in WASM | The same crates, in the addon |
| Image decode | `createImageBitmap`, `Image` for SVG (`engine/storage.ts`) | `image` crate (PNG, JPEG, WebP, GIF) and resvg for SVG, in the addon, returning RGBA |
| Video clips | mediabunny over WebCodecs (`storage.ts`, `engine/video.ts`) | An ffmpeg reader implementing `VideoFrames`, with exact-frame seeks |
| Audio mix | `OfflineAudioContext` graph (`browser/src/audio/mixer.ts`) | First a spike: `node-web-audio-api` (BSD-3-Clause) under the same mixer. If its graph differs, port the mixer to plain PCM |
| Encode, mux, concat | mediabunny `CanvasSource` and WebCodecs | ffmpeg: RGBA frames and f32 PCM in, MP4 out. Segments use the concat demuxer with `-c copy` |
| Stills | canvas `toBlob` | Readback, then PNG/JPEG encoding in the addon |
| Aux textures (LUT, `ascii` atlas) | `OffscreenCanvas` | Raw RGBA. The `ascii` atlas is rasterised from `ms-text` outlines |
| Project entry | esbuild IIFE served to the page; TS node strings compiled by esbuild-wasm | esbuild bundle for `platform: node`, imported; strings compiled with native esbuild |

## Phases

Each phase ends green on `pnpm check` and on its own render test.

1. **One renderer core.** *Done.* `CoreRenderer` (`core_renderer.rs`) holds
   what `lib.rs`'s `Renderer` and `native.rs`'s `NativeRenderer` duplicated.
   `NativeRenderer` gained a blocking `read_pixels`, `stats` and the text
   calls, and feature `native` now turns on wgpu's native backends itself.
   - Verified: the Rust tests on both builds, a native readback test on
     Metal, all 117 e2e frames against the baseline, and an existing host
     of feature `native` still compiling against it.
2. **The addon, `@motionscript/renderer-native` (napi-rs).** *Done.*
   An addon crate (now `packages/renderer-native/native`), and a package whose
   `NativeRenderer` has the WASM `Renderer`'s surface (its README lists the
   three places it differs). It also has `MsText`, `validate_shader`,
   `decodeImage`, `rasterizeSvg`, `encodePng` and `encodeJpeg`. `ms-text`'s
   wasm API now wraps a shared `FlatText`, and the shader report JSON moved
   to `user_shader.rs`, so both builds run one copy.
   - Verified: text and shader reports equal to the WASM build's, the codecs,
     and the page's own `WgpuBackend` drawing through the addon on Metal.
   - Moved to phase 3: the per-scene comparison against the WASM frames. It
     needs the Node render context, which phase 3 builds.
   - Pending: CI caching the addon like the WASM (the build job only installs
     Rust on a WASM cache miss).
3. **Stills from Node.** *Done.* `renderImage` draws in-process; video,
   `listTracks`, `projectName`, `fps` and `start()` still use the page.
   - `renderer`: `createHostRenderer` (public), `HostRenderContext` (the
     native-export context generalised), the storage adapter's options object
     with `ImageDecoder` and `createShaper`, `RgbaImage`, aux textures as pixels
     without `OffscreenCanvas`, the `ascii` effect reported missing there, and
     `WGPU_FORCE_FALLBACK_ADAPTER` read by the native device.
   - `browser`: exports `drawFrameAt`; its `dist/` now loads in plain Node
     (`tsc-alias --resolve-full-paths`).
   - `renderer-native`: `resizeImage`, `unpremultiply`.
   - `server/src/native/`: the entry loaded with esbuild (packages external at
     their resolved paths, so one core), asset bytes as the page served them,
     the addon's decoders, a core `Engine` whose exporter runs `drawFrameAt`,
     source-string nodes compiled with native esbuild, and console capture
     carrying warnings to `onMessage`.
   - Verified on macOS (Metal, `MS_E2E_GPU=1`): all 117 lane frames match the
     SwiftShader baseline with no browser installed, in about a tenth of the
     time. 314 of the 326 catalog scenes render; the 12 left hold video clips
     (phase 4). Server tests green but the split export's AAC case, which
     fails the same way in the browser suite before this work.
   - Not verified: lavapipe on Linux and WARP on Windows. CI needs
     `mesa-vulkan-drivers` in the server and e2e jobs.
4. **Video and audio.** *Done.* `renderVideo` draws in-process and ffmpeg
   encodes; only `listTracks`, `projectName`, `fps` and `start()` still use
   the page.
   - The mixer spike: node-web-audio-api renders the page's mix graph as it is
     (`mixAudio` with injected `createContext`, `decode` and `loadBytes`), but
     its decoder cannot read AAC in MP4, so sources decode with ffmpeg.
     `mixTimelineAudio` takes a host renderer and those options.
   - `renderer`: `VideoReader` reads generic samples (`ReaderSample`), and the
     storage adapter's `VideoOpener` option (mediabunny by default) is how a
     host decodes clips; `createHostRenderer` takes `videos`.
   - `browser`: exports `renderTimeline`, its sink and mixer types, and
     `exportGeometry`. `motionGraphicsBitrate` stays internal, so server
     carries a copy of its formula (`defaultBitrate` in `node/export.ts`).
   - `server/src/native/`: `ffmpeg.ts` (locate, run, read and write with
     backpressure), `video-clips.ts` (a temporary file per clip, an ffmpeg
     stream per read, `showinfo` for frame times, untagged clips read as
     BT.709), `audio.ts`, `sink.ts` (raw RGBA in, `scale=flags=area` down from
     the supersampled frame, BT.709 4:2:0, key frame every second, audio muxed
     in a second pass), `export.ts` (one run, and the split run joined with the
     concat demuxer under one mixed track). New option `ffmpegPath`.
   - Verified on macOS: the server suite (144 tests) including a new
     video-clip test (a tagged clip's frames at the right times, and its own
     AAC soundtrack in the export) and the split export with audio, which
     fails in Chromium on this machine and passes here; all 326 catalog scenes
     render (the 12 video ones included); the lane still matches 117/117.
5. **Remove the browser.** *Done.* `start()`, `listTracks`, `projectName` and
   `fps` read the loaded entry. `page/`, `page-bundle.ts`, `page-bridge.ts`,
   `tsconfig.page.json`, the Chromium launch code, `playwright` and
   `esbuild-wasm` are gone from `server`, with `bundlePage`, the page bridge
   types, the `headed` option and the `BRIDGE_*` error codes. The page-driving
   tests (boot, lifecycle, start failure, serve, serve-file, page bundle) are
   replaced by `engine.test.ts` and `assets.test.ts` against the in-process
   engine. The e2e harness and `apps/engine` lost their page options and
   wording; the two scratch profilers that hooked the Chromium page
   (`zz-pixels/bench.ts`, `zz-promo/leak.ts` with `gpu-track.js`) were removed.
   Docs: the root `CLAUDE.md`, `ARCHITECTURE.md`, the CI runbook, the READMEs.
   - Baselines not re-recorded: the SwiftShader PNGs pass on Metal, lavapipe
     cannot run on macOS, and a Metal baseline would be the wrong one for CI.
     The first CI run on lavapipe is the check; record on Linux if it fails.
   - CI changes are a patch to apply: Chromium only for `browser` and `react`,
     Mesa and ffmpeg for `server`, Mesa alone for the e2e lane.
6. **Distribution.** *Done, waiting on CI and a first publish.*
   - The addon crate moved out of the renderer's Cargo workspace into
     `renderer-native/native/` (its own lockfile): in one workspace cargo unified
     its `native` feature into the WASM build's graph, and `pollster` showed up
     in the WASM's notices.
   - Five platform packages, `renderer-native/npm/<platform>` (`os`, `cpu`,
     `libc`; workspace members in the fixed group), each holding
     `ms-renderer-native.node` and refusing to pack without it. `renderer-native`
     names them as `workspace:*` optional dependencies, which pack to the exact
     version. The loader picks the one for this machine and throws a clear
     message for musl or a missing optional dependency.
   - `build-addon.mjs --target <triple>` builds any of them; darwin-x64
     cross-compiles on Apple silicon (checked here).
   - Notices: `renderer-native/scripts/third-party-notices.mjs` over every target
     (166 crates: MIT, Apache-2.0, Unicode-3.0, BSD-3/2, ISC for `libloading`,
     Zlib), copied into each platform package; `--check` in CI's rust job.
   - `release.mjs` and `sync-notice.mjs` find packages under a package's `npm/`;
     the release publishes platform packages first, in their own pass, and
     refuses to publish anything while one lacks its addon.
   - CI (a patch to apply): `addons` jobs per platform (Linux on Ubuntu 22.04
     for glibc 2.35, arm64 on `ubuntu-22.04-arm`), uploaded as
     `renderer-native-<platform>`; the release workflow downloads them into the
     platform packages. The build job's own Linux addon is for tests only.
   - Checked here: packing (the main tarball has no binary, the darwin-arm64
     one 4.5 MB), installing both tarballs into an empty project and drawing on
     Metal, and the darwin-x64 cross-build.
   - Not checked: the Linux, Windows and arm64 builds (CI's first run), and
     the first publish. The six new packages need it by hand (npm sets up
     Trusted Publishing only for a package that exists), with every platform's
     addon from a CI run in place.

## Open points

- An untagged clip is read as BT.709, which is what browsers are believed
  to assume for HD video; not compared against Chromium.
- The readback is synchronous: the GPU copy (about 3 ms a frame at 1080p)
  does not overlap the next frame's scene evaluation. Encoding is the slower
  stage, so this waits until it is not.
- `softwareRender` on macOS rejects a still: there is no software adapter.
  The e2e harness draws on the GPU there with `MS_E2E_GPU=1`.
- Soft failures reach `onMessage` by capturing `console.warn` and
  `console.error` process-wide during a render. The right fix is a logging seam
  in core, whose warnings are 25-odd `console` calls.
- No release until the new packages (`runtime`, `server`, `renderer-native`
  and its five platform packages) have their first publish by hand.
- The ffmpeg floor version is untested: built against ffmpeg 8.1 here.
- SVG text: `rasterizeSvg` draws none. The browser draws it with system
  fonts, so it needs the document's fonts handed to usvg.
- musl Linux (Alpine) has no build; documented, and the loader says so.
- Whether `@motionscript/browser`'s native-export recorder keeps its stream
  format once Node can call the renderer in-process. It has other hosts, so
  this plan leaves it alone.

## Benchmark (2026-11-30)

`packages/e2e/scripts/bench-server.ts`, run before the runtime split on an
Apple M4 (GPU): `@motionscript/headless@1.0.0` from npm (Chromium 1228 through
Playwright 1.61) against this native build, one 1920×1080 scene of 64 animated
rounded squares, 10 s at 30 fps, supersample 2. Medians of three fresh
processes; memory is the whole process tree's peak.

| | 1.0.0 (Chromium) | Native |
|---|---|---|
| `start()` done | 0.87 s | 0.15 s |
| Still, process start to bytes | 1.09 s | 0.33 s |
| Peak memory, still | 1294 MB | 254 MB |
| 10 s video | 2.01 s (149 fps) | 6.39 s (47 fps) |
| 10 s video with audio | 2.10 s | 6.64 s |
| Peak memory, video | 1308 MB | 1092 MB |

The two stills were pixel-identical. ffmpeg alone, fed the same 300 4K frames
from a file, takes 3.55 s with this sink's arguments: 2.86 s of it the area
downsample, on one core; libx264 on already-1080p frames takes 1.57 s.

### After the GPU downsample (2026-11-30)

Same scene and machine. Frames are averaged down on the GPU before the
readback (`read_pixels(downsample)` in the addon, a box filter matching
ffmpeg's `area` scaler: 62 dB PSNR between the two files), one frame's write to
ffmpeg stays in flight while the next draws, and the encoder is the machine's
hardware one where it works (`hardwareAcceleration`).

| 10 s video | 1.0.0 (Chromium) | Before | VideoToolbox | libx264 |
|---|---|---|---|---|
| Export alone | 2.18 s | 6.39 s | 2.32 s | 3.54 s |
| Process start to file | 3.13 s | 6.54 s | 2.45 s | 3.67 s |
| Peak memory | 1339 MB | 1092 MB | 406 MB | 1057 MB |

Per frame with libx264 before: 9.8 ms readback (a new 4K texture and 33 MB
buffer each frame) and 9.8 ms waiting on ffmpeg's single-core downsample and
encode. After, with VideoToolbox: about 3 ms readback, the rest the encoder.

### The export moved into the addon (2026-11-30)

`renderer-native`'s `export/` (ported from the desktop app's native exporter):
NV12 conversion with the box downsample on the GPU, a slot ring with a writer
thread into ffmpeg, encoder choice by GPU vendor with a cached probe. The
server's sink is now a thin wrapper (`NativeSink`). 10 s 1080p on the M4:
1.33 s with libx264 `veryfast`, 1.73 s with VideoToolbox; 63/60 dB PSNR from
the CPU-resize pipeline. One trap found on the way: raw NV12 on ffmpeg's input
is taken as BT.601 unless its colour is tagged before `-i`, and a software
encoder's repack to planar 4:2:0 then re-matrixes it (pure red: luma 97 -> 83).
Then ported (2026-12-01), **compiled for Windows and Linux but not yet run on an
NVIDIA GPU**: the direct NVENC route from GPU memory (Vulkan external memory
imported by CUDA, as an opaque Win32 handle on Windows and, new, an opaque file
descriptor on Linux), two NVENC sessions taking GOPs in turn, pipe lanes
(`lanes > 1`) and the Windows named pipe. The desktop app's measurements on an
RTX 5070 Ti were ~1,000 fps direct and 360–400 fps through a pipe at 1080p; the
port has to match them on that machine before the desktop app drops its own
exporter.
