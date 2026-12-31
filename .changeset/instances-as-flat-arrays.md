---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
---

`instances` takes flat arrays beside a list, for thousands of copies that move every frame: `{ positions, rotations?, scales? }`, plain or typed arrays of three numbers a copy (`rotations` in degrees, `scales` one number or three). `Graphics3D.instances` and `Instances3D` both take them, and the picture is the same as a list's.

An empty list of `instances` draws nothing; it used to draw one copy.
