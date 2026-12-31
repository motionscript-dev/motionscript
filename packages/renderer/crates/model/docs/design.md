# How a model is made

`build(recipe)` is `Recipe::read`, `model::make`, `mesh::mesh` and `mesh::finish`, and each can be called on its own.

1. **Read** (`recipe.rs`, `fields.rs`, `json.rs`). JSON to steps in the order they are needed. The hash is of what the root makes and of `VERSION`, not of names or layout; every step has one too, but what a step makes also depends on the grid, so a cache of steps goes by `Model::key`. Raise `VERSION` when a recipe gives another mesh: `tests/same.rs` fails until you do. It holds a mesh for every op and each of its fields, and fails as well when a new one has none: add it to `KINDS` in `src/cases.rs`, which the WASM comparison goes through too.
2. **Lay out** (`model.rs`). Shapes in their places, in floating point. What touches is found by boxes; only that goes on to a boolean, and the rest stays as it is. A repeated step is a space of its own, made once.
3. **Cut** (`solid.rs`, `boolean.rs`, `exact.rs`, `triangulate.rs`). A whole tree of unions and cuts is one pass, in the frame of its first solid. Corners are integers, planes exact, and cut corners fractions that are rounded once, at the end. So there is no tolerance, and what comes out is closed.
4. **Mesh** (`mesh.rs`). Normals, UVs and parts are worked out last. Each triangle carries a surface number: its shape, and the facet of it. The shape's own surface is asked for the normal and UV there, so a cut never blurs either. A cutter without a part of its own has a leaf for every part it could cut into, and the boolean asks `Cutters` which one a piece belongs to.

5. **Finish** (`mesh::finish`). `levels`, if the recipe asks for them.

A shape that nothing cuts skips 3 and is drawn with the vertices the renderer always gave it.

## Detail steps

`bevel`, `shell`, `displace` and the like (`detail/`) work on a finished thing. Its pieces are cut as above, and each becomes a `Surface`: points, triangles, and per triangle the facet that knows its normals, UVs and part. The step makes another `Surface`, and that is a shape again, so whatever comes after sees no difference. Equal pieces are worked on once, and what a step takes comes out of the budget the whole recipe shares. Each step has a grid of its own, around the piece where it can (`Detail::is_near`), so it is as exact far from the origin.

- **`bevel.rs`** adds strips instead of moving faces. Each edge gets a strip, a solid sliver between the two faces and the round; each corner a patch where strips end. The convex ones are subtracted and the concave ones added in one boolean, so the result is closed whatever they do. The faces beside a strip limit its width: it must stay on them, and on a curved one its rim is laid onto the surface by walking over its triangles. A triangle that is left of a strip's *back* is a **fin**: it means the strip missed the face. `Report::fins` counts them, over the whole model. Widths are known at corners, so a long edge first gets some where another stands beside it, and a little past that: the strip narrows there and is full again soon after (`stops_on`). A bevel and a fillet that need the same face each count on the other, whichever is made first. Where there are fins the strips are made half as wide, then left out, over a longer and longer stretch, and only the seventh time does the whole run of edges go.
- **`offset.rs`**: `inset` works out the region within the rim in 2D, exactly, and cuts or adds a prism. `shell` moves each corner so that each plane at it goes in by the thickness, and resolves what turned inside out: only bodies that lie that deep are kept. What it subtracts from the thing is that hollow, less a block of wall behind each face that the hollow would come too near to or cut through. So a wall may be thicker than asked where surfaces meet, and the outside stays the surface it was: every triangle of it is checked, and if a hole can't be closed the thing stays solid, with a note.
- **`subdivide.rs`** is Catmull-Clark, on faces put together again from triangles, as the pattern of triangles would show otherwise.
- **`refine.rs`** cuts triangles for the rest: across an axis for `deform.rs`, or the longest side first until all are short, for `displace.rs`. Both sides of an edge are cut at the same point, so there are no cracks.
- **`deform.rs` and `displace.rs`** work out normals from the function that moves the points and not from the triangles, which is why coarse ones still shade smoothly. Where faces meet, `displace` moves a corner so that each face there goes out by its own share (none, where `slope` leaves one out), and the corners beside it slide along, or the edge would pass them and fold the face over. The ends that `bend`, `twist` and `taper` go by are those of the finished pieces: bounds before a cut are too long.
- **`simplify.rs`** moves a corner onto a neighbour, the one that costs least first (quadrics, and how much normals change). Nothing gets new coordinates, so UVs, seams and parts stay right and the levels share one list of corners. How far it is off is measured from the surface there was at first, both ways, since many small steps add up: along the way at points on each new triangle, and at the end more finely, from the worst points on to where it is worse still. If that is more than `error`, it starts over with less.

## Sculpting

`sculpt/`, here and in `ms-solid`, turns a list of edits into a distance: how far a point is from the surface, with the way it grows and the part it belongs to. The mesh is where that is 0.

- **`mod.rs`** reads the words, **`place.rs`** puts them in the world in order. `onto` asks the field of the edits before it, so placing is part of making. A mirrored form becomes two edits, each of which is left out where it is far away.
- **`form.rs`** has the distance of each form, exact where there is a formula. **`field.rs`** joins them. The blend is a polynomial minimum whose width is chosen so that a ball of the radius asked for would roll in a right angle, and shrinks as the two surfaces turn to face the same way or each other: a plain smooth minimum swells where forms run side by side and makes webs between legs. What it adds is close to the fillet (`a_blend_adds_no_more_than_its_fillet`). At a flat angle a true fillet is so narrow that the seam stays a visible line, as where a shoulder comes out of a back, so there it is wider (`rolled`): by no more than a rod can take that goes on in another without swelling. **`smooth`** is the mean of what is before it at 13 places around the point, within 0.6 of its `amount`; blends, box edges and noise in there are widened by as much too, since so few places alone would leave facets on an edge and noise in lumps. Work on the surface fades with `bell`, whose bend also begins with nothing; with a plain ease a dent had a rim.
- **A finished solid** (`tris.rs`, `Form::Mesh`) is the distance to its nearest triangle, through a tree of boxes. The side is told by the normal of the nearest face, edge or corner (by angle), and beside slivers, whose normals say little, by how often the surface goes around the point. Of triangles as near, the first one counts, so it doesn't matter what was asked before. Each piece of the solid is a form; several are taken larger by a hair, or those that only touch would leave a gap.
- **Masks** (`mask.rs`) know an edge by how much room there is around it: the mean distance at 14 places `width` away, less the distance at the point. That is 1 at a right-angled edge, 0 on a flat side and -1 in a crease. It is measured on a grid of a fifth of the `width` and mixed between, each brick with its own list of the forms alone, so its values are the same for every block, thread and edit. Edits with a `top` mask share the `width` of the one that raises most, or snow and its colour would lie in different places. Blocks in which a mask finds nothing near the surface leave its edit out (`Search::look`), and so keep their large triangles.
- **Threads** (`shared_out`): natively, blocks are shared by up to eight. What each makes depends on nothing but its own list, so the mesh is the same on any number. One that starts from a solid may take four times as long as a figure (`PATIENCE`), as every point asks for the nearest triangle: three to eight seconds on one thread, about one on several.
- **A stamp with `places`** is one act, and a block keeps which of them may touch it (`Live::picked`): it looks at those only, and its key holds those only, so that moving one scale makes few blocks again. Without `places` stamps add up, as they always did.
- **Noise with a direction** (`Grain`) is even noise in a space that is stretched: along axes, or along a line and around it. Around a line the axes turn no more than it does, so hair doesn't twist, and a mirrored line has them mirrored.
- **`Acts::near`** gives the few edits that matter in a ball. Everything goes by it: at a point, 1,000 strokes cost as much as the ones that reach it.
- **`blocks.rs`** makes a block of 8 × 8 × 8 cells. Dual contouring: a corner per cell and sheet of surface, placed where the planes at the cell's crossings meet, so edges stay sharp. Not marching cubes, which cuts them off, and not a uniform grid, since an eye needs triangles a tenth as long as a flank does. A block takes only samples near the surface; if a neighbour finds that they disagree on a shared corner, both are made again with all of them. A corner far from the surface for its cell is taken from what its neighbours say by their slope, and checked if an edge turns out to cross there.
- **`stitch.rs`** chooses the blocks, up to three levels finer (five on a solid from `of`, which may be large for a crack in it) where a form is thin, round or meets another tightly, or where work on the surface is narrow or steep for its width (`Placer::work`), and joins them. What counts as inside by a hair (`HAIR`) goes by the coarsest cell, or a coarse and a fine block would see a corner they share differently. A triangle has the part of the grid edge it is around, and the corners of a cell with two parts are put where one turns into the other (`Work::border`), so that colours meet in a line on triangles of any size. A cell with more than one sheet has a corner for each, and where a triangle could pass through another the cell is split at its faces, so nothing crosses. Two sheets may touch along an edge; it then has four triangles, which the boolean takes.
- **Again**: `Kept` holds blocks by the hash of the edits that matter in them; of a group that is what is near of it (`Act::own`), not all that it holds. A changed edit gives other hashes only where it reaches, and the rest is taken as it was, so the mesh is the one a whole build gives, to the bit. Places on the surface are kept with what finding them took, and that counts again each time: otherwise an edit near the end of the budget would get other triangles than a whole build.
- **Budget**: counted in steps of work and never in time, so that a recipe gives the same mesh on every machine. A step is some 15 to 25 instructions: looking for near edits, laying things on the surface, and blocks times the edits that matter in them, by weight, before a block is made. Without a `detail` the triangles start at what the size of the whole asks for and get larger until it takes about a second (`USUAL`); once small things would get lost by that, it may take what is left of `Limits`. Of many forms in a block each place is near a few only, so beyond 16 they count half (`CROWD`). Edits are laid once, on the finest, and stay there. All is told: what it wanted, what it got, and which edits took most (`costliest`).

That width goes by the way the two *face*, `Val::way`, and not by their slopes. A slope leaps wherever two places of a form are as near, as at the bottom of a crease, inside of a box or a bend, along a seam without blend; a width that leaps with it leaves a step in the distance, and the mesh a ragged hole beside a later blend. So `way` turns smoothly there: forms mix their near places (`Form::faces`, `Line::faces`), and any two mix over the width `Act::seam` even where they meet sharply (`blends_are_never_torn`). One leap is left: a box with an uneven `scale`, whose distance itself leaps deep inside, which shows where it is cut open that deep.

An outline that curves away at a shallow angle from a sharp edge (`blend` 0) wobbles by up to a third of a cell. Blends below 0.4 of the cells an edit gets count as 0. Pieces of a few triangles, smaller than a third of a cell, are what is left of an edge too thin for them, and are left out (`crumbs`).

Sculptures of one model share a budget of triangles: `Model::least` finds how much surface all of them have with their copies, and none gets triangles more than four times as long as alone.

## The grid

One step for the whole recipe: 1, 2 or 5 times a power of ten, the finest that keeps the model below 2^26 steps. A power of two would be a little finer, but then 0.1 is off the grid, and walls meant to be flush miss each other by a step.

A cut piece that is repeated isn't cut again, only moved, and copy n goes to n times the step, rounded once. So a long row ends where it should. Where a face of one copy meets one of the next, both are put in the same place, whatever their widths rounded to.

## When a cut goes wrong

A rounded solid can fold over itself by about a step. A solid is cut only by the others, never by itself, and that keeps the sum closed whatever its folds do. If the result still can't be filled, everything is cut by everything once more, which is slower and always works; `Report::fallbacks` counts it, and the tests allow one in 500.

## What a recipe may take

A few lines of JSON can ask for a thousand solids in one place, so what is spent is counted and going over it is an error that names the step. Nothing here is measured in seconds or real bytes, or the same recipe would fail on one machine and not on another.

- Reading counts shapes and triangles, and builds none: copies stay a rule until they are laid out, and which faces a shape has is found on a coarse one.
- `Room` in `model.rs` counts what laying out makes and compares, over all steps.
- `Limits` in `boolean.rs`: `work` is shared by all booleans and detail steps of the model, with `levels`, and `room` is an estimate of the bytes that one of them holds. A detail step asks for both before it begins, by its triangles (`apply` in `detail/mod.rs`, from measurements), and what it leaves is taken off `room` for good. Work that only shows as it goes, such as looking for what is near (`Near::work`), is paid for as it is done (`Job::spend`).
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

How fine to build is said per crate, so what the time goes into is a crate of its own, `ms-solid` (`crates/solid`: the numbers, the boolean, noise, and distance fields), at `s`, and the rest is at `z`. Everything at `s` was 27 KB more, gzipped, for 1 to 7% less time, and at `z` the booleans took a quarter longer. What belongs to both, such as `Body`, is in `ms-solid`. With SIMD and the flags in `scripts/build-model-wasm.sh` the module is 419 KB gzipped, 24 of them for sculptures that start from a solid and for stamps with `places`. It is to stay below 450, as it is a download for one drawing (the limit was 400 before those).

Numbers are read and shortened by `decimal.rs`, as the standard library's tables for that were 13 KB. `{:?}` of a number and `{:.3}` bring in code that nothing else needs. What is generic is compiled once per type, so the map (`FastMap`) keeps one table for all, and sorting goes through `fast::sort_ids`: each new kind of either added 2 to 5 KB.

## Tests

`cargo test -p ms-model` takes half a minute. `CASES` and `SEED` make `random`, `recipes`, `detail` and `fuzz` run longer, best with `--release`; 10,000 cases are `CASES=500` for the first and `CASES=450` for the second.

- `random.rs`: hand-made hard cases, with a checker that shares no code with the boolean.
- `recipes.rs`: whole recipes, point by point against an evaluation of its own.
- `limits.rs`: small recipes that ask for a lot, and the memory they take.
- `parts.rs`: which part a surface belongs to.
- `fuzz.rs`: broken and odd recipes. Never a panic, never a long wait. Without `--release` it also finds numbers that overflow.
- `same.rs`: meshes that must not change by accident.
- `detail.rs`: each detail step on random models, then several mixed with cuts: closed, no fins, the volume within what the step says, and points inside and out. Edges with nothing near them must really have their bevel, or one that does nothing would pass. `light_runs_on` looks for normals that jump where the surface hardly turns, which is what breaks a highlight. `DUMP=<folder>` writes the recipes.

- `worn.rs`: sculptures that start from a solid, masks, and the same bytes on any number of threads.
- `sculpt.rs`: random lists of edits: closed, no crossings, what is made again equal to a whole build, volumes and blends. `src/sculpt/tests.rs` compares the mesh with the field itself.

To look at a recipe: `cargo run --release -p ms-model --example build -- recipe.json out.glb`, or `--example look -- recipe.json out.png` for six views as clay without a GPU (`parts` colours them, `wire`, `zoom=x,y,z,half`).
