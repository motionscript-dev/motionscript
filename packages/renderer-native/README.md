# @motionscript/renderer-native

The Motion Script renderer as a native addon (Node-API, loaded by Node, Bun and Deno): the same Rust renderer
`@motionscript/renderer` compiles to WebAssembly, built natively on wgpu's
Metal, Vulkan or DX12 backend. It also carries the calls a page gets from the
browser: text shaping, user shader validation, image decoding and PNG/JPEG
encoding. It is what `@motionscript/server` draws with
([plan](../server/docs/native-plan.md)).

## Install

```bash
npm install @motionscript/renderer-native
```

The addon is prebuilt, in a package per platform that npm installs as the
matching optional dependency: `@motionscript/renderer-native-darwin-arm64`,
`-darwin-x64`, `-linux-x64-gnu`, `-linux-arm64-gnu` (glibc 2.35 or newer:
Ubuntu 22.04, Debian 12) and `-win32-x64-msvc`. musl (Alpine) and other
platforms have no build, and loading the package there throws saying so, as it
does when optional dependencies were left out (`--omit=optional`).

```ts
import { NativeRenderer, MsText, decodeImage, encodePng } from "@motionscript/renderer-native";

const renderer = NativeRenderer.create(1920, 1080);
backend.attach(renderer, renderer.memory, 1920, 1080); // the renderer's WgpuBackend
// … sync a Doc …
const rgba = await renderer.read_pixels();
renderer.free();
NativeRenderer.releaseDevice();
```

## The seam

`NativeRenderer` has the WASM `Renderer`'s method names and arguments
(`web/pkg/ms_renderer.d.ts` in `renderer`), so the renderer's `WgpuBackend`
attaches to it as it does to the WASM build. It differs in these places:

- **Delta memory.** `memory` is `{ buffer: ArrayBuffer }`, not WASM memory.
  `delta_buffer` replaces `buffer` when it grows, and `DeltaWriter` already
  refreshes its views when `memory.buffer` changes identity.
- **Images are pixels.** `upload_image` takes `{ width, height, data }`:
  premultiplied, sRGB-encoded RGBA8, as `decodeImage` and `rasterizeSvg`
  return them. A browser image source throws.
- **Blocking readback.** `read_pixels` and `wait_gpu` block the thread on the
  GPU before their promise resolves. `render` does nothing: a native frame is
  drawn when it is read.
- **GPU timings.** `scene3d_times(id)` lists the GPU passes of a 3D scene's
  last draw with their start and end, when the process runs with
  `MS_GPU_TIMERS=1` and the adapter has timestamp queries; else it is empty and
  the frame records nothing extra. `packages/e2e/scripts/bench-3d.ts` reads it.
- **Kept pipelines.** With `MS_PIPELINES` naming a folder, a Vulkan driver's
  compiled pipelines are kept in it, and the next process starts with them.
  Several processes can share one, and it can be deleted at any time. The
  command sets it to `$MOTIONSCRIPT_HOME/pipelines`.
- **The adapter.** On Windows Vulkan is asked first, and Direct3D 12 only where
  Vulkan has no discrete GPU. `WGPU_BACKEND=dx12` asks for it alone, and
  `WGPU_ADAPTER_NAME` names a GPU by a part of its name.
- **Video export.** `exportBegin(options)` starts encoding this renderer's
  frames: each `exportFrame()` draws the current scene into a target at the
  renderer's size, averages it down to the output size and converts it to NV12
  (BT.709, limited range) in one compute pass, and queues it in a ring of
  readback slots that a writer thread pipes into ffmpeg; `exportFinish(audio?)`
  waits for the file and muxes the soundtrack. The encoder is the GPU's own
  where ffmpeg can open it (NVENC, AMF, Quick Sync, VideoToolbox), else the
  CPU's (`preferSoftware` the other way round); `videoEncoder(ffmpeg, codec)`
  says which, probed once per process. On an NVIDIA GPU under Vulkan (Windows,
  Linux) an H.264 or HEVC export to MP4 skips the readback: the NV12 lands in
  Vulkan memory CUDA imports and NVENC encodes it in place, two sessions taking
  GOPs in turn (`lanes`; `direct: false` takes the pipe), and only the
  bitstream reaches the CPU, on its way to a muxing ffmpeg. The code is
  `native/src/export/`; `nvenc_sys.rs` is bindgen output from FFmpeg's
  nv-codec-headers (MIT, in THIRD_PARTY_NOTICES.txt), and the CUDA and NVENC
  libraries are loaded from the driver at run time, never linked.

`MsText` and `validate_shader` answer exactly as the WASM build does, because
they run the same Rust code (`ms-text`'s `FlatText`, `ms-renderer`'s
`user_shader`); `src/tests/addon.test.ts` compares the two.

## Building

```bash
pnpm --filter @motionscript/renderer-native build                       # this machine's addon (profile `addon`), then tsc
node packages/renderer-native/scripts/build-addon.mjs --target x86_64-apple-darwin   # another target
node packages/renderer-native/scripts/build-addon.mjs --debug           # a dev-profile addon
pnpm --filter @motionscript/renderer-native notices                     # THIRD_PARTY_NOTICES.txt, here and per platform
```

The Rust is `native/`, a Cargo workspace of its own (with its own lockfile):
in the renderer's, cargo would unify this crate's `native` feature into the
WASM build's dependency graph. The addon lands in its platform package,
`npm/<platform>/ms-renderer-native.node`, which the loader finds as that package
(pnpm links them all in this repository) or by path. A Rust panic ends the
process; a GPU error does not: a user shader the GPU refuses is a failed program
(`scoped` in `gpu/device.rs`), and any other error fails the frame that raised it
(`NativeRenderer::check`). CI builds every platform's (`addons` in `ci.yml`), and the release
publishes the platform packages before this one; each refuses to pack without
its addon. `native/about.toml` lists the licences the notices accept: ISC joins
the renderer's list, for `libloading`.

## Traps

- **One GPU device per thread.** Every call must come from the JS thread that
  made the renderer. Call `NativeRenderer.releaseDevice()` after freeing the last
  renderer: left to process teardown, the device can outlive its driver.
- **No adapter, no renderer.** `NativeRenderer.create` throws on a machine with
  no GPU and no software adapter. On Linux without a GPU, install Mesa's Vulkan
  drivers (`mesa-vulkan-drivers`, lavapipe). The GPU tests skip, saying so,
  when there is none.
- **SVG text is not drawn.** `rasterizeSvg` carries no fonts.
