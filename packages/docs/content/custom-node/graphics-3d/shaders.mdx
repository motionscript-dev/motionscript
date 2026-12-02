---
sidebar_position: 8
---

# Shaders

When no [material](./materials) says what you mean, write the surface yourself. Every builder here takes WGSL source, the language of WebGPU, and the same three kinds of input:

```ts
import { Graphics3D, Mat } from '@motionscript/sdk/v1';

Mat.shader(SOURCE, {
  uniforms: { amount: 0.4, tint: [1, 0.3, 0.2, 1], lit: true },
  textures: { foam: 'foam.png' },
  buffers: { drops: rain.buffers.drops },
});
```

| Input | Values | Read in WGSL as |
|---|---|---|
| `uniforms` | numbers, booleans (`1` or `0`), lists of numbers | `u.amount`, declared in `struct Params` |
| `textures` | an image, a `Tex` descriptor, a program's grid | `sample_foam(uv)`, `load_foam(at)`, `size_foam()` |
| `buffers` | a program's buffer | the array `drops[i]` |

Names start with a lowercase letter and hold letters and digits only; a name that does not throws when the descriptor is built. A shader reads at most 8 textures and 7 buffers. You never write `@group` or `@binding`.

Keep the source in a constant: it is what the shader is compiled under, so a source built per frame compiles per frame. Put what changes in a uniform. Uniform values are free to animate, and everything else about a descriptor may be rebuilt every frame: the renderer knows a shader by its source.

`{ uniforms: { ...s } }` hands over a component's whole state. What is not a number, a boolean or a list of numbers is left out, with a warning in development when the shader names it.

## Surfaces

`Mat.shader` is a material. The entry function you define decides what kind:

| Entry | What it gives you |
|---|---|
| `fn surface(in: SurfaceIn) -> Surface` | A lit surface. Lights, shadows, fog and tone mapping apply. `s.normal` is in world space |
| `fn shade(in: SurfaceIn) -> vec4f` | The final colour, linear and HDR. Fog and tone mapping still apply |
| `fn vertex(in: VertexIn) -> Vertex` | Moves vertices, in the mesh's own space, beside either of the above or alone. Shadows follow |

```ts
const RUST = `
struct Params { amount: f32 }

fn surface(in: SurfaceIn) -> Surface {
  var s = new_surface(in);
  let m = smoothstep(0.4, 0.6, fbm(in.world.xz * 2.0) * u.amount);
  s.color = mix(vec3f(0.5), vec3f(0.35, 0.12, 0.04), m);
  s.roughness = mix(0.2, 0.9, m);
  s.metalness = 1.0 - m;
  return s;
}`;

new Graphics3D().sphere({ radius: 1, material: Mat.shader(RUST, { uniforms: { amount: 0.8 } }) });
```

`SurfaceIn` holds `world`, `local` (before `vertex` moved it), `normal`, `view` (toward the camera), `uv`, `color`, `screen` (0 to 1), `depth` (distance from the camera along its axis), `time` and `instance`. `VertexIn` holds `position`, `normal`, `uv`, `color`, `time`, `instance` and `vertex`.

Start from `new_surface(in)` and `new_vertex(in)` and change what you need.

`time` is the node's own clock: seconds since its span began. It is the same whether a frame is played, scrubbed or exported, and `render` need not read `ctx.time` for it.

These functions are there to call:

| Function | Gives |
|---|---|
| `main_light(in)` | The scene's main light at this point: `direction`, `color`, `shadow` |
| `light_at(world)`, `shadow_at(world)` | All the light arriving at a point, and how much of the main light reaches it |
| `sky_light(dir, roughness)` | The environment's light from a direction |
| `world_normal(n)`, `view_normal(n)` | A direction from the mesh's space to the world's; from the world's to the camera's |
| `camera_position()`, `to_screen(world)`, `viewport()` | Where the camera is; where a point lands; the size in pixels |
| `scene_color(uv)`, `scene_depth(uv)` | The opaque scene behind, and how far away it is |
| `reflection(uv)` | What a mirror sees, with `mirror: true`. Alpha is how much is covered |
| `to_linear(c)`, `to_srgb(c)` | Colour conversion. Colour entries arrive in sRGB; shade in linear |
| `hash`, `noise`, `fbm`, `voronoi`, `curl`, `fresnel`, `rotate`, `palette`, `sd_sphere`, `sd_box`, `smin` | A small library. A function of yours with the same name wins |

Two options go with them. `mirror: true` draws the scene reflected in the mesh's own plane, one plane per scene. `reach` is how far `vertex` may move a point, which keeps a displaced mesh from being culled. The [common material fields](./materials#common-fields) work as they do on any material.

## Skies

```ts
const SKY = `
struct Params { sun: vec3f, haze: vec3f }

fn sky(dir: vec3f) -> vec3f {
  let glow = pow(max(dot(dir, normalize(u.sun)), 0.0), 600.0) * 20.0;
  return mix(u.haze, vec3f(0.10, 0.28, 0.55), sqrt(max(dir.y, 0.0))) + glow;
}`;

export const Dawn = component3d({
  key: 'dawn-sky',
  render: (ctx) => ctx.environment(Env.shader(SKY, {
    uniforms: { sun: [0.4, 0.2, 0.6], haze: [0.8, 0.8, 0.78] },
    background: true,
  })),
});
```

Lit materials reflect it, `sky_light` reads it, and `background: true` draws it behind the scene. `intensity` scales the light it gives. `Env.studio()` is the generated studio.

## Post passes

A pass over the finished frame, in linear HDR before tone mapping:

```ts
const LENS = `
struct Params { amount: f32 }

fn post(in: PostIn) -> vec4f {
  let d = length(in.uv - 0.5);
  return vec4f(in.color.rgb * (1.0 - d * d * u.amount), in.color.a);
}`;

Canvas3D({ post: [Post.bloom({ threshold: 1, strength: 0.6 }), Post.shader(LENS, { uniforms: { amount: 1.2 } })] });
```

`PostIn` holds `uv`, `pixel`, `size`, `time` and `color`, the pass before. `scene_color` and `scene_depth` work here too.

## Textures and buffers

A texture or a buffer can be computed on the GPU, one function per pixel or per element:

```ts
const foam = Tex.shader(`
fn texel(in: TexelIn) -> vec4f { return vec4f(vec3f(voronoi(in.uv * 8.0).x), 1.0); }`,
{ width: 512, height: 512, wrapS: 'repeat', wrapT: 'repeat' });

const sparks = Buf.compute(`
struct Element { position: vec3f, size: f32 }
fn element(i: u32, time: f32) -> Element {
  let a = f32(i) * 2.399963;
  return Element(vec3f(cos(a), fract(time * 0.2 + f32(i) * 0.013) * 3.0, sin(a)) * 2.0, 0.02);
}`, { count: 20_000 });
```

`TexelIn` holds `uv`, `pixel`, `size` and `time`. Each takes `uniforms`, `textures` and `buffers` of its own. What comes back is handed to a shader's `textures` or `buffers`.

## Programs

`Gpu.program` is the full form: real compute, with resources you name and kernels that run in order, every frame.

```ts
const erode = Gpu.program({
  types: `struct Cell { height: f32, water: f32 }`,
  buffers: {
    cells: Gpu.buffer({ type: 'Cell', count: 512 * 512 }),
    heads: Gpu.buffer({ type: 'atomic<u32>', count: 4096 }),
  },
  textures: { relief: Gpu.grid([512, 512]) },
  passes: [
    Gpu.kernel(INIT, { over: 'cells' }),
    Gpu.kernel(WEAR, { over: 'cells', repeat: 60 }),
    Gpu.kernel(BAKE, { over: 'relief' }),
  ],
});

new Graphics3D().plane({
  width: 20, height: 20, segments: 256,
  material: Mat.shader(TERRAIN, { textures: { relief: erode.textures.relief } }),
});
```

```wgsl
@compute @workgroup_size(64)
fn wear(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  atomicAdd(&heads[i % 4096u], 1u);
  cells[i].water = cells[i].water * 0.99 + prev_cells[i].height * 0.01;
}
```

* **`types`** declares structs every pass sees. `Gpu.buffer({ type, count, init? })` is an array of one; it starts at zero, or at `init`. `Gpu.grid([w, h])` or `[w, h, d]` is a texture, `rgba16float` unless `format` says otherwise.
* **`over`** runs a kernel once per element or texel of a resource, or over `[x, y, z]` workgroups. `repeat` runs it again. A kernel over a resource stops at its end by itself; one that uses a barrier checks for itself (`clock.over` is where it ends), since all of a workgroup must reach the barrier.
* **A kernel reads and writes by name**: `cells[i]`, `load_relief(at)`, `store_relief(at, value)`, `size_relief()`. `prev_cells` is the copy the last pass left, for reading while you write. `clock` has `time`, `dt`, `index`, `seed` and `over`.
* **`inputs`** are textures and buffers the program reads and does not own, another program's included.
* **`program.buffers.cells`** and **`program.textures.relief`** are what you hand on.
* **`Gpu.draw(source, { count, targets })`** is a pass with your own `@vertex` and `@fragment` functions, drawn into grids of the program. It also takes `depth`, `blend`, `indirect` and `topology`.

A program is a value like any other descriptor. The renderer knows it by everything but its uniform values and by the node that drew it, so building it inside `render` costs nothing extra and keeps its state.

## Particles and GPU geometry

`particles` draws copies of one geometry, a quad unless you give one, placed by the material's `vertex` from a buffer:

```ts
const GLOW = `
fn vertex(in: VertexIn) -> Vertex {
  var v = new_vertex(in);
  v.position = billboard(in.position, agents[in.instance].position, agents[in.instance].size);
  return v;
}
fn shade(in: SurfaceIn) -> vec4f {
  let d = max(1.0 - length(in.uv - 0.5) * 2.0, 0.0);
  return vec4f(vec3f(1.0, 0.6, 0.2) * d * d, d);
}`;

new Graphics3D().particles({
  count: 20_000, from: sparks, sort: 'depth', soft: 0.4,
  material: Mat.shader(GLOW, { buffers: { agents: sparks }, blend: 'additive' }),
});
```

`billboard(corner, center, size)` turns a quad's corner to face the camera. `sort: 'depth'` draws far to near, `soft` fades a particle into what it passes behind (either makes the material a blended one), and `indirect` takes the count from a buffer.

`Geo.gpu` draws triangles a program computed, such as marching cubes, hair or grass. Its vertices are a buffer whose struct has `position: vec3f` and, if you like, `normal: vec3f` and `uv: vec2f`:

```ts
new Graphics3D().mesh(
  Geo.gpu({ vertices: surf.buffers.verts, indices: surf.buffers.tris, indirect: surf.buffers.args }),
  Mat.standard({ color: '#8fb3a5' }),
);
```

## Simulations

`Gpu.sim` is a program that carries its state from step to step, and that you can scrub. The state at a time is the replay from the first step, so it depends on the document and the time alone, whether you played there, jumped there or scrubbed back.

```ts
const SMOKE = Gpu.sim({
  step: 1 / 60, checkpoint: 2,
  textures: {
    vel: Gpu.grid([96, 128, 96]), dye: Gpu.grid([96, 128, 96]),
    div: Gpu.grid([96, 128, 96]), prs: Gpu.grid([96, 128, 96]),
  },
  uniforms: { source: [0, 0.1, 0], buoyancy: 1.5 },
  passes: [
    Gpu.kernel(ADVECT, { over: 'vel' }), Gpu.kernel(EMIT, { over: 'dye' }), Gpu.kernel(DIVERGE, { over: 'div' }),
    Gpu.kernel(JACOBI, { over: 'prs', repeat: 40 }), Gpu.kernel(PROJECT, { over: 'vel' }),
  ],
});
```

```wgsl
struct Params { source: vec3f, buoyancy: f32 }

@compute @workgroup_size(4, 4, 4)
fn advect(@builtin(global_invocation_id) id: vec3u) {
  let size = vec3f(size_vel());
  let here = vec3f(id) + 0.5;
  let back = here - load_vel(id).xyz * clock.dt;
  store_vel(id, sample_vel(back / size));
}
```

* **`step`** is the simulated seconds of one run of `passes`. **`checkpoint`** is how often, in simulated seconds, a state is kept to seek from. **`init`** runs once, before the first step. **`seed`** is `clock.seed`.
* **A simulation starts when its node does**, at the start of the node's span.
* **Animated uniforms are each step's own.** Tween `buoyancy` and every step runs with the value the timeline had at that step, between frames too. A uniform nothing drives costs nothing extra; a driven one has its earlier frames evaluated once, the first time a frame needs them.
* **Two simulations alike in everything but uniforms, in one node, are one.** Give one of them another `seed`, or a node of its own.

Two GPUs may differ slightly in the last digits of a long simulation. A still and an export on one machine agree.

## Volumes and air

`volume` is a box of lit, shadowed air, and `Mat.volume` says what fills it:

```ts
const PUFF = `
struct Params { density: f32 }

fn medium(in: VolumeIn) -> Medium {
  var m = new_medium(in);
  m.density = sample_dye(in.uvw).x * u.density;
  m.albedo = vec3f(0.9);
  return m;
}`;

new Graphics3D().volume({
  width: 8, height: 10, depth: 8,
  material: Mat.volume(PUFF, { uniforms: { density: 3 }, textures: { dye: SMOKE.textures.dye }, steps: 64 }),
});
```

`VolumeIn` holds `world`, `local`, `uvw` (0 to 1 across the box) and `time`. `Medium` takes `density`, `albedo`, `emission` and `anisotropy` (`-1` scatters back, `1` forward). `steps` (default `64`) is how finely it is marched.

`Fog.volume` is the same for the whole scene's air:

```ts
ctx.fog(Fog.volume(HAZE, { uniforms: { thickness: 0.02 }, steps: 48, reach: 200 }));
```

`reach` (default `200`) is how far from the camera it is marched.

## When a shader is wrong

A shader that does not compile draws nothing and is reported as a render issue naming the node and the line. A uniform `struct Params` declares and you do not give reads as `0` and is reported too. A mistake the descriptor can see, such as a bad name, a ninth texture or a kernel over a resource that is not there, throws where you build it.
