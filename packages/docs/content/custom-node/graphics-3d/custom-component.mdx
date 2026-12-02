---
sidebar_position: 9
---

# A custom 3D component

A shader is worth most as a component: one node a document can place, with a few entries a timeline can animate. This page builds one, an ocean, start to finish.

A custom 3D component has three parts:

1. **`key`**, the type a document names.
2. **`state`**, its entries. Each is animatable and shows up in a host's inspector.
3. **`render`**, which records what it draws.

## The shader

Waves are a sum of sines. `vertex` moves the plane's vertices with the first few; `shade` takes all of them again per pixel for the normal, then mixes what is below the water with what is above it.

```ts
import { Graphics3D, Mat, Types, component3d } from '@motionscript/sdk/v1';

const OCEAN = `
struct Params { deep: vec4f, shallow: vec4f, height: f32, choppy: f32 }

// A plane lies in local XY and faces +z, so height is z.
fn waves(p: vec2f, t: f32, count: i32, fade: f32) -> vec3f {
  var out = vec3f(0.0);
  var f = 0.18; var a = u.height; var k = normalize(vec2f(1.0, 0.3));
  for (var i = 0; i < count; i++) {
    let amp = a * select(1.0, fade, i > 3);          // ripples fade with distance, so they don't alias
    let ph = dot(k, p) * f + t * sqrt(9.8 * f);
    out += vec3f(k * amp * u.choppy * cos(ph), amp * sin(ph));
    f *= 1.85; a *= 0.52; k = mat2x2f(0.8, 0.6, -0.6, 0.8) * k;
  }
  return out;
}

fn vertex(in: VertexIn) -> Vertex {
  var v = new_vertex(in);
  v.position += waves(in.position.xy, in.time, 4, 1.0);
  return v;
}

fn shade(in: SurfaceIn) -> vec4f {
  let e = 0.05;
  let p = in.local.xy;
  let fade = exp(-in.depth * 0.015);
  let w = waves(p, in.time, 8, fade);
  let dx = vec3f(e, 0.0, 0.0) + waves(p + vec2f(e, 0.0), in.time, 8, fade) - w;
  let dy = vec3f(0.0, e, 0.0) + waves(p + vec2f(0.0, e), in.time, 8, fade) - w;
  let n = world_normal(cross(dx, dy));

  let bent = in.screen + view_normal(n).xy * 0.05;
  let at = select(in.screen, bent, scene_depth(bent) > in.depth);   // never smear the hull into the water
  let water = max(scene_depth(at) - in.depth, 0.0);
  let body = mix(to_linear(u.shallow.rgb), to_linear(u.deep.rgb), 1.0 - exp(-water * 0.3));
  let below = mix(body, scene_color(at), exp(-water * vec3f(0.5, 0.2, 0.15)));

  let m = reflection(bent);
  let above = mix(sky_light(reflect(-in.view, n), 0.05), m.rgb, m.a);
  let sun = main_light(in);
  let h = normalize(sun.direction + in.view);
  let glint = sun.color * sun.shadow * pow(max(dot(n, h), 0.0), 400.0) * 8.0;
  return vec4f(mix(below, above, fresnel(dot(n, in.view), 0.02)) + glint, 1.0);
}`;
```

## The component

```ts
export const OceanWater = component3d({
  key: 'oceanWater',
  state: {
    deep: Types.color('#06364a'),
    shallow: Types.color('#3fa7a0'),
    height: Types.number(0.25, { min: 0, max: 2, step: 0.01 }),
    choppy: Types.number(0.6, { min: 0, max: 1, step: 0.01 }),
  },
  render: (ctx, s) => ctx.draw(new Graphics3D().plane({
    width: 400, height: 400, segments: 256, rotation: [-90, 0, 0],
    material: Mat.shader(OCEAN, {
      uniforms: { deep: s.deep, shallow: s.shallow, height: s.height, choppy: s.choppy },
      mirror: true, reach: 4,
    }),
  })),
});
```

A colour entry reads as four numbers in sRGB, which is why the shader converts it with `to_linear`. The plane stands in local XY, so `rotation: [-90, 0, 0]` lays it flat. `reach` covers the tallest wave, and `mirror` fills `reflection`.

## Using it

Hand the component to the engine, and name it in a document:

```ts
const engine = await createBrowserEngine({ nodes: [OceanWater] });
```

```ts
export default {
  kind: 'composition',
  nodes: [
    { id: 'view', type: 'canvas3d', parentId: null, layerOrder: 0,
      props: { orbit: 70, elevation: 9, zoom: 14, lights: [{ type: 'sun', intensity: 2.4, orbit: 40, elevation: 18 }] } },
    { id: 'sea', type: 'oceanWater', parentId: 'view', layerOrder: 0, props: { height: 0.1 } },
  ],
  commands: [
    { id: 'storm', type: 'to', targetId: 'sea', at: 2, duration: 4, args: { height: 0.9, choppy: 0.9, deep: '#0b1f2a' } },
  ],
};
```

Four entries, all of them animatable, and no clock in the component: the waves move by `in.time`, the node's own.

## Making it yours

* **Give it only the entries someone will set.** A number nobody changes is a constant in the source.
* **Keep the source at module scope**, and every changing value in a uniform.
* **Sizes and segments are setup.** Tweening a geometry's parameters rebuilds it every frame; scale the node instead.
* **A shader that keeps state** is a [simulation](./shaders#simulations), drawn from the same `render`.
* **Draw as much as you like.** One `Graphics3D` takes any number of meshes, particles and volumes, so a boat, its wake and its spray can be one component.
* **Add commands** where a plain `to` is not enough. See [Commands](../commands).
