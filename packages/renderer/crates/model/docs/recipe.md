# The recipe

A model is a JSON map of named steps. Each step makes something: a shape, or shapes combined or repeated. Steps use each other by name, in any order, and `root` names the finished one.

```json
{
    "v": 1,
    "root": "wall",
    "nodes": {
        "slab": { "op": "box", "size": [8, 3, 0.3], "part": "brick" },
        "window": { "op": "box", "size": [1.2, 1.5, 1], "part": "reveal" },
        "windows": { "op": "array", "of": "window", "count": 3, "step": [2.4, 0, 0], "at": [-2.4, 0.2, 0] },
        "wall": { "op": "subtract", "from": "slab", "cut": ["windows"] }
    }
}
```

y is up, angles are degrees, and lengths are in the scene's units. Shapes are centred on the origin unless said otherwise. A step used twice is made once.

The reader is strict: an unknown field, a wrong type or a number out of range is an error. It reports all of them, up to 20, each with its step's name and what to change. A step the root doesn't reach is left out, with a note.

## On every step

| Field | Meaning |
| --- | --- |
| `at` | `[x, y, z]`, where it is moved to |
| `turn` | `[x, y, z]` in degrees, about its own origin, z first, then y, then x |
| `scale` | a number, or one per axis. Below 0 it mirrors |
| `mirror` | `"x"`, `"y"` or `"z"`: flips it across that axis |
| `part` | the name of a material group. It holds for everything inside that says nothing nearer to the shape |
| `uv` | how a texture lies on it, below |
| `crease` | smooth over edges that turn by less than so many degrees. Without it, as the shape has it |

It is scaled and mirrored first, then turned, then moved.

`uv` is `"shape"` (each shape's own, and the default), `"box"`, `"plane"` or `"cylinder"`, or `{ "map": "box", "axis": "z", "size": 0.5 }`. `size` is how much one tile covers, one number or two; `axis` is the one a plane faces (`z`) or a cylinder stands on (`y`).

Shapes also take `faces`, which names parts by face: `{ "op": "box", "size": [1, 1, 1], "faces": { "top": "lid" } }`. A box has `right`, `left`, `top`, `bottom`, `front` and `back`; what is turned has `side`, `top` and `bottom`; what is drawn from an outline has `front` and `back`, or `start` and `end`, and `side`. An error lists what a shape has.

## Shapes

`segments` is always optional: a number, or one per direction. More is rounder. On `cylinder`, `cone`, `ring` and `lathe` one number counts around only.

| `op` | Fields |
| --- | --- |
| `box` | `size` `[x, y, z]`, `cornerRadius`, `segments` |
| `sphere` | `radius` (a number, or three for an ellipsoid), `segments` `[around, down]`, `startAngle`, `sweep`, `startLatitude`, `latitudeSweep` |
| `cylinder` | `radius` (a number, or `[top, bottom]`), `height`, `segments` `[around, up]`, `startAngle`, `sweep` |
| `cone` | `radius`, `height`, `segments`, `startAngle`, `sweep` |
| `torus` | `radius`, `thickness` (the radius of the ring itself), `segments` `[across, around]`, `startAngle`, `sweep` |
| `torusKnot` | `radius`, `thickness`, `windings` `[2, 3]`, `segments` `[along, across]` |
| `capsule` | `radius`, `height` (without the ends), `segments` |
| `polyhedron` | `shape`: `"tetrahedron"`, `"octahedron"`, `"icosahedron"` or `"dodecahedron"`, `radius`, `detail` |
| `lathe` | `points` `[[distance from the axis, height], …]`, turned about y; `smooth`, `segments` `[around, between two points]`, `startAngle`, `sweep` |
| `tube` | `points` in space, `radius`, `closed`, `segments` `[along, around]` |
| `extrude` | `outline`, `depth` (from z = 0 towards +z), `bevel` (a size, or `{ size, thickness, offset, segments }`) |
| `sweep` | `outline`, `path` in space, `smooth`, `closed`, `segments` along a smooth path, `twist` in degrees, `endScale`, `upright` (the outline's y stays as near to up as the path allows) |
| `loft` | `sections`: two or more of `{ outline, at, turn, scale }`, each facing along z; `smooth`, `segments` between two |
| `plane`, `circle`, `ring` | `size`; `radius`; `radius` and `innerRadius`. They are flat, so they can't be cut or joined |

`capped: false` leaves the ends open, and then the shape can't be cut or joined either.

An `outline` is flat, with y up: `[[x, y], …]`, `{ "points": […], "smooth": true }`, `{ "circle": 1 }` (or `[rx, ry]`), `{ "rect": [2, 1], "cornerRadius": 0.1 }`, or a list of those, where one inside another is a hole. A loft's section takes one, without holes.

On a smooth `lathe` or outline, a point given twice is a sharp corner:

```json
{
    "v": 1,
    "root": "pot",
    "nodes": {
        "body": { "op": "lathe", "smooth": true, "points": [[0, 0], [0.5, 0], [0.5, 0], [0.9, 0.8], [0.6, 1.6], [0.7, 1.8], [0.7, 1.8], [0, 1.8]] },
        "handle": { "op": "sweep", "outline": { "circle": 0.08 }, "path": [[0.6, 1.5, 0], [1.2, 1.5, 0], [1.3, 1, 0], [0.8, 0.6, 0]], "smooth": true },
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

The faces a cut leaves belong to what cut them: its part, its UVs, its roundness. A cutter that names no part takes that of the first shape it cuts. Where faces lie on each other the first step in the list wins.

Let a cutter reach past the surface it cuts, as the windows above do. Flush works as well, but says less clearly what is meant.

## Repeating

| `op` | Fields |
| --- | --- |
| `copy` | `of`: the same thing again, to place it anew. Its `part`, `uv` and `crease` replace the ones inside |
| `mirror` | `of`, `axis`, `offset`: it and its reflection in the plane there |
| `array` | `of`, `count`, `step` `[x, y, z]` |
| `radial` | `of`, `count`, `axis` (`"y"`), `startAngle`, `sweep` (360), `rise` per copy. Move `of` away from the axis with `at` first |
| `along` | `of`, `path`, `count`, `smooth`, `closed`, `align`: `"upright"` (z follows the path, y stays up), `"path"` or `"none"` |

All but `copy` join copies that touch into one solid. `"join": false` leaves them side by side, which is quicker.

A thing with cuts that repeats is cut once if it is cut before it is repeated. So cut one window into one bay and repeat the bay, not 680 windows out of one wall: that takes 0.2 s and not 1.

## Limits

5,000 steps, 100 deep; 100,000 copies in a step; 200,000 shapes and 8 million triangles in the model, 2 million in a shape; 1,024 segments; lengths from 0.000001 to 1,000,000. Corners of what is cut are rounded to a step between a 25- and a 65-millionth of how far the model reaches from the origin.
