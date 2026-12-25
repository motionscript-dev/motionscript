---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
---

**Breaking:** a `softBox` casts a shadow, as soft as it is large. Set `shadow: false` for one that doesn't, as a fill. `lightTo` takes its `width` and `height`.

Migration: give a stored `softBox` that must not cast `shadow: false`. A stage that raised its `environment` only to have metal show something can go back to the default.

A `softBox` light shows as a rectangle in whatever shines, as in a product photo: crisp in polished metal, glass and lacquer, spreading as the surface gets rougher. It lights toon materials, WGSL surfaces, fog and volumes too, and takes up its true share of light where part of it is under a surface's horizon.

Its shadow holds however low it stands or far to the side things are, down to where they touch the ground, and a wall it is beside keeps its light out of the next room. A `softBox` with much of it inside a wall or under the floor reports an issue. A scene with a floor of its own gets no invisible ground beside it, which showed as a dark band outside its walls. The studio's own shadow is gone where a stage's lights bring a quarter of a subject's light, where it was half.

A lamp close to what it lights casts a whole shadow in a preview, where it was a pale disc before. A lamp whose `distance` ends before it reaches anything no longer takes one of the four places for lights that cast. Scenes where some surfaces stand behind others draw faster on Apple and phone GPUs.
