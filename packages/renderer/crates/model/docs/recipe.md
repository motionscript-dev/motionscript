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

## Edges, faces and form

These take one finished thing in `of`, so cut and join first. What comes out is a solid like any other: cut it, join it, copy it, or work on it again. Shapes keep their parts and UVs. The faces a step makes can have parts of their own through `faces`, by the names below; without, they take those of the face beside them.

Nothing real has perfectly sharp edges. A small `bevel` on everything that is seen up close is what makes it look made and not drawn: it catches the light.

| `op` | Fields |
| --- | --- |
| `bevel` | `width`: how far from the edge it begins. `segments` (3), and `profile` from 0, flat, to 1, round (the default). It takes every edge that turns by more than `angle` (30) degrees; `edges`: `"convex"` or `"concave"` keeps it to one kind, `on` to edges at these parts, `between` to those with one part on each side. `faces`: `bevel` |
| `inset` | `width`, and `depth`: every flat face steps in by that much, or stands out below 0, leaving a rim of `width`. `on` or `facing` `[x, y, z]` picks the faces. `faces`: `inset`, `rim` |
| `shell` | `thickness`: hollows it out. `open`: parts whose faces are left out, so one can look in. `faces`: `inside` |
| `solidify` | `thickness`: makes a flat or open surface solid. `side`: `"middle"`, `"front"` or `"back"`, where the surface lies in it. `faces`: `back`, `rim` |
| `subdivide` | `levels` (1, up to 6): rounds a coarse form, like a cushion out of a box. `smooth: false` only makes more triangles. Edges that turn by more than `sharp` (180) degrees stay |
| `bend` | `angle`: from straight along `axis` (`"y"`) to an arc `towards` (`"x"`) |
| `twist` | `angle` from one end of `axis` to the other |
| `taper` | `factor`: how wide the far end is, or both ends as `[near, far]` |
| `displace` | `noise`: `"value"` (soft), `"ridged"` (rock, bark) or `"cellular"` (pebbles, hammered metal), `size` of a lump, `amount`: how far it moves at most, `seed`, `octaves` (4), `detail`: how small the triangles get (a sixth of `size`). A mask: `on` parts, `above` and `below` a height, `slope` `[from, to]` in degrees, where 0 faces up; `fade` is over what length it ends |
| `simplify` | `triangles`: how many to keep at most, `error`: how far the surface may move, or both |

- **A fillet** is a bevel on a concave edge: `"edges": "concave"`, or `between` two parts, such as a mug and its handle.
- Where a bevel has no room it gets narrower there, and a note says so and by how much. Give outer edges their bevel first and inner ones their fillet after, and the fillet runs around the bevels it meets.
- Bevel before you cut and the cut stays sharp; bevel after and it is eased too. Bevel one bay and repeat it: that is hundreds of times quicker than bevelling the building.
- `subdivide` likes an even grid, such as a box or a `loft` with a few `segments`: long thin triangles, as on the flat end of an odd outline, can fold.
- `bend`, `twist` and `taper` work about the axis through the origin, between `from` and `to` along it (all of it, without). What is past them goes along rigidly. They, `displace` and `subdivide` add triangles where they need them.
- `displace` smaller than about twice `detail` can't show, and is left out; ridges are as round as a triangle is long. Fine grain belongs in a material, not here.

## For the whole model

Beside `root`:

| Field | Meaning |
| --- | --- |
| `wear` | a radius. Each corner gets how much its surroundings within it bend out (edges, which wear) and in (creases, where dirt gathers), from 0 to 1. A clean edge of 90 degrees is about 0.75, a corner 1. It doesn't depend on how fine the triangles are. Around 0.02 for furniture, 0.1 for a building |
| `levels` | up to four shares of the triangles, each smaller, such as `[0.4, 0.1, 0.03]`: simpler versions for farther away, each with how far its surface moved. They share the corners of the full one |

## Limits

5,000 steps, 100 deep; 100,000 copies in a step; 200,000 shapes and 8 million triangles in the model, 2 million in a shape; 1,024 segments; 16 on a bevel; lengths from 0.000001 to 1,000,000. Corners of what is cut are rounded to a step between a 25- and a 65-millionth of how far the model reaches from the origin.
