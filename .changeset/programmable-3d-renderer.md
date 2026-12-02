---
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
"@motionscript/browser": minor
---

The renderer draws 3D written in WGSL: surfaces (with displacement that shadows follow), skies that light and are reflected, post passes and bloom in linear HDR, volumes and volumetric fog, generated textures and computed buffers, compute kernels, GPU particles (sorted, soft) and meshes, and simulations that are the same frame played, scrubbed or split across an export. `validateShader` takes their scopes and `WGSL_PRELUDE` says what each can call. A library (`noise`, `fbm`, `curl`, `fresnel`, `palette`, …) is there for every shader, 2D ones too.

Normal, roughness, metalness, emission, ao and alpha maps draw. A WGSL fill reads each of its textures as `sample_<name>(uv)`, where only the first could be read. A 3D shader's problems name their node. `enable f16;` and `enable subgroups;` work where the GPU has them.

A shader declaring a binding of its own ended the host process on the native renderer; it is now refused where it stands, and any other GPU error fails the frame that raised it.
