/** The ocean and sky of the docs' worked example (`custom-node/graphics-3d/custom-component`). */
export const OCEAN = `struct Params { deep: vec4f, shallow: vec4f, height: f32, choppy: f32 }

// A plane lies in local XY and faces +z, so height is z.
fn waves(p: vec2f, t: f32, count: i32, fade: f32) -> vec3f {
  var out = vec3f(0.0);
  var f = 0.18; var a = u.height; var k = normalize(vec2f(1.0, 0.3));
  for (var i = 0; i < count; i++) {
    let amp = a * select(1.0, fade, i > 3);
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
  let at = select(in.screen, bent, scene_depth(bent) > in.depth);
  let water = max(scene_depth(at) - in.depth, 0.0);
  let body = mix(to_linear(u.shallow.rgb), to_linear(u.deep.rgb), 1.0 - exp(-water * 0.3));
  let below = mix(body, scene_color(at), exp(-water * vec3f(0.5, 0.2, 0.15)));

  let m = reflection(bent);
  let above = mix(sky_light(reflect(-in.view, n), 0.05), m.rgb, m.a);
  let sun = main_light(in);
  let h = normalize(sun.direction + in.view);
  let glint = sun.color * sun.shadow * pow(max(dot(n, h), 0.0), 400.0) * 8.0;
  return vec4f(mix(below, above, fresnel(dot(n, in.view), 0.02)) + glint, 1.0);
}
`;

export const SKY = `struct Params { sun: vec3f, haze: vec3f }
fn sky(dir: vec3f) -> vec3f {
  let s = max(dot(dir, normalize(u.sun)), 0.0);
  let glow = pow(s, 300.0) * 6.0 + pow(s, 12.0) * 0.25;
  return mix(u.haze, vec3f(0.10, 0.28, 0.55), sqrt(max(dir.y, 0.0))) + glow * vec3f(1.0, 0.85, 0.6);
}
`;
