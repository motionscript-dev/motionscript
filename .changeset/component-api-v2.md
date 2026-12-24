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

Custom components import `@motionscript/sdk/v2`, `@motionscript/sdk/v2/component` and each kit's `/v2`, today's component API. `/v1` stays for components written for engine 1: 2D and audio components work as they did.

**Breaking:** 3D starts again at `/v2`. A 3D component that calls something engine 2 no longer has stops with an error that says what to write: `Geo.box(…)` and the other shapes name `Solid.box(…)`, `Mat.standard(…)` names `Mat.lit(…)`, and `evaluateRoundedBox`, `segmentsOf` and `Material.single` say what does their work now.

`motionscript component` writes new components on `/v2`, and `check` takes both.
