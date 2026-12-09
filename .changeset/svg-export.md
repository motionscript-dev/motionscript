---
"@motionscript/core": minor
"@motionscript/renderer": minor
"@motionscript/browser": minor
"@motionscript/react": minor
---

A frame can be written as vector SVG. `player.svg()` (react), `StillRenderer.toSvg()` (browser) and the render context's `svg()` (core) return the frame last drawn, or only the nodes named in `nodes` with the viewBox fitted to them, as an SVG document of real shapes: rectangles, ellipses and paths with their fills, strokes, dashes, linear and radial gradients, image fills, clips, masks, boolean groups, opacity, blend modes, blurs and drop shadows. Text is written as glyph outlines (exact, the default) or, with `text: "text"`, as editable `<text>`. What has no vector form (a shader or procedural fill, an effect, a sweep gradient, a 3D view, a projective transform) is drawn by the renderer and embedded as an `<image>` of just that part; the result's `rasterized` says how many. Contexts that do not draw on the wgpu renderer return `undefined`.
