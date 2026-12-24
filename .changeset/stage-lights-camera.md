---
"@motionscript/core": minor
"@motionscript/sdk": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
"@motionscript/cli": minor
"@motionscript/math": minor
"@motionscript/geography": minor
"@motionscript/biology": minor
---

**Breaking:** a new 3D stage looks lit and grounded with nothing set. Its `environment` is the product studio, `canvas3d.shadows` is `'medium'`, `tone` is `'neutral'`, which keeps colours as they are written, and `ground` is an unseen floor that shows only the shadows on it, at 0 or under what reaches lower before anything has moved. `canvas3d.lights` is empty: the old rig of three lights is gone. Lights of your own dim the studio by as much as they bring, down to a fill that casts no shadow, unless its `intensity` is stated, and `environment: { type: 'none' }` turns it off.

**Breaking:** every 3D light is one of `ambient`, `sun`, `sky`, `lamp`, `spot` and `softBox`, with the same fields on a stage's `lights` and in `ctx.light(light)`, which takes no placement of its own any more. `directional`, `hemisphere`, `point` and `area` are gone, and so are `decay` and `params`. `intensity` is on one scale, where 1 lights a white card facing the light to page white: anywhere for a sun, a sky and an ambient light, at the `target` of a spot and a soft box whatever their distance and size, and one metre from a lamp. Lights take a `temperature` in kelvin, and `sun`, `lamp`, `spot` and `softBox` cast shadows unless they say `shadow: false`.

**Breaking:** the 3D camera is a real one. `canvas3d.zoom` is `distance` (8 metres unless set), and `canvas3d.lens` is a focal length in millimetres (50) on a `sensor` (36). `canvas3d.fov` still sets the lens, with no default of its own; stating both is an issue. `fStop` and `focus` (a distance, a point or a node's id) blur what is out of focus, the same in a preview and a sampled export; `Post.dof` is gone. `canvas3d.exposure` is in stops, so 0 changes nothing where 1 did. New commands `lensTo` and `focusTo`; `orbitTo` takes `distance`.

**Breaking:** one unit is one metre. What depends on scale (clip planes, fog, occlusion, reflections) follows the scene's size when left out. A stage's `fog` and `environment` are objects with a `type`; the fill lists, `canvas3d.fogNear` and `canvas3d.fogFar` are gone. `params` on geometry, environments, lights and cameras is gone, since nothing read it. An OBJ file is an issue instead of a warning. A document that states what is gone still opens, at any depth: it is left out, the rest is drawn, and `timeline.issues()` names what to write instead. So is a value a light, the camera or the stage can't use, such as `lens: '85mm'` or a `focus` on a node that isn't there. `validateDocument` no longer looks at them.

An `axes3d` keeps the colours it is given: its `tone` is `'none'`, it stands on no ground, and its `distance` is 20. `macroMolecule`, `dnaHelix`, `smallMolecule` and a flat `geoGlobe3d` have `shadow: false`, since they hang in the air.

`main_light` and `light_at` in WGSL are on the lights' scale: white where they light white to page white. Occlusion no longer darkens flat surfaces in a scene hundreds of units wide.

**Breaking:** documents are format 4. An older one that lights a 3D stage or states an exposure gets one issue (`code: "older-format"`), since those numbers mean another strength now. Nothing in it is rewritten.

Migration:

- `zoom: d, fov: f` is `distance: d, fov: f`. Leave both `fov` and `lens` out for a 50 mm lens.
- Divide a sun's, a sky's or an ambient light's `intensity` by 3.14. Give a spot and a soft box what they should light their target to, and a lamp what it gives a metre away.
- `{ type: 'directional' }` at a position is `{ type: 'sun', orbit, elevation }`, `hemisphere` is `sky`, `point` is `lamp`, `area` is `softBox`.
- `exposure: 2` is `exposure: 1`; `exposure: 0.5` is `exposure: -1`.
- `Post.dof({ focus, aperture })` is the camera's `focus` and `fStop`.
- `fog: '#80a0c0', fogNear: 8, fogFar: 30` is `fog: { type: 'distance', color: '#80a0c0', near: 8, far: 30 }`; an environment's image fill is `{ type: 'image', src }`.
- For the look before: `environment: { type: 'none' }, shadows: 'off', ground: false, tone: 'aces'` and lights of your own. For exact colours: `tone: 'none'`, or `material: { shading: 'unlit' }`.
