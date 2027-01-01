# Mesh clusters

A mesh of many triangles, split into clusters of 64 at every level of detail, so that a view draws each part of it as fine as its pixels
show. `crates/clusters` makes them, `renderer/clusters.rs`,
`renderer/crowd.rs`, `shaders/stands.wgsl` and `shaders/clusters.wgsl` draw them.

**On by itself for a prepared model file**: one that `prepareModel3D` saved the clusters in, where a mesh of it has 2 million triangles or more in all its
copies. Any other mesh is drawn whole, however large: building clusters while the first frame waits costs seconds, and whether a frame had them
may not hang on when they are ready. So what a frame looks like hangs on the document and its files alone.

`MS_CLUSTERS` overrides it (an environment variable natively, `globalThis.MS_CLUSTERS` in a page, read when the renderer starts): 0 draws every mesh
whole, and a number is the error in pixels (0.25 unless said) for every large mesh, prepared or not, whose clusters a frame then waits for. What is said
below about solids, components' meshes and scattered copies is about that.

## Against its limits

A Ryzen 7 9700X with an RTX 5070 Ti, other programs open, Chrome at 1920x1080.

| | Limit | Measured | |
|---|---|---|---|
| 10 million triangles, native, 6 threads | 5 s | 2.5 s, up to 3.7 s with other work on the machine | pass |
| the same as WASM, 6 workers | 5 s | 2.5 s, 3.9 s with other work | pass |
| what is saved, against the mesh | 1.5x | 1.08x land, statue and rock, 1.16x the hard case, 1.21x blades alone | pass |
| 1,000 statues, 200 million triangles | 3 ms | 23.8 ms to 2.5 ms a frame at 0.25 pixels | pass |
| no visible change of level | | none measured at 0.25 pixels, see below | pass |

- three.js takes 37.4 s on one core for that land and 6.3 s in tiles on six. One WASM worker takes 13.7 s.
- The bytes are the same natively, as WASM, and on any number of threads.
- 1.08x is 138 MB of clusters and the vertices they share, beside a mesh of 240 MB, in place of the mesh's own indices. With those kept as
  well it is 1.58x.
- Building holds 800 MB for the 10 million in the module that hands out the work, beside what each worker holds.

## How they are made

1. The mesh is cut into tiles of about 128 thousand triangles by where they are, each with its own worker. An edge that two tiles share stays.
2. In a tile, triangles are split into clusters of at most 64, near each other and facing alike.
3. About 16 neighbouring clusters (24 at most) are a group. Its triangles are halved, its outer edges locked, and split into clusters again.
   Four levels on, tiles are cut anew elsewhere, so that no edge stays locked for good. It ends with one group, or where nothing more can go.
   A seam whose two sides differ by rounding alone, as an exporter may leave one, does stay (`shared` in `tiles.rs`): each side would lose
   other corners, and the background shows through between them.
4. A group keeps a sphere around all it was made from, and an error no smaller than theirs.

Simplifying moves a corner onto a neighbour's, never to a new place: every level uses the mesh's own vertices, and uvs and normals stay the
author's. An error is a distance to the original, asked at 64 of its points per cluster.

It is also no less than `TURN` (0.3) times the side of a triangle times the root of how far its normal is turned from the original's at those
points, by root mean square. A flattened ripple is seen in the light before its height is. In the light a triangle of four pixels may be
turned by about 2.5 degrees, and one of less than a pixel by any angle, as all of it is one colour there. Counting the side alone, and not the area, looked the same close by and drew
1,000 statues in 5.2 ms. A colour in the vertices counts as the normal does. And how far a picture would slide on the surface, as its uvs say, counts as a distance:
it costs a statue with uvs 3% more triangles, and the hard case, whose uvs are cut everywhere, up to twice as many.

Where a corner has several normals, colours or uvs, as on a hard edge, that one isn't asked, but such an edge only loses corners along itself. A material
gets the same clusters whatever it reads.

A cluster is drawn when what it was made with is fine enough and its parent isn't:

    error(made) <= pixels  and not  error(parent) <= pixels

All clusters of a group ask the same question of the same numbers, so both sides of an edge agree and there is no crack. The answer hangs on
the camera and the picture's size alone: no fades, nothing remembered from the frame before.

## Who makes them, and when

`crates/clusters` is in the modeler's file (`ms_model.wasm`), which a page loads for them in a worker and nowhere else. It adds 45 KB gzip there; the
renderer's own file has none of it.

- `Renderer3D` finds a mesh worth it and has no clusters of it: it puts the mesh on a list (`wanted_clusters`), once, and the frame is none to show (`awaits_clusters`).
- After a frame is prepared, `Clusters3D` (`web/src/r3d/clusters.ts`) copies the mesh out and asks the page's cache by the mesh's content
  (`pack::key`), so the same mesh in another player or after an edit elsewhere is not built again.
- One worker holds the mesh and hands its tiles to up to six more, started once there is more than one tile. Meshes go one after the other. The workers go
  after 20 idle seconds; those of the next mesh are the same. A page that allows no such worker, or a mesh that kills one, is drawn whole.
- What comes back is one list of numbers (`pack.rs`): a head for whoever picks chunks, then the two parts the graphics card reads as they are,
  sent to it in pieces of 16 MB, so the renderer's own memory doesn't grow by them. It is the same list natively, and what a model file keeps.
- **A model file can have them saved in it**: `prepareModel3D(file)` of `@motionscript/browser` and of `@motionscript/server` gives the `.glb` back with them, for a host to
  call when a file is imported (`web/src/r3d/model-file.ts`). They are found by the mesh's key, so a mesh that was edited since has none in the file and gets new ones, as
  after a change of the builder (`FORM` is in the key). The extension has a `version` too, the end of `FORM`: the lists of another one aren't read, their meshes wait
  for new ones, and `prepareModel3D` puts new ones in their place. Of a file that is up to date it makes none and gives the same bytes, so a host can call it to find out. A list that says what can't be is refused (`Head::read`), and its mesh is drawn whole. It has
  each primitive with normals and no joints or morphs of 20,000 triangles or more; not a node's primitives taken as one (`Geo.model`).
- Such lists stay in the page's memory while the file is loaded, beside the cache's. A native renderer is told
  of them before scenes are sent (`keep_clusters3d`) and reads them where they lie; the stream of a native export has none, so its replay makes them.
- The cache keeps 256 MB of lists, least recently used first out, or one larger than that. On the card they are as large again.

**Every frame waits**, a preview's as an export's: `prepare()` gives a promise, as it does for a pipeline that compiles. So a preview, a scrub back and an
export show the same. Natively missing clusters are built in the frame that wants them, on six threads. A prepared file has them, so its frame waits for nothing but the
load. Its pipelines are compiled ahead as those of a whole mesh are (kind 6 in `web/src/r3d/looks.ts`); one that was guessed wrong only compiles later.

**Which meshes** (`many`, `worth_clusters`): of 20,000 triangles or more (the processor takes as long to pick for one copy as the card to draw that many), with 2 million or more in all its copies, or half a million of
them in one part, that came with their clusters (`BufferDesc.prepared`) and aren't scattered. With `MS_CLUSTERS` also solids and any model file, which never change, scattered
copies, and 16 copies and 16 million triangles of any mesh. A frame may not ask what was drawn before it, so a mesh that a component fills can't be told from one it will fill anew.

## How they are drawn

- **For each copy in view**, chunks of 64 clusters whose errors lie between those a pixel is worth at the copy's nearest and farthest point. The other
  chunks cannot be drawn. Up to 256 copies the CPU does this. For more, and for scattered copies, the card does (`stands.wgsl`): `stand` places each copy and counts its
  chunks, `gather` says how many come before each group of 64 copies, `spread` writes them down. Both ways give the same picture to the last bit.
- The CPU still leaves out copies no view sees, box by box, and works out how many chunks and triangles there may be at most, for the buffers (`Head::most`). For
  scattered copies that goes by the cell they stand in, a quarter of its copies at a time by size, and one by one only near the eye.
- Where the card picks, but may have to draw more than half of the triangles in view, the view draws them whole: by clusters a triangle costs about
  twice as much. That hangs on the view alone, like the rest.
- **One compute pass**, four steps: `mark` asks each cluster (its level, the picture's sides, whether it faces away), `add` and `total` say how
  many come before each, `write` writes a slot for each cluster and the indices. The order is the same every time.
- **One indirect draw for an item.** `vs_clusters` reads the vertex from storage buffers and goes on where `vs` does, so the material and an
  author's `fn surface` are what they were.
- The index buffer has room for the finest cut the chosen chunks allow, so it can't run over. Where a buffer would be larger than
  the device takes, the mesh is drawn whole.

**Every view picks its own** (`cut_view`): the picture, what a planar mirror shows, the wide view that indirect light reads, and each shadow map. Each goes by
its own pixels, or by its map's texels, with the light as the eye. A map hangs on its light and what it is fitted to, as before, so one that is held still gets the
same clusters every frame. The surface and its shadow may be of different levels: both are off by a quarter of a pixel or texel at most, which is less than the
shadows' own bias.

Views are drawn one after another, so they pick into the same buffers (`Clustered.work`), one set for each mesh a view draws, as large as the largest view wants.
The picture picks twice where a pass before the wide view draws it too.

**Kinds of mesh** (`takes_clusters`, `fits_clusters`). What isn't named here is drawn as any other mesh is.

- A part with a material of its own has clusters of its own, by its range of corners. Its open edges stay as they are (`Mesh.part`), as the next part goes on
  there, and its names of vertices are turned into the mesh's own when they arrive, so both parts read the same vertices.
- How uvs lie, and how curved and thick a mesh is, come from two more storage buffers. The vertex stage has eight then, with the one
  a script may ask for the order of its particles, as many as every device has. So a surface, a lighting, a light or a mask of an author's that brings a buffer of its own is
  drawn whole. A material that says all of its colour (`fn shade`) reads neither and may bring two (`ProgramSource::has_maps`, `Passes.bare_layout`).
- Folds are looked up by each pixel, never by vertex (`CLUSTERED`), as a cluster's triangles may be large and the stage has no buffer left for them.
- Light as an author writes it is asked for each pixel, so clusters stay what they were. One item may then be drawn by the script in one pass and by the renderer's own program
  in another, both with the same clusters.
- Motion blur draws what moved again, by the clusters the picture has (`draw_told_by`): it is told from what is in front of it by the picture's depth.
- What a post script asks of the scene (`in.normal`, `in.motion` and the like) is drawn the same way, and a picture a script takes of the scene (`Gpu.scene`) picks
  clusters of its own for its own camera. Telling objects and materials apart for a host draws whole.
- Heights, and `fn vertex` where the material says its `reach`, move a vertex by at most so much. That is added to every error and to every sphere, and what faces
  away is not left out. So such a mesh is thinned only where its heights are under the error themselves.

- Scattered copies are placed by the vertex stage's own functions, `stood_in` among them, which `hooks::stands` puts in front of the picking: so what is thinned out, grown,
  made larger far off or bent is the same in both. They count from 2,000 triangles, not 20,000, as the CPU has nothing to do for each. Wind moves a cluster's vertices by at most the
  force times the height. A triangle also stays flat where the mesh under it bends, which adds up to its longest edge squared times that bend (`Sway`, `Bend`): each group keeps its
  longest edge for this. In a storm near copies are drawn almost whole, and where that is more than a buffer holds, all of them are.

Drawn whole as before: small meshes and few copies, as above; lines (`GpuGeom.line`), whose width, joins and caps are their shape; a mesh of a scene that is sent
anew as its vertices alone (`GeometryDesc::Moved`), as one that moves would need new clusters each frame; blended, skinned or bending ones, scattered solids and grass, which have simpler versions of their own, `fn vertex` that says no `reach`, the surface of a
planar mirror, a material lit facet by facet (`flat`), and outlines.

## What it gives

Frame, GPU and CPU in ms, least of alternating rounds; the triangles of one frame:

| 1,000 statues | Frame | GPU | CPU | Triangles | PSNR |
|---|---|---|---|---|---|
| whole | 23.8 | 23.6 | 1.8 | 200 million | 30.2 dB |
| 0.25, by distance alone | 2.0 | 1.98 | 0.63 | 5.8 million | 32.8 |
| **0.25** | **2.5** | **2.5** | 0.54 | | **32.8** |

PSNR is against the whole mesh drawn at four times the size and shrunk: far off, clusters are nearer the
truth than the mesh itself, which flickers with triangles smaller than a pixel. Close by (50 statues, 10 million triangles) the mesh has 38.3 dB in 1.93 ms, clusters 38.1 in 1.50;
by distance alone they had 37.1, with ripples in the marble visibly flattened.

**One prepared model**, with shadows and indirect light at 1920x1080, ms: the graphics card's time on the RTX 5070 Ti, and the whole frame on a processor's own graphics.

| | RTX, whole | Clusters | Integrated, whole | Clusters | Memory for clusters |
|---|---|---|---|---|---|
| 2 million triangles | 1.88 | 0.85 | 119 | 63 | 55 MiB |
| 4 million | 2.84 | 0.89 | 186 | 59 | 94 MiB |
| 8 million | 4.64 | 0.90 | | | 219 MiB |

Under 2 million there is little to gain, and without shadows and indirect light 1 million loses, so that is where it begins.

**Its first frame**, all of the load in it, in seconds, least of several with other work on the machine, so a few tenths either way say nothing. It takes
as long as the whole mesh does; clusters made while it waits take seconds more, which is why only a prepared file has them:

| | File | Chrome, whole | Saved | Made then | Native, whole | Saved |
|---|---|---|---|---|---|---|
| 2 million triangles | 53 to 84 MiB | 1.2 | 1.3 | 4.1 | 1.5 | 1.7 |
| 4 million | 107 to 168 MiB | 1.2 | 1.2 | 5.4 | 2.3 | 2.8 |
| 8 million | 214 to 336 MiB | 1.8 | 1.8 | 9.0 | 1.9 | 1.8 |

Preparing them took 2.1, 3.3 and 6.3 s then, and 1.0 and 3.1 s for 2 and 8 million on a quiet machine.

**With shadows and indirect light**, which a scene has unless it says otherwise, every view counts:

| | Whole | Clusters | Memory for clusters |
|---|---|---|---|
| 50 statues | 5.95 | 3.66 | 132 MiB |
| 1,000 statues | 71.9 | 7.45 | 326 MiB |
| land, 10 million | 6.69 | 2.69 | 282 MiB |

That memory is on the graphics card, most of it room for the indices of the finest cut. Without shadows and indirect light it is 100, 198 and 282 MiB.

**Many copies of a smaller mesh**, a shrub of 20,000 triangles, most of them in view, without shadows or indirect light:

| | Whole | Clusters | Memory for clusters |
|---|---|---|---|
| 1,000 to 5,000 near by | 2.2 to 2.4 | drawn whole | 0 |
| 5,000 scattered | 8.7 | 4.7 | 519 MiB |
| 20,000 scattered | 26.1 | 6.7 | 780 MiB |
| 20,000 plain instances | 26.7 | 7.3 | 413 MiB |

**One big mesh gains less.** The land of 10 million goes from 2.0 ms a frame to 0.94 (on the GPU 1.8 to 0.52), the one of 4 million
from 1.14 to 0.77 (0.78 to 0.48). The one of 1 million loses: 0.66 to 0.86 (0.35 to 0.40).

**No change of level shows at 0.25.** Over six frames of a moving camera, how much a pixel's distance from the truth changes from one frame to
the next, root mean square of 255:

| | Whole | 0.25 |
|---|---|---|
| 50 statues | 4.22 | 4.04 |
| 1,000 statues | 9.96 | 7.08 |

**Worst error in pixels**, nine distances from close by to 32 times the mesh's size, sampled both ways:

| | Asked for 0.25: worst | 999 in 1,000 of the original's points |
|---|---|---|
| land, 10 million | 0.27 | 0.17 |
| statue, 200 thousand | 0.31 | 0.18 |
| rock, 1 million | 0.45 | 0.20 |
| hard: blades, wires, plates, uv seams, sharp edges | 0.45 | 0.17 |

The bound is broken by up to 1.8 times, as errors are asked at points and not everywhere.

Tests: `crates/clusters/tests` (no cracks, nor along a seam closed but for rounding, the same bytes on any number of threads, levels, cones, all that is drawn is looked at and has room),
`crates/renderer/tests/clusters.rs`, which draws on the machine's own GPU (no holes, an author's surface, light as it is written, motion blur, what scripts ask of a scene, lines and refilled meshes whole, scattered copies, a crowd picked
on the card against one picked by the processor, the same frame twice, who waits), and
`packages/browser/test/clusters-3d.test.ts`, which has a page's own workers make them.

    cargo test --release -p ms-renderer --features native --test clusters
    cargo run --release -p ms-clusters --example measure -- land 10000000 6 3
    cargo run --release -p ms-clusters --example quality -- hard 0 0.25
    cargo run --release -p ms-clusters --example dump -- land 10000000 <folder> && node scripts/clusters-wasm.mjs <folder> 6

None of the bench's 43 pictures draws a prepared model file, so none changes by itself. With `MS_CLUSTERS` 0.25 `b2` (statues) does, and `b1` (land) at its two larger sizes.

## Tried and dropped

- **The modeler's own `simplify`.** It is careful and slow, with a heap over the whole mesh: 20 to 80 times slower at about the same error. It is
  better on wires (2 to 3 times) and on a ball (1.5 times), and stays for what it does.
- **meshoptimizer.** It is C++, which needs a second toolchain for the WASM build.
- **Errors added up level by level.** They came out 4 to 10 times too large, so views drew far more than they had to.
- **Groups of 8 or 24 clusters.** 16 was kept after trying them; the figures weren't, so measure again before changing it.
- **Threads with shared memory.** They need headers a host may not send, and workers that share nothing are as fast as native threads.
- **Skipping what is hidden behind something nearer**, by the depth of the nearest copies, drawn first (what the frame before showed may not be used). In the hall of
  statues half of the triangles drawn are hidden, but mostly by the same statue. Counted on the processor, with the nearest tenth, quarter or half first, a test against
  their depth leaves out 5 to 10% of the triangles of 50 statues, 2 to 3% of 200 and 1% or less of 1,000. That is less than 0.1 ms, before the depth pyramid and the second pass. A
  city of boxes has no clusters to skip. It may pay for halls and streets of heavy meshes behind walls, which no test has.

## One coarse cut of a mesh

What needs a mesh once and from everywhere, such as geometry for rays to hit, can ask the same clusters: `ms_clusters::pack::coarse(list, error)` gives the triangles
of the cut that is off by `error` at most, as the mesh has its lengths, three of its own vertices each. A closed mesh stays closed, and the vertices are those already
on the card. `error` counts how the normal turns and a picture slides as well, so the surface itself is nearer than it says. The list is what `put_clusters` is given:
it isn't kept there once the card has it, so take the cut then.

## What it doesn't do yet

In the order to take them. Size is of the work: small is a file, large is a part of the renderer.

| Step | Why | What it costs, by estimate | Size |
|---|---|---|---|
| Skinned meshes | A pose moves a cluster's vertices apart, so its sphere and error need bounds from its joints. | A pass over the clusters for each pose | medium |
| Far trees | Separate leaves don't simplify into fewer. Needs pictures of a tree from many sides. | Memory for each kind of tree, and a level that is not a mesh | large |
| Tiny triangles in compute | Under two pixels the card's own rasterizer wastes most of its work. Needs 64-bit atomics, which WebGPU lacks, or two passes of 32 bits, and materials read from ids. | Every material a second way | large |

Known gaps besides: such a seam stays as fine as it is however far off the mesh is. Stats and the choice of
a depth pass first still count the whole mesh.
