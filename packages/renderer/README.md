# @motionscript/renderer

A retained-mode 2D/3D renderer in Rust on wgpu/WebGPU, compiled to
WebAssembly: the renderer `@motionscript/browser` draws every frame with.
Hosts use browser's `createBrowserEngine()`, which builds this package in; it
depends on nothing but `@motionscript/core` (a peer). `@motionscript/server`
installs it too, so a platform's media library is handed in rather than imported
(lint refuses `mediabunny` here).
Apache-2.0; the Rust crates compiled into the WASM are listed with their
licences in [THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt).

Read [DESIGN.md](DESIGN.md) for the design and how each part was built.

## Requirements

- Rust through rustup: [rust-toolchain.toml](rust-toolchain.toml) pins the
  toolchain and the `wasm32-unknown-unknown` target, which rustup installs on
  first use. `wasm-bindgen-cli` must be the exact version of the
  `wasm-bindgen` crate in `Cargo.lock` (`0.2.130`); the build scripts refuse
  any other:
  ```bash
  cargo install wasm-bindgen-cli --version 0.2.130 --locked
  ```
- To regenerate the licence notices, `cargo-about` 0.9.3:
  `cargo install cargo-about --version 0.9.3 --features cli --locked`.
- Node 24 and pnpm.
- A browser with WebGPU (Chrome/Edge, recent Safari).

## In the workspace pipelines

`pnpm build` here builds the WASM (`--locked`, with remapped build paths),
then `dist/`, then `dist/browser/` with the engine's
`scripts/build-browser.mjs`; turbo runs it before `@motionscript/browser`'s
build. `prepack` refuses to pack a package without its `dist/`.

`dist/browser/index.js` is the CDN build: `@motionscript/core` stays an import
(the host's import map names it), the rest is bundled. Its `manifest.json`
lists the WASM under `assets["ms_renderer_bg.wasm"]` (from
`motionscriptBrowser.assets` in `package.json`): `dist/ms_renderer_bg.wasm`.
`ms_model.wasm`, the solid modeler, is listed the same way. The module's default
`wasmUrl` and `modelerUrl` (beside itself) do not hold there, so a host loading
the CDN build passes those assets' URLs.

The root `pnpm lint` and `pnpm typecheck` include it without Rust: the
`.d.ts` files wasm-bindgen generates (`web/pkg/ms_renderer.d.ts`,
`web/pkg-text/ms_text.d.ts`, `web/pkg-r3d/ms_render3d.d.ts`) are committed,
and a WASM build rewrites them; commit the change when the Rust API moves.

CI's `renderer` job (`.github/workflows/ci.yml`) installs the pinned
toolchain and runs `cargo test --locked --workspace` (with
`crates/renderer/tests/wgsl_modules.rs`, which runs every WGSL module the
renderer ships through naga's validation), the replay and kept picture tests
on lavapipe (`--features native`), `pnpm notices:check`, the three
WASM builds, a check that the committed `.d.ts` files are current, lint,
typecheck, and the e2e wgpu lane (`packages/e2e`, `pnpm test:wgpu`: scenes
drawn by this renderer's native build through `server`, diffed against
committed frames).

`pnpm notices` regenerates [THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt)
with cargo-about ([about.toml](about.toml) lists the accepted licences, so a
crate under any other fails it); run it whenever `Cargo.lock` changes.

## The entry

`src/engine` (in `web/src/engine/`) is what `@motionscript/browser` builds in.
`createWgpuRenderer({ wasmUrl, loadBytes, localBytes })` loads the WASM and returns a
`WgpuRenderer`: `createStorageAdapter`, `createRenderContext` and
`createMeasureContext` for a session, its exports and stills.
`createRenderContext(storage, { live: true })` is for a canvas someone watches: it keeps
what stays the same between frames ([DESIGN.md §4.4.2](DESIGN.md)). An export leaves it out.
`isWgpuSupported()` says whether the browser has a WebGPU adapter, asked once per
page; there is no other backend to fall back to.

`wasmUrl` is where `@motionscript/renderer/ms_renderer_bg.wasm` is served. It
defaults to beside the module. `modelerUrl` is the same for `ms_model.wasm`
(`crates/model`), which a page loads when a frame first draws a solid that is more
than a plain shape: see [docs-3d-renderer.md](docs-3d-renderer.md#solids).

- `WgpuStorageAdapter` decodes images to `ImageBitmap`s, opens video clips
  through the `VideoOpener` the platform hands in (`createWgpuRenderer`'s
  `videos`: browser's is mediabunny over WebCodecs, server's runs ffmpeg; a
  storage adapter without one rejects a video load), and hands font bytes to ms-text. Bytes come through
  `loadBytes` (a plain `fetch` by default), which a platform points at its own
  asset store. A load in flight is joined, never repeated: per adapter by asset
  (a font by family, since every weight registers the family's files) and
  page-wide by source, so the sessions, stills and exports asking for one file
  while it arrives share one download (`sharedLoader`). A video the host holds no
  bytes for (`localBytes` answers `null`) at an `http(s)` address is read in ranges
  as frames are asked for (browser's opener uses mediabunny's `UrlSource`, each
  request at the source's current address), not downloaded whole before its first frame; a server that
  will not serve ranges gets the whole download. Each video's frames come off
  one forward decode stream (`VideoReader`, `engine/video.ts`) that later
  frames read on from; a step back, or a jump past a key frame, opens a new
  one there. While playing it keeps a few frames ahead of the playhead
  decoded; a render's misses are kept only until the next render starts.
- `WgpuSurfaceContext` is the adapter's render context mounted on a canvas,
  with the preview knobs a host sets (`pixelRatio`, `view`, `frame`,
  `clipToFrame`, `frameBackground`). Mounting is asynchronous (WebGPU device
  creation); frames recorded before it finishes are drawn when it does. A frame
  is shown whole or not at all: while a shader compiles or a picture decodes the
  canvas keeps the frame before, and `shown` is false until it has the new one. A
  new size (`mount(canvas, { width, height, taken })`) comes with the first frame
  drawn at it: writing a canvas's size wipes it, so a host leaves that to the
  surface and moves the canvas's box in `taken`. The
  canvas composites premultiplied, so a transparent frame background shows the
  page behind it. What the adapter can't draw yet is logged once per kind
  (`[wgpu] not drawn yet: …`) and returned by `takeRenderIssues()` as a
  `missing` issue per kind and node (a blend mode it lacks, text on a path,
  `rasterize()`, nested or projective booleans, a brush on text or on a boolean result, an off-centre motion-blur
  shutter, an effect with no WGSL port, a shader whose `language` is not WGSL,
  a 3D feature it doesn't draw), beside `shader` issues (WGSL that does not
  compile) and
  `params` issues (a uniform that names no `Params` member, a member given no
  value). A session lists them in `buildErrors`; an export hands them to
  `onIssue`.
- `measureText` and `layoutTextBlock` are ms-text (`MsText`, exported from
  the same WASM), so measurement, carets and drawing agree.

### GPU faults

Every surface on the page shares one device, so a fault is everyone's.
`onWgpuEvent(listener)` hears each one (`web/src/engine/faults.ts`):

- **`device-lost`** (a driver reset, the GPU process restarting,
  `device.destroy()`): the device and its pipelines are forgotten and every
  live surface is mounted again on a new one, which rebuilds pipelines, fonts
  and user-shader programs and draws the last frame; `device-restored` follows.
  Each surface queues a `device-lost` render issue, which fails an export or
  still under way with a `RenderBackendError` (`retryable: true`) rather than
  encoding frames drawn on the dead device. A frame drawn while a surface
  remounts waits for it, as for a compiling shader. Four losses within a
  minute stop the recovery (`crashed`).
- **`gpu-error`**: a WebGPU validation, out-of-memory or internal error the
  device raised (its `uncapturederror`), also a `gpu` render issue on every
  surface. The first 32 per page are reported.
- **`crashed`**: the renderer's WASM panicked (it is built `panic = "abort"`;
  unwinding on wasm32 needs a nightly std, and the hook that reports the panic
  costs nothing measurable in size). The instance is not called again: every
  surface draws nothing more, gets a `crashed` issue, and an export fails
  with a `RenderBackendError` that is not retryable. A reload recovers.

A user shader can't hang the device: its loops share a budget of 16,384
iterations per pixel and a compile that takes over 10 s fails
([DESIGN.md §6.3](DESIGN.md#63-user-shaders-wgsl-built-2026-11-02)).

### User shaders (WGSL)

Shader fills, shader effects and shader brushes are WGSL, written against the contract in
[DESIGN.md §6.3](DESIGN.md#63-user-shaders-wgsl-built-2026-11-02). A session
validates each new source with naga, compiles its pipelines in the background
and draws it once they are ready (an export, and any settled frame, waits). A
shader whose `language` is anything but `"wgsl"` draws nothing and is reported
as a `missing` render issue. For a shader editor the package also exports:

- `validateShader(scope, source)`: naga's diagnostics (line and column in the
  author's code) and the reflected `struct Params` members.
- `ShaderPreview`: a fill or an effect drawn on its own canvas over a test
  pattern or an image (`frame`, `split`, `backdrop`), a brush's stroke, or a 3D
  shader over a small scene (a surface on a ball, a sky behind a mirror ball,
  fog and a post pass over a still life), with the browser's
  `getCompilationInfo()` messages in its status and `snapshot()` for
  thumbnails. It redraws by itself when a program finishes compiling.
- `WGSL_PRELUDE`: what the renderer puts in front of the author's code, to show
  beside the editor.

`node scripts/validate-wgsl.mjs fill|effect|brush <files>` runs the same validation
in Node (after `pnpm build:wasm`), and `pnpm dev` serves `web/shaders.html`,
a page that drives the preview (http://localhost:5190/shaders.html).

### Built-in effects

Each built-in effect is a port (`web/src/effects/<type>.ts`, a `definePort`
naming its parameters against core's effect spec) and a pass
(`crates/renderer/src/effects/<type>.wgsl`) that reads them through generated
accessors (`gen/<type>.wgsl`). `pnpm effects:gen` regenerates those after a
port changes; `pnpm test:effects` checks that they are current and that the
spec, the port and the pass agree by name. How to add one:
[docs-effects-porting.md](docs-effects-porting.md).

## SVG export

`WgpuSurfaceContext.svg({ nodes, text })` writes the frame it last drew as an
SVG document (`web/src/svg/`). It reads the retained `Doc` the frame was
recorded into, not the GPU: every group the adapter opens for an engine node
carries that node's id as `source`, so `nodes` picks those groups out with
their ancestors' transforms (not their clips, masks or opacity) and the
viewBox is fitted to them; without `nodes` it is the frame. `partsToSvg`
writes rects, ellipses and paths with solid, linear, radial and image paints,
strokes and dashes, clips, alpha and luminance masks, booleans (a union as one
path with its windings normalised, the rest as luminance masks), opacity, blend
modes, blur and drop shadows as SVG filters (Figma's own filter shape). Text
is glyph outlines from ms-text's `text_outlines`, which lays out and poses
letters exactly as the frame did, or `<text>` with `text: "text"`; a letter
partly faded or blurred makes its node pixels. A node with no vector form (a
projective transform, an effect, a ribbon, a sweep, procedural or shader
paint, text with an image fill) is cloned into a scratch `Doc`, drawn on the
same backend at up to two device pixels per unit, and embedded as an
`<image>` of its own box; the frame is redrawn afterwards. The result's
`rasterized` counts those parts.

## Text

`ms-text` (`crates/text`) shapes, lays out and measures text and builds glyph
outlines. `cargo test -p ms-text` checks its layout, measurement and outlines
against the recorded reference numbers in `crates/text/tests/oracle.json`
(needs the e2e fonts, `../e2e/fonts` or `MS_FONTS_DIR`). See
[DESIGN.md §5](DESIGN.md#5-phase-2--text-images-video).

## Models from recipes

`ms-model` (`crates/model`, with its inner loops in `crates/solid`) turns a JSON recipe
of shapes, cuts, repeats and sculpting into a closed mesh, the same bit for bit natively and as WASM. See
[the recipe](crates/model/docs/recipe.md) and [how it works](crates/model/docs/design.md).
`pnpm test:model` compares the two builds; it needs the `wasm32-unknown-unknown` target.

## Layout

See the repo map at the end of [DESIGN.md](DESIGN.md#9-repo-map).
