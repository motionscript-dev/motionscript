<div align="center">

<img src=".github/banner.png" alt="Motionscript" width="400" />


An open-source motion design tool, inspired by tools like Manim and Motion Canvas, that helps
developers and educators create animations from the browser. 

[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
[![npm](https://img.shields.io/npm/v/@motionscript/sdk.svg)](https://www.npmjs.com/package/@motionscript/sdk)

[Documentation](https://motionscript.dev/docs) ·
[API Reference](https://motionscript.dev/api) ·
[Contributing](CONTRIBUTING.md)

<img src=".github/editor.webp" alt="The Motionscript editor playing a 3D scene: a jet engine slides apart into its fan, compressor, combustor and turbine as the playhead crosses its commands on the timeline" width="880" />

A 3D scene drawn by the engine, playing in the [Motionscript editor](https://motionscript.dev).

</div>

## What is Motion Script?

Motion Script renders animations through a WebGPU renderer (Rust/wgpu compiled
to WebAssembly), in a browser or from Node. A scene is data: a JSON document of nodes, plus commands
placed at times that animate them. Node types are the code half: a component
registered with the engine under a key, which any document can then name.

```ts
import type { CompositionDocument } from '@motionscript/sdk';

const doc: CompositionDocument = {
  kind: 'composition',
  nodes: [
    { id: 'card', type: 'rect', parentId: null, layerOrder: 0,
      props: { width: 400, height: 400, fill: 'white', cornerRadius: 20 } },
    { id: 'lens', type: 'ellipse', parentId: 'card', layerOrder: 0,
      props: { width: 350, height: 350, fill: 'black' } },
  ],
  commands: [
    // Slide the lens 300px over 3 seconds.
    { id: 'slide', type: 'to', targetId: 'lens', at: 0, duration: 3, args: { x: 300 } },
  ],
};
```

A frame is a pure function of its time, so a seek costs the same in either
direction. Flow layout, fills, gradients, filters, custom shader fills and effects, paths,
text, audio and 3D are all supported. See the
[docs](https://motionscript.dev/docs) for the full feature set.

## Getting started

### From a terminal or a coding agent

The `motionscript` command makes a video from a JSON document with nothing
installed beforehand: `npx` fetches it, and it draws on the machine's GPU.

```bash
npx @motionscript/cli init my-video     # video.json and public/
cd my-video
npx @motionscript/cli check             # problems a render would hit
npx @motionscript/cli still --at 1s     # PNGs to look at
npx @motionscript/cli render            # out/my-video.mp4 (needs ffmpeg)
```

`npx @motionscript/cli doctor` says what this machine can render and how to fix
what it lacks. Coding agents use the same commands with `--json`; the
[coding agents guide](https://motionscript.dev/docs/framework-quickstarts/coding-agents)
has the skill that teaches them.

### In an application

Install the library with the browser backend; every package is released at
the same version, so keep them in step:

```bash
npm install @motionscript/sdk @motionscript/browser
```

Then open a document on an engine (a browser with WebGPU is required;
`createBrowserEngine` rejects with `WebGpuUnavailableError` without it):

```ts
import { createBrowserEngine } from '@motionscript/browser';

const engine = await createBrowserEngine();
const session = engine.open({ document: doc, target: canvas });
session.playback!.play();
```

For a full walkthrough, see the [Getting Started guide](https://motionscript.dev/docs/getting-started).

## Documentation

- **Guides & tutorials:** [motionscript.dev/docs](https://motionscript.dev/docs)
- **API reference:** [motionscript.dev/api](https://motionscript.dev/api)

## Packages

This is a pnpm + Turborepo monorepo. The published pieces:

| Package | Description |
| --- | --- |
| [`@motionscript/sdk`](packages/sdk) | **The flagship package.** The authoring surface of core behind one import. The recommended way to depend on Motion Script. |
| [`@motionscript/core`](packages/core) | The engine-agnostic animation library: documents, nodes, props, tweens, layout, and the JSX runtime. |
| [`@motionscript/renderer`](packages/renderer) | The WebGPU renderer (Rust/wgpu, WebAssembly): 2D and 3D, WGSL shaders. |
| [`@motionscript/browser`](packages/browser) | The browser platform: `createBrowserEngine`, the video exporter, stills, and audio playback, drawn by the renderer. |
| [`@motionscript/react`](packages/react) | React bindings: a hook that owns a session and a component that draws it. |
| [`@motionscript/server`](packages/server) | Renders projects to stills and video from Node, Bun or Deno, in-process on the native renderer. No browser. |
| [`@motionscript/cli`](packages/cli) | The `motionscript` command: start, check and render a video from a terminal or a coding agent, and hand it to an editor. |
| [`packages/components/*`](packages/components) | Component packages: `code` (highlighted code blocks) and `math` (LaTeX formulas). Charts, graphs, maps and molecules are [Library kits](packages/cli/README.md#library-kits): `motionscript add charts`. |
| [`packages/docs`](packages/docs) | The documentation pages behind motionscript.dev/docs; edit a page here. |

Plus internal workspaces: [`e2e`](packages/e2e) (visual regression tests), and the example apps under
[`apps/`](apps).

## Developing the monorepo

Prerequisites: Node.js (LTS) and [pnpm](https://pnpm.io/).

```bash
git clone https://github.com/motionscript-dev/motionscript.git
cd motionscript
pnpm install
pnpm build   # build all packages (turbo)
pnpm test    # run the test suites
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for the architecture overview and the
package-by-package development workflow.

## Contributing

Contributions are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for setup and
architecture, and the [Code of Conduct](CODE_OF_CONDUCT.md) for community
expectations.

## License

Motion Script is licensed under the [Apache License 2.0](LICENSE). Third-party
code it includes is listed in [NOTICE](NOTICE).
