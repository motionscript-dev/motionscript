# @motionscript/server

Render [Motion Script](https://motionscript.dev) projects to stills and video
on a server (Node, Bun or Deno), so a render can be a request rather than a
person at a browser.

```ts
import { createServerEngine } from '@motionscript/server';

const engine = createServerEngine({ projectRoot: '/srv/projects/promo' });

const still = await engine.renderImage({ document, frame: 'last', format: 'jpeg' });
const video = await engine.renderVideo({ document, scale: 2 });

await engine.close();
```

Stills and video are drawn in this process. The entry is bundled with esbuild
and imported, and frames are drawn on the machine's GPU (Metal, Vulkan or DX12)
by the native build of the renderer, `@motionscript/renderer-native`. The frame
loop and the mixer graph are
[`@motionscript/runtime`](https://github.com/motionscript-dev/motionscript/tree/main/packages/runtime)'s,
and the storage, adapter and backend `@motionscript/renderer`'s: the code a page
runs through `@motionscript/browser`, so a server render and a preview match. Video is encoded, and video
clips and audio decoded, by your own ffmpeg. No browser is involved
([why and how](docs/native-plan.md)).

## Install

```bash
npm install @motionscript/server @motionscript/core
```

- **A GPU adapter.** A Linux host without a GPU needs Mesa's Vulkan software
  driver (`apt-get install mesa-vulkan-drivers`, lavapipe) and
  `softwareRender: true`.
- **PipeWire's client library on Linux** (`apt-get install libpipewire-0.3-0`)
  for video and audio: the audio mixer (`node-web-audio-api`) loads it, and is
  itself loaded only by a render that mixes, so stills need neither. Most
  desktops have it, slim images do not.
- **ffmpeg, with ffprobe beside it,** for video, video clips and audio: on
  `PATH`, or `ffmpegPath`. Its encoders decide the codecs: `libx264` (`'avc'`),
  `libx265` (`'hevc'`), `libsvtav1` or `libaom-av1` (`'av1'`), `libvpx-vp9`
  (`'vp9'`), and `aac`. Nothing GPL ships in this package; the ffmpeg is yours.
  A still of a scene without video clips does not need it.

`@motionscript/core` is a peer dependency, so the project entry and the engine
share one copy of it.

## Runtimes

| Runtime | Supported | Notes |
|---|---|---|
| Node 22+ | Yes | |
| Bun | Yes | |
| Deno 2 | Yes | `deno run --allow-ffi --allow-run --allow-read --allow-write --allow-env --allow-sys`: the addon, ffmpeg, the project and the bundle cache |
| Edge runtimes, Workers | No | No GPU, native addons or child processes |

CI renders one still and one video with audio on all three and checks Bun's and
Deno's files against Node's (`scripts/smoke.mjs`, `scripts/compare.mjs`).

The prebuilt addon covers macOS (Apple silicon and Intel), Linux x64 and arm64
(glibc) and Windows x64.

## Performance

Measured on an Apple M4 (GPU, not the software adapter) against 1.0.0, which
drew in a headless Chromium page, with the same 1920×1080 scene (64 animated
rounded squares, 10 s at 30 fps, drawn at 2× and averaged down). Medians of
three runs, each in a fresh process; memory is the peak of the whole process
tree, ffmpeg and Chromium included (`packages/e2e/scripts/bench-server.ts`).

| | 1.0.0 (Chromium) | Native |
|---|---|---|
| Ready to render (`start()`) | 0.87 s | 0.12 s |
| One still, from a cold process | 1.08 s | 0.31 s |
| Peak memory, one still | 1.29 GB | 0.23 GB |
| 10 s video, process start to file | 3.13 s | 1.88 s (VideoToolbox), 1.46 s (libx264) |
| 10 s video, the export alone | 2.18 s (137 fps) | 1.73 s (173 fps), 1.33 s (226 fps) |
| 10 s video with audio, the export alone | 2.15 s | 1.86 s, 1.44 s |
| Peak memory, video | 1.34 GB | 0.69 GB (VideoToolbox), 1.08 GB (libx264) |
| Install | 98 MB of packages and a 192 MB Chromium | 85 MB of packages, no browser (`node-web-audio-api` is 45 MB of it, the platform addon 11 MB) |

The export is the native addon's (`@motionscript/renderer-native`): each frame
is drawn at the supersampled size, averaged down and converted to NV12 on the
GPU in one pass (3 MB a frame at 1080p instead of 33 MB of RGBA), read back into
a ring of slots and written into ffmpeg from a thread of the addon's, so the
next frame draws while the last one encodes. The files measure 63 dB (libx264)
and 60 dB (VideoToolbox) PSNR from the earlier CPU-resize pipeline's. On an M4,
x264's `veryfast` across every core outruns the media engine.

## The project entry

The engine renders a project **entry**: a file, by default
`<projectRoot>/src/project.ts`, that exports what the documents need.

```ts
// src/project.ts
export const nodes = [PulseRing];           // node classes the documents name
export const shaders = { ripple: Ripple };  // optional
export default projectDocument;             // optional: rendered when a request brings no document
```

The entry is bundled with esbuild (TypeScript, `tsconfig` paths) and imported.
Every package it imports stays external, at the file it resolves to from the
project, so the entry and the engine share one `@motionscript/core`; a second
copy would fail the scene builder's `instanceof` checks without a word. The
bundle is written, named by its content, to `cacheDir` (by default the
project's `node_modules/.cache/motionscript`), and old ones are never pruned.
Packages' `sideEffects: false` is ignored (evanw/esbuild#1490). Documents are
JSON and travel with each request.

Only `nodes`, `shaders` and `default` are read. `nodes` is an array of
components and TS source strings that default-export one (compiled with esbuild
as the engine starts), or a record of components only. `default` is a
`ProjectDocument`: it is what a request with no `document` renders, the source
of `projectName()`, `fps()` and `listTracks()` (`''`, `0` and `[]` when absent),
and the engine's fallback `viewport` and `fps`. A relative `entry` resolves
against `process.cwd()`, not `projectRoot`. An entry that throws as it loads, or
a source node that does not compile, is `START_FAILED` carrying the cause.

## How assets are read

A document's `src` resolves against a root, as a URL path would
(`images/logo.png` and `/images/logo.png` are the same file): it is read from
`serve[pathname]` (the percent-encoded URL path), then from `assetsDir`, where
`..`, an absolute path or a symlink leading out of it is refused. A `src` with
a scheme of its own (`https:`, `data:`) is fetched. A file's type comes from its
extension.

## API

- `createServerEngine(options)` returns a `MotionScriptServerEngine`. It
  starts on the first call, or when you call `start()`.
- `engine.renderImage({ document?, frame?, scale?, transparent?, format?, sampling? })` returns
  `{ bytes, frame, totalFrames }`. `frame` is a frame index, `'first'` or
  `'last'` (the default). `format` is `'png'` (the default) or `'jpeg'`.
  `sampling` is `renderVideo`'s. Without `samples`, a frame with a `softBox` that casts a
  shadow averages 16 draws of that shadow; `samples: 1` draws once, with a less exact one.
- `engine.renderImages({ document?, frames, scale?, transparent?, format?, sampling? })` returns one
  image per frame index, in order, drawn from one session.
- `engine.data.forget(collection, id)` lets go of an item of hosted data the app has
  replaced, so the next render reads it again.
- `engine.timeline({ document? })` returns `{ fps, width, height, totalFrames,
  tracks, issues }`, each track `{ id, kind, start, end }` in frames (`end`
  excluded) and each issue `{ trackId, message, nodeId?, commandId? }` a value or
  command the engine leaves out to draw the rest, such as a prop that was renamed.
- `engine.layout({ document?, frames })` returns, per frame, where every drawn
  node sits (`{ id, path, opacity, x, y, width, height }` in output pixels,
  origin top left, y down, around a rotated node's corners) and the extent of
  each text's set lines (`{ path, text, lines, x, y, width, height }`), with
  the topmost track's id, and `assets`, the files its tracks ask for that no frame before
  it did (`{ trackId, kind, src }`), those a component names in its code among them. A text whose box is fixed can be smaller than its
  set lines: that is how a lint finds overflow.
- `encodePng(rgba, width, height)` encodes raw 8-bit RGBA as a PNG, for a host
  composing frames into one picture. `decodeImage(bytes)` reads a PNG, JPEG,
  WebP or GIF (`{ width, height, data }`, premultiplied, turned as its EXIF
  says), and `unpremultiply(data)` makes straight alpha of it.
- `engine.withStage3D({ document?, component?, stage?, frame? }, work)` opens one
  3D stage at a frame (default `'last'`) and resolves with what `work` returns.
  The stage has its `camera`, its `parts` (each drawable's `nodes`, outermost
  first, and world `bounds`), the `backdrops` among them (grounds and backdrops,
  guessed from their sizes), the model's `bounds`, and
  `render({ look, width, height, camera?, nodes?, omit?, plain?, antialias? })`,
  which draws it as straight-alpha RGBA from any camera: `look` is `'real'`,
  `'clay'`, `'wireframe'`, or `'parts'` and `'normals'`, which core's
  `outlineOf` finds outlines in. `component` stands one 3D node type on a stage
  of its own instead. The stage lives only while `work` runs, and stills wait
  for it. What `work` throws comes back unchanged. Core's `review3d` has the
  rest of the tools: `reviewCameras3D`, `compareMasks`; its
  `photo3d` entry finds the cameras of photos.
- `engine.renderVideo({ document?, scale?, transparent?, supersample?, sampling?, container?, codec?, quality?, bitrate?, includeAudio?, frames?, concurrency?, manifest?, onProgress?, signal? })`
  returns the encoded bytes. The options are the browser exporter's:
  `supersample` defaults to 2 (frames drawn at twice the output and averaged
  down), or 1 where every frame has 4 samples; `sampling` (`{ samples }`)
  averages that many into each frame, where its scenes ask for fewer themselves
  (core's `docs/subframes.md`); `container` to `'mp4'` (H.264, AAC 192 kbps) or `'webm'` (VP9, Opus);
  `codec` to the container's (one it cannot hold, or this ffmpeg has no encoder
  for, is `INVALID_OPTION`); `quality` (`'high'` or `'standard'`) sizes the
  bitrate the way every platform does (`exportBitrate` in
  `@motionscript/runtime`), and an explicit `bitrate` (bits per second) wins,
  else 0.8 bits per pixel per frame, of which a calm picture takes a fraction; `includeAudio: false` writes no audio
  track. Video is BT.709 4:2:0 with a key frame every second. `frames`
  (`{ start, end }`, end excluded) renders only those frames, timestamped from
  0 and silent: one segment of a split export, which begins on a key frame and
  joins the others with a stream copy. `manifest` replaces the engine's for this
  render. `onProgress` gets values in [0, 1]; aborting `signal` rejects with
  `ABORTED`.
  `hardwareAcceleration` (default `'no-preference'`) picks the machine's
  hardware encoder where this ffmpeg has one that works here (VideoToolbox on a
  Mac, NVENC on an NVIDIA GPU; probed once per process), else the software one;
  `'prefer-software'` uses libx264, libx265 or libsvtav1 first, for the same
  bytes on every machine. `concurrency` is below.
- `engine.renderVideoFile(path, options)` takes `renderVideo`'s options and
  writes the file to `path` instead of returning it, so a long video is never
  held in memory.
- `engine.mixAudio({ document?, manifest?, sampleRate? })` returns the
  timeline's audio mixed alone as a 16-bit WAV, without drawing a frame (the
  one mix a split export muxes under its joined segments), or `null` when
  nothing plays.
- `engine.videoEncoder({ codec?, hardwareAcceleration? })` returns
  `{ encoder, hardware }`: the ffmpeg encoder a video export would use on this
  GPU (probed once per process), or `null` without one. A host choosing between
  this engine and another route reads `hardware`.
- `engine.setManifest(manifest)` replaces the asset metadata for the renders
  that start after it, keeping decodes already cached.
- `engine.registerNode(source, { replace? })` compiles a node given as
  TypeScript source (`dynamicNodes`) and registers it under the key it declares.
- `engine.listTracks()`, `engine.projectName()` and `engine.fps()` describe the
  entry's default project.
- `engine.validate(document?)` returns core's `{ valid, issues }` for the
  document (an object or JSON text; a project or a lone clip) after migration,
  checked against this engine's registry: every node type and command it cannot
  build is an issue. A render draws an unknown type as an empty placeholder and
  skips an unknown command without failing, so this is the check to run first.
- `engine.vocabulary()` returns every node type with its props' kinds and
  defaults and its commands (`registryVocabulary`); `engine.nodeType(key)`
  returns one type's placement (`within`, `beside`, `layout`), its props'
  descriptors and each command's arguments, or `null`.
- `probeEnvironment({ ffmpegPath?, softwareRender? })`, also importable alone as
  `@motionscript/server/doctor` (which loads no native library at import),
  reports the Node version, the renderer build for this platform, the GPU
  adapter, ffmpeg and ffprobe with their encoders, and the audio mixer, each
  `{ ok, neededFor: 'stills' | 'video', detail, fix? }` with the fix for this OS,
  plus `stills` and `video`: whether each can render here. It never throws.
- `engine.close()` disposes the engine and, with the last one open, releases the GPU device. A render still under way stops after the frame it is drawing and rejects with `CLOSED`; `close()` waits for it. A closed engine rejects with `CLOSED`.

Nothing is validated, queued or timed. Every option reaches the renderer as
given, so run the `parse*` helpers below at the edge. Each render runs in a
session of its own; stills share one render target and queue for it, videos
each draw into their own. Nothing has a time limit; a video stops on its
`signal`.

## Parallel export

`renderVideo({ concurrency: n })` cuts the timeline into `n` contiguous runs of
frames (one per frame when there are fewer), renders and encodes each at the
same time, and joins them with ffmpeg's concat demuxer, without re-encoding. At
the default of 1 the whole timeline is one export. The runs share this
process's thread and GPU, so the gain is the encoders running side by side.

- **One encoder configuration.** Every segment is encoded alike in this
  process, so the parts always join. Each segment's encoder begins on a key
  frame, so the joined file has one at every seam besides its usual one a
  second, and is a little larger than the same frames exported in one run.
- **One audio track.** Segments are encoded silent. The whole timeline is mixed
  once (`mixTimelineAudio`) and muxed into the joined file, because AAC joined
  across seams clicks at each one.
- **Discovery is per segment.** A segment discovers every track its frames
  touch, in full, so a timeline made of one long track pays for that track's
  discovery in every segment.
- If any segment fails, the call rejects and nothing is joined.

## Options

| Option | Default | |
| --- | --- | --- |
| `projectRoot` | `process.cwd()` | Where the entry and assets are looked up. |
| `entry` | `<projectRoot>/src/project.ts` | The file to bundle. |
| `project` | none | The project as a module already loaded (`{ nodes, shaders, default }`), instead of `entry`: for a host that bundles its own, which then never loads esbuild. |
| `dynamicNodes` | native esbuild and the SDK | `{ compile, modules }`: how a node given as TypeScript source compiles, and the modules its imports resolve to. |
| `loadBytes` | none | `(src) => Promise<Blob \| null>`, asked first for an asset's bytes; `null` falls through to `serve`, `assetsDir` and the network. For bytes only the host holds. |
| `assetsDir` | `<projectRoot>/public` | Where a document's relative `src` values are read from. |
| `serve` | none | Extra files to serve, by URL path. Overrides `assetsDir`. |
| `manifest` | none | Asset manifest the catalog resolves `src` values against. Fonts need it: an undeclared family is never fetched. |
| `softwareRender` | `false` | Draw on wgpu's software adapter instead of a GPU (lavapipe on Linux, WARP on Windows), asked for process-wide through `WGPU_FORCE_FALLBACK_ADAPTER=1`; macOS has none, so a render rejects there. |
| `ffmpegPath` | `ffmpeg` on `PATH` | The ffmpeg that encodes video and decodes video clips and audio; ffprobe is taken from beside it. |
| `cacheDir` | `<entry dir>/../node_modules/.cache/motionscript` | Where the built bundle is cached. |
| `onMessage` | stderr | Receives every warning and error the engine logs while it renders (`console.warn` and `console.error` are captured for the duration, process-wide). Failures are mostly soft (an undeclared font warns and draws in a fallback face), so a caller that compares pixels uses this to turn them into failures. What the renderer drew but not as the document says arrives as a `[render issue] <kind> <feature> on <node>: …` warning, unless `onIssue` takes it. |
| `onIssue` | a warning to `onMessage` | Receives each `RenderIssue` of any render that has no `onIssue` of its own. `lacks` is `"object"` when something is missing from the picture and `"detail"` when it is drawn without all it asks for. |

## Errors

Start-up failures are an `EngineError` carrying a `code`, so a handler can map
them without matching on message text:

| Code | Raised when |
| --- | --- |
| `PROJECT_NOT_FOUND` | There is no file at the entry path. |
| `START_FAILED` | The entry failed to bundle or to load, a source node did not compile, or a video has no ffmpeg to run. |
| `RENDER_FAILED` | A render or its encode threw; the cause is attached. |
| `ABORTED` | The render's `signal` fired. |
| `CLOSED` | The engine was used after `close()`. |

`isEngineError(err)` narrows an unknown error. A still that fails to draw is a
`RENDER_FAILED` carrying the cause, and one asking for no document when the
entry has no default is `INVALID_OPTION`; an entry that fails to build or load
for a still or a video is `START_FAILED`, as is a video with no ffmpeg to run;
a video that fails to render or encode is `RENDER_FAILED` carrying ffmpeg's last
lines. A failed start leaves nothing behind, so `start()` can be retried.
`UNKNOWN_SCENE`, `TIMEOUT` and `ABORTED` are in `EngineErrorCode` and never
raised.

The option parsers are exported for validating a request body at the edge:
`parseFrameSelector`, `toFrameSpec`, `parseScale`, `parseImageFormat`,
`parseCodec`, `parseBitrate`, `parseSupersample`, `parseConcurrency` and
`parseTimeout`. Each throws `INVALID_OPTION` with a message naming the value it
refused.

## Running it in production

**Containers need `softwareRender`.** On a host without a GPU there is no
adapter unless Mesa's lavapipe is installed. Set `softwareRender: true` there
and install `mesa-vulkan-drivers`, `ffmpeg` and `libpipewire-0.3-0`. A GPU frame and a software frame do
not match pixel for pixel, so anything comparing renders should fix the mode
and record which one made a baseline.

**One GPU device per process.** Stills share it; `close()` releases it.

**Memory and disk.** Frames stream to ffmpeg as they are drawn, so a video's
frames are never all in memory; the encoded file is written to the system's
temporary folder and read back, as are video clips while they are read. A split
export holds `concurrency` render targets and encoders at once.

## Development

`pnpm --filter @motionscript/server build`, `test` and `typecheck`. `src/node/`
is the engine: the entry loader, asset bytes and image decoders, ffmpeg
(`ffmpeg.ts`), the video-clip opener, the mixer's Node pieces (node-web-audio-api
for the graph, ffmpeg to decode), the encode sink and the export, and a core
`Engine` whose exporter draws through `@motionscript/renderer-native`. The render
tests need a GPU adapter (on macOS they draw on the GPU, since it has no
software one) and the video tests ffmpeg.
[`apps/engine`](https://github.com/motionscript-dev/motionscript/tree/main/apps/engine) is an HTTP render server on top of it.

## License

Apache-2.0
