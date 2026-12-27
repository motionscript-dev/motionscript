Photographs of real things, made in 3D: true sizes, true materials, one leading light, a real lens, and the small flaws of the world.

**What makes it this look.** The material and the light do the work, and nothing is drawn on top. Every picture could have been taken with a camera: it has a dark side, a contact shadow, a place where it is sharp and a place where it is not. A picture looks like CG for one of four reasons, in this order: the light is flat, the forms are too simple, one shine is on everything, or everything is perfect. Work through them in that order.

**Compose.** One subject, large, right of centre; words on the empty backdrop at the left. To put the subject beside the middle, move the stage's `target`, not the subject. Flat shapes and charts are cards (`shape`), kept off the photograph. Where the data can be a real thing, make it one: the size of a cube, the height of a pile.

**Colour.** Surfaces are quieter than you think. Keep every colour between about `#1B1C1F` and `#E8E6E1`, and let one thing be strongly coloured. A real thing keeps its real colour, whatever the theme's are.

**Type.** DM Sans, medium. `ink` on the light backdrop and on a sky, `light` on `portrait` and `night`, with the scene's own `fill` set to `night` there.

**Move.** The camera has weight. It drifts a few degrees or moves in slowly, and eases at both ends. Light can move instead: a sun going down, a lamp coming on, focus passing from one thing to the next (`focusTo`). Things fall, roll and settle as their weight says.

## 1. Pick the size first

- **A single object is built about 1 m high and stands on height 0**, whatever its real size. `stage`, `portrait`, `night` and all the materials are set for that. Start at `target` [0, 0.5, 0], `orbit` 60 to 75, `elevation` 5 to 12, `distance` 7.
- **Buildings, landscapes and rooms are in real metres**, with `daylight`, `dusk` or `room`. Look from eye height: 1.6 m up, `elevation` 2 to 4. From above, a building is a toy.
- **Look up the real proportions** and write them down as numbers before you build. A wrong proportion is seen before any wrong material.
- **A material's `scale` is features per metre.** On a thing three times as large, divide it by three; `radius` under `subsurface` and `thickness` of glass grow with the thing.

## 2. Form

- **No edge is sharp.** `cornerRadius` on a `box3d`, `bevel` on an `extrude3d`, a short slope in a `lathe3d` profile: 1 to 2 % of the thing's size. The bright line an edge catches is half of what makes it look real.
- **Things have thickness.** A cup, a vase, a pipe has an inside wall and a rim. Turn the profile back down inside.
- **Things are made of parts.** A foot, a seam, a screw, a lid with a gap: two or three details at the right size say more than a fine texture.
- **Round is round:** `segments` 96 to 160 on a large lathe or sphere.
- **Rough ground, rock and bark move the surface itself:** `maps.height` with `relief.height` in metres, and enough `segments` to show it (`place` does this).
- **Nothing repeats exactly.** Turn each copy a little, change its size by a few per cent, give each noise its own `seed`.

## 3. Material

Name a real one: `steel`, `chrome`, `brass`, `lacquer`, `ceramic`, `plastic`, `glass`, `stone`, `marble`, `concrete`, `fabric`, `wax`, `earth`. `solid` is only for what has none. Change `fill` freely; what you write in `material` takes the place of all of the style's `material`, so copy that first.

For one that is not there:

| It is | `roughness` | And |
| --- | --- | --- |
| Polished metal, glass, wet | 0.02 to 0.12 | `metalness` 1 for metal, else 0: never between |
| Satin metal, moulded plastic, skin | 0.3 to 0.5 | a faint `normal` noise |
| Paint, wood, leather | 0.5 to 0.7 | `coat` when varnished |
| Stone, plaster, cloth, soil | 0.85 to 1 | a strong `normal` noise; `sheen` on cloth |

- **Two near colours, never one:** `fill: { "noise": "fbm", "scale": 5, "octaves": 5, "colors": [a, b] }`.
- **The shine is uneven too.** Smudges are a layer: `"layers": [{ "pattern": "noise", "scale": 5, "strength": 0.7, "changes": [{ "slot": "roughness", "to": 0.46, "amount": 0.8 }] }]`.
- **Fine relief is slight:** `relief.normal` 0.002 to 0.004 on plastic and skin, 0.01 to 0.015 on stone. Double that is sandpaper.
- **Wear goes where hands and weather go:** `layers` with `where` `edges` (worn), `creases` (dirt), `top` (dust, lichen), `bottom` (damp). Use one or two, faint.
- **Light goes into** wax, marble, skin, milk and leaves: `subsurface`. It shows best with the light at the side or behind.
- **Wood, brick, leather and woven cloth need a photographed set** (`maps` with `color`, `normal`, `orm` and `size`). Noise does not make them. Ask for one, or choose another material.
- **Finishes are for flat shapes.** On a 3D object one takes the place of the material and the light, so it is never real.

## 4. Light

- **One light leads.** The other is a third of it or less. If every side is equally well lit, take the second one down.
- **The leading light comes from the side,** 40 to 80 degrees round from the camera. From behind the camera it flattens everything.
- **Large is soft, small is hard.** A soft box as large as the thing is for products; a small one or the sun is for stone, bark and faces.
- **Metal, glass and lacquer show the room, not the light.** Keep the studio's `intensity` at 0.8 to 1 for them, and put the soft boxes where you want to see them mirrored. Glass needs something bright behind it.
- **Colours of light:** a candle 1900 to 2100, a bulb 2700, a low sun 2900, noon 5500, shade and windows 7500 to 9000. Warm against cool, one of them much weaker, is the quickest way to depth.
- **A thing that glows needs a lamp in it.** `emission` makes it bright; the lamp lights what is around it. Then a little `bloom`.
- **Writing `lights` replaces the whole list,** so copy the style's lights and change them. Set the light first, `exposure` last, in stops.
- **Everything stands on something.** The stage's ground shows the contact shadow; when you turn it off or lay a floor of your own, check the shadow is still there.

## 5. Camera

- **Lens:** 24 in a room, 35 for a building, 50 for furniture and figures, 85 for objects and heads, 135 for a detail. Step back and use a longer lens rather than going near with a wide one.
- **Blur:** `fStop` 2 to 2.8 on one object, 5.6 to 8 when a row of things must all be sharp, none outdoors. Because the object is drawn larger than life, its `fStop` is a small number: ten times the size, a tenth of the `fStop` on the real camera.
- **Focus on the nearest important edge,** not on the middle of the thing.
- **Grain** comes with each stage. Leave out sun flares, heavy vignettes and colour fringes.

## 6. Look, then mend

Draw a full-size still, then one from a third of the `distance`. For each "no", mend it before adding anything:

1. Does it stand on the ground, with a dark line where it touches?
2. Is there a side that is clearly darker?
3. Do the edges catch a line of light?
4. Does the highlight break up or change along its length?
5. Do two materials side by side differ in shine, not only in colour?
6. Is the size believable? If it looks like a toy: longer lens, lower camera, finer texture, less blur.
7. Would you have to look twice to know it is not a photograph?

A check of the document notes every bevel, light and material you set yourself. In this theme those are right to have.

Playback stays smooth with one or two things that light goes into and a few tens of thousands of blades of grass. For more, use fewer on a wide shot, where nobody can count them.

**Don't.** Pure white, pure black or full-strength colour on a surface, half-metal, one shine on everything, hard edges, floating objects, two equal lights, glow without a lamp, a finish on a 3D object, a camera that spins or bounces.
