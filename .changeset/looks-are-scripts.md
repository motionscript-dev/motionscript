---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
"@motionscript/browser": minor
"@motionscript/server": minor
---

Looks written in WGSL, for the part that is yours and nothing else. Layers, coats, sheen, glass, shadows and pictures keep working around them, a number that moves compiles nothing, and a scene without a script draws and costs what it did.

- `Lighting.shader(SOURCE, { uniforms })`, a stage's `lighting` or a material's: `fn respond` is what a surface sends back of one light, `fn bounce` of the light from all around, and `fn lighting` of all of it.
- `Mat.shader` with a `fn surface` takes what a lit material does: `coat`, `glass`, `ior`, `layers`, `sheen`, `brushed`, `film`, `subsurface`, `strength`, `environment` and a `mirror` with an `amount`. Two of one source blend in a tween, their uniforms too.
- `Light.shader(SOURCE, { position, intensity, … })` in a stage's `lights`: `fn light` is what gets to a point, `fn shadow` what is left of it in the shadow. A light's `shadow` takes a script of the second kind too.
- `Mask.shader(SOURCE, { uniforms })`, wherever a layer's `mask` takes a value: `fn mask` is how much of the layer there is.
- `Tone.shader(SOURCE, { uniforms })`, a stage's `tone`: `fn tone` turns the scene's light into what the screen shows.
- A `Post.shader` reads what is at each pixel, `in.normal`, `in.object`, `in.material`, `in.shadow` and `in.motion`, and of any other pixel `scene_normal(uv)`, `scene_object(uv)`, `scene_material(uv)`, `scene_shadow(uv)` and `scene_motion(uv)`.
- `Gpu.scene({ into, only, material })` draws objects of the scene into a grid of a GPU program, by the `key` or `id` of their nodes, and `Gpu.grid("frame")` is a grid as large as the picture.
- Surface shaders gain `to_camera(world)`, the direction from a point to the camera, and `to_world(local)` and `to_local(world)`, which place a point through the mesh's own transform. A shader that declares a function of one of these names keeps its own.
- `@motionscript/sdk` ships a folder, `looks/`, of lightings in WGSL to copy from: hatching, a risograph, clay, and our own three.
