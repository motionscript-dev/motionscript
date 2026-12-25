---
"@motionscript/runtime": minor
"@motionscript/browser": minor
"@motionscript/cli": minor
---

`motionscript form --camera points.camera.json` finds a thing's form in 2 to 6 photos of it and writes it as a `.glb` of 150,000 triangles with UVs and a normal picture. What two photos show is measured, what is only seen is shaped by light and outlines, what none shows is guessed, and the answer and a sheet say which is which, how well the outlines are met and where one more photo would help. The cameras are corrected on the way and written beside the input, for `wrap` and `compare`.

`--start <component or file.glb>` begins with a form made by hand: photos move it where they tell, and it stays where they don't. `--body` gives the body only, in half a minute, and so do photos too far apart to compare. Where all photos were taken from about one side and there is no start form, the depth is held to about the width, and the answer says so.

`--detail x0,y0,z0,x1,y1,z1` is a box around one part, such as a head, that is worked out finer than the rest in the same closed form.

Light and dark count as form only as far as the thing's own pattern allows, which is measured on it: bark and mottled stone keep the surface the photos measured.

It is `formOfPhotos3D` in the runtime and browser packages, loaded when it is called.
