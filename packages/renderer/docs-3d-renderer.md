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
| Encoder | `web/src/r3d/encode.ts` | `encodeScene3D(scene, report, textures?, geometries?)`: descriptor values into words, NaN for unset numbers. Calls core where core owns the answer: `parseColor`, `resolveCameraPlacement`, `evaluateParametric` (parametric surfaces become buffers). A solid that is one plain shape goes as its numbers (`solids.ts`), one of more steps as the mesh the host had the modeler make (`SceneHost.solid`). `GeometryTable`: the geometry the renderer keeps across frames (see Retained geometry) |
| Decoder | `crates/render3d/src/scene.rs` | the stream into a flat `Scene`: draws with world matrices, lights in world space, camera, settings. Resolves the hierarchy with these rules (three's `Object3D`): `lookAt` > `quaternion` > `rotation` (Euler orders), objects aim +Z and cameras/lights -Z, inherited `visible`, three's defaults for every unset field, colour linearization (`setRGB(.., SRGBColorSpace)`), point/spot ×4π |
| Geometry | `src/geometry.rs` | plain shapes, made by the modeler's own generators (`ms-model` without its `boolean` feature, so that a shape is the same mesh alone and as a step of a solid), placed and with their faces named; `EdgesGeometry`, `WireframeGeometry`, `computeVertexNormals`, `computeLineDistances`, bounds and bounding sphere |
| Renderer | `src/renderer.rs`, `src/renderer/` | `Shared3D` (per device: shader modules, layouts, pipelines, DFG LUT, samplers) and `Renderer3D`, whose `record` is the frame's sequence. Its parts: `plan` (which passes a frame needs), `camera`, `lights` (and shadow cameras), `draws` (items and their order), `mirror`, `indirect`, `scene_passes`, `effects`, `environment`, `targets` (every texture a frame draws into, with its owner), `meshes`, `deform`, `layers`, `stack`, `textures`, `uniforms`, `user` |
| Small passes | `src/passes.rs`, `src/scratch.rs` | fullscreen passes (present, resolve, blur) and the one buffer their uniforms go through |
| Shaders | `src/shaders/mesh/*.wgsl` (one module, joined in `hooks.rs`), `present.part.txt` (joined after `mesh/tone.wgsl`), `environment.wgsl`, `indirect.wgsl`, `post.wgsl`, `shadow.wgsl`, `mip.wgsl` | every material in one module, a file per question: `light` (what each light sends), `shadow`, `area`, `environment`, `reflection`, `indirect` (what the indirect layer says), `capture`, `surface`, `shade`, `output` (fog and what leaves the shader), `tone`. The DFG LUT is a 16x16 table (`src/dfg.rs`) |
| Test entry | `src/wasm.rs` (feature `wasm`) | `R3d.create(canvas, w, h)`, `set_scene(Uint32Array)`, `resize`, `render`, `read_pixels`, `wait_gpu`, `stats`, `skipped`. Owns the device and the canvas; the renderer never does |
| Build | `scripts/build-wasm-r3d.sh` | `web/pkg-r3d` (only its `.d.ts` is committed). 300 KB raw, 109 KB gzip |

### Frame (`Renderer3D::render`)

1. Resolve geometry for every draw (cache hit, or build and upload, into a
   spare geometry's buffers when the sizes match), union world
   AABBs into the scene bounds (three's `Box3.setFromObject`).
2. Camera from `handlers/camera.ts`: default perspective (fov 50, (0,0,5),
   0.1..1000) when the scene has none; clip planes from the bounds unless both
   `near` and `far` are given (`reach = max(span, distance ?? 2·max(span,1), 1)`,
   `near = max(0.01, reach/1000)`, `far = reach·10`); `zoom` as three applies it.
   Depth is reversed Z (`perspective_reversed`: near at 1, far at 0,
   `GreaterEqual`, cleared to 0), and a perspective camera whose `far` is
   derived gets an infinite far plane: float depth is densest near 0, so thin
   parts a few thousandths apart stay apart at 20 units, where standard Z
   (clip planes as above) fought below about a hundredth. Shadow maps keep
   standard Z.
3. Lights from `handlers/light.ts`: shadow frustum `extent = shadow.extent ??
   max(1, span·0.75)` (10 without bounds), `near = max(0.05, extent·0.05)`,
   `far = max(near+1, extent·8)`, `bias = -(far-near)/(mapSize·512)`,
   `normalBias = extent·0.01`, `radius = 1 + softness·8`, map size by quality
   (512 / 2048 / 4096). Directional (ortho) and spot (perspective, `2·angle`)
   cast; up to 4 shadowed lights, 16 lights total.
4. Items: one per draw, per material group for a material array (nothing for a
   geometry without groups, like three), two for a double-sided transparent
   material (back faces first). Opaque sorted by `renderOrder`, then NDC z of
   the bounding-sphere centre front to back; transparent by `renderOrder`, then
   back to front; then recording order.
   Materials with `transmission > 0` go to a third list (three's
   `transmissive`), sorted back to front and drawn between the two.

Every scene then goes through the same passes, in linear light until the last.
`Plan` leaves out each one the frame has no use for, with its textures:

| Pass | When | Writes |
|---|---|---|
| Shadow maps | a light casts | a `Depth32Float` array, a layer per map or cube face |
| Mirror | a surface mirrors | layer `mirror` and its mips |
| Depth and normals | occlusion, `ssr`, `scene_depth`, soft particles | view normal, view distance; one sample |
| Indirect light | occlusion | layer `indirect`: level 1 at half size, level 0 brought up along depth edges |
| Opaque scene | always | `Rgba16Float` and depth, 4 samples |
| Capture | glass, `ssr`, `scene_color` | layer `capture`, the resolve of the pass before, and its mips |
| What reads the capture, glass, transparent | always; the same pass as the opaque scene when nothing reads the capture | the same targets |
| Resolve, air, effects in order | asked for | `Rgba16Float`, one sample |
| Present | always | the target: tone mapped, sRGB, premultiplied |
| Outlines | asked for | over the target |

- **`layers`** is one `Rgba16Float` array with mips holding, in this order,
  the indirect light, the mirror's picture and the opaque capture, whichever a
  frame has; `frame.places` says where each is, or -1. A pass writes a later
  layer than those it reads, so it can bind the earlier ones. One binding for
  three pictures leaves a fragment stage 15 of WebGPU's 16 textures.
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
- **Occlusion darkens indirect light only** (`mesh/indirect.wgsl`): what a
  lamp or the sun sends is the shadow map's business.
- **Edges are mapped before they are averaged.** Present reads the four
  samples, tone maps and encodes each, then averages: averaged first, an edge
  between a bright thing and a dark one is only bright. It covers only the
  pixels the scene's box can show in, when every draw is a plain mesh or line
  (`Extent::inside`): reading four samples is what a small scene pays for. With effects, the
  resolve weighs each sample by `1 / (1 + brightest channel)` instead.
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
- **Glass over an empty canvas** lets the page through: its alpha is what it
  reflects and absorbs, and it takes fog by that share too.
- With a mirror plane (a standard or physical material's `mirror`, on a flat
  single mesh: the thinnest axis of its local bounds, a tenth of the next or
  less, gives the plane, facing the eye; or a `surface` material's `mirror`),
  the whole scene is drawn mirrored about it, clipped to the near side. Glass
  in it refracts the environment. One plane a frame: surfaces in another plane
  reflect the environment, with an issue. `mirrorFade` fades the reflected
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

### Shading

- Standard/physical: GGX with three's `BRDF_GGX_Multiscatter` for direct light
  and `computeMultiscattering` for indirect, `geometryRoughness` from view-space
  normal derivatives, roughness clamp 0.0525, F0 0.04.
- Ambient and hemisphere into indirect diffuse; the environment as a map blurred
  for each roughness (specular) and nine spherical-harmonic colours (diffuse), see
  [Environments](#environments); `scene.environmentIntensity` replaces the material's `envMapIntensity` as in
  three; standard, physical, Lambert and Phong take it (r185). `background: true` draws it first.
- Basic, lines, points, sprites unlit; Phong (Blinn-Phong, three's `D`/`G`) and
  Lambert (no specular lobe), both with the environment as diffuse
  irradiance (`irradiance += iblIrradiance`, new in r185); toon (Lambert with
  `getGradientIrradiance`: the gradient map's red at `(dotNL·0.5+0.5, 0)`, or
  the 0.7/1.0 step smoothed by `fwidth`; no environment); `Mat.normal()` and
  `Mat.depth()` raw (no tone mapping, encoding or fog; depth is `1 -
  gl_FragCoord.z`, basic packing); `Mat.shadow()` as `opacity·(1 -
  shadowMask)`; `lineDashed` discards where `mod(scale·lineDistance, dash +
  gap) > dash`, distances from `computeLineDistances` (non-indexed only, as in
  three; kept in the vertex normal's x, since lines are unlit).
- Physical: `ior` sets F0 `((ior-1)/(ior+1))²` (1.5 is standard's 0.04);
  clearcoat (`BRDF_GGX_Clearcoat` per light, `EnvironmentBRDF` on the
  environment radiance, `outgoing·(1 - cc·Fcc) + cc·(direct + indirect)`, its
  roughness clamped and widened like the base); transmission
  (`getIBLVolumeRefraction`: refract through `thickness · modelScale`,
  project the exit point, three's bicubic sample at lod
  `log2(width)·roughness·clamp(2·ior - 2)`, Beer attenuation, `(1 - F)` by
  `EnvironmentBRDF`, then `transmissionAlpha` into the output alpha).
- Reflections (not in three) take the place of the environment radiance in
  the indirect specular term, through the same DFG `single` term, so Fresnel
  applies as for the sky. `specular_surroundings` (`mesh/indirect.wgsl`) is
  the one place they join: the scene where a reflection found it, plus the
  environment in the rest, and occlusion darkens only that rest. A new source
  of indirect specular light is added there. A
  `mirror` surface samples the mirror pass bicubically at lod
  `log2(max(w, h))·roughness`, offset by the normal map's tilt, with the
  environment where the pass is empty (premultiplied alpha), mixed in by the
  strength (kept in the draw's `layer1.z`, a dash size only lines read). With
  `ssr`, any other standard or physical surface marches its reflected ray
  through the opaque capture's view distance: linear in screen space, a step
  every two pixels (12 to 64), perspective-correct depth, a hit within `max(thickness, the step's
  own depth span)`, five bisections, jittered per pixel; the capture's mip by
  the cone's footprint. It fades to the environment past roughness 0.4-0.7,
  at the picture's edge, toward the end of its reach and for rays toward the
  camera, which leave what the capture saw. No G-buffer: each surface traces
  with its own normal and roughness while shading. A pipeline whose frame
  reflects nothing sets the `REFLECTIONS` override off, which compiles both
  out: unrun, a software adapter still paid about 5% for them.
- Layers (`renderer/layers.rs`, `draw.feat`, each behind its own bit so a material without it pays a skipped
  branch): sheen as three's (Charlie D, Neubelt V, `IBLSheenBRDF`, the layers under it scaled by `1 - max3(sheen) ·
  albedo`); anisotropy as three's (Filament's anisotropic GGX, `alphaT = mix(α², 1, s²)`, a bent normal for the
  environment), its tangent from the uv's derivatives, replaced by the smooth tangent around the mesh's own y
  (how every revolved primitive lays u out) where they agree, since the derivative frame facets per triangle;
  iridescence as three's (`evalIridescence`, Fresnel and F0 mixed by strength). Noise is gradient noise
  (pcg3d hash, quintic, analytic gradient) or Worley F1 in the mesh's own space; as a normal it is a bump
  (Mikkelsen's surface gradient), as displacement it also bends the vertex normal. Triplanar projects
  along the mesh's axes, weights `|n|^sharpness`. Displacement runs in `vs_main` after `deform.wgsl`'s
  skin and morph, so along the posed normal; a displaced caster's shadow pass is `vs_displaced_shadow`.
  `DrawU` grew past 256 bytes, so draws step by `DRAW_STRIDE` (512).
- A material's layer stack (`renderer/stack.rs`, `paint_stack` in `mesh/stack.wgsl`; standard and physical only): after
  the maps and before lighting, each layer bottom first moves the colour toward its colour, roughness and metalness
  toward 1, by `strength` × region × pattern × the change's amount. Regions: `rim` `reach(1 - N·V)`, `facing`
  `reach(N·V)`, `bottom` `reach(1 - h)` with `h` the mesh's own y across its bounds, where `reach(x)` is
  `smoothstep(1 - spread, 1 - 0.4·spread, x)`. Noise is the fbm above at the layer's scale and seed, contrasted by
  `smoothstep(0.38, 0.62)`. One loop over the draw's layers, not a shader per stack shape: the loop count and every
  branch in it are uniform. The layers are a storage buffer in the draw group (binding 1), `draw.feat.z` the
  draw's first vec4 and `.w` its count, so a draw without a stack writes nothing there and skips one branch.
  Pictures: the fragment stage already binds 15 of the 16 textures WebGPU guarantees, so a stack's pictures are drawn
  into one `R8Unorm` atlas (luminance × alpha, 1024² tiles four to a row, a 32-texel gutter of the picture's own
  wrap, 6 mips) bound in the toon gradient's slot, which a lit material leaves empty; a lookup wraps its uv itself,
  samples with the unwrapped uv's gradients (no seam), and never coarser than the last mip, whose gutter is one
  texel. An atlas is keyed by its pictures and wraps, redrawn when one of them is replaced, and freed 120 frames
  after its last draw. A picture not loaded yet changes nothing.
- Area lights (`RectAreaLight`) on standard/physical only, as three. The
  engine never calls `RectAreaLightUniformsLib.init()`, so three binds its
  empty texture for `ltc_1`/`ltc_2` and samples zeros: the LTC Fresnel, and
  so the specular lobe, is zero, and what shows is the table-free diffuse
  term, `LTC_Evaluate` with an identity matrix (the clipped polygon form
  factor). That is what is ported; the LTC tables are not needed until the
  engine inits them (then: the 64x64 `LTC_FLOAT_1/2` data and the specular
  term).
- PCF shadows: three's 5-tap Vogel disk rotated by interleaved gradient noise,
  hardware compare (`LessEqual`) with linear filtering, normal-offset in world
  space.
- Tone curves: none, linear, Reinhard, Cineon, ACES filmic (unset), AgX,
  neutral (`mesh/tone.wgsl`, which present shares). The target holds
  sRGB-encoded colour, premultiplied by coverage. `NormalBlending` only when
  `transparent`; `depthWrite = !blends` unless stated.

## The encoding

All little-endian 32-bit words, `u` unsigned, `f` f32 (NaN = unset). A colour
slot is `u has, f r, g, b, a` with core's gamma-encoded values. A segments slot
is `u kind (0 unset, 1 scalar, 2 tuple), f, f, f`.

```
header      u MAGIC 0x52334431 ("R3D1"), u VERSION 9
settings    u tone (0 none 1 linear 2 reinhard 3 cineon 4 aces 5 agx 6 neutral), f exposure
            u shadows on, u quality (0 low 1 medium 2 high)
            u fog (0 none 1 linear 2 exp2), colour fog, f near, f far, f density
            u background, f blur, u n (at most 2) + environment*n (v9)
environment u kind (0 studio 1 image 2 shader), f intensity, f weight, f rotation xyz in degrees, then
            0: colour floor, colour backdrop, u n + (f position xyz, f width, f height, f softness, colour, f intensity)*n
            1: u panorama id, u has + (f direction xyz, f irradiance rgb) of the sun taken out of it
            2: shader sky
ops         u count, then per op:
  1 push    transform
  2 pop
  3 light   u type (0 ambient 1 hemisphere 2 directional 3 point 4 spot 5 area), colour,
            f intensity, colour sky, colour ground, f distance, f decay, f angle(deg),
            f penumbra, u hasTarget, f x y z, u casts, f softness, f extent, f width, f height,
            transform
  4 camera  u type (0 perspective 1 orthographic), transform (placement resolved by core),
            f fov, f zoom, f frustumHeight, f near, f far, f distance
  5 mesh    geometry, material, u n + (text part, material)*n (v10), transform
  6 instances geometry, material, transform, u n, transform*n, u nColors, (f r g b a)*nColors
  7 points  geometry, material, transform
  8 line    geometry, material, u mode (0 strip 1 segments 2 loop), transform
  9 sprite  material, transform
  11 particles geometry, material, u count, u sort, f soft, buffer from, buffer indirect, transform
  12 volume f w h d, material, transform
  10 model  transform, u n, then per part: u kind (0 mesh 1 points 2 line segments), geometry, material,
            u copies + f matrix*16 each, u flags (1 skin 2 morphs 4 bounds),
            [u joints + f rows*12 each], [u n + f weight*n], [f min xyz, f max xyz]
transform   u flags (1 position, 2 rotation, 4 quaternion, 8 scale, 16 lookAt, 32 hidden,
            64 shadow, 128 renderOrder), then present fields in that order:
            f xyz | f xyz deg + u order (XYZ YXZ ZXY ZYX YZX XZY) | f xyzw | f xyz | f xyz |
            - | u mode (0 off 1 on 2 cast 3 receive 4 options) | f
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
            9 buffer u flags (1 normal 2 uv 4 color 8 index 16 computeNormals 32 skin 64 morphs 128 parts), u nVerts, u nIndex,
              f position*3n, [normal*3n], [uv*2n], [color*3n], [u index*nIndex],
              [u joints*2n (two a word), f weights*4n], [u targets, then u has (1 position 2 normal), [f 3n], [f 3n]],
              [u n + (u start, u count, text)*n] |
            14 edges f threshold, geometry | 15 wireframe geometry | 16 ref u def id |
            17 gpu buffer vertices, buffer indices, u count (and buffer indirect after its material) | 255 unsupported
outline     u kind: 0 points u smooth segments, u n + f (x y)*n | 1 circle f rx ry, u segments | 2 rect f w h cornerRadius, u segments
material    u type (0 basic 1 standard 2 physical 3 lambert 4 phong 5 normal 6 points 7 lineBasic
            8 lineDashed 9 sprite 10 shadow 11 toon 12 matcap 13 depth (14 unused)
            15 surface 16 volume), colour,
            f opacity, f roughness, f metalness, colour emission, f emissionStrength,
            f envMapIntensity, u flags (1 transparent 4 wireframe 8 vertexColors 16 flat
            32 !toneMapped 64 !visible 128 !depthTest 256 depthWrite set 512 its value
            1024 !sizeAttenuation 2048 polygonOffset 4096 a layer stack follows (v8)), u faces (0 front 1 back 2 both),
            u blend (0 normal 1 additive 2 subtractive 3 multiply 4 none), f alphaTest, f size,
            colour specular, f shininess, map,
            f clearcoat, f clearcoatRoughness, f transmission, f thickness, f ior,
            f attenuationDistance, colour attenuationColor, f dashSize, f gapSize, f scale,
            map gradientMap (toon only), f polygonOffsetFactor, f polygonOffsetUnits,
            u hasMaps, [map normal roughness metalness emission ao alpha, f normalScale x y, f aoIntensity],
            f mirror, f mirrorFade (v7; read on standard and physical only),
            (15, 16 only) shader, u mirror, f reach, u steps,
            u hasLayers (v6), [colour sheenColor, f sheen, f sheenRoughness, f anisotropy, f anisotropyRotation (deg),
            map anisotropy, f iridescence, f iridescenceIOR, f thickness min max, map iridescenceThickness,
            map displacement, f displacementScale, f displacementBias,
            4 * source (map roughness normal displacement: u 0 uv | 1 triplanar | 2 noise, f scale octaves seed kind
            (0 fbm 1 ridged 2 turbulence 3 cells)), f triplanarSharpness, colour noise low, colour noise high],
            [flag 4096 only (v8): u n (at most 8), per layer bottom first: u where (0 all 1 rim 2 facing 3 bottom)
            | pattern << 4 (0 even 1 noise 2 picture), f strength, f spread, f scale, f seed, map picture,
            colour change, f its amount, f roughness, f metal]
shader      u program (0xffffffff: none, draws nothing), f time, u n + u params*n,
            u n + texture*n (u kind: 1 map | 2 u program slot, u resource, u sampler),
            u n + buffer*n (u program slot, u resource; 0xffffffff none)
map         u has, u texture id, f uv matrix rows (a b c, d e f), u flags (wrap s 0-1, wrap t 2-3,
            16 flipY, 32 mag nearest, 64 min nearest)
```

then, after the ops (and, v5, after the settings' environments: u has + shader air, u steps, f reach; u n + post*n (0 shader | 1 bloom f threshold
strength radius | 2 ssao f radius intensity | 3 dof f focus aperture maxBlur | 4 outline colour, f thickness in px | 5 ssr f strength reach thickness (v7))):

```
defs        u count, then per def: u id, geometry      (v3)
programs    u count, then per program (v5): u slot, f time, f step, u checkpoint, u target, f seed,
            u n + resource*n (0 buffer u count, u n + u init*n | 1 grid u w h d, u is3d, u format),
            u n + texture*n, u n + buffer*n, u n + pass*n (init), u n + pass*n
pass        u kind, u program, (u 0, u resource | u 1, u x y z), u repeat, u n + (u n + u params*n)*n,
            u n + (u 0 own | 1 texture | 2 buffer, u at)*n,
            u isDraw, [u count, u instances, u blend, u topology, u clear, u n + u target*n, u indirect, u depth]
```

Version 2 added the light's width/height, geometry types 10-15 and the
material fields after `map`. Version 3 added geometry defs and references;
version 4 the `polygonOffset` flag and fields; version 6 the material layers;
version 7 a lit material's `mirror` and `mirrorFade` and the `ssr` pass; version 8 a standard or physical
material's layer stack, behind a flag bit, so a material without one writes the words 1.11 wrote; version 9 the photo studio, two environments
that give way to one another and a sky's sun; version 10 plain shapes as the modeler takes them and materials by the name of a part. Encoder and decoder ship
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
- **Plain shapes** (and the edges or wireframe of one) are keyed by their own
  words, so equal geometry anywhere in the scene is one def. One that can't be
  made (an outline that crosses itself) draws nothing, and `scene3d_issues`
  names its def and why.
- **A solid's mesh** and a model file's are keyed by the object that holds them,
  which the host keeps for as long as it may be drawn again.
- **Buffers and parametric surfaces** are keyed by slot, as the reconciler
  keys a drawable: `<node scope>|<op kind>|<signature>|<nth>`, the scope being
  the enclosing push's `key` (core's node id) and the signature the
  descriptor without its data, functions, `revision` or `staticData`. A
  parametric surface whose `revision` is unchanged is not evaluated at all
  (the math kit's surfaces set one from their content); a buffer with the same
  arrays and an unchanged `revision`, or `staticData`, is not copied. Otherwise
  the fresh words are compared with the slot's last: equal keeps the id (three
  re-uploads such a buffer every frame), different makes a new def.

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
basic, standard, physical (ior, clearcoat, transmission through
the captured scene), Lambert, Phong, toon (gradient map or two-tone), normal, depth,
shadow, points, lines (strip/segments/loop, 1 px like WebGL; dashed),
sprites; vertex and
instance colours, flat shading, wireframe, faces, blend modes, depth flags,
alpha test, `visible`, `toneMapped`; ambient, hemisphere, directional, point,
spot, area (as the engine sets three up: diffuse only, see Shading); directional, spot and point (cube) shadow maps with three's PCF;
colour `map` from images, data textures and `Tex.surface` rasters, with
three's uv transform (offset, repeat, rotation, center), `flipY`, wrap, filters,
colour space and sRGB-correct mips; linear and exp2 fog;
all seven tone mappings and exposure; studio environment (lighting and
background); MSAA 4x; three's transparency sorting; instancing.

**Deferred** (the encoder reports each in `report.unsupported`, the page shows
them):
- light and env maps; rotation on the maps beside `map`; a map on points (`gl_PointCoord`);
- of a glTF file: extensions beyond those `web/src/r3d/gltf.ts` lists (KTX2 textures among them), a second set of
  texture coordinates, more than four joints a vertex; its cameras and lights are not used;
- physical extras: dispersion, sheen colour/roughness and iridescence strength textures, specular
  colour/intensity, clearcoat and transmission maps; transmission's extra
  back-face render of a double-sided transmissive mesh into the target
  (three does it when `WEBGL_multisampled_render_to_texture` is missing);
  matcap (drawn as standard);
- the area light's specular lobe (LTC tables; zero in three as the engine
  sets it up), `params` passthrough.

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
| The sun in a panorama, and the panorama without it | `web/src/r3d/sun.ts` |
| Every environment's map and its nine colours | `crates/render3d/src/renderer/environment.rs`, `environment.wgsl` |
| Skins and morphs: a compute pass into the draw's own vertices | `crates/render3d/src/renderer/deform.rs`, `deform.wgsl` |

**Panoramas.** Decoded to linear half floats, at most 4096 wide, uploaded once (`scene3d_env`, `SCENE3D_ENV` in an export
stream) and kept while each frame draws them; the page's list of what is uploaded (`backend-wgpu.ts`) and the renderer's
drop the same ones. Cube faces are laid out as three shows them (its lookup turns x around).

**The sun.** `Sky` (`sun.ts`) looks for it in the float picture: the brightest texel, moved to the middle of what is
bright around it, then rings of a quarter degree out to where they are no more than three times the sky at 8-12°. It is a
sun when that is within 6°, above the horizon and at least 8% of all the picture's light. Its texels take the colour of
the ring around it, and its light is what the whole picture lost by that, clamping to half floats included, so none is
gained or lost. The renderer adds it as a directional light that casts a shadow (`Light::sky_sun`), turned and dimmed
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
(`subtract > cut 2: window (box), height: …`), on the node that draws it. While playing, a slot that is built anew five
frames in a row, at more than 16 ms each, is told once what changes and what to animate instead.

What only the GPU's side finds (`scene3d_issues`) draws the scenes that wait first, so that a still and `layout()` have
it too, though they ask before anything is presented.

## Environments

`renderer/environment.rs` turns each environment into an `EnvMap`: six levels, sharp and then GGX at roughness
`(level/5)^1.4`, each sample read from the mip whose texels cover it so a small bright light neither speckles nor
shows blocks, and nine spherical-harmonic colours for diffuse light.

| Source | Painted | Again when |
|---|---|---|
| Panorama | as it was uploaded | never |
| Photo studio | `fs_studio`, 1024x512 | its panels, floor or backdrop change |
| Sky shader | the user's `fn sky`, 512x256 and half the samples | every frame |
| Two that give way to one another | `fs_mix`, level by level, turned and dimmed first | every frame of the change |

`cs_light` reduces the nine colours in one compute pass into a buffer copied into the frame's uniforms, damped by as
little as it takes for none to go below zero (Sloan's window). `rotation` and `intensity` are applied where the map is
read, so moving them paints and blurs nothing; `blur` picks the level the background reads. A scene without an
environment runs none of this and builds none of its pipelines.

**Models.** A part's geometry is a def sent once. Each frame carries the parts' matrices, joint rows and morph weights,
so a pose is a function of the time asked for and nothing is kept between frames. A skinned part's bounds are its
joints' own boxes, moved, since the vertices where the mesh was bound say nothing of where it is now.

**Post passes of the renderer's own** (`post.wgsl`). `ssao` is not one of them: it is the indirect layer; `dof`
gathers over a disc in HDR; `outline` draws the opaque and blended meshes again into object ids at twice the size (the
same vertex stage, `hooks::identified`, so what a shader displaces is outlined where it is) and lays a line over the
tone-mapped picture. An object is a draw, an instance of one, or a whole model.

## User shaders and GPU programs

A scene can be written in WGSL: surfaces, skies, post passes, volumes, the air, generated textures and buffers, compute
programs and simulations. The author writes functions; the renderer owns every binding.

| Piece | Where |
|---|---|
| Compile, per kind: API header, declared inputs, the mesh module with its hooks, library, the author's code last | `crates/renderer/src/user_shader3d.rs`, over `user_shader.rs` (naga, diagnostics, loop guard) |
| The mesh module's hooks | `crates/render3d/src/hooks.rs`: text edits that must each land, whichever line ending the checkout gave the file (tested). The shipped module carries none of them, so a scene without user shaders is drawn as built-in scenes always are |
| What authors call: `new_surface`, `main_light`, `scene_color`, `scene_depth`, `reflection`, `sky_light`, `light_at`… | `crates/renderer/src/shaders/surface_api.part.txt` |
| The library (`noise`, `fbm`, `curl`, `fresnel`, `palette`…), added only where called and not declared, for 2D shaders too | `crates/renderer/src/shaders/lib.wgsl` |
| Programs: layouts, resources, compute and raw passes, simulation replay and checkpoints | `crates/render3d/src/programs.rs` |
| The frame: groups, pipelines, sky map, mirror, capture, post | `crates/render3d/src/renderer.rs`, `renderer/user.rs`, `passes.rs` |
| Encoding: packed sources, program identity, issues with their node | `web/src/r3d/programs.ts` |

**Bind groups.** 0 the frame (and what passes read of it: 5 `layers`, 6 its sampler, 7 the view distance, 8 the sky's map,
9 its sampler), 1 the draw, 2 maps, 3 the author's `Params` (0), the engine block (1), their inputs (2…) and sorted order
(30). Built-in materials bind eleven maps in group 2 (the last, displacement, read in the vertex stage, so ten in the
fragment: with group 0's five, fifteen of a stage's sixteen); user modules leave the nine extra ones out (`// @maps` in
the mesh module), so an author's eight textures fit. `VsOut` uses locations 0-13 (12-13 the mesh-space position and
normal noise and triplanar read), user modules 7-11 too. A generated texture, buffer or kernel has one group.

**What a scene's shaders ask for.** GPU programs run first, in their own submissions, then the sky's map and its
prefiltered levels, the particle sort, and shadows (a user vertex function through its own pipeline). `scene_color`,
`scene_depth`, `reflection` and the rest are read off the source and become passes in the `Plan`, so a scene pays for
what it names. A `surface` and a `shade` draw into the same passes as built-in materials, the depth and normal pass
included (`fs_prepass`'s hook takes the normal and the holes from the author's function).

**A kernel runs over its resource, no further.** A dispatch is whole workgroups, and WGSL puts an index past an array's
end on its last element, where the extra invocations would race: 60 000 agents over workgroups of 64 is 60 032, and the
33 that meet on the last one made a simulation differ from run to run. A kernel over a resource returns at once past it
(`bound_kernel`); one with a barrier, which all of a workgroup must reach, checks for itself.

**Simulations.** State at step `k` is the replay of steps `0..k` with the parameters each had (core's `Scene3D.sims()`
carries them), so a frame's pixels don't depend on how it was reached: played, scrubbed, or entered by an export lane.
Checkpoints (256 MB a simulation, thinned evenly past that) bound what a seek repeats; a parameter that changes in the
past drops the checkpoints after it. Two GPUs may round a chaotic simulation apart.

**Limits.** A dispatch of at most 2^28 invocations; loops of 16 384 iterations an invocation; grids with 32-bit formats
are sampled with nearest, everywhere, since filtering them is optional on a GPU. `enable f16;` and `enable subgroups;`
work where the device has them, and are a diagnostic where it doesn't. Bindings of the author's own are refused.

## Integration seam (for the main session)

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
  content is sRGB-encoded and premultiplied, exactly the canvas pixels three
  produces today, and blending must happen on encoded values to match three.
  MSAA colour and depth are internal and sized to the last render.
- **Canvas3D as a layer.** The 2D graph allocates a pooled RGBA8 texture (or
  atlas region view) at today's buffer size, `ceil(size · min(maxPixelRatio ??
  2, max(deviceScale, 1)))`, calls `render` into it in the same encoder before
  the composite that samples it, and composites it like a premultiplied sRGB
  image clipped by the shape's path (decal, stretched onto the bounds, as
  `Canvas3DFillRenderer` does). In linear mode, decode sRGB at sampling. The
  2D `WORK_FORMAT` is `Rgba16Float`, so the 3D output stays an input texture
  and is never the work target itself. There is no 64-px quantization: size it
  exactly. One `Renderer3D` per slot (`nodeId#paintSlot`), or one shared that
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

## Findings on the former three.js side

- **First-frame `lookAt` inside a group.** The reconciler runs
  `applyTransform` (and so `Object3D.lookAt`) on a new drawable before
  `parent.add`, so on its first frame the aim ignores the parent's transform
  (`reconciler.ts`, `resolveDrawable`). From the second frame on it is right.
- **Cached values outlive their descriptor.** `applyMaterial` writes only the
  keys present, so a cached material keeps an `opacity` (and the latched
  `transparent`) that a later descriptor leaves unset. A same-signature mesh
  that drops `opacity: 0.5` keeps rendering at 0.5. "Optional means absent"
  would want three's default restored.

## Running it

```
sh scripts/build-wasm-r3d.sh      # the crate's own WASM entry (web/pkg-r3d)
cargo test -p ms-render3d         # native: counts, Euler, lookAt, decoder
```
