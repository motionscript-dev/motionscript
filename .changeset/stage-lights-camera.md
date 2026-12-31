---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
"@motionscript/cli": minor
"@motionscript/math": minor
---

**Breaking:** a new 3D stage looks lit and grounded with nothing set, its camera is a real one, and one unit is one metre.

- **Light:** a stage's `environment` is the product studio, `canvas3d.shadows` is `true`, and `canvas3d.lights` is empty: the old rig of three lights is gone. Lights of your own dim the studio by as much as they bring, unless its `intensity` is stated. `environment: null` turns it off.
- **Ground:** `ground` is an unseen floor that shows only the shadows on it, at 0 or under what reaches lower. A number is its height, `false` is none.
- **Colour:** `tone` is `Tone.neutral()`, which keeps colours as they are written. `canvas3d.exposure` is in stops, so 0 changes nothing where 1 did.
- **Camera:** `canvas3d.zoom` is `distance` (8 metres unless set) and `canvas3d.lens` a focal length in millimetres (50) on a `sensor` (36). `canvas3d.fov` still sets the lens and has no default of its own; stating both is an issue. `fStop` (0.1 and up) and `focus` (a distance, a point or a node's id) blur what is out of focus, the same in a preview and an export. `Post.dof` is gone. New commands `lensTo` and `focusTo`; `orbitTo` takes `distance`, `target` and `frustumHeight`.
- **Air and surroundings:** `fog` and `environment` are one value each, the same on a stage and on `ctx.fog` and `ctx.environment`: `Fog.distance`, `Fog.thick` (for `Fog.linear` and `Fog.exp`) or `Fog.volume`, and `Env.studio`, `Env.image`, `Env.cube` or `Env.shader`. Fill lists, `canvas3d.fogNear` and `canvas3d.fogFar` are gone.
- `params` on geometry, environments, lights and cameras is gone, since nothing read it, and an OBJ file is an issue instead of a warning.

A document that states what is gone still opens: that value is left out, the rest is drawn, and `timeline.issues()` and `motionscript check` name what to write instead.

Migration: what a light's strength and an exposure mean has changed and is not rewritten. A document of format 3 that lights a 3D stage or states an exposure gets one issue (`code: "older-format"`); set its lights again, then write `"formatVersion": 4` at its top.

- `zoom: d, fov: f` is `distance: d, fov: f`. Leave both `fov` and `lens` out for a 50 mm lens.
- `exposure: 2` is `exposure: 1`; `exposure: 0.5` is `exposure: -1`.
- `Post.dof({ focus, aperture })` is the camera's `focus` and `fStop`.
- `fog: "#80a0c0", fogNear: 8, fogFar: 30` is `fog: { type: "distance", color: "#80a0c0", near: 8, far: 30 }`, and an environment's image fill is `{ type: "image", src }`.
- For the look before: `environment: null, shadows: false, ground: false, indirect: false, tone: { type: "aces" }` and lights of your own. For exact colours: `tone: null`, or `material: { lighting: { type: "unlit" } }`.
