# How a model is made

`build(recipe)` is `Recipe::read`, `model::make`, `mesh::mesh` and `mesh::finish`, and each can be called on its own.

1. **Read** (`recipe.rs`, `fields.rs`, `json.rs`). JSON to steps in the order they are needed. The hash is of what the root makes and of `VERSION`, not of names or layout; every step has one too, but what a step makes also depends on the grid, so a cache of steps goes by `Model::key`. Raise `VERSION` when a recipe gives another mesh: `tests/same.rs` fails until you do. It holds a mesh for every op and each of its fields, and fails as well when a new one has none: add it to `KINDS` in `src/cases.rs`, which the WASM comparison goes through too.
2. **Lay out** (`model.rs`). Shapes in their places, in floating point. What touches is found by boxes; only that goes on to a boolean, and the rest stays as it is. A repeated step is a space of its own, made once.
3. **Cut** (`solid.rs`, `boolean.rs`, `exact.rs`, `triangulate.rs`). A whole tree of unions and cuts is one pass, in the frame of its first solid. Corners are integers, planes exact, and cut corners fractions that are rounded once, at the end. So there is no tolerance, and what comes out is closed.
4. **Mesh** (`mesh.rs`). Normals, UVs and parts are worked out last. Each triangle carries a surface number: its shape, and the facet of it. The shape's own surface is asked for the normal and UV there, so a cut never blurs either. A cutter without a part of its own has a leaf for every part it could cut into, and the boolean asks `Cutters` which one a piece belongs to.

5. **Finish** (`mesh::finish`). `wear` and `levels`, if the recipe asks for them.

A shape that nothing cuts skips 3 and is drawn with the vertices the renderer always gave it.

## Detail steps

`bevel`, `shell`, `displace` and the like (`detail/`) work on a finished thing. Its pieces are cut as above, and each becomes a `Surface`: points, triangles, and per triangle the facet that knows its normals, UVs and part. The step makes another `Surface`, and that is a shape again, so whatever comes after sees no difference. Equal pieces are worked on once, and what a step takes comes out of the budget the whole recipe shares. Each step has a grid of its own, around the piece where it can (`Detail::is_near`), so it is as exact far from the origin.

- **`bevel.rs`** adds strips instead of moving faces. Each edge gets a strip, a solid sliver between the two faces and the round; each corner a patch where strips end. The convex ones are subtracted and the concave ones added in one boolean, so the result is closed whatever they do. The faces beside a strip limit its width: it must stay on them, and on a curved one its rim is laid onto the surface by walking over its triangles. A triangle that is left of a strip's *back* is a **fin**: it means the strip missed the face. `Report::fins` counts them, over the whole model. Where there are some the strips there are made half as wide, then left out, up to six times.
- **`offset.rs`**: `inset` works out the region within the rim in 2D, exactly, and cuts or adds a prism. `shell` moves each corner so that each plane at it goes in by the thickness, resolves what turned inside out, and subtracts that.
- **`subdivide.rs`** is Catmull-Clark, on faces put together again from triangles, as the pattern of triangles would show otherwise.
- **`refine.rs`** cuts triangles for the rest: across an axis for `deform.rs`, or the longest side first until all are short, for `displace.rs` and `wear.rs`. Both sides of an edge are cut at the same point, so there are no cracks.
- **`deform.rs` and `displace.rs`** work out normals from the function that moves the points and not from the triangles, which is why coarse ones still shade smoothly.
- **`simplify.rs`** moves a corner onto a neighbour, the one that costs least first (quadrics, and how much normals change). Nothing gets new coordinates, so UVs, seams and parts stay right and the levels share one list of corners. Each corner that is gone is kept with the triangle nearest to it, which is how the error is known.
- **`wear.rs`** takes, per corner, the area within the radius by how far it lies above or below the plane there. That is an integral over the surface, so it doesn't matter how it is cut into triangles.

## The grid

One step for the whole recipe: 1, 2 or 5 times a power of ten, the finest that keeps the model below 2^26 steps. A power of two would be a little finer, but then 0.1 is off the grid, and walls meant to be flush miss each other by a step.

A cut piece that is repeated isn't cut again, only moved, and copy n goes to n times the step, rounded once. So a long row ends where it should. Where a face of one copy meets one of the next, both are put in the same place, whatever their widths rounded to.

## When a cut goes wrong

A rounded solid can fold over itself by about a step. A solid is cut only by the others, never by itself, and that keeps the sum closed whatever its folds do. If the result still can't be filled, everything is cut by everything once more, which is slower and always works; `Report::fallbacks` counts it, and the tests allow one in 500.

## What a recipe may take

A few lines of JSON can ask for a thousand solids in one place, so what is spent is counted and going over it is an error that names the step. Nothing here is measured in seconds or real bytes, or the same recipe would fail on one machine and not on another.

- Reading counts shapes and triangles, and builds none: copies stay a rule until they are laid out, and which faces a shape has is found on a coarse one.
- `Room` in `model.rs` counts what laying out makes and compares, over all steps.
- `Limits` in `boolean.rs`: `work` is shared by all booleans and detail steps of the model, with `wear` and `levels`, and `room` is an estimate of the bytes that one of them holds. A detail step asks for both before it begins, by its triangles (`apply` in `detail/mod.rs`, from measurements), and what it leaves is taken off `room` for good.
- The finished pieces have 8 million triangles at most.

## The same everywhere

A recipe's hash stands for its mesh, so WASM and native must agree on every bit. Trigonometry goes through `libm`, in `math.rs` only (a test looks for the rest), nothing depends on the order of a map, and `scripts/model-compare.mjs` compares the two builds.

## Kept from one model to the next

`build_with` takes a `Cache` (`cache.rs`): every piece that is cut and everything a detail step makes stays, under the hash of its step and the grid it was made on, up to a number of bytes, and what was used longest ago goes first. So a slider that moves the last cutter makes only that cut again. Cutters of one `subtract` are one pass, and all of it is made again when one of them moves.

A kept piece still takes from `Limits` what it took when it was made, with all it is made of. Otherwise a recipe could pass or fail by what was built before it.

## Builds

| Features | For |
| --- | --- |
| none | the renderer: plain shapes, side by side. It refuses to cut (`Recipe::needs_modeler` tells beforehand), and has no `sweep` and no `loft`, which would be 11 KB of it |
| `boolean` | all of it |
| `wasm` | the separate module, with the plain C entry in `wasm.rs` |
| `cases` (default) | the seeded recipes, for tests |

The module is built for size, with SIMD (`scripts/model-compare.mjs` has the flags): 291 KB gzipped and not 373, and a third slower. `opt-level=2` with a low limit on inlining is 308 KB and a tenth quicker. Sorting goes through `fast::sort_ids`, since each new kind of sort adds some 5 KB.

## Tests

`cargo test -p ms-model` takes half a minute. `CASES` and `SEED` make `random`, `recipes`, `detail` and `fuzz` run longer, best with `--release`; 10,000 cases are `CASES=500` for the first and `CASES=450` for the second.

- `random.rs`: hand-made hard cases, with a checker that shares no code with the boolean.
- `recipes.rs`: whole recipes, point by point against an evaluation of its own.
- `limits.rs`: small recipes that ask for a lot, and the memory they take.
- `parts.rs`: which part a surface belongs to.
- `fuzz.rs`: broken and odd recipes. Never a panic, never a long wait. Without `--release` it also finds numbers that overflow.
- `same.rs`: meshes that must not change by accident.
- `detail.rs`: each detail step on random models, then several mixed with cuts: closed, no fins, the volume within what the step says, and points inside and out. `light_runs_on` looks for normals that jump where the surface hardly turns, which is what breaks a highlight. `DUMP=<folder>` writes the recipes.

To look at a recipe: `cargo run --release -p ms-model --example build -- recipe.json out.glb`.
