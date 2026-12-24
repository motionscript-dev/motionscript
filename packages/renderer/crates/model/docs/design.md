# How a model is made

`build(recipe)` is `Recipe::read`, `model::make` and `mesh::mesh`, and each can be called on its own.

1. **Read** (`recipe.rs`, `fields.rs`, `json.rs`). JSON to steps in the order they are needed. The hash is of what the root makes and of `VERSION`, not of names or layout; every step has one too, but what a step makes also depends on the grid, so a cache of steps goes by `Model::key`. Raise `VERSION` when a recipe gives another mesh: `tests/same.rs` fails until you do. It holds a mesh for every op and each of its fields, and fails as well when a new one has none: add it to `KINDS` in `src/cases.rs`, which the WASM comparison goes through too.
2. **Lay out** (`model.rs`). Shapes in their places, in floating point. What touches is found by boxes; only that goes on to a boolean, and the rest stays as it is. A repeated step is a space of its own, made once.
3. **Cut** (`solid.rs`, `boolean.rs`, `exact.rs`, `triangulate.rs`). A whole tree of unions and cuts is one pass, in the frame of its first solid. Corners are integers, planes exact, and cut corners fractions that are rounded once, at the end. So there is no tolerance, and what comes out is closed.
4. **Mesh** (`mesh.rs`). Normals, UVs and parts are worked out last. Each triangle carries a surface number: its shape, and the facet of it. The shape's own surface is asked for the normal and UV there, so a cut never blurs either. A cutter without a part of its own has a leaf for every part it could cut into, and the boolean asks `Cutters` which one a piece belongs to.

A shape that nothing cuts skips 3 and is drawn with the vertices the renderer always gave it.

## The grid

One step for the whole recipe: 1, 2 or 5 times a power of ten, the finest that keeps the model below 2^26 steps. A power of two would be a little finer, but then 0.1 is off the grid, and walls meant to be flush miss each other by a step.

A cut piece that is repeated isn't cut again, only moved, and copy n goes to n times the step, rounded once. So a long row ends where it should. Where a face of one copy meets one of the next, both are put in the same place, whatever their widths rounded to.

## When a cut goes wrong

A rounded solid can fold over itself by about a step. A solid is cut only by the others, never by itself, and that keeps the sum closed whatever its folds do. If the result still can't be filled, everything is cut by everything once more, which is slower and always works; `Report::fallbacks` counts it, and the tests allow one in 500.

## What a recipe may take

A few lines of JSON can ask for a thousand solids in one place, so what is spent is counted and going over it is an error that names the step. Nothing here is measured in seconds or real bytes, or the same recipe would fail on one machine and not on another.

- Reading counts shapes and triangles, and builds none: copies stay a rule until they are laid out, and which faces a shape has is found on a coarse one.
- `Room` in `model.rs` counts what laying out makes and compares, over all steps.
- `Limits` in `boolean.rs`: `work` is shared by all booleans of the model, and `room` is an estimate of the bytes that one of them holds.
- The finished pieces have 8 million triangles at most.

## The same everywhere

A recipe's hash stands for its mesh, so WASM and native must agree on every bit. Trigonometry goes through `libm`, in `math.rs` only (a test looks for the rest), nothing depends on the order of a map, and `scripts/model-compare.mjs` compares the two builds.

## Builds

| Features | For |
| --- | --- |
| none | the renderer: plain shapes, side by side. It refuses to cut (`Recipe::needs_modeler` tells beforehand) |
| `boolean` | all of it |
| `wasm` | the separate module, with the plain C entry in `wasm.rs` |
| `cases` (default) | the seeded recipes and the bevel trial, for tests |

The module is built with a low limit on inlining (`scripts/model-compare.mjs` has the flags): 205 KB gzipped, a tenth less than without, for a tenth of the speed. Sorting goes through `fast::sort_ids`, since each new kind of sort adds some 5 KB.

## Tests

`cargo test -p ms-model` takes half a minute. `CASES` and `SEED` make `random`, `recipes` and `fuzz` run longer, best with `--release`; 10,000 cases are `CASES=500` for the first and `CASES=450` for the second.

- `random.rs`: hand-made hard cases, with a checker that shares no code with the boolean.
- `recipes.rs`: whole recipes, point by point against an evaluation of its own.
- `limits.rs`: small recipes that ask for a lot, and the memory they take.
- `parts.rs`: which part a surface belongs to.
- `fuzz.rs`: broken and odd recipes. Never a panic, never a long wait.
- `same.rs`: meshes that must not change by accident.
- `bevel.rs`: the bevel trial (`src/bevel.rs`), which nothing else uses yet.

To look at a recipe: `cargo run --release -p ms-model --example build -- recipe.json out.glb`.
