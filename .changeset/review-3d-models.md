---
"@motionscript/core": minor
"@motionscript/runtime": minor
"@motionscript/renderer": minor
"@motionscript/browser": minor
"@motionscript/server": minor
"@motionscript/cli": minor
---

Three commands judge a 3D model against a reference. `motionscript review` puts a 3D stage, or one component (`--component`), on one sheet: six angles in plain clay and a wireframe, framed by the model's bounds. `motionscript camera` solves the camera a photo was taken from, out of 6 or more pixels matched to points on the model (4 when the field of view is known), and marks a pair that does not fit. `motionscript compare` lays the photo, the render and the model's outline side by side, and with a mask scores the overlap and says where the outlines differ. All three answer `--json` with the numbers.

The server gains `engine.withStage3D`, which measures a 3D stage and draws it from any camera, and exports `decodeImage` and `unpremultiply`. `@motionscript/browser` has `withStage3D` for a `StillRenderer`. Both open a `Stage3D`, which `reviewStage3D` and `compareStage3D` of `@motionscript/runtime` (re-exported by the browser package) turn into the same sheets, numbers and text as the commands, and `matchStageCamera3D` is `camera`. A mask can also be an outline traced in the photo's pixels.

Core exports what they are made of: `matchCamera`, `sceneParts3D`, `reviewCameras3D`, `reviewScene3D`, `outlineOf`, `compareMasks` and `maskFromOutline`; the renderer `modelInfo3D`, a model file's size and materials; the runtime's `drawFrameAt` takes `inspect`. Contact sheets are labelled in a larger face with letters.
