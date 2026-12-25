---
"@motionscript/core": minor
"@motionscript/runtime": minor
"@motionscript/renderer": minor
"@motionscript/browser": minor
"@motionscript/server": minor
"@motionscript/cli": minor
---

Three commands judge a 3D model against a reference. `motionscript review` puts a 3D stage, or one component (`--component`), on one sheet: all six sides and an angle in plain clay, or in its own materials (`--real`), and a wireframe, framed by the model's bounds. `motionscript camera` finds the cameras photos were taken from. `motionscript compare` lays the photo, the render and the model's outline side by side, and with a mask scores the overlap and says which part to change. All three answer `--json` with the numbers. A negative number may follow any option (`--target -0.02,1,0`). A solid that could not be made from its steps is named as that, and the picture is framed without it.

The server gains `engine.withStage3D`, which measures a 3D stage and draws it from any camera, and exports `decodeImage` and `unpremultiply`. `@motionscript/browser` has `withStage3D` for a `StillRenderer`. Both open a `Stage3D`, which `reviewStage3D` and `compareStage3D` of `@motionscript/runtime` (re-exported by the browser package) turn into the same sheets, numbers and text as the commands, and `solveStagePhotos3D` is `camera`. A mask can also be an outline traced in the photo's pixels.

Core exports what they are made of: `sceneParts3D`, `reviewCameras3D`, `reviewScene3D`, `outlineOf`, `compareMasks`, `maskFromOutline`, `partColors3D`, `partGeometry3D` and `nearestStep3D`; the renderer `modelInfo3D`, a model file's size and materials; the runtime's `drawFrameAt` takes `inspect`. Contact sheets are labelled in a larger face with letters.
