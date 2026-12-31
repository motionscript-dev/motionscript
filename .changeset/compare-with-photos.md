---
"@motionscript/core": minor
"@motionscript/runtime": minor
"@motionscript/browser": minor
"@motionscript/cli": minor
---

`motionscript compare` lays a photo, the render and the model's outline side by side, and says what to change about the model in the model's own terms: the node, the solid's step or the sculpture's edit, how far and which way in metres, biggest first. With a mask, or an outline in the photo's pixels, it scores the overlap.

- It takes every photo of a file that `camera` wrote and makes one list of them. What is off about all of the model in every photo alike comes first and by itself, and a part or a hole the model lacks is said to be missing.
- A camera solved from marks stays where they put it, so that nothing wrong with the model hides in it; one written by hand first moves a little to where the model fits, and the answer says how far.
- A photo's `hidden` (closed lines or rectangles) is where something else stands in front of the subject: nothing there is judged.
- `--region` shows a closer look, and `--out` is a folder with a sheet named like each photo.

In code it is `compareStage3D` of `@motionscript/runtime` and `@motionscript/browser`, which takes `photos` and answers with `sheets` and a report of `photos`, `whole` and `differences`.
