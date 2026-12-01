---
"@motionscript/server": minor
"@motionscript/runtime": minor
"@motionscript/browser": minor
---

`@motionscript/server` gains what a host building a render service or a desktop export needs: `renderVideo` takes `frames` (one segment, silent, beginning on a key frame), `onProgress`, `signal` (rejects `ABORTED`), a per-render `manifest`, `quality` and `container: 'webm'` (VP9 and Opus); `renderVideoFile` writes the video to a path instead of returning it; `mixAudio` returns the timeline's audio alone as a WAV; `setManifest` and `registerNode` change an engine after it starts; and `createServerEngine` takes `project` (a loaded module, so esbuild is only loaded for an entry file), `dynamicNodes` and a `loadBytes` hook asked before files and the network. `@motionscript/runtime` adds `exportBitrate(quality, width, height, fps, codec)`, the bitrate a `'standard'` or `'high'` export encodes at on every platform, and `DEFAULT_KEY_FRAME_INTERVAL`, which the browser exporter now reads.
