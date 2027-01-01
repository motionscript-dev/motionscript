---
"@motionscript/core": minor
"@motionscript/runtime": minor
"@motionscript/browser": minor
"@motionscript/cli": minor
---

`motionscript camera` finds the cameras of one to six photos and the places of the points marked in them, together. A place is a guess that moves to where the photos have it, or left out; what a picture shows without measuring is said as relations (mirrored pairs, what stands on the ground, what is straight above what, one known distance), as upright edges and as level rims. Four photos of ten shared points give a thing's proportions to within 2% with nothing guessed.

- Each number comes with how far off it may be. When things don't agree, the one that explains it is named, a mark, a relation or a photo flipped left to right (`leftOut`, `flipped`), and so is a `ground` that is uneven. The answer says when it is too loose to build on and what would improve it most.
- `places` reads more off the solved photos: a pixel of one photo and what it lies on gives its place, and a place gives its pixel in every photo. Two of them in `measure` give a width or a thickness.
- `motionscript camera photo.jpg --region x,y,w,h` writes a part of a photo enlarged under lines labelled with the photo's own pixels, to mark points by, and `camera points.json --photo front` the same with the marks drawn in. Several named regions go on one sheet (`--region "door:x,y,w,h sill:x,y,w,h"`).
- A photo's `rough`, 20 to 60 points round the subject and its holes, is moved to the edges near it and becomes the `outline` that `compare` reads.

In code it is `solvePhotos3D` of the new entry `@motionscript/core/photo3d`, which no page loads that does not ask, and `solveStagePhotos3D`, `describePhotos3D`, `closeUp`, `closeUps` and `cutOut` of `@motionscript/runtime` and `@motionscript/browser`.
