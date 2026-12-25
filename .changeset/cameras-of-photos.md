---
"@motionscript/core": minor
"@motionscript/runtime": minor
"@motionscript/browser": minor
"@motionscript/cli": minor
---

`motionscript camera` finds the cameras of one to six photos and the places of the points marked in them, together. A place is a guess that moves to where the photos have it, or left out; what a picture shows without measuring is said as relations (mirrored pairs, what stands on the ground, what is straight above what, one known distance), as upright edges and as level rims. Four photos of ten shared points give a thing's proportions to within 2% with nothing guessed. Each number comes with how far off it may be, exchanged and mirrored marks are found and named, a pixel outside its photo is refused. When things don't agree, each thing said and each photo flipped left to right are tried before a mark is blamed, and the one that explains it is named, with whatever else could be the false one beside it (`leftOut`, `flipped`). A camera that comes out under the ground is unsure, and the other way round is offered; `nearer` settles it. The answer says when it is too loose to build on and what would improve it most.

`places` in the points file reads more off the solved photos: a pixel of one photo and what it lies on (the ground, the middle, a plane through named points, as far off as a named point, a distance from one) gives its place, and a place gives its pixel in every photo, hidden or not. Two of them in `measure` give a width or a thickness seen in one photo. Each comes with its error, large where the photo looks along what the spot lies on.

`motionscript camera photo.jpg --region x,y,w,h` writes a part of a photo enlarged under lines labelled with the photo's own pixels, to mark points by, and `camera points.json --photo front` the same with the marks drawn in. Several named regions go on one sheet (`--region "door:x,y,w,h sill:x,y,w,h"`). They are `closeUp` and `closeUps` of the runtime and browser packages.

A photo's `rough`, 20 to 60 points round the subject and its holes, is moved to the edges near it and becomes the `outline` that `compare` reads (`cutOut`): a line 5 px off covers 98.9% of the true shape after it, 95.8% before. It names the stretches to look at.

The solver is `solvePhotos3D` of the new entry `@motionscript/core/photo3d`, which no page loads that does not ask, and `solveStagePhotos3D` and `describePhotos3D` of `@motionscript/runtime` and `@motionscript/browser`.
