# Architecture

Motion Script is an open-source motion design engine: it renders scenes through a WebGPU renderer (Rust/wgpu), in a browser or on a server (Node, Bun or Deno).

**A scene is data, not code.** It is a `StillDocument` (nodes and props) or a `CompositionDocument` (the same nodes, each with a `startAt`/`endAt` span, plus commands placed at times that animate them): plain JSON, described in `packages/core/src/document/`. **Node types are the code half**: a component (one spec handed to `component2d`, `component3d` or `componentAudio`, which generates the node class) registered under its string key, which is also where a custom node joins the system and where anything JSON cannot express belongs. A frame is a pure function of its time: a scene is built once and asked what it looks like at `t`, never advanced to it ([why](packages/core/docs/why.md#a-frame-is-a-pure-function-of-its-time)).

The rules behind this layout are in [`RULES.md`](RULES.md); the reasons behind non-obvious choices are in the `docs/why.md` of the package that owns them ([`core`](packages/core/docs/why.md), [`renderer`](packages/renderer/docs/why.md)); terms are in [`ARCHITECTURE.md#glossary`](ARCHITECTURE.md#glossary).

## Layers

The **engine** (`core`) knows how a scene evolves over time but nothing about pixels. The **renderer** (`renderer`, Rust/wgpu on WebGPU, compiled to WebAssembly) knows how to draw a frame, 2D and 3D, but not what it is drawing onto; it is the only backend, and a browser without WebGPU cannot draw ([why](packages/renderer/docs/why.md#webgpu-is-the-only-renderer-canvaskit-sksl-and-threejs-are-removed)). The **runtime** (`runtime`) is what every platform runs the same way: the frame loop behind a still and every export frame, the export geometry, the audio mixer graph and the split-export scheduler; it touches no DOM, GPU or file, so each platform passes those in. A **platform** supplies the entry points, surfaces, encoding and audio: `browser` builds the WASM renderer in and encodes with WebCodecs, and `server` draws in-process on `renderer-native`, the renderer's native build, encoding with the host's ffmpeg. Both draw through the same storage, adapter, backend and frame loop, so a server export matches a browser preview. `react` mounts `browser` into a host's UI.

Every arrow means "uses":

```
  @motionscript/react
        │
        ▼
  @motionscript/browser                    @motionscript/server
  the web: WebGPU canvas,                  Node, Bun, Deno: native GPU,
  WebCodecs export, Web Audio              ffmpeg, node-web-audio-api
        │          │                          │         │          │
        │          └──────────┬───────────────┘         │          ▼
        │                     ▼                         │   @motionscript/renderer-native
        │           @motionscript/runtime               │   the renderer as a native addon,
        │           frame loop, export geometry,        │   one prebuilt package per platform
        │           mixer, split-export scheduler       │
        │                     │                         │
        └──────────┬──────────┼─────────────────────────┘
                   ▼          │
       @motionscript/renderer │
       Rust/wgpu: the WASM    │
       build for the web, and │
       the storage, adapter   │
       and backend both use   │
                   │          │
                   ▼          ▼
               @motionscript/core
               documents, timeline, scene graph; no rendering
```

## Packages

| Package | Role |
|---|---|
| `core` | The animation engine: documents, registry, expressions, timeline, commands, scene graph (`Node2D`, `Node3D`, `NodeAudio`), layout, runtime and session. No DOM, no rendering. |
| `sdk` | The authoring surface: a deliberate subset of core (the component factories and their modules, the built-in components, attributes and their ops values, `Graphics2D`, commands, `Registry`). No classes to extend, no decorators, no JSX. Component packages and kits build on it, never on core. `@motionscript/sdk/theme` adds the Theme format: its types, JSON Schema, `compileTheme` and `checkTheme`. |
| `runtime` | What every platform runs the same way: the frame loop (`renderTimeline`, `drawFrameAt`), export geometry and default bitrates, the audio mixer graph (`mixAudio`, `mixTimelineAudio`), the split-export scheduler and the dynamic-node transform. Depends on `core` only; no DOM, GPU or Node globals (lint and a source scan refuse them), so a platform passes in its render context, sink, audio context and byte source. |
| `ui-import` | Web UI as editable layers and motion: drives a browser over the DevTools Protocol and writes document rows and commands. Its `./chrome` and `./bundle` entries (a headless browser, and a component file bundled with its project's React and Tailwind) are what the CLI uses. No dependency on other engine packages. |
| `browser` | The web platform: `createBrowserEngine`, stills, WebCodecs export, Web Audio playback, the esbuild-wasm compiler; draws with `renderer`, a dependency, over `runtime`'s frame loop. |
| `react` | `useMotionPlayer` and `MotionStage`: a session, its transport and a canvas. |
| `server` | The server platform, on Node, Bun and Deno: a core `Engine` drawing in-process through `renderer-native` over `runtime`'s frame loop and mixer graph, the host's ffmpeg to encode and decode. No browser, and no dependency on `browser`. Not for edge runtimes (no GPU, addons or ffmpeg). |
| `components/*` | Two published packages of scene components, built on the SDK: `code` (`Code`) and `math` (`Latex`, and `Formulas` for typesetting inside another component). Charts, graphs, maps and molecules are Library kits: source `motionscript add` copies into a project, not packages here. |
| `renderer` | The renderer, in Rust/wgpu (WebGPU): a retained 2D/3D renderer compiled to WASM, its storage and text measurement, and an adapter implementing `RenderContext2D` that drives core's render path. Imports nothing from `browser`. Building it needs Rust. |
| `renderer-native` | The same renderer as a native Node-API addon, which Node, Bun and Deno load (wgpu on Metal, Vulkan or DX12), with text, shader validation and image codecs, behind the WASM `Renderer`'s surface so the renderer's backend attaches to it unchanged. Its Rust (`native/`) is a Cargo workspace of its own, so its features never reach the WASM build; the prebuilt addon ships in five platform packages (`npm/<platform>`) npm installs the matching one of. |
| `docs` | The documentation pages (MDX) the docs site renders, published with every release at the engine's version so the site shows the docs of the engine it pins. Content only: no code, imports nothing. |
| `e2e` | Visual regression: renders scenes through `server` (in-process, on a software adapter) and pixel-diffs them against the committed `wgpu-baseline/` (not published). |
| `apps/*` | `react` (a Vite player page) and `engine` (an HTTP render server) run against built `dist/`; `shaders` is the demo kit of custom nodes on custom WGSL shaders they import. |

## Dependency rules

- `core` imports no renderer and no platform; it describes 3D as data, and the renderer draws it ([why](packages/core/docs/why.md#core-describes-3d-as-data-it-never-imports-a-3d-library)).
- `renderer` and `runtime` depend on `core` only. `browser` depends on `runtime` and `renderer`; `server` on `runtime`, `renderer` and `renderer-native`, never on `browser`; `react` on `browser`. A dependency the other way is a cycle turbo refuses, so what the renderer needs from the platform (`loadAssetBytes`) is handed to `createWgpuRenderer`, and what `runtime` needs (a render context, a sink, an audio context, a byte source) is handed to it.
- `browser`, `server` and `react` wrap core's `Engine`/`Session` and the renderer. They add platform I/O but no scene semantics: export, stills and playback of the same document produce the same pixels. User shaders are WGSL ([why](packages/renderer/docs/why.md#user-shaders-are-wgsl-sksl-loads-but-does-not-draw)); one in any other language draws nothing and is reported.
- Component packages and kits take authoring names from `sdk`; only platform, runtime and renderer packages (`renderer`, `runtime`, `browser`, `server`, `react`) use `core` directly. The packages' lint configs forbid `@motionscript/core*`.
- `@motionscript/core` is a peer dependency of everything built on it: two copies in one module graph break class identity silently.
- Each package exposes a deliberate barrel plus documented subpaths; lint (`import-x/no-internal-modules`, `no-cycle`) enforces it. Members prefixed `_` are outside the authoring API.
- One registry per engine; packages register nothing on import ([why](packages/core/docs/why.md#one-registry-per-engine-a-decorator-declares-it-does-not-register)).

## Where documentation lives

| Question | Look in |
|---|---|
| How do I work here? Commands, traps | `CLAUDE.md`, then the nested `CLAUDE.md` of the directory you are editing |
| What does this package own, and how | its `README.md` and `docs/` (core has the most) |
| Procedures (build orchestration, release and CI) | `scripts/runbooks/` |
| Why was it built this way | `docs/why.md` in the package that owns it |
| Non-negotiables | `RULES.md` |
| What does this word mean | `ARCHITECTURE.md#glossary` |
| Using the engine (authors, not contributors) | the docs site, [motionscript.dev/docs](https://motionscript.dev/docs) |

## Glossary

Terms that carry a specific meaning in this repo.

| Term | Meaning |
|---|---|
| **Document** | A scene as JSON: a `StillDocument` (node rows), a `CompositionDocument` (node rows with `startAt`/`endAt` spans plus command rows) or a project document. Validated by core. |
| **Project document** | Tracks of still, composition and audio clips laid against each other in time. What `Session`, the exporter and the still renderer play; a lone clip is lifted into a one-track project (`asProjectDocument`). |
| **Clip** | One document played on one track of a project. A built `ClipInstance` per track, compiled by `ClipTimeline`. |
| **Node** | A row naming a type, a parent, a layer order and props. Its node type (the code half, a component) is registered under the row's `type` key. Three trees: `Node2D`, `Node3D`, `NodeAudio`. |
| **Component** | A node type written as one spec object handed to a factory: `component2d` (in a box), `component3d` (in space) or `componentAudio` (a sound or a bus). The factory generates a subclass of that tree's node class, declares its type key (what a row's `type` names), and writes its entries and commands where the registry reads them. Calling it builds a node. |
| **State entry** | A field of a component's `state`: a plain number, string or boolean, or a `Types` builder that knows how its value resolves and interpolates. Public entries are the node's props; a private one (`{ private: true }`) is written only by its commands. |
| **Module** | A plain ES module of `state`, `commands` and pure helpers that a component spreads in and calls (`Paint`, `Flow`, `Shapes`, `View3D`). What a base class was. |
| **Piece** | What a component's command returns: a timed part (`tween`, `animate`, `sound`, `wait`) or a composition of parts (`together`, `sequence`, `stagger`), built from the `timeline` the command is handed. |
| **Command** | A row that animates a node or variable: a declared `duration` plus a pure `at(t)`, placed at a time. A document's command rows never add, remove or reparent nodes (a node type may still expose tree-editing commands such as `addChildAt` for scenes built in code). |
| **Variable** | A named value with no place in the tree. Props follow it through expressions; one command can drive many nodes. A constant is a variable no command drives. |
| **Expression** | A prop whose value is a string beginning with `=`. `[id]` reads a variable; `[key.prop]` reads another node's prop. |
| **Key (`NodeSpec.key`)** | An optional, never generated handle that an expression's `[key.prop]` resolves against. Not in the id space. |
| **Registry** | The per-engine table that turns `"rect"` into a node type, `"fillTo"` into an animation, `"color"` into a lerp and `"swirl"` into a shader. `engine.registry`. |
| **Profile** | A stroke's `profile`: how thick it is along its path, in multiples of `weight`, as stops that ease without overshooting. A profiled or brushed stroke is centred on its path. `profileOps` resolves, tweens and reads it. |
| **Brush** | A stroke's `brush`: how its band is drawn (a nib, rough lines, stretched or repeated artwork, stamps, bristles, a wash, or WGSL `fn brush(in: BrushIn)`). Plain data built with `Brushes`, resolved and tweened by `brushOps`. |
| **Sketch** | The `sketch` node: a freehand drawing of named pens and strokes through pressured points, each stroke one smooth path with a pressure profile, erasers cutting what came before. `sketch3d` is the same drawing on a sheet standing in a 3D scene, as flat ink. |
| **Ops value** | The one implementation of an attribute's semantics (`fillOps`, `strokeOps`, `flowOps`, …): `resolve`/`lerp` plus the attribute's own helpers. Renderers, hosts and kits consume it, never re-derive it. |
| **Engine** | What a host constructs to open documents (`createBrowserEngine`, `createServerEngine`). Owns a registry and the platform seams. |
| **Session** | An opened project: one clip instance per track, its playback controller and asset timeline. |
| **Host** | An application embedding the engine (a player page, a server, an editor). Named only as a generic role in this repo's docs. |
| **Renderer** | `@motionscript/renderer`: Rust/wgpu on WebGPU compiled to WASM, the one backend implementing `RenderContext2D` / `RenderContext3D`. `@motionscript/browser` builds it in. |
| **Platform** | The package supplying surface, media decode, encoding and audio around `runtime`'s frame loop: `browser` (the web) or `server` (Node, Bun, Deno). |
| **Runtime** | `@motionscript/runtime`: the frame loop, export geometry, mixer and scheduler both platforms share, given their platform pieces as parameters. |
| **Kit** | A published package of components built on `@motionscript/sdk` (`packages/components/*`) and exported as a `NODES` array plus a `kit` barrel. |
| **Theme** | A whole look in one JSON file (`<id>.theme.json`, `@motionscript/sdk/theme`): colours, fonts, text styles, roles, modes, motion, assets, rules and a guide, each entry with a usage note. `compileTheme` turns one into `ThemeTokens`; the engine never sees the rest. |
| **ThemeTokens** | What a document's `theme` holds and the engine renders with: named colours for `fill`/`stroke` strings (`var(--name, fallback)` names one with a literal fallback) and typography presets for a text's `variant`. A clip resolves against its own `theme`, else the project's, entered as a scope (`withTheme`), never a process setting. A document's `themeSource` names the Theme it was compiled from. |
| **Declared asset** | An image, font, video or loader a node announces so the runtime loads it before it draws: a component's typed entries (`Types.fill`, `Types.image`, …) declare themselves, and its `load` declares the rest. A sound is scheduled from the command that plays it. |
| **wgpu lane** | The e2e suite: scenes in `packages/e2e/wgpu-lane.json` drawn through `server` on a software adapter and diffed against `wgpu-baseline/`. |
