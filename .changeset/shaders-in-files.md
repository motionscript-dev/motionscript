---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
"@motionscript/browser": minor
"@motionscript/runtime": minor
"@motionscript/server": minor
"@motionscript/cli": minor
---

A shader can be in a file of its own. Whatever takes WGSL as text takes `{ file: "look/ink.wgsl" }` in its place: `Lighting.shader`, `Light.shader`, `Mat.shader`, `Mat.volume`, `Mask.shader`, `Tone.shader`, `Env.shader`, `Fog.volume`, `Post.shader`, `Tex.shader`, `Buf.compute`, `Gpu.kernel`, `Gpu.draw` and a program's `types`, and a shader fill, effect, brush and finish. A document writes `"file"` where it had `"source"`.

- The path is from the project's folder in a document, and from the file that names it in a component. Nothing outside the project is read.
- The command line puts the text in as it loads the project, so a render, an export and an editor get a scene without files.
- `check` names the file, the line and the column of WGSL that does not compile, and says when a file is missing or given beside a `source`.
- A component's folder may hold `.wgsl` files, which `bundleNodeFiles` takes with its sources.
- A `RenderIssue` of a shader that does not compile says where in the source it is, in `at`.
- The message about code that components share says how to lay them out.
