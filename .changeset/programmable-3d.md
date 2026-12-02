---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/docs": minor
---

3D can be written in WGSL. `Mat.shader(source, { uniforms, textures, buffers })` is a surface of your own (`fn surface`, `fn shade`, `fn vertex`), with `mirror` and `reach`; `Env.shader` is a sky, `Fog.volume` the air, `Post.shader` a pass in linear HDR beside `Post.bloom`, and `Mat.volume` with `Graphics3D.volume` a box of lit smoke. `Tex.shader` and `Buf.compute` compute a texture or a buffer on the GPU, `Gpu.program` runs compute kernels over buffers and grids you name, and `Gpu.sim` is a simulation a scene can be scrubbed through: its state depends on the document and the time alone, and a tweened uniform is read at each step's own time (`Scene3D.sims()`). `Graphics3D.particles` and `Geo.gpu` draw from those buffers. `Env.studio`, `Fog.linear` and `Fog.exp` build the plain settings.

A shader's clock is its node's seconds into its span, recorded with the scene, so it is the same however a frame is reached. `Canvas3D` loads what its `post` passes read; a viewport of your own passes its state as the third argument of `View3D.load`.

`Mat.shader({ vertex, fragment })` and the `shaderPass` post pass, which took GLSL and never drew, are deprecated. They still open, and warn once in development.
