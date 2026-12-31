# The recipe

A model is a JSON map of named steps. Each step makes something: a shape, or shapes combined or repeated. Steps use each other by name, in any order, and `root` names the finished one.

```json
{
    "v": 1,
    "root": "wall",
    "nodes": {
        "slab": { "op": "box", "width": 8, "height": 3, "depth": 0.3, "part": "brick" },
        "window": { "op": "box", "width": 1.2, "height": 1.5, "depth": 1, "part": "reveal" },
        "windows": { "op": "array", "of": "window", "count": 3, "step": [2.4, 0, 0], "position": [-2.4, 0.2, 0] },
        "wall": { "op": "subtract", "from": "slab", "cut": ["windows"] }
    }
}
```

y is up, angles are degrees, and lengths are in the scene's units. Shapes are centred on the origin unless said otherwise. A step used twice is made once. Fields have the names they have on the engine's 3D nodes and geometry.

The reader is strict: an unknown field, a wrong type or a number out of range is an error. It reports all of them, up to 20, each with its step's name and what to change. A step the root doesn't reach is left out, with a note.

A size, `scale`, `sweep` or `count` of 0 is no error: the step then makes nothing, so a slider can reach its end. A `bevel`, `displace` or other change of 0 leaves the thing as it is. A later step may still name a part that is gone this way: it finds nothing there, and a note says so. A model that comes out empty has a note that says so.

## On every step

| Field | Meaning |
| --- | --- |
| `position` | `[x, y, z]`, where it is moved to |
| `rotation` | `[x, y, z]` in degrees, about its own origin, z first, then y, then x |
| `scale` | a number, or one per axis. Below 0 it mirrors |
| `mirror` | `"x"`, `"y"` or `"z"`: flips it across that axis |
| `part` | the name of a material group. The innermost name wins: it names only those surfaces inside that have none yet |
| `uv` | how a texture lies on it, below |
| `crease` | smooth over edges that turn by less than so many degrees. Without it, as the shape has it |

It is scaled and mirrored first, then turned, then moved.

`uv` is `"shape"` (each shape's own, and the default), `"box"`, `"plane"` or `"cylinder"`, or `{ "map": "box", "axis": "z", "size": 0.5 }`. `size` is how much one tile covers, one number or two; `axis` is the one a plane faces (`z`) or a cylinder stands on (`y`).

Shapes also take `faces`, which names parts by face: `{ "op": "box", "width": 1, "height": 1, "depth": 1, "faces": { "top": "lid" } }`. A box has `right`, `left`, `top`, `bottom`, `front` and `back`; what is turned has `side`, `top` and `bottom`; what is drawn from a flat path has `front` and `back`, or `start` and `end`, and `side`. An error lists what a shape has.

## Shapes

`segments` is always optional: a number, or one per direction. More is rounder. On `cylinder`, `cone`, `ring` and `lathe` one number counts around only. Along the points of a `lathe`, `tube` or `sweep` and the sections of a `loft` it counts from each to the next, so another point never makes the rest coarser. Unset, that is 8 where the line is smooth and 1 where it is straight.

`path` is always a flat drawing and `points` a line: in space, or a lathe's profile.

| `op` | Fields |
| --- | --- |
| `box` | `width`, `height`, `depth`, `cornerRadius`, `segments` |
| `sphere` | `radius` (a number, or three for an ellipsoid), `segments` `[around, down]`, `startAngle`, `sweep`, `startLatitude`, `latitudeSweep` |
| `cylinder` | `radius` (a number, or `[top, bottom]`), `height`, `segments` `[around, up]`, `startAngle`, `sweep` |
| `cone` | `radius`, `height`, `segments`, `startAngle`, `sweep` |
| `torus` | `radius`, `thickness` (the radius of the ring itself), `segments` `[across, around]`, `startAngle`, `sweep` |
| `torusKnot` | `radius`, `thickness`, `windings` `[2, 3]`, `segments` `[along, across]` |
| `capsule` | `radius`, `height` (without the ends), `segments` |
| `polyhedron` | `shape`: `"tetrahedron"`, `"octahedron"`, `"icosahedron"` or `"dodecahedron"`, `radius`, `segments`: how often each face is divided (0) |
| `lathe` | `points` `[[distance from the axis, height], …]`, turned about y; `smooth`, `segments` `[around, to the next point]`, `startAngle`, `sweep` |
| `tube` | `points` in space, a smooth line through them; `radius`, `closed`, `segments` `[to the next point, around]` |
| `extrude` | `path`, `depth` (from z = 0 towards +z), `bevel`: a rounded rim that stands out from it, `{ size, thickness, offset, segments }` (`size` to the side, `thickness` past each end). To ease edges without growing, use the `bevel` step |
| `sweep` | `path`, moved along `points` in space; `smooth`, `closed`, `segments`, `twist` in degrees, `endScale` (0 ends in a point), `upright` (the path's y stays as near to up as the line allows) |
| `loft` | `sections`: two or more of `{ path, position, rotation, scale }`, each facing along z; `smooth`, `segments`. A path of size 0 is a point |
| `plane` | `width`, `height`, `segments` |
| `circle` | `radius`, `segments`, `startAngle`, `sweep` |
| `ring` | `radius`, `innerRadius`, `segments`, `startAngle`, `sweep` |

`plane`, `circle` and `ring` are flat, so they can't be cut or joined: they go in a `group`.

`capped: false` leaves the ends open, and then the shape can't be cut or joined either.

Each round shape stands around an axis, and its `startAngle` counts from one side of it:

| Shapes | Around | Angle 0 | Then towards |
| --- | --- | --- | --- |
| `cylinder`, `cone`, `lathe` | y | +z | +x |
| `sphere`, `capsule` | y; `startLatitude` 0 is the top | -x | +z |
| `torus`, `torusKnot`, `circle`, `ring` | z | +x | +y |

A `path` has y up: `[[x, y], …]`, `{ "points": […], "smooth": true }`, `{ "circle": 1 }` (or `[rx, ry]`), `{ "rect": [2, 1], "cornerRadius": 0.1 }`, or a list of those, where one inside another is a hole. Outlines that cross are filled by the non-zero rule. A loft's section takes one, without holes, that doesn't cross itself.

A `lathe` looks round at a point where its profile turns by less than 75°, so a few points are enough for a bottle, and has an edge where it turns by more. On any `lathe`, and on a smooth path, a point given twice is a sharp corner. A flat end of it, from a sharp corner straight to the axis, is its `top` or `bottom`; the rest is its `side`, on which v goes up by the length of the profile:

```json
{
    "v": 1,
    "root": "pot",
    "nodes": {
        "body": { "op": "lathe", "smooth": true, "points": [[0, 0], [0.5, 0], [0.5, 0], [0.9, 0.8], [0.6, 1.6], [0.7, 1.8], [0.7, 1.8], [0, 1.8]] },
        "handle": { "op": "sweep", "path": { "circle": 0.08 }, "points": [[0.6, 1.5, 0], [1.2, 1.5, 0], [1.3, 1, 0], [0.8, 0.6, 0]], "smooth": true },
        "pot": { "op": "union", "of": ["body", "handle"], "part": "clay" }
    }
}
```

## Combining

| `op` | Fields |
| --- | --- |
| `union` | `of`: one solid out of all of them |
| `subtract` | `from`, and `cut`: what is taken away from it |
| `intersect` | `of`: only where all of them are |
| `group` | `of`: side by side, not joined. Cheapest, and right for things that only stand next to each other |

The faces a cut leaves belong to what cut them: its part, its UVs, its roundness. A cutter that names no part takes that of what it cuts: where a hole runs through two parts, each side of it has its own. The `part` of steps around the cut only comes after that. Only where the two were joined before and then repeated or worked on, as by a `bevel`, does the whole hole take the first one it touches. Where faces lie on each other the first step in the list wins.

Let a cutter reach past the surface it cuts, as the windows above do. Flush works as well, but says less clearly what is meant.

## Repeating

| `op` | Fields |
| --- | --- |
| `copy` | `of`: the same thing again, to place it anew. Its `part`, `uv` and `crease` replace the ones inside |
| `mirror` | `of`, `axis`, `offset`: it and its reflection in the plane there |
| `array` | `of`, `count`, `step` `[x, y, z]` |
| `radial` | `of`, `count`, `axis` (`"y"`), `startAngle`, `sweep` (360), `ends`, `rise` per copy. Copies are `sweep / count` apart; with `"ends": true` the last one stands at the end of the sweep. Move `of` away from the axis with `position` first |
| `along` | `of`, `points`, `count`, `smooth`, `closed`, `align`: `"upright"` (z follows the path, y stays up), `"path"` or `null` for no turn |

All but `copy` join copies that touch into one solid. `"join": false` leaves them side by side, which is quicker. Only one solid can be joined with the next: copies of a `group` stay side by side, and a note says so where they touch.

A thing with cuts that repeats is cut once if it is cut before it is repeated. So cut one window into one bay and repeat the bay, not 680 windows out of one wall: that takes 0.2 s and not 1.

## Edges, faces and form

These take one finished thing in `of`, so cut and join first. What comes out is a solid like any other: cut it, join it, copy it, or work on it again. Shapes keep their parts and UVs. The faces a step makes can have parts of their own through `faces`, by the names below; without, they take those of the face beside them.

Nothing real has perfectly sharp edges. A small `bevel` on everything that is seen up close is what makes it look made and not drawn: it catches the light.

| `op` | Fields |
| --- | --- |
| `bevel` | `width`: how far from the edge it begins. `segments` (3), and `profile` from 0, flat, to 1, round (the default). It takes every edge that turns by more than `angle` (30, at least 3) degrees; `edges`: `"convex"` or `"concave"` keeps it to one kind, `on` to edges at these parts, `between` to those with one part on each side. `faces`: `bevel` |
| `inset` | `width`, and `depth`: every flat face steps in by that much, or stands out below 0, leaving a rim of `width`. `on` or `facing` `[x, y, z]` picks the faces. `faces`: `inset`, `rim` |
| `shell` | `thickness`: hollows it out. The outside stays as it is. A hollow it has already gets a wall of its own. `open`: parts whose faces are left out, so one can look in. `faces`: `inside` |
| `solidify` | `thickness`: makes a flat or open surface solid. `side`: `"middle"`, `"front"` or `"back"`, where the surface lies in it. `faces`: `back`, `rim` |
| `subdivide` | `levels` (1, up to 6): rounds a coarse form, like a cushion out of a box. `smooth: false` only makes more triangles. Edges that turn by more than `sharp` (180) degrees stay |
| `bend` | `angle`: from straight along `axis` (`"y"`) to an arc `towards` (`"x"`) |
| `twist` | `angle` from one end of `axis` to the other |
| `taper` | `factor`: how wide the far end of `axis` (`"y"`) becomes, as a number or as one for each of the other two axes; 0 is as good as a point |
| `displace` | `noise`: `"value"` (soft), `"ridged"` (rock, bark) or `"cellular"` (pebbles, hammered metal), `size` of a lump, `amount`: how far it moves at most, `seed`, `octaves` (4), `detail`: how small the triangles get (a sixth of `size`). A mask: `on` parts, `above` and `below` a height, `slope` `[from, to]` in degrees, where 0 faces up, and an edge to a face that is left out moves in the plane of that one; `fade` is over what length it ends |
| `simplify` | `triangles`: how many to keep at most, `error`: how far the surface may move from where it was, or both. A note says how far it did |

- **A fillet** is a bevel on a concave edge: `"edges": "concave"`, or `between` two parts, such as a mug and its handle.
- Where a bevel has no room it gets narrower there and is full elsewhere, and a note says where, on which part, and by how much. A run of edges that gets none is named too. Give outer edges their bevel first and inner ones their fillet after, and the fillet runs around the bevels it meets.
- Bevel before you cut and the cut stays sharp; bevel after and it is eased too. Bevel one bay and repeat it: that is hundreds of times quicker than bevelling the building.
- `subdivide` likes an even grid, such as a box or a `loft` with a few `segments`: long thin triangles, as on the flat end of an odd outline, can fold.
- `bend`, `twist` and `taper` work about the axis through the origin, between `from` and `to` along it (all of it, without). What is past them goes along rigidly. They, `displace` and `subdivide` add triangles where they need them.
- `displace` smaller than about twice `detail` can't show, and is left out; ridges are as round as a triangle is long. An `amount` of more than a third of `size`, or than the radius of a rounded edge, folds the surface over itself, and a note says where. Fine grain belongs in a material, not here.

## Sculpting

What grows or wears has no edges to cut: animals, people, statues, bones, fruit, cushions, rocks. `sculpt` makes one closed solid out of an ordered list of `edits`. Each acts on what the ones before it made: first forms that flow into each other, then work on their surface. Every other step takes the result.

With `of`, the name of a step, it starts from that finished solid instead of from nothing: worn stone, chipped wood, a weld, letters and cracks. Its edges stay sharp and its parts stay where no edit changes them; UVs are lost, as with any sculpture. The solid has to be closed.

```json
{ "v": 1, "root": "cat", "nodes": { "cat": { "op": "sculpt", "symmetry": "x", "blend": 0.05, "edits": [
    { "op": "sphere", "name": "body", "radius": [0.2, 0.25, 0.4], "position": [0, 0.4, 0] },
    { "op": "tube", "name": "front_leg", "points": [[0.12, 0.38, 0.28], [0.13, 0.18, 0.31], [0.13, 0.03, 0.32]], "radius": [0.09, 0.05, 0.05], "blend": [0.1, 0.02] },
    { "op": "sphere", "name": "head", "radius": 0.16, "position": [0, 0.74, 0.34], "blend": 0.12 },
    { "op": "sphere", "name": "eye", "radius": 0.025, "position": [0.06, 0.77, -0.008], "onto": "front", "blend": 0, "part": "eye" },
    { "op": "crease", "name": "mouth", "points": [[0, 0.68, 0], [0.05, 0.665, 0]], "radius": 0.02, "depth": 0.012, "onto": "front" }
] } } }
```

On the step: `of`; `edits`; `symmetry` (`"x"`, `"y"` or `"z"`), which makes every edit on the other side too, blended where the two meet (only `noise` over everything isn't mirrored, as stone and skin aren't); `blend`, how softly forms join where an edit doesn't say; `detail`, how long the side of a triangle is. Without `detail` it goes by the figure's size, for some 50,000 to 200,000 triangles, and small forms, tight seams and narrow or steep work on the surface get finer ones by themselves; a note says where even the finest, an eighth as long (a thirty-second on a solid from `of`), are too large. Where that would take much more than a second, all of them get larger, and a note says how large and which edits took most of the work. Where a model has several sculptures or copies of one, they share some 600,000 triangles, so small ones among them get larger triangles than alone. Leave `detail` out while you work; for the last picture of a figure that fills the frame, say about two thirds of what it took by itself. On a single edit, such as an eyelid, it makes the triangles finer only there.

### On every edit

| Field | Meaning |
| --- | --- |
| `op` | a form or some work on the surface, below |
| `name` | what it is, such as `"left_ear"`. Errors and notes say it, and it is how to find the edit again |
| `position`, `rotation`, `scale`, `mirror` | as on a step. `points` are moved by them too |
| `part` | the material group its surface gets. Where forms blend, the stronger one names the place. Work on the surface that names a part gives it to what it touches |
| `onto` | `"front"`, `"back"`, `"left"`, `"right"`, `"top"` or `"bottom"`: laid on the surface as it is by then, seen from that side. Two of its three numbers are read off a picture; the third is how far it stands out of the surface. Seen from the front that is z, from the left x, and so on; it counts outwards on every side, and -0.01 lies a little inside. Each of a line's `points` is laid on by itself. Or `"nearest"`: to the nearest place on it, for what runs around a form, such as the piping of a cushion, a belt or a collar. It also answers where the surface is: lay eyeballs, lids, buttons and nails on instead of guessing |
| `of` | with `onto`: the `name` of the form it is laid on, whatever stands in front of that by then: the folds of a robe on the `"belly"` behind the hands. Without it a line that crosses from one form to another leaps, and a note says so |
| `align` | with `onto`: turns its z out of the surface. A `stamp` does so by itself |
| `once` | only here, not on the other side of `symmetry` |
| `detail` | how long triangles are around it, in place of what it would choose for itself |

### Forms

| `op` | Fields |
| --- | --- |
| `sphere` | `radius`: a number, or three for an egg, a skull or a muscle |
| `tube` | `points`, a smooth line through them; `radius` for all or one per point. Limbs, necks, tails, horns, lips, lids, folds. `thickness`, for all or one per point, makes it flat: `radius` is then half its width and `thickness` half its height, `facing` `[x, y, z]` the way the flat side looks. `closed` |
| `box`, `cylinder` | as the steps of that name; `cornerRadius` rounds them |
| `capsule` | `radius`, a number or `[top, bottom]`; `height` without the ends |
| `torus` | `radius`, `thickness`; around z |
| `lathe` | `points` `[[distance from the axis, height], …]`, `smooth`. It is always filled up to the axis |
| `extrude` | `path`, `depth` (half to each side), `cornerRadius`: an ear, a fin, a leaf |
| `group` | `edits` of its own, made by themselves and then placed as one form: a head that can be turned, a hand. `symmetry` as on the step |

Each takes:

- `mode`: `"add"`, `"carve"` (takes it away: a nostril, an eye socket) or `"keep"` (leaves only what lies inside it).
- `blend`: the radius of the ball that would just roll along the seam, in the scene's units; 0 is a sharp edge. For a `tube` also `[at its first point, at its last]`: a thigh flows into the hip and the foot stays clear of the ground. Unset, it is the step's `blend`, but never more than suits the form: 0.6 of its thinnest radius, and a quarter of that for a carve.

### Work on the surface

Its place is a ball or an egg, `position` and `radius` (a number or three), or it runs along `points` with a `radius` for all or one per point, `closed` if it goes around. Where a line gets narrower, its `amount` or `depth` gets less with it, so a fold, a tendon or a crack that ends in a `radius` near 0 runs out by itself. It is strongest in the middle and ends at the radius; `soft` (1) is how much of the radius it fades over, so 0.2 is a flat top with a short slope.

`inflate`, `noise`, `smooth` and `paint` can also find their place by how the surface runs, with a `mask` in the words a material's layers have. With a list of them, or a place too, all have to say so. They go by the forms so far, not by the work on them, so several edits with one `mask` meet in the same places.

| `mask` | Where |
| --- | --- |
| `{ "type": "edges" }`, `"creases"` | what sticks out, or goes in. `width`: how far from the edge (a fiftieth of the middle side of what is there); `spread` (0.4, in creases 0.6): how much of that, and how blunt an edge still counts; `softness` (1; for `paint` it makes no difference); `noise` `{ "scale", "seed" }`, which breaks it up, or null |
| `{ "type": "top" }` | what looks up, by at most `spread` (0.5) of a right angle; `softness` (0.6), `noise`. `rotation` on the edit turns which way is up: `[180, 0, 0]` is what looks down |
| `{ "type": "bottom" }` | the lower part, up to `spread` (0.5) of the height |
| `{ "type": "noise" }` | patches: `scale` to a metre (4), `seed` |

An edge pushed in far keeps a line where its two sides meet; a `smooth` with the same `mask` before it takes that away.

| `op` | What it does |
| --- | --- |
| `inflate` | `amount` outwards, or inwards below 0. The most useful one: muscles, knuckles, tendons, cheeks, hollows. It comes to the whole `amount` where that is small beside the radius, and to two thirds where it is half of it. Without a place it is the whole surface |
| `pull` | moves what is there `by` `[x, y, z]`: a snout longer, a corner of the mouth up. For small ways: what is to be longer than its radius is a `tube` |
| `pinch` | draws it together towards the middle or the line, `amount` 0 to 0.9; below 0 spreads it |
| `flatten` | shaves off all that stands out of the plane through `position`, facing `facing`, with `blend` as the rounding of the edge: unset, it is the step's, up to 0.3 of the radius. It makes the planes of a face, a cheek or a back: where two of them meet the form turns. For a face right across a rock give it a `radius` that reaches past the rock, or the round end of the region shows, and `blend` 0 for a fresh break |
| `groove` | a round furrow along `points`, `depth` deep, or a ridge below 0 |
| `crease` | the same with a sharp bottom: a mouth, a fold of skin, a crack. Steep ones of either kind get less deep than `depth`: two thirds of it where that is 0.4 of the radius |
| `smooth` | evens out what is smaller than `amount`: lumps, creases, seams, edges. For what looks rough, or a seam that shows. Without a place it is the whole surface. It looks at all that is before it a dozen times, so keep it to a place where that is enough, and out of a list that is long already |
| `noise` | `noise`: `"value"` (soft lumps), `"ridged"` (skin, bark, stone) or `"cellular"` (pebbles, chips); `size` of a lump, `amount`: how far it moves at most, `seed`, `octaves` (4). Without a place it is the whole surface. It can follow a direction: along `points` the `size` may be `[across, along]` the line, so `[0.05, 0.6]` is hair, bark, muscle or wood, and `[0.6, 0.05]` the rings of a trunk or the folds around a wrist; elsewhere it may be `[x, y, z]`, turned by `rotation` |
| `stamp` | presses a height picture on: `picture`, rows from the top down, each a text of digits (`"0259520"`) or a list of numbers from 0 to 1; `width`, `height`, and `depth`: how far 1 stands out, or is pressed in below 0; `soft` (0.2) fades its rim. It faces z, or out of the surface with `onto`. `places`, a list of `{ "position", "rotation", "scale", "mirror" }`, presses it on at each of them, before the edit's own place; all lie on the surface as it was before. Where copies overlap the highest counts, and with `depth` below 0 the deepest, while stamps of their own add up. So scales, roof tiles and feathers are one `stamp` with a picture that rises towards its free end. A copy's `scale` is its height's too |
| `paint` | changes only the `part` |

### Working from a picture

1. Measure first. Choose a height for the figure, such as 1, and read the main points off the picture: where joints are, how wide each form is there. The front view gives x and y, the side view y and z.
2. The big masses, with wide blends: body, chest, hips, neck, head. Then limbs, as one `tube` each through hip, knee, heel and toe with the radius at each. Look at it from the front, the side and the top before going on: a wrong outline can't be saved by detail.
3. A head or a hand in a `group`, around its own origin.
4. Flesh with `inflate`, not with more spheres: a sphere with little blend looks like a ball stuck on. Where a form still looks stuck on, raise its `blend` or let it sink in deeper.
5. Hollows are as important as what stands out: eye sockets, under the cheekbone, behind the ear, between tendons.
6. Folds and lines with `crease` and `groove`, `onto` the side they are seen from. Soft folds, as in cloth, are `inflate` along `points`; what hangs down in folds is an `extrude` of its hem as seen from above.
7. `noise` over all of it, small. Skin and stone need two or three sizes, the large ones first, and seldom the same in every direction. Fur and hair cut short are `noise` along lines from the crown, a few beside each other that overlap. Locks are tubes laid on in rows, from the rim up to the crown, so that each row covers the roots of the one below: 4 points down the head, `onto` `"nearest"`, `radius` `[0.03, 0.045, 0.04, 0.012]` on a head 0.8 high, `thickness` two thirds of that, `blend` 0.01. Some 50 make a head, or half as many with `symmetry`; work their points out in a loop, as they need only be near the head. A mane and feathers go the same way. After it come eyes, nails, teeth and tusks, which should stay smooth.
8. To correct one thing, find its edit by `name` and change that one. Only what it touches is made again.

- A tube through few points is a smooth line, and only its radius changes from one to the next. A bend that looks like a hose needs another point, or one that isn't as thick.
- A form that is thinner than a triangle can't be made. It is made finer there, and where even that isn't enough a note names the edit; say a smaller `detail` on it.
- Notes also say where work doesn't reach the surface, where a `blend` is far wider than the form, and where crumbs hang loose and which edit they come from.
- An edit that finds nothing where it is laid `onto` is an error with its name.
- `symmetry` mirrors words and all: a figure with its head turned keeps the body in a `group` with `symmetry` and turns the `group` with the head, or gives single edits `once`.
- `simplify` after it, if the figure is one of many. `bevel` and `shell` are for shapes with faces and don't suit it.

## For the whole model

Beside `root`:

| Field | Meaning |
| --- | --- |
| `levels` | up to four shares of the triangles, each smaller, such as `[0.4, 0.1, 0.03]`: simpler versions for farther away, each with how far its surface moved. They share the corners of the full one |

## Limits

5,000 steps, 100 deep; 100,000 copies in a step; 200,000 shapes and 8 million triangles in the model, 2 million in a shape; 1,024 segments, 16 on a bevel; lengths from 0.000001 to 1,000,000; a billion from the origin, with all scales and steps together. Before that, all the cutting, joining and detail steps in a model share one budget for time and memory, some three seconds and half a gigabyte: 150,000 triangles that go into it take a fifth of that, and a plate with 60 × 60 round holes most of it. One `shell` can take some 200,000 triangles, `simplify` and the bending steps 500,000, `displace` a million. Over it, the error names the step where it ran out. A `sculpt` takes 20,000 edits, and the budget is good for some 400,000 triangles in one with forty forms, or for 1,000 to 3,000 strokes laid `onto` the surface, by how much they overlap. Of what lies in tufts, lay a `group` on instead of each hair. Copies that aren't joined, and cuts made before a part is repeated, cost next to nothing. Corners of what is cut are rounded to a step between a 25- and a 65-millionth of how far the model reaches from the origin.
