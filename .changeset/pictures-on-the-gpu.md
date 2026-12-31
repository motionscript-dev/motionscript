---
"@motionscript/core": patch
"@motionscript/renderer": minor
"@motionscript/renderer-native": patch
"@motionscript/server": minor
"@motionscript/cli": minor
---

- Large colour pictures on 3D surfaces (a million pixels or more, both sides a multiple of four) are compressed on the graphics card to a quarter of the memory, and a picture used only in 3D is held once, not twice. Normal, roughness and other measured pictures, video, and anything drawn in 2D stay as they are.
- Pictures in KTX2 (Basis Universal, ETC1S or UASTC) are read, in glTF models and as any other image. The decoder is fetched the first time a file needs it.
- A model file's second set of texture coordinates is read. A picture that names it, usually the occlusion baked over a whole object beside a colour that repeats, was laid by the first set and darkened the wrong places. Pictures of one material that a file moves differently (`KHR_texture_transform`) each lie where it says too. A material may have two such places; the frame reports a third.
- A 3D surface drawn natively (a server, an export) shows its own picture where one of another size stood in the scene or frame before.
