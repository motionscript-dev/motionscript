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

A size, `scale`, `sweep` or `count` of 0 is no error: the step then makes nothing, so a slider can reach its end. A model that comes out empty has a note that says so.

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
| `extrude` | `path`, `depth` (from z = 0 towards +z) |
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

A `path` has y up: `[[x, y], …]`, `{ "points": […], "smooth": true }`, `{ "circle": 1 }` (or `[rx, ry]`), `{ "rect": [2, 1], "cornerRadius": 0.1 }`, or a list of those, where one inside another is a hole. A loft's section takes one, without holes.

On a smooth `lathe` or path, a point given twice is a sharp corner:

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

The faces a cut leaves belong to what cut them: its part, its UVs, its roundness. A cutter that names no part takes that of what it cuts: where a hole runs through two parts, each side of it has its own. The `part` of steps around the cut only comes after that. Only where the two were joined and repeated before the cut does the whole hole take the first one it touches. Where faces lie on each other the first step in the list wins.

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

## Limits

5,000 steps, 100 deep; 100,000 copies in a step; 200,000 shapes and 8 million triangles in the model, 2 million in a shape; 1,024 segments; lengths from 0.000001 to 1,000,000; a billion from the origin, with all scales and steps together. Before that, all the cutting and joining in a model shares one budget for time and memory, some three seconds and half a gigabyte: 150,000 triangles that go into it take a fifth of that, and a plate with 60 × 60 round holes most of it. Over it, the error names the step where it ran out. Copies that aren't joined, and cuts made before a part is repeated, cost next to nothing. Corners of what is cut are rounded to a step between a 25- and a 65-millionth of how far the model reaches from the origin.
