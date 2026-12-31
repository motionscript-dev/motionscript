---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/react": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
---

A preview says how much of what 3D scenes ask of `rays` it does: `<MotionStage rays="balanced" />`, or `session.surface.rays`. `"full"` is the default and what every export draws, `"balanced"` is nearly the same picture from fewer rays, and `"light"` sends none and reports that it is another picture. Each is the same one every time.
