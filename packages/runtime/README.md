# @motionscript/runtime

What every Motion Script platform runs the same way. A still and every export
frame go through one frame loop whichever platform draws them, so a preview in
a browser and a render on a server match:

- **The frame loop**: `renderTimeline` (every frame of a project into a
  `VideoFrameSink`, then the mixed audio) and `drawFrameAt` (one frame), with
  `NothingToDrawError` for a frame whose every track failed to build. A still's
  `inspect` gets the frame while its nodes are live, to measure it or to draw
  something else in its place (`LiveFrame.redraw`).
- **Export geometry**: `exportGeometry` (the encoded size, rounded to even, and
  the supersampling that fits), `exportSupersample` (the default for a
  sampling), `motionGraphicsBitrate`, the default supersample and audio bitrate.
- **Subframes**: with `samples` on a scene, or `sampling` over them all, both draw each frame as that many samples
  averaged by the render context (`beginSamples` … `endSamples`), re-evaluating
  only what each shutter moves (core's `docs/subframes.md`). A still that names no
  `samples` averages the shadow of a soft box alone, 16 times.
- **The audio mixer**: `mixAudio` renders scheduled requests through a Web Audio
  graph (levels, loops, effects, buses), `mixTimelineAudio` mixes a timeline
  without drawing, `encodeWav`, and the graph pieces a live audio device shares
  with it (`AudioBusGraph`, `buildAudioEffectGraph`, …).
- **Split exports**: `planChunks`, `runLanes` and `LaneGovernor` cut a timeline
  into key-frame-aligned chunks and admit lanes while they add throughput.
- **3D stages**: `openStage3D` measures a 3D stage of a live frame and draws it
  from any camera, given a surface and the renderer's lookups (`StageHost3D`).
  `reviewStage3D` and `compareStage3D` make the pictures a model is judged by,
  with their numbers and a few lines of text; `solveStagePhotos3D` reads points
  marked in photos, and loads its solver only when called; `closeUp` enlarges a
  part of a picture under a grid of its pixels, to mark them by. `wrapStage3D`,
  loaded when called too, lays photos on the model, and `colourGlb` puts them into
  a `.glb` with UVs. `formOfPhotos3D`, loaded when called, finds the form itself in
  photos whose cameras are known, or moves one given to where they show it, and
  says what it measured and what it guessed. The CLI and a page answer alike because both answer with these.
- `stillFrameSpec` and the dynamic-node transform (`DYNAMIC_NODE_TRANSFORM`,
  `dynamicNodeConfig`).

It depends on `@motionscript/core` alone and touches no DOM, GPU, Node global or
file: lint refuses them in `src/` and `test/no-globals.test.ts` scans for them.
A platform passes in what it has: a render context and storage adapter, a sink,
an `AudioPlatform` (an `OfflineAudioContext` factory and a byte source), a
renderer to measure text.

| Platform | Passes in |
|---|---|
| [`@motionscript/browser`](../browser) | the WASM renderer's context, a WebCodecs sink, Web Audio and the page's asset bytes (`webAudioPlatform`) |
| [`@motionscript/server`](../server) | the native renderer's context, an ffmpeg sink, `node-web-audio-api` with ffmpeg decoding, files |

Most hosts use a platform and never import this package. It is for one that
brings its own context, sink or mixer.

```ts
import { mixAudio } from '@motionscript/runtime';
import { webAudioPlatform } from '@motionscript/browser/audio';

const mixed = await mixAudio(requests, duration, { ...webAudioPlatform, sampleRate: 48_000 });
```

`@motionscript/core` is a peer dependency: two copies in one module graph break
class identity silently.

## Tests

`pnpm --filter @motionscript/runtime test` runs in Node. The audio tests render
through `node-web-audio-api`, the implementation a server passes in; the browser
package's tests check the live device against this mixer in Chromium.
