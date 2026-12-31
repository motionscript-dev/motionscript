---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
"@motionscript/browser": minor
"@motionscript/server": minor
"@motionscript/cli": minor
---

Video with see-through parts, in and out.

- `transparent: true` on `session.export()`, `exportVideo`, `exportVideoParallel` and `renderVideo` keeps what is see-through instead of putting black behind it, in a WebM (VP9 with an alpha channel). On `session.image()`, `StillRenderer.render`, `exportScreenshot`, `renderImage` and `renderImages` the PNG has the alpha channel.
- `motionscript render --transparent` and `still --transparent` do the same, and `render --out frames/title.png` writes a picture of every frame.
- A WebM in VP8 or VP9 with an alpha channel shows what is behind it, as a `video` node or a video fill, in the browser and on a server.
- A video fill on a 3D surface plays: one written as data was taken for a picture and failed to load, and one in a stack stayed on its first frame.
