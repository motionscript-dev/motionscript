---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
"@motionscript/server": minor
---

`Post.ssr({ rays: true })` sends reflections through the whole scene: a mirror shows what is behind the camera, around a corner or hidden, lit as it is and by its own scripts, and a satin surface shows it softened by how far off it is. There is no noise to settle, so a frame is the same picture however it is reached. Without `rays` it draws what it did.
