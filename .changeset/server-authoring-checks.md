---
"@motionscript/server": minor
---

`engine.validate(document)` reports every structural problem and every node type or command the engine cannot build (a render draws an unknown type as nothing without failing); `engine.vocabulary()` and `engine.nodeType(key)` describe what a document may name. `probeEnvironment()` (also `@motionscript/server/doctor`, which loads no native library at import) reports the Node version, the renderer build, the GPU adapter, ffmpeg and ffprobe and the audio mixer, each with the fix for this OS. The audio mixer now loads only for a render that mixes, so stills render, and the package imports, without PipeWire on Linux.
