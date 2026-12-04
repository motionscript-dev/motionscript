---
"@motionscript/core": minor
"@motionscript/renderer": minor
"@motionscript/runtime": minor
"@motionscript/browser": minor
"@motionscript/docs": minor
---

**Breaking:** pre-launch removal of deprecated and never-working API. These would take a major release by the repo's rules; they ship in a minor because the engine has not launched and has no outside users yet.

- SkSL: a shader fill or effect whose `language` is not `"wgsl"` is no longer reported as SkSL. It still draws nothing, and is now a `missing` render issue (`fill:shader:<language>`, `effect:shader:<language>`) instead of a `shader` issue with feature `fill:shader-sksl` / `effect:shader-sksl`. The `shader` effect's `language` param lists only `"wgsl"`.
- GLSL 3D shaders, which never drew: `ShaderMaterial3D`, the `Mat.shader({ vertex, fragment })` overload and the `shaderPass` post effect are gone, with their development warnings. A stored material of `type: "shader"` draws as a plain standard material and is reported as a `missing` issue (`3d:material:shader`); a stored pass of a type the renderer has no code for is skipped and reported as `3d:post:<type>`.
- `@motionscript/core/experimental` is gone: import the factories, `Types` and modules from `@motionscript/sdk` (`Corners` is `Shapes.corners`, `TextStyle` is `Typeface`).
- `toRenderIssue` is gone, and `CanvasRenderContext2D.takeRenderIssues()` returns `RenderIssue[]`: a backend reports typed issues only.
- Validation and build no longer name pre-1.0 forms. A clip's `constants`, a project's `visualTracks`, `audioTracks`, `backgrounds`, `overlays`, `commands` and `constants`, and an audio node's `filters` are now ignored like any other field the format does not have; an `add`, `remove` or `variable` command gets the ordinary "has no command" error, without a hint.

Migration: nothing runs on open, and no 1.x document draws differently: every removed input drew nothing before and draws nothing now. A host that keeps rows with a non-WGSL shader, a GLSL `shader` material or a `shaderPass` pass should port them to WGSL (`Mat.shader(source)`, `Post.shader(source)`) or drop them; a host that matched the `fill:shader-sksl` / `effect:shader-sksl` features should match `fill:shader:` / `effect:shader:` `missing` issues instead.
