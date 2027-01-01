---
"@motionscript/core": minor
"@motionscript/renderer": minor
"@motionscript/runtime": minor
"@motionscript/browser": minor
"@motionscript/server": minor
"@motionscript/cli": minor
---

`motionscript review` puts a 3D stage, or one component (`--component`), on one sheet: all six sides and an angle in plain clay, or in its own materials (`--real`), and a wireframe, framed by the model's bounds. With `--json` it answers with the numbers, and a solid that could not be made from its steps is named as that. A negative number may follow any option (`--target -0.02,1,0`).

The server gains `engine.withStage3D`, which measures a 3D stage and draws it from any camera, and exports `decodeImage` and `unpremultiply`. `@motionscript/browser` has `withStage3D` for a `StillRenderer`. Both open a `Stage3D`, which `reviewStage3D` and `compareStage3D` of `@motionscript/runtime` (re-exported by the browser package) turn into the same sheets, numbers and text as the commands `review` and `compare`.

Core exports what they are made of: `sceneParts3D`, `reviewCameras3D`, `reviewScene3D`, `outlineOf`, `compareMasks`, `maskFromOutline`, `partColors3D`, `partGeometry3D` and `nearestStep3D`; the renderer `modelInfo3D`, a model file's size and materials; the runtime's `drawFrameAt` takes `inspect`.
