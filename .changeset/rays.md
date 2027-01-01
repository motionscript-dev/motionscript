---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
"@motionscript/server": minor
"@motionscript/react": minor
---

Light can be followed through the whole scene by rays, on and off the picture. There is no noise to settle: a frame is the same picture however it is reached, and nothing crawls as the camera moves. A scene that asks for none costs what it did.

- `indirect: { rays: true }` finds the light that comes off things: a room is lit by its window alone, what is behind the camera or around a corner colours what the picture shows, and no light comes through a wall.
- `Post.ssr({ rays: true })` sends reflections through the scene: a mirror shows what is behind the camera, around a corner or hidden, and a satin surface shows it softened by how far off it is. Copies have their colours, models their pose, and cut-out, worn or moved surfaces look as they do in the picture. Glass bends what is really behind it, and its tint is as deep as light goes in it.
- `trace(origin, dir)` in a shader says what stands in a direction: whether anything does, how far off, where, which way it faces, and the colour and glow it was given. Surfaces, lightings, lights, masks, volumes, volumetric fog and post passes can call it.
- A preview says how much of it to do: `<MotionStage rays="balanced" />`, or `session.surface.rays`. `"full"` is the default and what every export draws, `"balanced"` is nearly the same picture from fewer rays, and `"light"` sends none and reports that it is another picture.
