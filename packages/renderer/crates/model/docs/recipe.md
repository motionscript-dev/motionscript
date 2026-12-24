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
| `along` | `of`, `points`, `count`, `smooth`, `closed`, `align`: `"upright"` (z follows the path, y stays up), `"path"` or `"none"` |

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

## For the whole model

Beside `root`:

| Field | Meaning |
| --- | --- |
| `wear` | a radius. Each corner gets how much its surroundings within it bend out (edges, which wear) and in (creases, where dirt gathers), from 0 to 1. A clean edge of 90 degrees is about 0.75, a corner 1. It doesn't depend on how fine the triangles are. Around 0.02 for furniture, 0.1 for a building |
| `levels` | up to four shares of the triangles, each smaller, such as `[0.4, 0.1, 0.03]`: simpler versions for farther away, each with how far its surface moved. They share the corners of the full one |

## Limits

5,000 steps, 100 deep; 100,000 copies in a step; 200,000 shapes and 8 million triangles in the model, 2 million in a shape; 1,024 segments, 16 on a bevel; lengths from 0.000001 to 1,000,000; a billion from the origin, with all scales and steps together. Before that, all the cutting, joining and detail steps in a model share one budget for time and memory, some three seconds and half a gigabyte: 150,000 triangles that go into it take a fifth of that, and a plate with 60 × 60 round holes most of it. One `shell` can take some 200,000 triangles, `simplify` and the bending steps 500,000, `displace` a million. Over it, the error names the step where it ran out. Copies that aren't joined, and cuts made before a part is repeated, cost next to nothing. Corners of what is cut are rounded to a step between a 25- and a 65-millionth of how far the model reaches from the origin.
