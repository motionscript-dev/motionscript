---
"@motionscript/core": minor
"@motionscript/runtime": minor
"@motionscript/server": minor
"@motionscript/cli": minor
---

Three commands judge a 3D model against a reference. `motionscript review` puts a 3D stage, or one component (`--component`), on one sheet: six angles in plain clay and a wireframe, framed by the model's bounds. `motionscript camera` solves the camera a photo was taken from, out of 6 or more pixels matched to points on the model (4 when the field of view is known), and marks a pair that does not fit. `motionscript compare` lays the photo, the render and the model's outline side by side, and with a mask scores the overlap and says where the outlines differ. All three answer `--json` with the numbers.

Core exports what they are made of: `matchCamera`, `sceneParts3D`, `reviewCameras3D`, `reviewScene3D`, `outlineOf` and `compareMasks`. The server gains `engine.withStage3D`, which measures a 3D stage and draws it from any camera, and exports `decodeImage` and `resizeImage`; the runtime's `drawFrameAt` takes `inspect`. Contact sheets are labelled in a larger face with letters.
