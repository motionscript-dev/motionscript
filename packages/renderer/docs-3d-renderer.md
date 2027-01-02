# ms-render3d: Scene3D through wgpu

`crates/render3d` (`ms-render3d`) draws core's recorded 3D scene data, the
`Scene3D` that `Canvas3D` and `Fills.canvas3D` produce, with wgpu on the
WebGPU backend. Its geometry generators, transform rules and most material
formulas began as ports of three.js r185, and "three" below names that source;
how a frame is put together is its own. The record of the former parity is
[`docs/history/3d-threejs-parity.md`](docs/history/3d-threejs-parity.md).

## Architecture

```
core Scene3D ──encode.ts──▶ u32 word stream ──scene::decode──▶ Scene ──Renderer3D::render──▶ target view
 (TS, engine)    (thin)      (one ArrayBuffer)    (Rust)        (flat)     (records into caller's encoder)
```

| Piece | File | Owns |
|---|---|---|
| Encoder | `web/src/r3d/encode.ts`, over `writer.ts` (words, transforms), `geometry-table.ts` and `settings.ts` (lights, camera, surroundings) | `encodeScene3D(scene, report, textures?, geometries?)`: descriptor values into words, NaN for unset numbers. Calls core where core owns the answer: `parseColor`, `resolveCameraPlacement`, `evaluateParametric` (parametric surfaces become buffers). A solid that is one plain shape goes as its numbers (`solids.ts`), one of more steps as the mesh the host had the modeler make (`SceneHost.solid`). `GeometryTable`: the geometry the renderer keeps across frames (see Retained geometry) |
| Materials | `web/src/r3d/materials.ts`, `web/src/r3d/textures.ts` → `crates/render3d/src/material.rs` → `renderer/materials.rs` | a material into words, and out of them; its pictures, and which the scene has stopped drawing; what a draw binds for it |
| Decoder | `crates/render3d/src/scene/read.rs` | the stream into a flat `Scene`: draws with world matrices, lights in world space, camera, settings. Resolves the hierarchy with these rules (three's `Object3D`): `lookAt` > `quaternion` > `rotation` (Euler orders), objects aim +Z and cameras/lights -Z, inherited `visible`, three's defaults for every unset field, colour linearization (`setRGB(.., SRGBColorSpace)`), point/spot ×4π |
| Geometry | `src/geometry.rs` | plain shapes, made by the modeler's own generators (`ms-model` without its `boolean` feature, so that a shape is the same mesh alone and as a step of a solid), placed and with their faces named; `EdgesGeometry`, `WireframeGeometry`, `computeVertexNormals`, `computeLineDistances`, bounds and bounding sphere |
| Renderer | `src/renderer.rs`, `src/renderer/` | `Shared3D` (per device: shader modules, layouts, pipelines, DFG LUT, samplers) and `Renderer3D`, whose `record` is the frame's sequence. Its parts: `plan` (which passes a frame needs), `camera`, `lights` (and which cast), `shadows` (where their maps lie), `draws` (items and their order), `mirror`, `sight` (which copies each view sees), `indirect`, `panels` (soft boxes' shadows), `scene_passes`, `effects`, `environment`, `targets` (every texture a frame draws into, with its owner), `meshes`, `deform`, `layers`, `stack`, `covers`, `textures`, `uniforms`, `user` |
| Rays | `src/tree.rs`, `renderer/rays.rs`, `renderer/bounced.rs`, `src/shaders/bounced.wgsl`, `src/shaders/tiles.wgsl` | the trees rays go through, what they meet, and the light they bring ([Where a ray meets it](docs-3d-programs.md#where-a-ray-meets-it)) |
| Small passes | `src/passes.rs`, `src/scratch.rs` | fullscreen passes (present, resolve, blur) and the one buffer their uniforms go through |
| Shaders | `src/shaders/mesh/*.wgsl` (one module, joined in `hooks.rs`; any file goes through `bare!`, `bare.rs`, which leaves comments and indentation out of the build), `present.part.txt` (joined after `mesh/tone.wgsl`), `environment.wgsl`, `indirect.wgsl`, `post.wgsl`, `shadow.wgsl`, `reduce.wgsl`, `mip.wgsl` | every material in one module, a file per question: `light` (what each light sends), `shadow`, `panel` (a soft box's), `area`, `environment`, `reflection`, `indirect` (what the indirect layer says), `capture`, `surface`, `shade`, `output` (fog and what leaves the shader), `tone`. The DFG LUT is a 16x16 table (`src/dfg.rs`), in one texture with the soft boxes' |
| Test entry | `src/wasm.rs` (feature `wasm`) | `R3d.create(canvas, w, h)`, `set_scene(Uint32Array)`, `resize`, `render`, `read_pixels`, `wait_gpu`, `stats`, `skipped`. Owns the device and the canvas; the renderer never does |
| Build | `scripts/build-wasm-r3d.sh` | `web/pkg-r3d` (only its `.d.ts` is committed). 300 KB raw, 109 KB gzip |

### Frame (`Renderer3D::render`)

1. Resolve geometry for every draw (cache hit, or build and upload, into a
   spare geometry's buffers when the sizes match), union world
   AABBs into the scene bounds (three's `Box3.setFromObject`).
2. Camera (`renderer/camera.rs`): fov 50 from (0,0,5) when the scene has none, else its `fov` or what its `lens` sees
   on the part of the `sensor` the picture's shape takes (`CameraDesc::sensor_height`, core's `sensorHeight3D`). Clip
   planes follow the scene alone, so one a hundredth the size is drawn the same: `reach = max(span, distance)`,
   `near = min(reach, 10·distance)/1000`, `far = reach·10`, unless given.
   Depth is reversed Z (`perspective_reversed`: near at 1, far at 0,
   `GreaterEqual`, cleared to 0), and a perspective camera whose `far` is
   derived gets an infinite far plane: float depth is densest near 0, so thin
   parts a few thousandths apart stay apart at 20 units, where standard Z
   (clip planes as above) fought below about a hundredth. Shadow maps keep
   standard Z, each fitted to what is in it.
3. Lights (`lights`): 16 beside the ambient ones, of which 4 cast: those whose
   author asked before a sky's sun, then the strongest (`strength`: what it gives where it is measured). `shadows` fits
   their maps, see [Shadows](#shadows). Of more than 16, the lamps and spots that need no place among them, up to 240, go
   to a grid: see [Many lamps](#many-lamps). The ground (`renderer/ground.rs`) is a draw of the frame's own, after all else is
   placed: a shadow catcher as wide as the shadows of its bodies reach, and a tenth more to each side to fade out in. Its
  level is the encoder's (`web/src/r3d/ground.ts`): 0, or under what reaches lower in the clip as its document writes it,
  before a command moves anything, so it lies still while things go through it. A scene of no clip goes by its frame.
4. Items: one per draw, per material group for a material array (nothing for a
   geometry without groups, like three), two for a double-sided transparent
   material (back faces first). Opaque sorted by `renderOrder`, then NDC z of
   the bounding-sphere centre front to back; transparent by `renderOrder`, then
   back to front; then recording order.
   Materials with `glass` go to a third list, sorted back to front and drawn between the two. Where rays find what is behind them they go to the transparent ones (`Draws::bend`).

Every scene then goes through the same passes, in linear light until the last.
`Plan` leaves out each one the frame has no use for, with its textures:

| Pass | When | Writes |
|---|---|---|
| Shadow maps | a light casts | a `Depth32Float` array, a layer per map or cube face, and in its mips the nearest depth of each square of texels |
| Mirror | a surface mirrors | layer `mirror` and its mips |
| Distances | `ssr`, `scene_depth`, soft particles, a lens blur | view distance; one sample |
| Wide view, gather, even twice | `indirect` | the three layers of `wide`, at half size or less, and `r3d-far-sides`: see [Indirect light](#indirect-light) |
| Reflections and glass: facing, mark, aim, bend, shade, soften | `ssr` by `rays` | three to five layers: see [Reflections by rays](#reflections-by-rays) and [Glass by rays](#glass-by-rays) |
| Spots: look, send, colour, light, gather | `indirect` by `rays`, in place of the gather | the same layers: see [Bounced light by rays](#bounced-light-by-rays) |
| Depth first | much of what is opaque hides more of it, on a GPU that doesn't draw in tiles | the opaque scene's depth, 4 samples |
| Opaque scene | always | `Rgba16Float` and depth, 4 samples |
| Capture | glass, `ssr`, `scene_color` | layer `capture`, the resolve of the pass before, and its mips |
| What reads the capture, glass, transparent | always; the same pass as the opaque scene when nothing reads the capture | the same targets |
| What a post pass asks about each pixel | `in.normal`, `in.object`, `in.material`, `in.shadow`, `in.motion`, `in.data` | `asked`, one to three layers; one sample |
| What scripts pass on | a script writes it and a post pass reads it | `Rgba16Float`, 4 samples, drawn with the scene; its mean is a layer of `asked` |
| Resolve, air, lens blur, motion blur, effects in order | asked for | `Rgba16Float`, one sample |
| Present | always | the target: tone mapped, sRGB, premultiplied |
| Outlines | asked for | over the target |

- **`layers`** is one `Rgba16Float` array with mips holding, in this order,
  the mirror's picture and the opaque capture, whichever a
  frame has; `frame.places` says where each is, or -1. A pass writes a later
  layer than those it reads, so it can bind the earlier ones. One binding for
  both, and one for `wide`, leave a lit fragment stage at 12 of WebGPU's 16 textures.
- **Opaque objects are shaded once.** Glass reads the scene pass's own
  resolve. Only a surface `ssr` can show in (roughness under 0.7) is drawn
  again, over itself, since it reads a picture it is in. `Draws::redrawn`
  says what has to follow it so the picture stays as it was: later items that
  depth doesn't hold in front (no depth test or write, lines, a mesh whose
  side lies in a side of one drawn again), and everything after one that
  writes no depth, since any of it may cover that one. If one of them blends,
  the whole opaque list is drawn over an empty canvas instead. A new kind of
  draw belongs in that rule. Copies in an instanced draw aren't compared for
  shared sides.
- **The same frame twice may differ by a rounding step** on some GPUs. The commands and every byte sent are the same, but an NVIDIA GeForce RTX 5070 Ti
  (driver 610.88, Chrome) rounds what is blended into 4 samples now one way, now the other: a few values of a picture are off by 1/255 where snow or
  glass blends over a scene. A bare WebGPU page does the same without any of this renderer; without blending, with one sample, or on an AMD RDNA 2 GPU of the same
  machine all frames are equal. So compare pictures from a GPU with a tolerance, and look for a cause here only where they differ by more.
- **Depth comes before light** (`r3d-depth-first`, `Renderer3D::draw_first`): the vertices of the opaque scene are drawn once more without a
  fragment stage, before the first scene pass, which then shades only what is in front. The place is `@invariant`, the samples are the
  scene's and equal depth passes, so the picture is the same to the bit. What may leave out some of what it covers (`Look::firm`: a
  cutout, dashes, a WGSL surface that says `discard`) keeps its depth for the scene pass, and so does everything after an opaque
  item that blends and writes depth, since that one shows what it was drawn over. `Prepass` can't take its place: it has one
  sample, at the pixel's middle. Its pipelines are made ahead with the look's own (`Ahead::programs`), one for all that stand alike
  whatever they are made of, a WGSL surface that moves nothing among them, and never by a frame: without one, an item's depth comes with its light. In a mirror, whose clip
  plane cuts, there is none. A GPU that draws in tiles (`draws_tiles`) tells by itself what is in front. A valley of 2,400 trees
  takes 5 ms to shade for 11, and 1.6 to lay down.
  It is left out where it doesn't pay (`Renderer3D::depth_first` in `renderer/sight.rs`): draws come front to back as it is, so what it
  saves lies within them. How many pixels are shaded comes from how large the surfaces are and how far off, how many of those end
  up hidden from the pixels around them all, and what those cost to shade (little without shadows, more with, much more in an
  author's shader or a layered one) is weighed against the triangles drawn twice. Rows of dense balls side by side would take 60%
  longer with it.
- **What stands near darkens indirect light only** (`mesh/indirect.wgsl`): what a
  lamp or the sun sends is the shadow map's business.
- **Edges are mapped, mixed as light, then encoded.** Present reads the four
  samples, tone maps each, averages and encodes: averaged before the curve, an
  edge between a bright thing and a dark one is only bright, and averaged after
  encoding a thin light line on black loses half its light. The host blends the
  picture over its `fill` in encoded colours, so where that is a plain one
  (`under`) the edge is mixed with it here and the host's part is taken off
  again. Over a gradient, a picture or nothing an edge is the host's to blend,
  and so is a see-through surface everywhere. Present covers only the
  pixels the scene's box can show in, when every draw is a plain mesh or line
  (`Extent::inside`): reading four samples is what a small scene pays for. With effects, the
  resolve weighs each sample by `1 / (1 + brightest channel)` instead. A frame
  drawn larger and averaged down averages its 3D as light too
  (`docs-export.md`, Supersampling).
- **Without antialiasing a pixel is its first sample** (`Settings::single`):
  present, the resolve for effects, the marks and the depth a pass reads all take
  that one, and an outline is drawn from ids at the picture's size with a hard
  edge. The scene is still drawn with four, so no pipeline is compiled for it
  and it costs what it did. What is seen is decided at that sample, and its
  colour worked out at the pixel's middle, as multisampling does: at an outline
  a script may be asked up to 0.4 px past the end of a surface. What lies behind
  glass is read from the averaged picture.
- **A pixel in a script** is one of the picture's, however large it is drawn: `in.pixel` and `viewport()` are the drawn ones over
  `frame.pixel.xy`, which the host's stream says and by which it has multiplied a line's `weight`. What the renderer itself looks up or
  shifts by a pixel (shadows, noise, the wide view) goes by the drawn one. In a grid of its own size (`Gpu.scene`) one is the
  picture's as large as it lies there, across and up by themselves (`aside.rs`), so dots and patterns cover the same share of it, and
  are round again when a grid of another shape is laid over the picture.
- **Colours that are already display colours** (`toneMapped: false`, normal and
  depth materials, fog, whose colour is matched to the page behind) skip the
  curve, with or without effects. Present needs to know how much of a pixel
  they are, so a frame with a curve and such a colour has a second target,
  `Rg8Unorm`: the share that is fog, the share that is exact.
- **Blending is in linear light**, premultiplied. Additive adds coverage too,
  so a glow over an empty canvas shows.
- **Fog mixes in linear light** and arrives at exactly its colour. The capture
  is the picture, fog included; what reads it takes out the fog it will add
  itself (`behind` in `mesh/capture.wgsl`).
- **What `distance` fog hides all of costs nothing.** A sun's maps end where it
  does (`Settings::fogged_past`), and where its colour is the plain one under
  the scene, copies past it aren't drawn (`fades_away`). Neither holds where
  something else may show them: a mirror, rays, bounced light, the air, an
  effect, or a material that is there by the shadows on it.
- **The air (`Fog.volume`) lies over nothing too.** It is light that covers next to nothing, and the curve over colour divided by so
  small an alpha would leave none of it. So with air the end of a frame (`hung` in `present.part.txt`) takes a see-through pixel's light
  as it is, and its alpha from how that looks over black and over white; over a plain `fill` it is exact.
- **The air's steps are evened over three by three pixels.** Each of the nine looks at another ninth of every step (`ms_NINTHS`), and
  `fs_air` (`post.wgsl`) lays their mean over the picture, of those that end as far off or go on as a flat face does. Before an edge each of the
  four samples takes the air as far as that sample goes, so the edge is smooth and no brighter than its sides. Nothing is random,
  so nothing moves from frame to frame.
- **Glass over an empty canvas** lets the page through: its alpha is what it
  reflects and absorbs, and it takes fog by that share too. One alpha can't
  colour the page, so glass with a colour draws a plain `fill` of the canvas
  itself (`frame.under`; the stream ends with it when it is known). Clear
  glass still lets it through, exactly. A picture or a gradient there is an
  issue.
- With a mirror plane (a lit material's `mirror`, on a flat
  single mesh: the thinnest axis of its local bounds, a tenth of the next or
  less, gives the plane, facing the eye; or a `surface` material's `mirror`),
  the whole scene is drawn mirrored about it, clipped to the near side. Glass
  in it refracts the environment. One plane a frame: surfaces in another plane
  reflect the environment, with an issue. `mirror.fade` fades the reflected
  scene by height above the plane (`mirror_keep`, so it fades to the
  environment).
- A material's `polygonOffset` is the pipeline's depth bias (`constant =
  -units`, `slopeScale = -factor`, negated for reversed Z), on triangles only:
  WebGPU allows none on lines and points.
- Every texture has one owner that destroys it when it is replaced and when
  the renderer is dropped: left to the garbage collector, a page loses its
  device.
- A pass that goes back from a pixel to the scene uses `proj`, its offset from
  the centre and `unview`, never the transpose of `view`: a sampled frame
  shifts the projection and shears the view (`sample.rs`).

`MS_GPU_TIMERS=1` times each pass (`record.rs`, `scene3d_times`), and
`packages/e2e/scripts/bench-3d.ts` prints them per scene.

### The world rays go through

`renderer/rays.rs`, `shaders/mesh/trace.wgsl`: one storage buffer, `ray_world`. A tree over each mesh's triangles, built once and kept while the mesh is, and two
trees over the things (`tree.rs`, `Kept`): one of what is solid, one of what light goes through. A thing says where its mesh lies, what it is drawn as, and its
instance, so that whatever a ray meets is shaded by its own scripts (`mesh/hit.wgsl`), which run its vertex stage again for the three corners.

Only what moved is worked out again:

- **Nothing did**: the trees stay, and nothing is written.
- **Things did**: the tree's boxes are fitted to where they are now (`refit`), and it is built anew once that makes it 2% dearer for rays than it was when it was built.
- **A mesh is filled again** with the same triangles elsewhere (`faces`): it takes the place of the one it was, in the same words of the buffer, and its tree is fitted. Built anew at 10% dearer.

So a tree goes by what was drawn before, and what a ray meets must not: a box is tested a hair larger than it is, and of two triangles as near, the one of the
lower thing and the lower vertex is met, whichever a tree comes to first. A thing's number is its place in the scene, never in a tree.

What only the GPU knows of a thing it writes there itself before any ray is sent (`renderer/stood.rs`, `shaders/stood.wgsl`):

| What | How |
|---|---|
| Moved by its heights or a script's `vertex`, posed by a skeleton or morphed | `vs_stand` writes where each vertex stands into a picture, a pixel each. From that come its triangles, and the boxes of its own copy of the mesh's tree, row by row from the leaves up, then of both trees over the things |
| Cut out by `alphaTest` or a script's `discard` | `vs_cells` draws a square for each triangle, 256 cells a side or fewer where there are many triangles, and a bit for each cell says whether it is there. A ray goes through where it isn't. Copies share their squares, but for up to 64 of a script's own |
| Its layout, its inside, its worn edges, its vertices in a pose | copied from the buffers the vertex stage reads |

- **What light goes through** takes no part in the light that bounces. A reflection shows the four nearest in front of what a ray ends at, by the way each blends.
- **What rays don't know** (`Item::met`): what a program moves on the GPU (`gpu` geometry), scattered copies, particles, sprites, points and lines a pixel
  or so wide, and what is drawn with a `subtractive` or `multiply` blend. They are drawn as ever, but are in no reflection and block no light that bounces. A line
  as wide as it says in metres is a ribbon or a tube, which they meet.
- **A mesh drawn by its clusters** they meet whole. What the picture shows of it is a quarter of a pixel off at most, and a ray starts half a pixel above it. The first frame that sends rays builds the tree over all its triangles: a quarter of a second for 2 million of them natively, on several threads, and longer in a browser, on one.
- **Relief by pixels** is in no triangle, so they meet the flat wall under it, in its colours. A ray sent off such a wall starts from the relief and goes by its normal.

### Bounced light by rays

`renderer/bounced.rs`, `shaders/bounced.wgsl`, for a scene that says `indirect: { rays: true }`. It
takes the place of the gather below and writes the same layers of the wide view, so whatever is lit there is lit by this.

Light is kept at **spots** that are fixed to the surfaces. Each lies in a cell of a lattice in the space of the thing it is on, and a table finds it by its
cell. The camera only says how large the cells are, so passing by moves none, and nothing is kept from frame to frame: a frame is the same to the last
bit however it was reached.

| Spots | What they are for | Size |
|---|---|---|
| `SEEN` | what the picture shows; 256 rays each, one of 16 shares by their cell, so that 4 by 4 neighbours have sent 4096 | 12 to 24 pixels at 1080p |
| `COLOURED` | where any ray ends: four places, whose light and colour each thing's own scripts say (`fs_hit_matt`) | the same |
| `COARSE` | what lights the coloured ones: 64 rays each, followed 8 times over | four times that |

1. `look` follows one ray to each texel of the wide view, and puts down the spots around it. `spread` adds their neighbours, so that the end of the picture changes none.
2. `stand` finds where in its cell a spot's surface is, by a ray through that thing alone. So it lies there whoever asked for it first.
3. `send` writes where each ray ends, and puts down a coloured spot there. `stand_coloured` and `join` keep a spot from the far side of a wall.
4. The coloured ones are drawn, a square of 2 by 2 pixels each; `bounce` hands light on between the coarse ones; `gather` adds up what the seen ones get, and
   `blend` evens the 16 shares out over 5 by 5 of them, less where what is near grows or shrinks from one to the next, and never past a wall.
   Where a thing ends, `flush_with` looks for another that goes on level with it, by a short ray down in each cell beside: a wall laid of several boxes is
   lit as one. Its nearest spot counts as the neighbour, there and in `show` (the spot's `links`); no spot is added for it.
5. `show` reads the four spots around each texel. The sky's own light goes to layer 1, and `sky_seen` puts it in place of the environment's nine colours.
   Under a studio those stay, since its panels' shadows are taken off them.

- **No room for all spots** (a long lens, a near camera, a bumpy floor that mirrors all of a room): `table` has far more places than there is room for spots, so
  `counts` says how many were asked for. `fit` works out how much larger they must be and has all be put down again, up to three times: those the picture shows
  by `levels_at`, first those only a reflection shows, and those where rays end by joining a share of the cells into the next larger ones (`end_cell`). Both
  go by parts of a size, so a camera that moves in crosses no step. It costs those rays once more.
- **Too many things for that** (a thing has a spot of its own, however large they are): a share is left out, told by their cells alone, and `Told` brings it back as an issue.
  A ray whose end has none counts for nothing but the sky's share: that is out of all rays, or the sky would count more the more were lost.
- **What light goes through** isn't in the wide view. The nearest of it at each texel gets spots of its own (`look_through`), and two more layers what they say (`show_through`).
- **What rays don't know** is lit by its place in the wide view and lights nothing itself.
- **A GPU that can't** says so in an issue and finds light in the picture, as without. A slow one draws the same picture slowly.
- An RTX 5070 Ti takes 3.6 ms for a room at 1440 x 1440, as many pixels as 1080p, and the Radeon in a Ryzen 9700X 0.4 s at 960 x 960.

### Reflections by rays

`renderer/reflected.rs`, `shaders/reflected.wgsl`, for a scene whose `ssr` says `rays`. They go through the same world, and end up in one more of the
`layers`, which `reflected()` in `mesh/reflection.wgsl` reads instead of marching. Nothing is drawn again for it, and nothing is captured.

1. `r3d-facing` draws of each pixel its distance, its roughness and the normal its own scripts give it. What is matt only hides what is behind it.
   `mark` lists the squares of 8 by 8 pixels that have any smooth surface, and all that follows runs over those alone.
2. `aim` sends one ray off each, just as a mirror would, and writes what it meets. A pixel smoother than 0.12 gets four, each from its own place in the pixel,
   so that edges in a mirror are smooth. A place is left out where the pixel beside is another surface, or its ray would start behind that one.
3. `sort_pixels` (`shaders/tiles.wgsl`) finds which squares of 8 by 8 pixels each thing is met in, and each is drawn there by its own scripts (`fs_hit`).
   Where rays find the light that bounces, `look_far` puts down spots where these rays end too, and `show_far` reads them: a mirrored room is lit as the room is.
   Where light goes through some of what they meet, that is peeled off one after the other, the nearest first (`go_through`), and laid over the rest. It has the
   light of what stands behind it, and before the sky all of the sky's.
4. `fs_width` says how far apart the rays of neighbours end, and from that how many pixels wide a surface's lobe is there: sharp where a thing touches the
   surface, soft where it is far off. Three passes then soften by that width, the widest first, each what the one before made (`softened`): 20, 12 and 9
   places are thousands together. All are on the same face, and what falls beside it is looked for nearer, first the way its slant narrows it. The first reads
   mips, which may hold other faces too: the means of two numbers that go evenly across a flat face and not on to the next (`told_by`) tell, and a finer one is
   read there. Averages across its edge tore the reflections on the top of a box seen at a slant.
   Where a surface turns so fast that the rays of neighbours pass by most of what is there, as at a ball's rim and on a bevel, neighbours are evened out
   by a pixel, or a lamp would be on one of them and not on the next.

- **A lamp's glint on what a ray meets** is as wide as things turn from one ray to the next (`spread` in `mesh/hit.wgsl`). One thinner than that would be on a ray in one
  frame and between two in the next, and all it is softened over would flicker.
- **What moves is smeared in them too**, under a one-draw [motion blur](#motion-blur): that goes by how far each surface went, and a mirror
  stands still while a thing passes in it. `fs_slid` looks up how far the thing a ray met went, and by how far apart the rays of neighbours
  end, whatever the mirror's shape, how many pixels that is. The smear then runs over the reflections alone, before they are softened, by
  what the later one over the whole picture lacks (`lacking`). It runs only where something moves by itself. A mirror that moves smears what
  it shows as itself, still things too, and what the camera's movement does to a reflection is what it does to its surface.
- **The air is in it too** (`Fog.volume`; not what is seen through glass, which the picture's own air lies over). `fs_ways` takes the first ray of one pixel
  in sixteen, the air's script goes along it in at most 12 steps (`ms_fs_hazed`), and `fs_haze` gives each pixel the mean of those around it that go
  the same way as far, every ninth of a step among them. It is laid over what the rays met before that is softened. On a wet street with 18 neon tubes an
  RTX 5070 Ti takes 0.9 ms for it at 1920 x 1080, where all the rays take 5.6.
- **There is no noise**, and nothing is kept from frame to frame: a rough surface shows a mirror's picture softened, not rays drawn at random.
- **Between roughness 0.35 and 0.5** it gives way to the environment as far as the surface sees it, and to the light of what stands in its way
  (`specular_surroundings`). Two things know nothing and must not pass for open sky: the share rays no longer speak for, and a neighbour too rough to have sent one (`alike`).
- **A mirror in a mirror** shows the environment and the light nearby. A planar `mirror` keeps its own pass, and what light goes through marches as before, but for glass.
- An RTX 5070 Ti takes 3.1 ms for it at 1440 x 1440, over what the light that bounces takes.

### A preview with fewer rays

`rays` on the surface (`RenderSurface`, core) is the host's and no part of a scene; the encoder writes it into what the scene asks for, so a changed setting
is a changed scene. An export's surface leaves it at `"full"`.

| | Bounced light | Reflections and glass |
|---|---|---|
| `"full"` | as above | four rays a pixel of a smooth surface |
| `"balanced"` (`Settings::fewer_rays`) | spots twice as wide, so a quarter as many (`LARGE_SPOT`) | the first of the four |
| `"light"` | the scene is sent as if it asked for no rays, with an issue (`3d:rays`) | the same |

None of them goes by how fast the GPU is or by the frame before. What scripts send with `trace()` stays.

### Glass by rays

`shaders/bent.wgsl`, wherever reflections are found by rays. The nearest glass at each pixel has a facing picture of its own, with what it is made of, and two more
kept layers: what it reflects, found as above, and what is seen through it.

1. `bend` sends a ray in as the glass's own normal and `ior` bend it, and follows it through the mesh: off the inside where it can't leave, out where it can, on
   through whatever else is glass, one in the other too, for up to 16 surfaces, to the solid thing behind it all. What is left of each colour goes by how far it went in each.
2. What it met is drawn, lit and softened as a reflection is. What light goes through without being bent is peeled off in front of that last thing.
3. The glass is drawn among what is transparent, back to front. Three draws each: its depth, so that only the nearest of it counts; `fs_clears`, which takes away
   as much of what lies straight behind as it covers; and its own light on top. So a fade is even, and a clear page still shows through.

- **To bend light** glass needs an inside and a `thickness`: a closed mesh, seen by rays. A sheet, or a `thickness` of 0, is a pane: light goes on the way it came.
  With rays `thickness` is no longer how far light goes, but still how often the tint is taken where there is no `tintDepth`.
- **What rays don't know** and glass whose script reads the scene's colour or depth march and show the capture, as without rays.
- **Behind the nearest glass** others bend light and tint it, but show no glint of their own. A mirror or a rough wall shows glass unbent, and light that bounces goes by it.
- **Where the nearest glass fades** other glass right behind it shows what the nearest bends.
- An RTX 5070 Ti takes 3.4 ms more for a glass ball at 1440 x 1440, and 6.3 for five things of glass that fill a quarter of the picture.

### Indirect light

`renderer/indirect.rs`, `shaders/indirect.wgsl`; read by `mesh/indirect.wgsl`. Five passes before the scene, at half size, and never at more than 960 x 540 texels and the margin (a quarter of the size at 4K):

| Pass | Writes |
|---|---|
| `r3d-wide` | every opaque thing and the unseen ground, once more, and 8% of the picture's height past each edge: layer 0 its view normal (octahedral) and distance (in two halves, which half floats have too few digits for in one), layer 1 the light it sends back as if it were matt (`matt_light`) and its own; in alpha how bright its colour is, and which shares come from all around and are its own (`packed_kinds`) |
| `r3d-far-sides` | the distance of the nearest face turned away, of what is closed |
| `r3d-gather` | layer 2: what each point sees. One slice of the hemisphere, turned over 8x8 texels, 4 steps to each side |
| `r3d-even`, twice | the pattern averaged over 4x4 texels and then 8x8, along the same face; the result lands in layer 2 |

- **A slice** is the plane of the eye's way and one across it, cut in 32 sectors of equal light on a matt surface. What
  a step meets marks its sectors, so a pole before a wall hides only itself: the wall behind shows past its thickness.
  Between two steps nothing shows where they are one thing, one face, or two faces that go on until
  they meet, which one more look on the way tells (`meets`). Without that a corner seen at a slant is blotched.
- **How thick a thing is** says how much a step to it hides. Of a closed mesh it is the way from its near face to its far
  one, so a niche is dark and a fence lets light through. A mesh is closed when its faces, as vectors, add up to nothing
  (`MeshData::closed`, once per mesh). Anything else (a sheet, a leaf, what a GPU program makes) says so by the sign of its
  distance's second half (`F_OPEN`), and is taken to be a quarter of `reach` thick, at most a quarter of the default reach.
- Slices along the way a surface leans count for more. They are looked at more often instead of weighed, or the ground
  in the distance would be noise.
- **The pattern stands still** in the picture and comes from nothing but the texel's place; a sample of an export turns
  it. Nothing is kept from frame to frame.
- **Upsampling** is in the mesh's shader: of the four texels around, three gathers say how near each lies to the plane of the
  point and whether it faces the same way, and one bilinear look goes between those that do. There is no full-size picture of it.
- **Where the view ends** what a step meets counts less, over half the margin, and less over the last two fifths of
  `reach`. Nothing pops when it leaves.
- The light layer has no occlusion of its own. Where a point looks at another, its own plane fills `b = (1 - m·n) / 2` of what
  that one sees. Two such faces that light each other for ever leave the other `(1 - b)(1 + b r1) / (1 - b² r1 r2)` of the
  light from all around, `r1` and `r2` their colours. So a chrome ball doesn't light the dark table it stands on with a sky
  the table hides from it, a grey room's corners darken, and a white one's stay as light as its walls. A colour is how bright it is
  (in alpha) in the hue of the light it sends.
- **Light of its own** (`emission`, unlit, `shade`) leaves a thing on all sides, so a sign lights the wall behind it. Light
  that falls on it doesn't. One that covers few texels counts as no brighter than 1 (`fair`): the few looks that find it
  would each leave a square of light. A lamp in it does its work.
- A bright small thing is averaged as `light / (1 + light)`: a little dark, not speckled.
- What does not write depth (glass, blended things, lines) is not in the wide view. It takes the light of what it lies on,
  and otherwise is lit as if nothing stood near.
- A mirror's picture has none, and a surface with a `mirror` takes none in what it reflects: the mirror shows what is
  there. With `ssr` a missed ray may be one to something hidden, so there the rough guess stays.

### Shading

- **One lit material** (`kind` 1), GGX with three's `BRDF_GGX_Multiscatter` for direct light
  and `computeMultiscattering` for indirect, `geometryRoughness` from view-space
  normal derivatives, roughness clamp 0.0525, F0 `((ior-1)/(ior+1))²`. `toon` (5) and `unlit` (0) are ways of shading it:
  toon is diffuse light in bands (the ramp's red at `(dotNL·0.5+0.5, 0)`, or 0.7 and 1 smoothed by `fwidth`) and takes
  no environment, which has no direction to make bands of. Lines, points and sprites are unlit.
- Ambient and hemisphere into indirect diffuse; the environment as a map blurred
  for each roughness (specular) and nine spherical-harmonic colours (diffuse), see
  [Environments](#environments), both times the material's `environment`. `background: true` draws it first.
- `Mat.normal()` and
  `Mat.depth()` raw (no tone mapping, encoding or fog; depth is `1 -
  gl_FragCoord.z`, basic packing); `Mat.shadow()` as `opacity·(1 -
  shadowMask)`.
- Coat: a second GGX lobe (F0 0.04) on the mesh's own normal, because lacquer lies smooth over the grain under it. What
  it sends back (`environment_brdf` at its roughness) is taken from what lies under it, so a white coat on a white
  surface gives back all the light it gets at any roughness.
- Glass without rays: three's `getIBLVolumeRefraction` (refract through `thickness · modelScale`, project the exit point, a
  bicubic sample at lod `log2(width)·roughness·clamp(2·ior - 2)`, Beer's law toward `tint` at `tintDepth`, `(1 - F)` by
  the DFG table, then into the output alpha).
- Reflections (not in three) take the place of the environment radiance in
  the indirect specular term, through the same DFG `single` term, so Fresnel
  applies as for the sky. `specular_surroundings` (`mesh/indirect.wgsl`) is
  the one place they join: the scene where a reflection found it, plus the
  environment in the rest. Of that rest, what something near hides shows the light that comes back off it. A new source
  of indirect specular light is added there. A
  `mirror` surface samples the mirror pass bicubically at lod
  `log2(max(w, h))·roughness`, offset by the normal map's tilt, with the
  environment where the pass is empty (premultiplied alpha), mixed in by the
  strength (kept in the draw's `layer1.z`, a dash only lines read). With
  `ssr` and no `rays`, any other lit surface marches its reflected ray
  through the opaque capture's view distance: linear in screen space, a step
  every two pixels (12 to 64), perspective-correct depth, a hit within `max(thickness, the step's
  own depth span)`, five bisections, jittered per pixel; the capture's mip by
  the cone's footprint. It fades to the environment past roughness 0.4-0.7,
  at the picture's edge, toward the end of its reach and for rays toward the
  camera, which leave what the capture saw. No G-buffer: each surface traces
  with its own normal and roughness while shading. A pipeline whose frame
  reflects nothing sets the `REFLECTIONS` override off, which compiles both
  out: unrun, a software adapter still paid about 5% for them.
- Sheen, brushed and film, each behind its bit in `draw.feat`: sheen as three's (Charlie D, Neubelt V, `IBLSheenBRDF`, the
  layers under it scaled by `1 - max3(sheen) · albedo`); brushed as three's anisotropy (Filament's anisotropic GGX,
  `alphaT = mix(α², 1, s²)`, a bent normal for the
  environment), its tangent the mesh's own (`charts.rs`, smooth from vertex to vertex), and the uvs' derivatives, which
  facet per triangle, only where a program made the mesh;
  film as three's iridescence (`evalIridescence`, Fresnel and F0 mixed by its amount). Noise is gradient noise
  (pcg3d hash, quintic, analytic gradient) or Worley F1 in the mesh's own space; as a normal it is a bump
  (Mikkelsen's surface gradient), as a height it also bends the vertex normal. Heights run in `vs_main` after
  `deform.wgsl`'s skin and morph, so along the posed normal; such a caster's shadow pass is `vs_displaced_shadow`.
- **Relief by pixels** (`mesh/sunk.wgsl`, `SUNK`; `relief.by`): `met` follows a fragment's line of sight into the heights before anything is
  shaded, in 6 to 48 steps by how many pixels of them it crosses, then moves the fragment's place, `uv` and `spot` there. What is read after
  that has the flat mesh's derivatives (`flat_mesh`), or a step down between two bricks would pick a tiny mip. Light looks its way out of
  the relief in 16 steps (`own_shade`), and shadow maps are asked where that light crosses the flat mesh (`on_flat`), as that is what is in
  them. A light whose maps would be empty has a slot all the same, told as `-2 - slot` in `LightU.info.y` (`slot_of`), so relief alone in a
  scene shades itself. No depth is written: a wall something hides would cost its whole light, 2.8 ms for 0.8 at 4K on an RTX 5070 Ti.
  So what stands in relief meets the flat mesh.
- **Subsurface** (`mesh/subsurface.wgsl`, bit 10, behind the `SCATTER` override and so free for all other pipelines): after
  the lights' own loops, `inside` adds what a body sends back beyond a matt surface. The part that turns back is a matt
  face's cosine blurred to either side, which adds up to the same around a ball whatever the blur; the part that goes through comes out of
  the far side, tinted. The two shares are those of a ball as thick, so they are never more than came in. `within.rs` measures
  how bent and how thick a mesh is at each vertex when a scattering material draws it, into a vertex buffer of its own
  (slot 4). What hangs on the triangles alone (`Nets`: which corners are one, their neighbours, the order of the tree) is kept, so a mesh
  that moves each frame is only refitted, and rays go from at most about 4,000 places.
  - **What a light sends through** has one rule: it gets in where the body is what is nearest to the light. So a scene with a
    scattering material has each shadow map twice, the second half with only what light gets into (`draw_shadow_maps`; none for a
    studio's panels, which send nothing through, nor where no such body is). Where the first is nearer than the second another thing is in the way, and nothing comes; the way through is the second's. Both are read
    with bilinear weights at `SPOTS` places on a disk as wide as light spreads, the same ones for every pixel: shared between pixels
    they show as a grid. Where a face turns from the light, depth falls off within a texel by more than light gets through, so the
    map is believed only as far as the body's own shape can't explain it (`doubt`). It is loaded texel by texel, as a soft box's map
    may lie in a smaller level of its layer.
  - **What turns back past the edge of the shade** is shaded by the lights' own lookup, asked from a little off the surface and for a
    face turned to the light (`raise_face`), so that the body's round shape doesn't stand in its own way. `seen` means the same
    on both sides of the edge.
  - **A lamp in or near a body** (`let_out`, `casters.rs`) is let out by its distance to the triangles, all of it to a `radius` and
    none from two, times `amount`. Meshes that touch and share `radius` and `amount` are one lump, as near as the nearest of them,
    so a flame is let out whole by its candle and the drips, which costs nothing. For the part between, the lamp is split into two
    in the same place, one with the body in its maps and one without; without a free map or light it is the nearer of the two. A
    mesh deformed on the GPU is asked as it is at rest.
  - **How much and in what hue** comes from `scripts/light-in-a-body.mjs`, which walks light through a ball, a ball behind a wall, a
    nose, a candle and a plate. Plates agree with it but for hue: a warm fill would glow green in it, so no colour comes through
    more than the one that goes farthest (`come_through`). A thick round body sends 2 to 3 times more through than it says: the
    engine keeps all of what goes in for one side or the other.

  `body_matt` does the same in the wide view, so what a body lets through also bounces. Scattered copies carry the measure of
  their mesh. One with each triangle both ways around (`Geo.grass`) is a sheet whose normals don't tell its sides apart, so there the
  triangle's own face says which side of it the light is on.
- **`CUTS`** compiles `discard` out of a pipeline whose material has no `alphaTest` or dashes and that isn't in a mirror.
  With a `discard` anywhere in a shader, a tile-based GPU shades every surface behind another before it can drop it:
  without, `real-product` takes 0.7 ms less at 1080p on an M4.
- **Switches** compile out what no material of a pipeline has, one for each thing a material may have: the kind of light it takes
  (`LIT`, `TOON`, `GROUND`), heights that move it (`MOVED`) or that its pixels find (`SUNK`), pictures and noise (`MAPPED`, `NOISY`, `PROJECTED`, `BROKEN`), each part of
  its light (`COATED`, `GLASSY`, `SHEENED`, `BRUSHED`, `FILMED`, `SCATTER`) and layers (`STACKED`, `RICH`, `WORN`).
  [docs-3d-programs.md](docs-3d-programs.md) has what each saves, and why a program is split so. `Look::new` (`renderer/looks.rs`) sets them by
  what a material has, never by how much, so those that differ in values share a pipeline. A switch has no
  default in WGSL, and `Switches` in `renderer/pipelines.rs` names them all: a pipeline that leaves one out isn't made.
- **A pipeline's module holds only what it runs** (`trimmed.rs`): the branches its switches close, what follows a taken `return`
  and the functions its entry points don't reach are cut from the text first. A browser's compiler drops them too, but only after
  it has read, inlined and optimized them, once per pipeline. A condition is cut
  only where switches alone decide it, so name a new one there, not in a `let`. What of `VsOut` no fragment left reads goes too, with
  the lines that fill it: a vertex function calls it `out`.
- A material's layer stack (`renderer/stack.rs`, `paint_stack` in `mesh/stack.wgsl`; lit surfaces only): after
  the maps and before lighting, each layer bottom first moves the colour, roughness and metalness toward its own
  by `strength` × region × pattern, all of them where it has a colour, else those it states. Regions: `rim` `reach(1 - N·V)`, `facing`
  `reach(N·V)`, `bottom` `reach(1 - h)` with `h` the mesh's own y across its bounds, where `reach(x)` is
  `smoothstep(1 - spread, 1 - 0.4·spread, x)`. Noise is the fbm above at the layer's scale and seed, contrasted by
  `smoothstep(0.38, 0.62)`. One loop over the draw's layers, not a shader per stack shape: the loop count and every
  branch in it are uniform. The layers are a storage buffer in the draw group (binding 1), `draw.feat.z` the
  draw's first vec4 and `.w` its count, so a draw without a stack writes nothing there and skips one branch.
  Pictures: a stage may bind 16 textures, so a stack's are drawn
  into one `R8Unorm` atlas (luminance × alpha, 1024² tiles four to a row, a 32-texel gutter of the picture's own
  wrap, 6 mips) bound in the toon ramp's slot, which a lit material leaves empty; a lookup wraps its uv itself,
  samples with the unwrapped uv's gradients (no seam), and never coarser than the last mip, whose gutter is one
  texel. `top`, `edges` and `creases` are in [Worn edges](#worn-edges). An atlas is keyed by its pictures and wraps, redrawn when one of them is replaced, and freed 120 frames
  after its last draw. A picture not loaded yet changes nothing.
- **All of a layer's material** (`renderer/covers.rs`, `mesh/covers.wgsl`; `RICH`). What a fragment is made of besides colour,
  roughness and metalness is in one private struct, `made`: it starts as the draw's own values and `cover_rest` moves it layer by
  layer, so lighting reads one material however many there are. An amount is mixed as it is; what only says how the amount looks (a
  coat's roughness, a glass's tint) by the share of the amount the layer brings (`share_of`), so a layer without a coat
  leaves none of its roughness behind. A brushed direction has no front, so its angle is mixed doubled. A layer with a colour
  replaces the bumps under it, one without adds its own. Without `RICH` a layer is 8 vec4s and `made` stays the draw's.
  The layers' pictures are slices of two `Rgba8Unorm` arrays: a layer's colour with what is cut out of it, read as sRGB, and its
  normal, roughness and metalness, read as they are. An array is as large as the largest picture in it, and every slice takes that
  much: 5 MB at 1024 texels a side, 21 at 2048, 89 at 4096, 358 at 8192. A material's two may take 512 MB together (`MOST`:
  six of 4096). While they would take more, the one that takes more is halved, and of two alike the colours stay (`room`); an issue
  says which was, from what to what. `stats().packed3dMiB` counts them.
  An array is keyed by its pictures and its size, which goes by the material's other array: two materials with the same colours and
  different bumps may each have their own. A slice is redrawn when one of its pictures changes, and an array freed 120 frames after its last draw. Slices
  repeat, and the shader holds one that ends. All gradients are taken before the first branch.
- **A light for some objects** (`only`, `Light::only`). The encoder turns names into ops (`r3d/chosen.ts`), and each draw has a bit for
  each light that isn't for it (`Lighting::for_others`), which every loop over the lights passes by. It costs that one test. All cast
  in it as in any light, so its maps are the same. `gather.rs` keeps equal objects apart that differ in it, an `ambient` one is
  drawn as a sky's of one colour, and the air and the ground, which are no node's, never have it (`LightU.position.w`).
- **One brightness scale** (`scene/read.rs`, where the lights are decoded). Core's `intensity` 1 lights a white card that faces
  the light to white where it is measured, and `Light.color` is that times what makes the shader's `radiance·N·L/π` come
  to it: π for a sun, a sky and an ambient light; π·d² for a lamp (d = 1 in its node's units) and a spot (d to its
  target); 1 over the share of the target's view it fills for a soft box (`rectangle_share`), whose colour is its
  radiance. Light falls off as `1/max(d², nearest)`, `nearest` from the lamp's own size, and is windowed only where a
  `distance` ends it.
- **Soft boxes** (`mesh/area.wgsl`) are rectangles that shine from their front. What a matt surface gets is the exact form
  factor of the rectangle, cut at the surface's horizon. A highlight is the same integral after a linear change of space
  (linearly transformed cosines, Heitz et al. 2016), from tables that `scripts/fit-area-tables.mjs` fits to our own GGX
  (`src/area.bin`; `--check` prints how far off they are). One lobe is fitted with an F0 of 1 and one with 0.04, and a
  surface's is between the two by what each sends: with one lobe for both, plastic seen at 75 degrees was up to 15% of its
  highlight off, at 85 degrees 30%. The fitted numbers change so little that 32x32 is enough.
  They share `r3d-dfg` with the DFG table: a 64x64 RGBA16F texture with the shapes at (0, 0) and (32, 0), how much each
  sends at (0, 32) and the 16x16 DFG table at (32, 32). Everything
  is an integral over the panel, so nothing pops where it is seen edge on, goes under a horizon or is passed. A coat has
  its own lobe; a brushed surface's is that of its roughness along the view, sheared and scaled to the side
  (within a few percent with the grain along or across the view, rougher between the two at a flat angle); sheen, toon, WGSL
  surfaces, fog and volumes take the panel as one light from where most of it comes (`panel_light`).
  Its shadow (`mesh/panel.wgsl`) is how much of the panel a face sees, each part weighed by the light it sends there, times all of
  its light, highlight included. See [Shadows](#shadows).
  A scene without a soft box compiles all of this out (`AREA`, as `SHADOWS`), and lit surfaces take their soft boxes in a
  loop before the other lights', which needs far fewer registers than one loop for all.
- **A studio's own shadows.** The panel of its studio that lights the ground most is a
  light of kind 6 after the scene's (`lights::studio`), which shades nothing: the environment has its light, so
  `studio_shade` takes away the part of it the panel gives where its shadow falls. `frame.places.w` counts them: one, or
  two while one studio becomes another. `EnvDesc::shadow` is how much of that shadow is left: core lowers it, with the
  studio's light, by what the scene's own lights bring, so that one fading in never steps. It is gone at a quarter of a subject's light: beside
  a 3 m box over `real-product` it cost 5.5 ms and showed by 0.2 of 255. A second one of the same studio cost 6 ms at 1080p in `real-product`.
- **Depth of field** (`fs_dof`) is the camera's. `CameraDesc::blur` is the thin lens: half its circle of confusion over
  the sensor's height, `f/N · f/(s − f) / 2h`, for each `|d − s|/d`. A preview blurs the lit frame by that before the
  other effects, to 6% of the picture's height at most (up to 64 samples a pixel, then `fs_dof_fill` over the gaps
  between them); a sampled frame is drawn through points of the lens instead
  (`sample.rs`), from the same number, with no most.
  It goes by the depth the scene leaves, and glass, see-through things and the ground leave none. So before a blur, and
  only then, `r3d-through` draws the depth of those that cover at least half of what is behind them (`fs_through`) onto
  the scene's, copied to distances of the blur's own; air and user shaders go on reading the scene without them. Glass
  shows both itself and what is behind it, and takes the distance of whichever is the sharper.
- <a id="motion-blur"></a>**Motion blur** (`renderer/motion.rs`, `motion.wgsl`) smears the lit frame, after the lens and before the other
  effects, along how far each pixel moved since the frame before. `fs_moved` works out what the camera's movement does to
  every pixel from its distance alone; only draws that moved themselves, or have a blur of their own, are then drawn over
  that (`Told::Motion`, `Motion::of`: their extra uniforms carry where they were in fields no vertex reads). For each of a
  smear's steps (up to 48) a pixel looks where the longest smears over it (`fs_tiles`, `fs_near`, `fs_next`, two unlike ones)
  and its own would have come from, and takes the nearest surface that, by its own movement, is over the pixel at that
  moment: a still thing before a moving one stays sharp, and a fast one doesn't drag a slow one along. `fs_edges` finds how much of each
  edge pixel is whose, so edges stay smooth. A smear is at most half the picture's height. Nothing is known of what lies
  behind a moving thing or past the picture's edge: there the nearest that is seen stands in. What a nearer thing hides
  of a farther one is what the farther one shows at the pixel itself, or a thin thing would leave a trail on all that is behind it. A frame that is one of
  several smears its share of the way.
  On a see-through viewport what moves leaves in a picture of its own (`MotionDesc::ghosts`, `render_apart`, `fs_picture_ghosts`),
  which the 2D scene lays over the rest as light: it covers what is behind the viewport for a part of the exposure, where a
  still see-through thing goes over it as any picture does. `fs_smear` writes how much of each pixel is of what moves.
- Tone curves: none, linear, Reinhard, Cineon, ACES filmic, AgX, neutral (unset; `mesh/tone.wgsl`, which present
  shares). Neutral is this renderer's own, after Khronos' PBR Neutral: colours stay as they are up to 0.8 of white and
  roll off above, paling faster the more they are over. Nothing is taken off for the sheen every matt surface has: that
  is a share of the light, so off a dim pixel a fixed amount would be most of the colour. It comes off the base colour
  instead (`under_sheen_of`, 0.02, but not off a picture's), for the lights that are mirrored. White lit to 1 is 0.95
  on screen. AgX's curve is fitted so that a middle grey stays one (0.18 is 0.47 on
  screen) and white paper lit to 1 is 0.90, with room above it: 2 is 0.97. The target holds
  sRGB-encoded colour, premultiplied by coverage. `NormalBlending` only when
  `transparent`; `depthWrite = !blends` unless stated.
- What the curve must leave alone (unlit colours, fog) is written to a second target beside the picture (`Plan::marks`,
  `r3d-marks`). A frame with a curve and none of it has no such target, and neither has one where it is all there is
  (`Plan::own`): that is presented with no curve. `looks.rs` tells the same ahead of the first frame.

### Shadows

`renderer/shadows.rs` fits the maps, `mesh/shadow.wgsl` reads them, and `mesh/panel.wgsl` a soft box's, with `mesh/panels.wgsl`.

- **A sun's maps** cover what the shot's camera sees of what takes a shadow, plus
  the widest blur, and reach toward the light as far as anything that casts into
  them. A host's own view never changes them. Where a texel would be wider than
  three pixels, a map 0.2 to 0.4 as wide is added inside for what is near, up to
  three, and fades in with that width, so none appears at once. How near the picture
  begins is taken over its nearest twentieth (`Frustum::front`), so a leaf by the
  camera moves nobody else's shadow. A mirror or a
  host's view adds one over the whole scene. None reaches past where something can
  shade something (`shaded`): all is lit there without a map, so a floor that goes on
  takes no texels from what stands on it. A box or a level sheet (`Body::solid`)
  only shades what is behind it; anything else may shade itself, all over. Nor is a
  texel ever finer than a pixel. What shades less than a twentieth of the way across
  the largest (`SMALL`) is left to a wider map, or a bird would move everybody's shadow.
- **A lamp's maps** begin just before the nearest thing that casts into them,
  however far its light goes, and end at the farthest that takes a shadow. What is
  nearer than that is cut off by the hardware: only a sun's vertices are moved to
  where its map begins, as a corner behind a lamp would bend its triangle.
- **Past a map's far end is light**, in the search and in every sample: only what
  the fit knew of can block, so a mesh drawn outside its stated box loses shadows and
  never turns black. A morphed or skinned part's box is worked out from its
  weights and joints, a `Geo.gpu`'s is its `bounds`, a vertex shader's what `reach`
  adds. What gives none is taken to be anywhere among the rest.
- **They hold still.** A map's axes come from the light's direction alone, its width from a
  list four steps to a doubling, and its place snaps to whole texels.
- **Contact hardening.** The blocker search reads the nearest depths out of the
  map's own mips (`reduce.wgsl`), narrows to where something may block, and the
  blur is as wide as the light's `size` and that distance make it. Depths are
  read with `textureLoad`: no sampler, no texture slot. `low` takes five samples
  of one width, a sampled frame (`Sample3D`) one hard edge from a moved light.
- **A soft box's rays** (`mesh/panel.wgsl`). A panel is wide and near, so its shadow is no blur of one picture of the scene: it is
  looked for along six rays to points all over the panel, over one map seen from its middle (`shadows::panel`). On that map a ray
  is a line, and what is `w` texels of blur nearer to the light hides its point where the ray is there. What the last step finds,
  at any height, is looked for once more just behind it (`BEHIND`), or something narrow would shade too wide. So a low panel, whose
  middle is under a surface, lights it and is hidden by what stands on it as it should be. Five looks at five distances and one
  straight at the face come first and are shared by four pixels: where none finds anything it is lit, where all do it is dark, and
  the rays go only as far as they found something. The four pixels' rays share one lattice, and every four turn it by noise of their own:
  without that, a shadow comes out combed into rows, or in blocks. The looks don't turn: they would find
  the edge of a faint shadow here and there, as specks, and reading the map at places far apart is what costs. A preview's map is 2048 texels wide at most, in the second level of a larger texture.
- **A soft box's picture** (`renderer/panels.rs`, `mesh/panels.wgsl`). In one draw six rays a pixel are grain, so where a shadow is wide
  the scene reads it from the [wide view](#indirect-light)'s layers 3 and 4: the share of each box's light that comes, by shadow
  slot, and one over the width of the blur, in texels. Every 8 by 8 texels share one lattice of 256 rays and cast four of them each, which are averaged over
  4 by 4 texels and, where the shadow blurs wider than that, over 8 by 8, along the surface: by the plane, and by which way it faces.
  The lattice stands still in the picture and nothing is kept from the frame before, so a frame is the same whenever it is drawn. A pass at a quarter of
  that size looks first how near and far there is anything to find, which makes the rays three times as cheap.
- **Where the picture isn't read.** Where a shadow blurs less than two texels, at a contact, and where the wide view shows some other face, as in
  a groove, a pixel casts its own rays, and so does what the wide view doesn't hold: glass, blended things, a mirror's picture.
  Two rays do where the looks found nothing. A frame whose shadow is averaged (`Sample3D`) has no such picture, nor has one where no soft box casts. Without indirect light
  the wide view is drawn for it all the same, unlit. All of it adds about 2 ms at 1080p to a room with one box, and three to seven layers of half floats.
- **To a panel's side** the map reaches 74 degrees in a preview and 82 in an export. What casts farther out is looked for at the map's
  edge, moved along the panel's axis: roughly placed, but a wall there is a wall.
- **A soft box in an export.** Each sample's map is seen from its own point of the panel, and what is around that point (`part`: one
  over the root of the number of samples) is what it knows best. It guesses at the whole panel, and takes back what is wrong with its
  guess by what it sees of that part, so the sum comes to the truth without the discs that 64 hard shadows leave. The rays of all samples together are what count, so a sample
  casts two for each of the two parts when there are 16 or more, and at most six: eight each made a frame three times as slow. Points inside a
  wall or under a floor (`shadows::walls`: boxes and sheets that stand straight) go to the other side of the panel, and where they
  are many the scene reports an issue.
- **No ground** (`ground.rs`, `floored`) where the scene has a floor of its own: it would show only outside the walls, and cost 1 ms or two.
- **Near and far at once.** Where what blocks the light lies at two distances, the
  search's averages give both, and each sample asks for them apart, each at its own
  width: one width between them would speckle. Where a far thing covers the light and
  a nearer one only shows around its edge, as a table does under a ball, the nearer one is
  taken to go on behind it.
- **Bias** is the surface's own plane carried to each sample, plus half a texel
  along the normal, plus 0.7 of a texel where the shadow is sharp, or a wall would
  darken the floor it meets. It is in texels, so a scene at any scale looks the same.
  A round shape's flat triangles lie under the shape they stand for, by as much as
  the normals part at each vertex (`MeshData::bulges`, the fourth number of the colour
  buffer): a point is lifted by that. It is worked out once a scene with shadows draws the mesh.
- **The pattern is hidden in space, never in time**: each pixel turns its samples
  by a fixed noise, and a 2x2 square of pixels shares what it found
  (`pixel_shadow`). Each pixel takes the four's average and moves it along the
  slope the samples have over the light, so no 2x2 steps show. A WGSL surface's own lights
  use `own_light_shadow`, which shares nothing, as derivatives aren't allowed anywhere in
  its code. A frame stays a function of its time.
- **The filter is called from one place.** `find_shadows` asks for every light's shadow before any of the light is worked out, and
  the lights, the studio's panels, the ground and a shadow catcher read `seen_by`. A GPU's compiler puts a function in wherever it is
  called: with six calls a lit material took Chrome 1.2 s to compile on Windows, with one 0.6 s, and without any 0.55 s. So a pass of its
  own for the shadows would save next to nothing more. A soft box's rays have a second place, in its own loop.
- **What casts**: opaque and cut-out materials as they look, glass and
  `transparent` ones whole. A WGSL surface that discards casts whole. See-through
  particles cast only with `shadow: { cast: true }`. Fog and volumes take one filtered sample.
- **What light comes from** (`renderer/casters.rs`), where a mesh doesn't say
  `shadow: true` or `'cast'`: what glows (its own colour, or `emission` above 0) and
  what is see-through casts nothing for a lamp or spot in its box, each copy by itself.
  What glows and is seen only from inside (`faces: 'back'`), or shows its own colour with the
  camera and the rest of the scene in its box, casts nothing at all: a sky. A lit room keeps the
  sun out. A lamp inside a closed lit shape that holds nothing else raises an issue.
- **Memory**: 4 bytes a texel, a third more with the mips. `medium` is 21 MB a map
  (three cascades 64, a lamp 128), `high` four times that, `low` 1 MB. The array is
  remade, and the old one destroyed, when the number of layers or their size changes.
- A scene without shadows compiles its materials with `SHADOWS` off and pays
  nothing. `looks` says which it is, so both are made ahead.
- **Several heights.** Where what blocks the light blurs unalike, and wider than four
  texels, `by_height` follows each of the 16 ways to the lamp down through the map: a
  thing is in the way where it is as high as the way is there. What lies hidden behind
  something higher is guessed from the other ways. Choosing between two estimates from a
  pixel's few looks instead tore the edge where a near shadow meets a far one.
- **Limits.** A map holds one surface along each ray, so behind a thick thing
  close to the ground the inner penumbra is slightly wide, and where the edge of one
  shadow runs into another's it can be a little too light. What is lower
  than 0.7 of a texel casts no sharp shadow.

### Many lamps

A scene of 16 lights or fewer has them in the frame's uniform, and its shaders know of no others. Of more (`lamps::split`):

- Those that need a place there keep one: suns, skies, soft boxes, lights with a script, the strongest lamp (`main_light`),
  lamps that ask for a shadow, and the strongest 8 of those that cast by themselves, twice as many as get a map.
- The other lamps and spots, 240 at most, lie in the buffer of the material layers, behind those, with a grid of at most 4096
  cells over the space they reach. A cell has a bit for each lamp that reaches it, 20 in a float; the outermost cells have no
  end, so there is no outside. `frame.env_turn[1].w` says where it starts.
- A lamp without a `distance` reaches to where its light, by the exposure, is 1/4096 of white, and fades out over the last fifth.
- `PipeKey.many` turns on `MANY`, with which each loop over the lights (`shade.wgsl`, `light.wgsl`, `subsurface.wgsl`, a
  script's) goes on with those of the point's cell, by `next_lamp` and `light_by` (`mesh/lamps.wgsl`). Air and post passes have
  the same switch. A clip's looks say whether its scene has so many (`manyLights`), so either is compiled ahead.

### A material's pictures

Nine slots, one sampler each, in bind group 2: 0 colour, 1 the toon ramp or a layer stack's atlas, 2 normal, 3 occlusion,
roughness and metalness in red, green and blue with opacity in alpha (`orm_tex`), 4 emission, 5 the finish (brushed
direction and strength in rgb, film in alpha), 6 height, which only the vertex stage reads but for `SUNK`, 7 and 8 the pictures of a stack's layers. With the frame's six a
fragment reads fourteen textures of the sixteen a stage may, fifteen where it looks for heights: **one is free**.

- **Packing** (`renderer/packs.rs`). A picture that already holds what the shader reads, as glTF's `orm` does, is bound
  as it is. Pictures given apart are drawn into one `Rgba8Unorm` texture, as large as the largest of them, with white
  for one that isn't there and its own smaller levels; at the same size a texel is copied as it is. Where its pictures
  go on differently past their edges the pack repeats and the shader holds or mirrors each channel by itself
  (`read_apart`). A pack is keyed by its pictures and drawn again when one of them changes. One a frame didn't read goes
  at the end of it, unless the frame names all of its pictures: of those, the last read stay, up to 64 MiB (`KEPT`;
  `stats().packed3dMiB`, with the pictures of layers). So an animated picture beside a still one holds one pack, not one per frame.
- **Compression** (`crates/renderer/src/bc7.rs`, `shaders/bc7.wgsl`). A still colour picture of 2²⁰ texels or more whose
  sides are multiples of four becomes BC7, all its levels, a quarter of the bytes, in a compute pass as its map is made. Not on a
  software adapter, nor on a card without BC (phones), nor for normals and measurements, where it can be seen.
- **One place** for all of them (`draw.map0`, `map1`, `spot_at` and `look` in `mesh/pattern.wgsl`): the mesh's uvs, or its
  own position or the world's projected along three axes, weighted `|n|^sharpness`.
- **Or one of its own for the colour** (`F_FILL`, `draw.fill0`, `fill1`, `mesh/surface.wgsl`): a `fill`'s picture that
  the others' place would move. It is read by the mesh's plain uvs, or (`F_FILL_OBJECT`) by the fragment's `local_pos.xy`
  across the whole geometry's box (`over_box`, set per draw in `renderer/draws.rs`), so every part of a mesh reads one
  picture. It clamps at its edges and no repeat of it is hidden.
- **Metres on uvs** (`charts.rs`). A `size`, or `brushed`, has the mesh measured, once, into a third vertex buffer
  (24 bytes a vertex: `lay` and `tangent`): for each chart (triangles that share edges, uvs and all) the metres a unit
  of u, and of v, covers, the median by area so that a few slivers can't lead it, and how far u and v go once around
  where the chart closes on itself, found from edges that lie on one another a constant uv step apart. The rest is
  uniforms: `laid_uv` in `mesh/vertex.wgsl` stretches a tile, by at most a half, so that a whole number goes around,
  counted along the tile's own sides so that turning it changes nothing. Animating `size` uploads nothing. A file's node
  scale is in the measure, the scene's isn't. Skinned meshes are measured at rest and their tangents turned with the
  pose (`deform.wgsl`); uvs a program writes are taken to be metres. A mesh with bad triangles (an index past its end,
  a corner that isn't finite) draws without them, and one without uvs a flat colour; `scene3d_issues` says so.
- **Two places a material** (`readMaterial` in `gltf.ts`). A glTF file says of each picture which set of coordinates it goes
  by and how they are moved. Those of the normal map, which say which way the surface runs, or else of the first picture
  there is, are the mesh's uvs, moved by the material's own placement as any are; the pictures of one other place go by
  its second uvs, which have their move worked in and are read as they are. A material whose pictures share one place has none,
  whichever set that is. A mesh with second uvs has them in its colours' buffer (`colors` in `renderer/meshes.rs`),
  so no vertex is larger for it, and its colours are eight bits a channel there. Bits 16 on of `draw.flags.z` say which slots
  read them; the occlusion has one of its own, since it shares a picture with the roughness and is the one most often apart. A pipeline
  whose materials have none leaves it all out (`SECOND`).
  A third place is reported, and drawn as the first.
- **Compiled ahead** (`core render3d/looks.ts`, `renderer/looks.rs`). Core declares each drawable's *look*, its
  material without its values, as a resource of the clip, so it is loaded ahead as a picture is. `encodeLook3D` writes
  it as a list of materials, and `prepare3d` works out its pipelines with the code a frame uses (`Look`). Each is told as a
  `Recipe` (`recipe.rs`), which any thread can make, the text of its shaders too. A browser, whose own call would block, is asked twice for each (`Pipelines3D` in
  `web/src/r3d/looks.ts`): for its descriptor, which goes to `createRenderPipelineAsync` or its like for compute, and with what came of
  it. The first is only once there is room to compile it (`begin3d`), what a frame waits for before the rest: a browser reads a page's
  modules one after the other, and 100 at once held up the first compile for 4.5 s. What only a frame knows (its pass, fog, whether it reflects something) is taken from the frame before; what a
  prepared look misses, a frame compiles for itself. The passes over a whole picture (`passes.rs`, `Over`) are among
  what is made ahead and counted: a lens blur's, bloom's, and those that end a frame. So are indirect light's, only of the
  kind the frames ask for (with a bounce or without), and those rays take, compute passes too (`ray_passes.rs`). A surface written in WGSL is a look by its source and the kinds of
  what it reads (`bareSurface`): each renderer adds the program to its own shaders, waits for the browser to have looked at it, and then its
  pipelines (`Program::User`) are made with the rest and kept in the program. A frame that comes sooner builds what it needs
  itself (`UserShaders.now`), so none is shown without its surfaces. Volumes, skies, post passes, GPU programs and meshes a program fills
  are still compiled by the first frame that draws them.
- **Natively a frame is asked, not guessed** (`Gpu::draw_scenes3d`). It is drawn for what it lacks (`Shared3D::gather`), all of that is
  compiled side by side on three quarters of the threads (`compile_lacking`), and it is drawn again, until nothing is lacking: only that one
  is the frame. Guessing ahead there made pipelines no frame used, and the draw then made the rest one after another. What a frame is
  whole without, but a later one would rather have, is compiled before the next.
- **Kept between runs** (`kept.rs`). With `MS_PIPELINES` naming a folder, what Vulkan's driver makes of each pipeline is a file there, in a
  folder for the GPU and its driver, named by what the pipeline is made of. The driver still looks in it for just what it is asked for, so a
  changed shader only misses, and a damaged file, or one from elsewhere, counts as none. Past 512 MB, what was used longest ago goes.
  Every pipeline is made through `kept::draws` or `kept::works`. Direct3D 12 hands out nothing to keep.
- **What a texel is** (`TextureKind`, `TEXELS` in `textures.ts`) says how a picture's smaller levels are made: a measurement
  is averaged as it is, a colour in linear light, a normal as a direction. A normal map's level keeps in alpha the root of
  how much the normals under a texel differ (`1 - |mean|²`, twice the variance of their slope, added up from level to
  level), and `widened` adds it to the roughness's fourth power: what a mip smooths away in the shape comes back as a
  duller surface, so a scan does not turn glossy as it recedes.
- **Green is up** in a normal map, whichever way its rows run: `tilted` takes the tangent frame from the coordinates the
  picture is read at, whose first row is a picture's top. A data texture's first row is its bottom, so one that holds
  normals is handed over upside down (`texelBytes`).
- **What a scene stops drawing** goes: `TextureTable` names a texture no frame has read for 120 frames in the stream's
  tail, the renderer drops it, and the 2D graph frees the map it had made of the image (`sweep_maps3d`).

## The encoding

All little-endian 32-bit words, `u` unsigned, `f` f32 (NaN = unset). A colour
slot is `u has, f r, g, b, a` with core's gamma-encoded values. A segments slot
is `u kind (0 unset, 1 scalar, 2 tuple), f, f, f`.

```
header      u MAGIC 0x52334431 ("R3D1"), u VERSION 41, f how many drawn pixels one of the picture's is wide (v37)
settings    u tone (0 none 1 linear 2 reinhard 3 cineon 4 aces 5 agx 6 neutral), f exposure (a factor)
            u shadows on, u quality (0 low 1 medium 2 high)
            u fog (0 none 1 linear 2 exp2), colour fog, f near, f far, f density
            u background, f blur, u n (at most 2) + environment*n (v9)
            u ground, [f its height, NaN under all there is] (v14)
            u indirect (2: by rays (v40), 3: by fewer (v41)), [f reach, f ownReach (how much of the renderer's own comes on top: a fifth of the picture's height where the camera looks), f strength, f bounce] (v18)
environment u kind (0 studio 1 image 2 shader), f intensity, f weight, f rotation xyz in degrees, f shadow: how much of a studio's own is left (v16), then
            0: colour floor, colour backdrop, u n + (f position xyz, f width, f height, f softness, colour, f intensity)*n
            1: u panorama id, u has + (f direction xyz, f irradiance rgb) of the sun taken out of it
            2: shader sky
motion      u has, [blur, u the image what moves goes to, less one (0 none)] (v28)
ops         u count, then per op:
  1 push    transform
  2 pop
  3 light   u type (0 ambient 1 sky 2 sun 3 lamp 4 spot 5 soft box), f rgb linear times strength, f rgb of the ground,
            f position xyz (a sun's way), f target xyz, f distance, f angle(deg), f penumbra, u casts,
            f size, f width, f height (v14)
  4 camera  f shot (v13: the shot's aspect ratio where a host looks from elsewhere, else 0), u type (0 perspective 1 orthographic), transform (placement resolved by core),
            f fov (NaN for the lens's), f lens, f sensor, f fStop (0 none), u focus (0 distance 1 point), f xyz of it,
            f frustumHeight, f near, f far, f distance (v14)
  5 mesh    geometry, material, u n + (text part, material)*n (v10), transform
  6 instances geometry, material, transform, u list, u brings, [places, u nColors, (f r g b a)*nColors]   (v27: list 0 is for this frame alone; another is kept until a frame no longer refers to it)
                places: u 0, u n, transform*n | u 1, u n, u scale (0, 1 or 3), u turned, f*3*n, [f*3*n], [f*scale*n]   (v29: flat positions, rotations in degrees and scales)
  7 points  geometry, material, transform
  8 line    geometry, material, u mode (0 strip 1 segments 2 loop 3 segments that go on where the one before ends), u in the line's own units, f width,
            u cap, start cap, end cap (0 butt 1 round 2 square), u join (0 miter 1 round 2 bevel), f miter limit, f dash offset, u n + f dash*n, transform   (v34)
  9 sprite  material, transform
  11 particles geometry, material, u count, u sort, f soft, buffer from, buffer indirect, transform
  12 volume f w h d, material, transform
  10 model  transform, u n, then per part: u kind (0 mesh 1 points 2 line segments, then f width (v34)), geometry, material, (v12) f the file's own scale of it*3,
            u copies + f matrix*16 each, u flags (1 skin 2 morphs 4 bounds),
            [u joints + f rows*12 each], [u n + f weight*n], [f min xyz, f max xyz]
  13 copies (v18) u set, f how far this mesh is off, f the next simpler one, f lowest y, f height, f height and f finest width at the
            mean size, u tall, f grown, f wind's way(deg), f strength, f speed, f gust, f time, u brings + (u n, f*12*n, u cells,
            (u first, u n, f min xyz, f max xyz)*cells), f mean size*3, geometry, material, u n + (text part, material)*n, transform
transform   u flags (1 position, 2 rotation, 4 quaternion, 8 scale, 16 lookAt, 32 hidden,
            64 shadow, 128 renderOrder, 256 where it was, 512 a motion blur (v28)), then present fields in that order:
            f xyz | f xyz deg + u order (XYZ YXZ ZXY ZYX YZX XZY) | f xyzw | f xyz | f xyz |
            - | u mode (0 off, 1 on whatever it is, 2 cast, 3 receive; not there: what it is decides) | f | a transform | blur
blur        f how much of the frame's movement, f of it across, f up and down, f phase (-1 behind, 1 ahead) (v28)
text        u length in bytes, UTF-8 four to a word
geometry    a plain shape (v10): u type, u flags (1 placed 2 a part 4 faces named), its numbers, all resolved,
              [f affine: 4 columns of 3], [text part], [u n + (u face, text)*n]:
              0 box f w h d cornerRadius, u segments*3 | 1 sphere f rx ry rz, u seg*2, f start sweep latStart latSweep, u capped |
              2 plane f w h, u seg*2 | 3 cylinder (a cone has top 0) f top bottom height, u seg*2, f start sweep, u capped |
              5 torus f r tube, u seg*2, f start sweep, u capped | 6 torusKnot f r tube, u seg*2, f p q |
              7 circle f r, u seg, f start sweep | 8 ring f r inner, u seg*2, f start sweep | 10 capsule f r height, u seg*2 |
              11 polyhedron u shape (0 tetra 1 octa 2 icosa 3 dodeca) detail, f r |
              12 lathe u smooth steps segments, f start sweep, u capped, u n + f (x y)*n |
              13 tube u closed even capped along around, f r, u n + f (x y z)*n |
              18 extrude f depth, u hasBevel, [f size thickness offset, u segments], u n + outline*n
            or, without flags:
            9 buffer u flags (1 normal 2 uv 4 color 8 index 16 normals to work out: none given, and it takes light 32 skin 64 morphs 128 parts 256 second uvs (v36) 512 never changes (v38)), u nVerts, u nIndex,
              f position*3n, [normal*3n], [uv*2n], [color*3n], [second uv*2n], [u index*nIndex],
              [u joints*2n (two a word), f weights*4n], [u targets, then u has (1 position 2 normal), [f 3n], [f 3n]],
              [u n + (u start, u count, text)*n] |
            14 edges f threshold, geometry | 15 wireframe geometry | 16 ref u def id |
            17 gpu buffer vertices, buffer indices, u count, (v14) u has + f min xyz, f max xyz (and buffer indirect after its material) |
            19 moved u of, u n, u has normals, f position*3*n, [f normal*3*n]   (v29, only as a def: def `of`, a buffer the last frame drew, with its vertices elsewhere) | 255 unsupported
outline     u kind: 0 points u smooth segments, u n + f (x y)*n | 1 circle f rx ry, u segments | 2 rect f w h cornerRadius, u segments
material    (v11) u kind (0 lit 1 unlit 2 toon 3 normal 4 depth 5 points 6 line 7 sprite 8 shadow 9 surface 10 volume),
            u flags (bits: 0 transparent 1 wireframe 2 drawn in its mesh's colours 3 flat 4 !toneMapped 5 !visible 6 !depthTest
            7 depthWrite set 8 its value 9 polygonOffset 10 !sizeAttenuation 11 dashed), colour, f opacity,
            u faces (0 front 1 back 2 both) | blend << 4 (0 normal 1 additive 2 subtractive 3 multiply 4 none),
            f alphaTest, [bit 9: f polygonOffsetFactor, f polygonOffsetUnits], then by kind
            0-2 lit | 5 f size, u has, [maps] | 6 [bit 11: f dash, f gap, f scale] | 7 f turn (deg), u has, [maps] |
            9, 10 shader, u mirror, f reach, u steps
lit         f roughness, f metalness, colour emission, f its strength, f environment, f ior, u groups, then each there is:
            0 maps | 1 f normal, f occlusion, f height, f level, u by its pixels (v34) | 2 coat f amount, f roughness |
            3 sheen colour, f amount, f roughness | 4 glass f amount, f thickness, colour tint, f tintDepth |
            5 brushed f amount, f angle (deg), f 1 where its map's green points the way v runs, else -1 | 6 film f amount, f ior, f thickness*2 | 7 mirror f amount, f fade |
            8 layers | 9 ramp picture | 10 subsurface f amount, colour, f radius (v20)
maps        u projection (0 uv 1 object 2 world) | 16 where uvs are wanted in metres | 32 breakup (v23) | 64 the colour picture lies by itself (v25), f rows (a b c, d e f), f sharpness, [32: f places in a tile across, f up],
            [64: u over the mesh's box, else by its uvs, f rows*6 of the colour picture],
            u which pictures (bits: color normal emission height occlusion roughness metalness opacity brushed film),
            picture each, u which noises (bits: color roughness normal height), (f scale octaves seed kind
            (0 fbm 1 ridged 2 turbulence 3 cells)) each, [a noise colour: colour low, colour high]
layers      u n (at most 64), per layer bottom first: u where (0 all 1 rim 2 facing 3 bottom 4 top 5 edges 6 creases)
            | pattern << 4 (0 even 1 noise 2 picture), f strength, f spread, f scale (below 0: as large as it is wide), f seed, u has, [picture, f rows*6],
            f width, f how much of the width that suits the mesh there is besides, f softness, f height, u what it states (bits: whole, roughness, metalness,
            ior, emission, coat, sheen, glass, brushed, film, subsurface), colour, then a lit material's words from its strength on (v26)
shader      u program (0xffffffff: none, draws nothing), f time, u n + u params*n,
            u n + texture*n (u kind: 0 none | 1 picture | 2 u program slot, u resource, u sampler),
            u n + buffer*n (u program slot, u resource; 0xffffffff none)
again       u 0xffff, u at: in place of a material, the one written at that word of the stream (v45)
picture     u texture id, u sampler (wrap s 0-1, wrap t 2-3, 16 flipY, 32 mag nearest, 64 min nearest, anisotropy 7-8, 512 by the mesh's second uvs (v36))
```

then, after the ops (and, v5, after the settings' environments: u has + shader air, u steps, f reach; u n + post*n (0 shader | 1 bloom f threshold
strength radius | 4 outline: colour, f weight in px of its edges, then of its folds, 0 for none (v44) | 5 ssr f strength reach thickness (v7) | 6 the same by rays (v40), 7 by fewer (v41))):

```
defs        u count, then per def: u id, geometry      (v3)
programs    u count, then per program (v5): u slot, f time, f step, u checkpoint, u target, f seed,
            u n + resource*n (0 buffer u count, u n + u init*n | 1 grid u w h d, u is3d, u format),
            u n + texture*n, u n + buffer*n,
            u n + (u surface id, u n + 12 f*n: three rows, for each step or once)*n (v42), u n + pass*n (init), u n + pass*n
pass        u kind, u program, (u 0, u resource | u 1, u x y z), u repeat, u n + (u n + u params*n)*n,
            u n + (u 0 own | 1 texture | 2 buffer | 3 surface, u at)*n,
            u isDraw, [u count, u instances, u blend, u topology, u clear, u n + u target*n, u indirect, u depth]
surfaces    u n + (u id, u n + word*n)*n: those not sent yet, four words a corner: its place, and its normal packed (v42)
dropped     u n + u texture id*n: what the scene draws with no more (v11)
single      u: a pixel shows one of its samples (v43)
```

Version 2 added the light's width/height, geometry types 10-15 and the
material fields after `map`. Version 3 added geometry defs and references;
version 4 the `polygonOffset` flag and fields; version 6 the material layers;
version 7 a lit material's `mirror` and `mirrorFade` and the `ssr` pass; version 8 a standard or physical
material's layer stack, behind a flag bit, so a material without one writes the words 1.11 wrote; version 9 the photo studio, two environments
that give way to one another and a sky's sun; version 10 plain shapes as the modeler takes them and materials by the name of a part; version 11 the one lit material, whose groups are written only where there are any, and dropped textures; version 12 the scale a file gives a model's part; version 13 a light's `size` for its shadow's softness and extent, the shot's aspect ratio, which way a brushed map's green points, and what is painted under a scene with glass; version 14 the box a GPU program's mesh stays in; version 15 the lights on one scale, the camera's lens and the ground; version 16 how much of a studio's own shadow is left; version 17 indirect light; version 18 scattered copies; version 19 how far indirect light reaches by itself; version 20 light inside a material; version 22 the box around a set of copies, and how wide a blade of grass is; version 23 where a mesh bends, layers there and on top, and pictures that hide their repeat; version 25 a `fill`'s picture laid by itself; version 26 layers that are whole materials, and a lit material's `strength`, before its roughness; version 27 lists of copies that stay; version 28 motion blur: the viewport's after the post passes, `u 1 blur` or `u 0`, and only with one where the camera (`u 1` and its words again, after the camera's) and each transform were a frame before; version 34 lines with a width, caps, corners and dashes; version 35 copies placed by flat arrays, and a mesh whose vertices alone moved; version 36 a mesh's second uvs, and which pictures lie by them; version 37 how many drawn pixels one of the picture's is wide; version 38 heights by a mesh's pixels, passes that draw the scene (kind 16: after a pass's words, `u 1 list` of the ops it draws or `u 0`, and `u 1 material` or `u 0`), and grids as large as the picture (0 by 0), and, before the programs, the lights that are for some objects only: how many, and of each its place among the lights and the list of ops it lights; version 40 indirect light, reflections and glass by rays; version 41 those with fewer of them, for a preview; version 42 the surfaces programs ask about; version 43 one sample a pixel; version 44 an outline's kinds of line, and, after the lights that are for some objects only, the outlines that are: how many, and of each its place among the passes and the list of ops. Encoder and decoder ship
together, so the decoder reads only the current version.

### Retained geometry (v3)

Core rebuilds the `Scene3D` every frame, so the stream is still a whole scene
each frame, but geometry, which is nearly all of its words (a parametric
surface at 80 segments is 40k), travels once. With a `GeometryTable` (the
backend keeps one per scene image), a draw's geometry is `16 ref id` and the
geometry itself is a def, sent only on the frame that introduces it:

- **An id's content never changes.** New content takes a new id. The renderer
  keeps the defs the frame refers to (hidden draws included: the decoder
  lists every ref, in `Scene::geometry_refs`) and drops the rest in
  `set_scene`; the table forgets the same ids at the same frame, so the two
  sides agree without acknowledgements. A failed `set_scene3d` throws the
  table away.
- **A buffer that changes every frame** is a def again each time, but from its
  third content on only its positions and normals are sent (`19 moved`), where
  its indices, UVs, colours and parts are the ones the last def had: the table
  keeps a copy of those to compare, as arrays written in place say nothing of
  which of them were. The renderer writes the vertices into the buffers of the
  def before, unless that one is still drawn or a number in it isn't one.
- **Plain shapes** (and the edges or wireframe of one) are keyed by their own
  words, so equal geometry anywhere in the scene is one def. One that can't be
  made (an outline that crosses itself) draws nothing, and `scene3d_issues`
  names its def and why.
- **A solid's mesh** and a model file's are keyed by the object that holds them,
  which the host keeps for as long as it may be drawn again.
- **Buffers** are known by their arrays and `revision`, so the same ones are
  never sent twice, whatever comes and goes around them. Arrays not seen before
  are compared, value by value, with the last ones of the same slot, keyed as
  the reconciler keys a drawable: `<node scope>|<op kind>|<signature>|<nth>`,
  the scope being the enclosing push's `key` (core's node id) and the signature
  the descriptor without its data. Equal keeps the id, so a component that
  builds the same mesh every frame sends it once; different makes a new def. A
  buffer with a `revision` is not compared: the revision says.
- **Parametric surfaces** are worked out to a buffer by core. One with `changes`
  gives the same buffer object back while they hold (the math kit's surfaces
  list their content's key), so it is neither worked out nor compared.
  `evaluateParametric` works five points out again each frame to notice code
  that changed under the same `changes`.

The GPU geometry of a def is keyed by its id and mode (it never changes), so
nothing is hashed per frame; an animated surface's new def every frame reuses
the buffers of the one it replaces (`spare`), written with `write_buffer`. What
is left per frame is a few hundred to a few thousand words (transforms,
materials, lights, camera; 0.01-0.03 ms to decode), so the rest of the scene
is not delta-encoded: a material or transform table would save less than the
encoder spends writing the words it would compare.

## Status

The pictures this renderer is held to are its own: the 3D scenes of the e2e
lane (`packages/e2e/wgpu-baseline`), and in `renderer-native`'s GPU tests a
scene of every pass seen by a second camera and through an off-center
projection.

Where an animated 3D frame's CPU goes (960×540, math-surface-plot): 1.2 ms, of
which the encoder 0.4 (it evaluates only on the morph's frames), the renderer
0.2 and core's recording 0.5. 1000 separate meshes take 2.5 ms, half of it the
encoder, so the encoder is the first thing to make faster.

**Done:** box (incl. rounded via core), sphere, plane, cylinder, cone,
torus, torus knot, circle, ring, capsule, the four polyhedra, lathe, tube,
edges, wireframe, buffer, parametric, extrude (evaluated to a buffer by core's
`evaluateExtrude`); groups and every transform
field; perspective/orthographic/default camera with bounds-derived clip planes;
the lit material with all its groups, toon and unlit, normal, depth,
shadow, points (with a picture each), lines (see [Lines](#lines)),
sprites; vertex and
instance colours, flat shading, wireframe, faces, blend modes, depth flags,
alpha test, `visible`, `toneMapped`; ambient, sky, sun, lamp,
spot, soft box (with its highlight, see Shading) and lights written in WGSL; a shadow for each kind but ambient and sky (see Shadows);
pictures from images, data textures and `Tex.surface` rasters, with
one uv transform (size or repeat, offset, rotation), `flipY`, wrap, filters,
and mips made as their texels ask; linear and exp2 fog;
all seven tone mappings and exposure; studio environment (lighting and
background); MSAA 4x; three's transparency sorting; instancing.

**Deferred** (the encoder reports each in `report.unsupported`, the page shows
them):
- of a glTF file: extensions beyond those `web/src/r3d/gltf.ts` lists (`READ`), pictures
  of a material that lie in more than two places, more than four joints a vertex; its cameras and lights are not used;
- dispersion, sheen colour/roughness and iridescence strength textures, specular
  colour/intensity, clearcoat and transmission maps; the
  back-face render of a double-sided glass mesh into the capture.

## Files: panoramas and models

Core declares a scene's panoramas and models (`declare3DResources`) and hands them to the storage adapter's
`loadResource3D`; `WgpuStorageAdapter` reads them, and a draw finds them through the scene asset's `links3d`. A file
that doesn't load is logged, and reported as missing where it would be drawn.

| Piece | Where |
|---|---|
| Radiance HDR, half floats, cube faces as one panorama | `web/src/r3d/hdr.ts` |
| OpenEXR scanlines: none, RLE, ZIPS, ZIP, PIZ, PXR24 | `web/src/r3d/exr.ts` |
| glTF 2.0 into descriptors (`.glb`, `.gltf`; sparse, quantized, strips, copies) | `web/src/r3d/gltf.ts` |
| Posing it: clips by explicit time, blending, joints, morph weights | `web/src/r3d/model.ts` |
| meshoptimizer and Draco, each a chunk loaded the first time a file needs it | `web/src/r3d/decoders.ts`, `draco.ts` |
| KTX2 pictures (Basis Universal), any image and not only a model's: told by their first bytes, unpacked to RGBA. Its loader is made a module by `web/basis.ts` | `web/src/r3d/ktx2.ts`, `decodeRaster` in `web/src/engine/images.ts` |
| The sun in a panorama, and the panorama without it | `web/src/r3d/sun.ts` |
| Every environment's map and its nine colours | `crates/render3d/src/renderer/environment.rs`, `environment.wgsl` |
| Skins and morphs: a compute pass into the draw's own vertices | `crates/render3d/src/renderer/deform.rs`, `deform.wgsl` |

**Panoramas.** Decoded to linear half floats, at most 4096 wide, uploaded once (`scene3d_env`, `SCENE3D_ENV` in an export
stream) and kept while each frame draws them; the page's list of what is uploaded (`backend-wgpu.ts`) and the renderer's
drop the same ones. Cube faces are laid out as three shows them (its lookup turns x around).

**The sun.** `Sky` (`sun.ts`) looks for it in the float picture: the brightest texel, moved to the middle of what is
bright around it, then rings of a quarter degree out to where they are no more than three times the sky at 8-12°. It is a
sun when that is within 6°, above the horizon and at least 8% of all the picture's light. A lone bulb in a dark room is
all that too, and as small as a low sun, so it counts as one. `lightOnly` has made infinite and NaN texels light by then. Its texels take the colour of
the ring around it, and its light is what the whole picture lost by that, measured before the upload clamps it to half floats: a brighter sun than 65504 lights more this way than left in. The renderer adds it as a directional light that casts a shadow (`Light::sky_sun`), turned and dimmed
with its environment.

## Solids

Core hands a `Solid` over as steps; nothing in core makes a mesh of them.

- **One plain shape** (`Solid.plain()`) goes in the stream as its numbers, and `ms-model`, linked into the renderer
  without its `boolean` feature, makes it there. No scene of plain shapes loads anything more.
- **Anything else** needs the modeler: `crates/model` as a WASM file of its own (`ms_model.wasm`), or in the Node addon
  (`buildSolid`). `declare3DResources` declares it as a loader, so a frame waits for the *file* as it does for a font.
  It never waits for a mesh: the encoder asks `SolidStore` (`web/src/r3d/solid-store.ts`), which makes one there and
  then if it has none. So a seek, a still and an export always show the finished solid.
- **Letters** in an outline are shaped by the host's `MsText` at 100 px, flattened, joined (`merge_rings`) and put in the recipe as points.

Meshes are kept for the page by their recipe, 256 MB of them (`SolidCache`), and the renderer keeps its buffers for as
long as a scene draws the same mesh object (`GeometryTable`). Inside the modeler every cut and every detail step is
kept too, 128 MB of them (`crates/model/docs/design.md`). In Node the addon's buffers are freed when the event loop
turns, so a server turns it once after each still.

In a mesh with `parts`, triangles outside every part take the mesh's own material, in the picture and in a GLB.

In a page, a solid whose turn comes soon is made ahead in a worker (`AheadOfTime`), which gets the compiled module.
It is a head start and nothing more: it leaves tweens alone (more than three recipes that differ in their numbers), a
page that forbids such workers loses nothing but time, and Node has none. They are counted for each place a node draws
a solid at (`prepareSolid`'s `slot`), so eight buildings that hold still are all made. A recipe that kills the worker is
not sent again and the others get a new one; without the file, or after three workers that never answered, it waits until
a modeler has loaded.

What the modeler says of a step becomes a render issue with the step's path as its author built it
(`subtract > cut 2: window (box), height: …`), on the node that draws it. `web/src/r3d/solid-mend.ts` first builds the
solid again without a wrong step that only finishes it, or coarser where a sculpture is too much work; the issue's
`lacks` says whether the object or a detail is missing. While playing, a slot that is built anew five
frames in a row, at more than 16 ms each, is told once what changes and what to animate instead.

What only the GPU's side finds (`scene3d_issues`) draws the scenes that wait first, so that a still and `layout()` have
it too, though they ask before anything is presented.

## Worn edges

`edges` and `creases` need to know how far a pixel is from where its mesh folds, and how sharply it folds there. `folds.rs` lists the
folds, `near_folds` in `mesh/folds.wgsl` sums those near a pixel, and `paint_stack` lays the layers by it. The mesh keeps its vertices.

- **Only for a material that asks** (`MaterialDesc::folds`). Without one nothing is listed, bound or compiled (`WORN`). What is listed is kept
  by mesh and width (`folded` in `renderer.rs`) for as long as something draws it.
- **A fold is a side two triangles share at an angle.** Flat ones are left out, and straight runs of sharp ones are one fold, so a cut
  finer changes nothing. Those shorter than 0.15 of the reach lie in heaps, by where they are and the way they face, each a fold as long and
  as thick as what is in it. Coarser heaps showed: they made other pictures of a statue at every step of the width. Where a cell would
  have more than 400 folds the heaps grow and take long ones that run side by side too, as the fins of a heat sink do.
- **Sides that are alone get a second look**: their ends within 3e-5 of the mesh's size are one point, and a side another ends on is cut
  there. A closed mesh has none, so it costs nothing.
- **A bevel is one edge** (`bevelled`): folds side by side, about evenly apart, with something flat on both sides and no farther than a
  twenty-fifth of the mesh's middle side from first to last, each count as sharp as all, over the strip beside them. A round rod has nothing
  flat beside it. For edges only, and not in meshes of more than 20,000 folds. One fold over the whole strip in place of them all was no faster
  and drew upright bars on a drum's rim, whose strips are cut into short pieces.
- **A grid in one storage buffer** (group 1, binding 2): cells as large as the reach, each with the folds a pixel in it may see, in blocks
  of 4 by 4 by 4 found by hash. `Fold`s are two vec4: middle and half length; direction, facing, angle and thickness, packed. Cells whose
  folds are too soft in all to paint anything are left out (`strength`), and so is a kind the mesh has none of: a pixel of a flat or evenly
  round face ends at one look into the table, which is most of what the whole thing costs. The coarse bounce-light view leaves both out.
- **A pixel sums what each fold has of the ball around it**, weighed `(1 - d²)²`, in closed form. That and the same sum at the next power tell how
  far off the folds are, how sharp they are in all, and where they end, however many pieces they come in. Angles that go the other
  way take away: a thin rib is no crease. A fold counts only for a surface that faces as its sides do, so a wall's back has nothing of its front.
- **A dense mesh asks at its vertices** (`renderer/felt.rs`, `felt.wgsl`): a compute pass sums the folds at each vertex, once for a mesh and a
  width, and the vertex stage hands the sums on (group 1, binding 3). A pixel takes them where all three corners know: where the triangle is
  no longer than the reach, or a fifth of it near a sharp fold, between whose two sides nothing is linear. Elsewhere it sums by itself. A bust of
  152,000 triangles filling 1080p costs 4.2 ms more with three layers than with none, where it was 7.7.
- **Corners**, where chips begin, are where folds run three ways: the length of the mean of their directions' squares tells.
- **Widths are asked for in steps of the square root of two**, 1.25 widths far, and the shader narrows each layer to its own: a tween of `width`
  lists anew rarely, and as the sums hardly hang on the reach next to nothing jumps where it does. A layer without a width has a fiftieth of the
  mesh's middle side, from the box of the mesh at rest.
- **In a body that moves its points** (bones, morphs) pixels are looked up where they were at rest: `still_pos` and `still_normal`, which the
  vertex stage passes on. Its mesh has the rest pose at locations 14 and 15 (`within.rs`).
- **In the shader** closeness to the fold (1 on it, 0 a width away) is moved by a noise of six octaves (`ragged`), and the layer lies
  where that is over the border. Its width on the screen comes from the closeness and the noise each on their own, so a border is
  about two pixels wide however thin the chip. Octaves finer than a pixel are left out, and a layer thinner than a pixel covers as much of it as it
  is wide. `height` tilts the normal by the slope of that border, never more than a pixel shows. Copies move the noise by their number: they have no key, and by their place chips would swim on one that moves.
- **The outline stays**, and so do shadows, a GLB and the picker's mesh: only the colour, roughness, metalness and normal change. No
  texture slot is used.

**A picture that hides its repeat** (`maps.breakup`, `broken_up` in `mesh/pattern.wgsl`): the surface is in patches of about a tile with ragged
borders, each moved by its own number of `breakupGrid` steps, and where two meet both are read
and mixed. Gradients are the unmoved ones', so no seam changes its mip.

## Lines

Every line goes through `lines.rs`, which turns its points into runs (a point that is no number breaks one, a run whose
ends meet is closed) and cuts them into dashes, in the line's own units. Over 65,536 dashes it is drawn solid, with an
issue. Then, by the unit of its width:

- **In metres** it is a mesh: a tube of 16 sides (8 where the line has over 4096 points) with the stroke's caps and corners, built once for
  its points and shape. Everything a mesh has works: light, shadows, mirrors, picking, outlines. Where any of it would be
  thinner than a pixel, `bars.wgsl` widens it to one for the frame's camera, about the line's middle; left as it is, it
  falls between the samples and breaks up. It isn't faded by how thin it was. Its shadow is as thin as it is.
- **In pixels** it is a band that faces the eye, `DrawKind::Line`. Its points and which corner of which piece each vertex
  is are uploaded once; `lines.wgsl` works the vertices out for the frame's camera (`renderer/bands.rs`), so moving the
  camera uploads nothing. A line whose points move uploads its points. Neither compiles anything. The band is
  - at least one pixel wide, and as many as its width by the host's `pixelRatio`;
  - cut at the near plane, where a point behind the eye has no place on the picture;
  - without overlap at corners and caps, so a see-through line is even. A line that crosses itself, or whose round dashes
    reach into each other, shows both;
  - moved toward the eye along its rays by four half widths (`LIFT`), so one that lies on a surface shows whole;
  - in no shadow map and not in the depth prepass.

A mirror's view shows a band as the eye would see it, so one seen at a slant there is a little thin. In a grid (`Gpu.scene`)
a line is as wide as in the picture, whatever the grid's size, and a texel at least (`Canvas`). A GPU program's own
line lists, a skinned or morphed model's lines and `wireframe` are the GPU's lines, one pixel wide.

## What a view leaves out

`renderer/sight.rs` works out on the CPU, once a frame, which copies of each draw the picture, the wide view, a mirror and each shadow
map see, by the boxes around them. Passes ask `Draws::seen` for the runs to draw.

- **Of `instances`** each copy has its own box, asked about by itself or, where a copy is a few triangles, in groups of up to 64. A
  copy keeps its number, colour and id as they were written, wherever it ends up in the list (below). A run goes on over
  copies nobody sees worth 2,048 triangles or less, as a draw call costs about that. It takes about 80 ns a copy for four views. There are
  no cells as scattered copies have: the list comes new with every frame, and its boxes are worked out anyway.
  One that stays (`lists.rs`) is put in order by where its copies are
  (`Places::by_place`), so that what a view sees of them is few runs however an
  author wrote them; one that moves is not, and neither is one whose order
  shows: see-through copies, and those an author's shader numbers.
- **A caster is left out** of a map when it is outside it, or when its shadow falls where no view looks (`Map::shades_nothing`):
  not when it is only outside the picture.
- **Where a box isn't known nothing is left out**: lines, points and sprites, meshes a program fills or deforms without stated bounds, and
  a WGSL surface with `fn vertex` that doesn't say its `reach`. Heights and a stated `reach` widen the box, so one stated too small cuts
  copies off at the picture's edge.
- **No simpler meshes far off**, as scattered things have. By the same rule (0.6 pixels) they gain nothing on a forest: of a tree of
  separate needles, half a percent of the triangles can go at 0.07 m, and no view of a valley of them allows so much.
  Levels within a large mesh are picked by its clusters: [docs-3d-clusters.md](docs-3d-clusters.md).

## Scattered copies

`web/src/r3d/scatter.ts` works out where they stand, `scatter-surface.ts` the edges of what they stand on, `nearby.ts` what a `near` mask measures to, `scattered.ts` keeps what was worked out from frame to frame, `encode.ts` writes
one op 13 for each thing, primitive and level of detail, and `renderer/copies.rs` with `stood` in `mesh/vertex.wgsl` draws them.

- **The places are made in TypeScript**, the same code in a page and on a server, out of sums, products, square roots and
  whole-number hashes: `Math.sin` and its like may differ in the last digit from one engine to the next. 20,000 on a mesh of 7,200
  triangles take about 60 ms, and 100 the first time.
- **Points come from space, not from triangles.** Seen along each of the six axis directions, space has a square lattice with one
  jittered point in every cell, and finer lattices between, each with the density from which on its points are there. A triangle
  takes those of the way it faces most, as many more as it is steep. So more density only adds, a surface that moves a little
  carries its copies along, and its triangulation doesn't matter. A mask, a clump or a slope weighs that density, and `count` takes
  the points that come first. `spacing` lets them in in that order, each with the circle its farthest corner turns in (upright
  things across the way that is up).
- **The surface's own space** is where all that happens, its scale and shear applied: `framed` splits off how the first mesh is
  turned and moved, which becomes part of the draw's matrix, so a surface that moves places nothing anew unless a slope, a height
  or a mask stands around it. Those are asked through the frame.
- **Only where a mask can let something through** are points looked for: a cell of a triangle is halved while the masks may say
  different things of it, so a small patch of a large ground costs what the patch does.
- **`near` another scatter** (`nearby.ts`): the other one is placed first, by the same code with the same key, so it is worked out once.
  Each of its copies is a cylinder around its own up, as wide as the circle `spacing` keeps. All is measured in the asker's own space,
  and where the other stands in it is in the asker's key, to eight decimals: two that move as one are placed once. Nothing of this
  runs in a scene without such a mask.
- **Edges** (`edgesOf`) are open, sharp, on the border of `part` or `slope`, or eased: the surface turns by a sharp edge's angle within half
  of `edge` ahead, and by less than half of that behind. A ball turns as much behind.
- **A set of copies** (48 bytes each: position and size, a quaternion, a linear colour, a rank) goes in the stream once, with the first
  draw of it, and stays while a frame refers to it, as geometry defs do. `grow`, `wind` and the camera are uniforms.
- **Two boxes.** A set's own, tight around the copies as they stand, is what the scene's extent, the ground's height and the shadows' fit read.
  A cell's is loose, a copy's reach whichever way it leans, and only tells what a view may see.
- **Cells** of 64 copies or more that stand together, sorted by rank, are what is culled, on the CPU, for the picture, the wide view
  of indirect light, a mirror and each shadow map. A cell is drawn with the simplest mesh less than 0.6 pixels off.
- **Far off** (`Field::kept` and `stood_in` must agree), where the finest part of a thing is under a pixel, those with the highest
  ranks shrink away, and the ones left are as much wider: tall ones across the view only, so that they cover as much from above as
  from the side. Of `Geo.grass` with room between its blades (`bladeFoot3D`) it is each blade about its own middle that gets wider, by
  the power 1.3 of how many it stands for, since they come to lie over each other, and the tuft by the cube root of it. So sparse
  tufts seen from above stay tufts. At the least 1 in 16 of tall and 1 in 64 of round things are left, until they are a sixteenth of a pixel high.
  A shadow map goes by the picture's pixels too (`Pixels`, `pixels_at`), not by its own
  texels: a tuft left in one and out of the other would stand without a shadow. Beside and behind the eye they count by distance.
  Which mesh a map draws goes by its own texels. Of a sun's, cells whose shadow falls where no view of the frame looks are left out
  (`Map::shades_nothing`): on a lawn that is most of them.
  Light inside a copy (`VsOut.body`) goes by how thick, how round and which way it was before it was made wider, or far jade would
  shut out nearly all of it and far blades, turned to the eye, let through too much.
- A copy casts through the dressed shadow pass, whose vertices are the picture's. Its box is no obstacle for a lamp inside it.

## Environments

`renderer/environment.rs` turns each environment into an `EnvMap`: six levels, sharp and then GGX at roughness
`(level/5)^1.4`, each sample read from the mip whose texels cover it so a small bright light neither speckles nor
shows blocks, and nine spherical-harmonic colours for diffuse light.

| Source | Painted | Again when |
|---|---|---|
| Panorama | as it was uploaded | never |
| Photo studio | `fs_studio`, 1024x512 | its panels, floor or backdrop change |
| Sky shader | the user's `fn sky`, 512x256 and half the samples | its program, its parameters, or the time if it reads that; every frame if it reads pictures or buffers |
| Two that give way to one another | `fs_mix`, level by level, turned and dimmed first | every frame of the change |

`cs_light` reduces the nine colours in one compute pass into a buffer copied into the frame's uniforms. Opposite a strong
light they add up to less than zero; `env_diffuse` rounds that off to nothing where it reads them. Damping the colours
themselves until none does flattens the light, and by an amount that jumps as a light moves. One small light in a black
room leaves a faint glow opposite it, about 6% of its own light. Two environments on the way from one to the other have
their colours turned and added (`cs_add`), never measured again from the mixed map. What only one frame reads (a picture as
uploaded, a studio as painted) is destroyed by `Renderer3D::submitted`, which whoever submits the frame calls. `rotation` and `intensity` are applied where the map is
read, so moving them paints and blurs nothing; `blur` picks the level the background reads. A scene without an
environment runs none of this and builds none of its pipelines.

**Models.** A part's geometry is a def sent once. Each frame carries the parts' matrices, joint rows and morph weights,
so a pose is a function of the time asked for and nothing is kept between frames. A skinned part's bounds are its
joints' own boxes, moved, since the vertices where the mesh was bound say nothing of where it is now.

**Post passes of the renderer's own** (`post.wgsl`). `dof`
gathers over a disc in HDR; `outline` draws the opaque and blended meshes again into object ids at twice the size (the
same vertex stage, `hooks::identified`, so what a shader displaces is outlined where it is) and lays a line over the
tone-mapped picture. An object is a draw, an instance of one, or a whole model.

**Which material is where** (`renderer/traced.rs`). `pick` draws the scene's opaque and blended meshes into one pixel,
through a projection narrowed to the point asked about, and reads back whose draw it is and which layer shows the most
there; `draw_mark` draws the share one layer has of each pixel, at the picture's samples, and lays the mark's color
over the finished picture by it. For a material with layers or holes both run a module of their own (`hooks::traced`): the
mesh shaders with a call per layer in `paint_stack` and the entries of `shaders/traced.part.txt`. All others, an author's
too, share one small fragment (`hooks::told`), whose place is all that matters. The module that draws has neither, so a scene without a
mark and an export compile what they did before. Pipelines are made at the first pick or mark.
An op is named by its place in the stream and a mesh of it by its place in the op, which `encodeScene3D` lists as
`drawn` for the page to turn into a node, a part and a layer.

## User shaders and GPU programs

A scene can be written in WGSL: surfaces, skies, post passes, volumes, the air, generated textures and buffers, compute
programs and simulations. The author writes functions; the renderer owns every binding.

| Piece | Where |
|---|---|
| Compile, per kind: API header, declared inputs, the mesh module with its hooks, library, the author's code last | `crates/renderer/src/user_shader3d.rs`, over `user_shader.rs` (naga, diagnostics, loop guard) |
| The mesh module's hooks | `crates/render3d/src/hooks.rs`: text edits that must each land, whichever line ending the checkout gave the file (tested). The shipped module carries none of them, so a scene without user shaders is drawn as built-in scenes always are |
| What authors call: `new_surface`, `main_light`, `scene_color`, `scene_depth`, `reflection`, `sky_light`, `light_at`… | `crates/renderer/src/shaders/surface_api.part.txt` |
| `trace`, added only where called and not declared: see [Scripts that send rays](#scripts-that-send-rays) | `TRACE` in `crates/renderer/src/user_shader3d/text.rs` |
| The library (`noise`, `fbm`, `curl`, `fresnel`, `palette`…), added only where called and not declared, for 2D shaders too. Its hash is guarded so that every card rounds alike, and `noise`, `fbm`, `noise3` and `fbm3` equal core's `util/noise.ts` (e2e scene `noise-agrees`): change both or neither | `crates/renderer/src/shaders/lib.wgsl` |
| Programs: layouts, resources, compute and raw passes, simulation replay and checkpoints | `crates/render3d/src/programs.rs`, `programs/run.rs` |
| The frame: groups, pipelines, sky map, mirror, capture, post | `crates/render3d/src/renderer.rs`, `renderer/user.rs`, `passes.rs` |
| Encoding: packed sources, program identity, issues with their node | `web/src/r3d/programs.ts` |

**Bind groups.** 0 the frame (and what passes read of it: 5 `layers`, 6 its sampler, 7 the view distance, 8 the sky's map,
9 its sampler, 10 the wide view, 11 its sampler), 1 the draw (0, with the material layers and lamps in 1, the mesh's folds in 2 and 3), 2 maps, 3 the author's `Params` (0), the engine block (1), their inputs (2…) and sorted order
(30), with 31 for [the world its rays go through](#scripts-that-send-rays). Built-in materials bind nine pictures in group 2 (see
[A material's pictures](#a-materials-pictures)); user modules leave the last seven out (`// @maps` in
the mesh module), so an author's eight textures fit. `VsOut` uses locations 0-13 (12-13 the mesh-space position and
normal noise and projections read), user modules 7-11 too. A generated texture, buffer or kernel has one group.

**What a scene's shaders ask for.** GPU programs run first, in their own submissions, then the sky's map and its
prefiltered levels, the particle sort, and shadows (a user vertex function through its own pipeline). `scene_color`,
`scene_depth`, `reflection` and the rest are read off the source and become passes in the `Plan`, so a scene pays for
what it names. A `surface` and a `shade` draw into the same passes as built-in materials, the depth and normal pass
included (`fs_prepass`'s hook takes the normal and the holes from the author's function).

### Scripts that send rays

A script that calls `trace` has the bit `TRACES`, and its module reads `ray_world` from its own group (3, binding 31) in place of the frame's. So no other
pipeline, layout or pass knows of it, and [the world](#the-world-rays-go-through) is raised only for a scene that has such a script in it or asks for `rays`.

- **The world comes first.** `stand_world` runs before the shadow maps and the mirror, the first passes that may ask a script.
- **What a ray is told of colour** (`ray_look`) is two vec4s a thing, after the things and their glass: its colour times its instance's, and its emission. They are
  there only where a script sends rays. More can't be known in the middle of another script: what shades the thing met is its own material's
  pipeline, which is why reflections and bounced light run theirs in passes of their own.
- **Where it starts.** A ray goes on through what it meets while its origin lies in the plane of that, to the digits a place has, so an author needs no offset. Asked on
  a surface (`ray_side`, `ray_pixel`), it starts a hair to the side it goes to, and within two pixels it passes what it meets from the wrong side: a pixel on the
  edge of a triangle is asked beside it, above or under the next one.
- **From both sides.** A closed thing is met from inside as well, which other rays don't do, so that a script can ask how thick it is.
- **While the world is being made** (`fs_cells`, which asks a script what it cuts out) `trace` meets nothing, and a `fn vertex` that calls it is refused.
- **A frame in tiles** (`pace.rs`). A system resets a GPU that is busy with one submission for seconds, and sixteen rays a pixel take a processor's own that long. So the
  scene's passes and a script's over the picture are drawn tile by tile, each sent by itself: by the picture's size for the first frame, then as many as the last frame's
  time asks for: 15 ms each, or 100 on a card of its own, so a frame that is quick is whole. How many never shows in the picture. Passes that aren't sent apart don't help: the limit is on a submission.
- **Without a world**, on a GPU that has no room for it, it meets nothing and an issue says so.
- **It takes one of the eight buffers a stage may read.** The renderer has four of them, and two more in the passes that shade what rays met. A program whose own don't fit
  (`Program3D::has_room`) is refused there with a reason: making its layout would end the device.

**A pass that draws the scene** (`Gpu.scene`, `renderer/aside.rs`) is a small frame of its own, submitted before the picture's: the
same camera, lights and geometry, with the ops it doesn't name `Draw::unseen` (they still cast), its material in place of the
meshes' and lines', and one multisampled pass averaged into the grid. Unlit, it has no lights, maps or surroundings. Programs that draw the
scene, and those that read one, run after all others (`in_turn`), so the objects have what they are made of; an object made of
what a later program makes is left out. Such a program runs every frame, since nothing of it says whether the scene changed. The
encoder tells ops from names (`r3d/chosen.ts`), and tells two programs apart that differ in the material alone, which their key
leaves out.

**What a post pass asks about each pixel** is one `Rgba16Float` array, `asked`, bound where the wide view's is for others
(`POST_API`, `Renderer3D::draw_asked`), with a layer for what is there, one for what scripts pass on and one for how far it moved, each only where a source
reads it (`USES_TOLD`, `USES_MOTION`; `reads` looks for the field, but not among the script's own uniforms). `fs_seen` draws every
solid thing again with a depth of its own and writes the direction folded into two numbers, whose it is and which material:
the two numbers go as half floats that hold them bit for bit, up to 30720 of each. A material's is by what it was told
(`MaterialDesc::told`), so two objects of the same material have the same, and its layers' come after it. How far it moved is
what motion blur draws (`draw_moves`), with nothing left out for being too short and nothing cut for being too long. What scripts pass on (`handed_on`) is
drawn with the light (`Into::Data`, `fs_data`), since a lighting knows it only there, and only in a frame that has both a script
that `SENDS_DATA` and a pass that `READS_DATA`; `data.wgsl` takes the mean of its samples. The page
keeps the frame before for a scene whose post pass reads it (`readsMotion3D`), blurred or not. `scene_shadow` asks the shadow
maps itself, at the place its distance says (`ms_placed`), which is what `scene_world` gives.

**A kernel runs over its resource, no further.** A dispatch is whole workgroups, and WGSL puts an index past an array's
end on its last element, where the extra invocations would race: 60 000 agents over workgroups of 64 is 60 032, and the
33 that meet on the last one made a simulation differ from run to run. A kernel over a resource returns at once past it
(`bound_kernel`); one with a barrier, which all of a workgroup must reach, checks for itself.

**Simulations.** State at step `k` is the replay of steps `0..k` with the parameters each had (core's `Scene3D.sims()`
carries them), so a frame's pixels don't depend on how it was reached: played, scrubbed, or entered by an export lane.
Checkpoints (256 MB a simulation, thinned evenly past that) bound what a seek repeats; a parameter that changes in the
past drops the checkpoints after it. Two GPUs may round a chaotic simulation apart.

**Surfaces.** What kernels ask about (`Asked` in `programs/run.rs`, `asked_surface.part.txt`) is one storage buffer: a head, a tree over
the triangles (`tree.rs`) and the triangles in its order, kept while a frame asks about it. It never moves: a question goes into the
surface's space by the place of its step, in the uniform after `ms_Clock`. Where rays go through the same triangles, their tree is
the same one (`tree_over`), copied and not built again; the buffers stay apart, since the rays' world is packed for itself. Of two
triangles as near as each other, at an edge, the one turned to the point the most says which side it is on. Kernels that
ask are counted, and a submission ends before 2^19 of their runs, or 2^16 on a GPU in a processor: one that is busy with a
submission for seconds is reset. A single pass is never cut.

**Limits.** A dispatch of at most 2^28 invocations; loops of 16 384 iterations an invocation; grids with 32-bit formats
are sampled with nearest, everywhere, since filtering them is optional on a GPU. `enable f16;` and `enable subgroups;`
work where the device has them, and are a diagnostic where it doesn't. Bindings of the author's own are refused.

## How a host draws with it

```rust
let shared = ms_render3d::Shared3D::get(&device, &queue);   // the device's one set of pipelines
let mut r3d = ms_render3d::Renderer3D::with_shared(&shared, wgpu::TextureFormat::Rgba8Unorm);
r3d.set_scene(ms_render3d::decode(&words)?);         // or build a `Scene` directly
r3d.render(&mut encoder, &target_view, width, height, &programs); // shadow passes + MSAA pass resolved into target
queue.submit([encoder.finish()]);
```

- **Shared pipelines.** `Shared3D::get` returns the device's live set (a
  weak per-thread registry, so it is freed with the last renderer holding
  it); `Renderer3D::new` goes through it too. Every renderer on a device then
  shares shader modules, layouts, the DFG LUT, samplers and each pipeline
  (keyed by state and target format), and keeps only its own targets,
  buffers, geometry and texture bindings. `gpu.rs` builds one renderer per
  scene this way.
- **No surface, no device ownership.** `Renderer3D` clones the caller's
  `Device`/`Queue` handles, writes its buffers through `queue.write_buffer`
  during `render`, and records passes into the caller's encoder. Submit that
  encoder before the next `render`.
- **Target.** Any `width` x `height` single-sample view of the format given to
  `new`, with `RENDER_ATTACHMENT`. Use a UNORM format (not `*Srgb`): the
  content is sRGB-encoded and premultiplied, and blending happens on encoded
  values.
  MSAA colour and depth are internal and sized to the last render.
- **Canvas3D as a layer.** The 2D graph allocates a pooled RGBA8 texture (or
  atlas region view) at the size `ceil(size · min(maxPixelRatio ??
  2, max(deviceScale, 1)))`, calls `render` into it in the same encoder before
  the composite that samples it, and composites it like a premultiplied sRGB
  image clipped by the shape's path (decal, stretched onto the bounds). In linear mode, decode sRGB at sampling. The
  2D `WORK_FORMAT` is `Rgba16Float`, so the 3D output stays an input texture
  and is never the work target itself. Size it exactly. One `Renderer3D` per slot (`nodeId#paintSlot`), or one shared that
  keeps its MSAA targets at the largest size, if memory matters.
- **Textures and Tex.surface (zero copy).** A material's `map` names a texture
  id. The encoder's `TextureTable` gives ids (an image by `src`, data and
  surfaces by descriptor object, per colour space) and lists `pending`
  requests. The host binds each with `Renderer3D::set_texture_view(id, view)`:
  for `Tex.surface`, the view of the 2D layer the source was drawn into, with
  no readback. Use an `*Srgb` view for colour maps (`srgb` in the request) and
  give it mips. `upload_texture(id, rgba, w, h, srgb)` is the copying path
  the test page uses. Sampling is three's: uv transform, `flipY` as `1 - v`,
  clamp/repeat/mirror, linear or nearest, trilinear mips.
- **Retained geometry.** Pass the scene's `GeometryTable` to every
  `encodeScene3D` of one `Renderer3D` (see Retained geometry); the backend
  keeps one per scene image beside its `TextureTable`. Without one, geometry
  is written inline (the r3d test page).

## Running it

```
sh scripts/build-wasm-r3d.sh      # the crate's own WASM entry (web/pkg-r3d)
cargo test -p ms-render3d         # native: counts, Euler, lookAt, decoder
```
