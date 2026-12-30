---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
"@motionscript/server": minor
"@motionscript/cli": minor
"@motionscript/math": minor
"@motionscript/geography": minor
---

**Breaking:** 3D has one lit material. `Mat.basic`, `standard`, `physical`, `phong`, `lambert`, `toon` and `matcap` are gone, and so are the material entries of a mesh beyond `fill`, `roughness`, `metalness`, `opacity`, `emission` and `emissionStrength`.

Migration: write `Mat.lit({ fill, … })`, with `lighting: { type: 'unlit' }` or `'toon'` for the drawn ones. On a mesh, everything else goes in `material`, a group for each idea: `clearcoat: 1` is `material: { coat: {} }`, `sheen: 'red'` is `material: { sheen: { color: 'red' } }`, `transmission` is `glass`, `anisotropy` is `brushed`, `iridescence` is `film`, `normalMap` is `maps: { normal }`, `displacementMap` is `maps: { height }`, `mirror: 1` is `mirror: {}` and `unlit: true` is `lighting: { type: 'unlit' }`. A model's `override` is `parts`. Setting an old name in code is an error that says the new one; a saved document drops it with an issue that does.

The renderer packs separate occlusion, roughness, metalness and opacity pictures into one texture, and a normal map's far detail makes a surface duller instead of glossier. A sprite's or a point's `map` is drawn on points too, and textures a scene has stopped drawing are freed.

A box with a `cornerRadius` has the texture coordinates of one without, so a picture lies the same way on both: before, those of four sides were turned and mirrored.

A material with `blend: 'additive'`, `'subtractive'` or `'multiply'` is drawn over what is behind it, where before it could hide it, a sprite's `rotation` turns it, and a normal map given as data has green up like one from a file. `MaterialOptions3D` and `DataTexture3D` are exported from the SDK.

Tweening `opacity`, `roughness`, `metalness`, `emission` or `emissionStrength` of a mesh that doesn't state it starts at what the mesh is drawn as, where before the value was lost, or with `emission` the frame. `metalness` starts at 1 under a `metalness` picture, and a `fill` or a `tintDepth` nobody set at what is drawn without it. Any other 3D number or colour nobody set holds, and changes at the end of the tween.

A clip's 3D materials are compiled before the frame that first draws them, in the browser and on a server, so a coat or a picture that appears mid-clip doesn't stop playback. `StorageAdapter` has a `prepare3D` for it.

Glass has its whole `tint` where it has no `thickness`, refracts the same however far an orthographic camera stands, and gives back no more light than it gets under a sheen. Brushed streaks run smoothly around a torus, a knot and a tube.

A mesh with an index past its end, or a corner that isn't a number, draws without the bad triangles and with an issue. A material reports more of what it can't draw: a colour that isn't one, a value of the wrong kind, a group that does nothing with this `shading`.

`motionscript check` warns of 3D values a document states that no longer exist, and `engine.timeline()` returns them as `issues`.
