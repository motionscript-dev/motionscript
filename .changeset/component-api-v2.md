---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/biology": minor
"@motionscript/charts": minor
"@motionscript/code": minor
"@motionscript/geography": minor
"@motionscript/math": minor
"@motionscript/cli": minor
---

**Breaking:** a component has one set of imports: `@motionscript/sdk/v1`, `@motionscript/sdk/v1/component` and each kit's `/v1`, which are today's names. The older names `motionscript` and `motion-script` no longer resolve. What 3D had in 1.12 and has no more (`Geo.box(…)`, `Mat.standard(…)`, `Material.single`, `evaluateRoundedBox`, `segmentsOf`) is gone from `/v1` too: build shapes with `Solid.box(…)` and materials with `Mat.lit(…)`.

Migration: a stored document needs nothing, as it holds no component code. A component that imports `motionscript` or `motion-script` imports `@motionscript/sdk/v1`.
