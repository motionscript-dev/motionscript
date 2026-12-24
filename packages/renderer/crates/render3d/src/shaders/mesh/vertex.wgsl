struct VsIn {
    @location(0) position: vec3<f32>,
    @location(1) normal: vec3<f32>,
    @location(2) uv: vec2<f32>,
    @location(3) color: vec3<f32>,
    @location(4) m0: vec4<f32>,
    @location(5) m1: vec4<f32>,
    @location(6) m2: vec4<f32>,
    @location(7) m3: vec4<f32>,
    @location(8) n0: vec4<f32>,
    @location(9) n1: vec4<f32>,
    @location(10) n2: vec4<f32>,
    @location(11) icolor: vec4<f32>,
};

struct VsOut {
    // Reflectors are drawn a second time over themselves.
    @builtin(position) @invariant clip: vec4<f32>,
    @location(0) world_pos: vec3<f32>,
    @location(1) world_normal: vec3<f32>,
    @location(2) color: vec3<f32>,
    @location(3) uv: vec2<f32>,
    // -mvPosition.z
    @location(4) fog_depth: f32,
    // scale * lineDistance (dashed lines)
    @location(5) line_distance: f32,
    // the vertex and its normal in the mesh's own space (projections and noise)
    @location(12) local_pos: vec3<f32>,
    @location(13) local_normal: vec3<f32>,
    // the model matrix's axis lengths (transmission thickness)
    @location(6) model_scale: vec3<f32>,
};

@vertex
fn vs_main(v: VsIn) -> VsOut {
    let model = mat4x4<f32>(v.m0, v.m1, v.m2, v.m3);
    var out: VsOut;
    var world: vec4<f32>;
    var mv: vec4<f32>;
    var position = v.position;
    var normal = v.normal;
    // @maps
    if (feat(G_HEIGHT)) {
        let d = displaced(v.position, v.normal, v.uv, model);
        position = d.position;
        normal = d.normal;
    }
    // @end
    if (has(F_BILLBOARD)) {
        // three's sprite.glsl: a quad facing the camera, scaled by the model's axes.
        mv = frame.view * model * vec4<f32>(0.0, 0.0, 0.0, 1.0);
        var scale = vec2<f32>(length(v.m0.xyz), length(v.m1.xyz));
        if (!has(F_SIZE_ATTENUATION) && frame.camera.w < 0.5) {
            scale = scale * -mv.z;
        }
        let corner = v.position.xy * scale;
        let turn = vec2<f32>(cos(draw.pbr.w), sin(draw.pbr.w));
        mv = vec4<f32>(mv.xy + vec2<f32>(corner.x * turn.x - corner.y * turn.y, corner.x * turn.y + corner.y * turn.x), mv.z, mv.w);
        world = vec4<f32>((model * vec4<f32>(0.0, 0.0, 0.0, 1.0)).xyz, 1.0);
    } else {
        world = model * vec4<f32>(position, 1.0);
        mv = frame.view * world;
    }
    out.clip = frame.proj * mv;
    if (has(F_POINTS)) {
        // points.glsl: a gl_PointSize square, attenuated by scale / -z.
        var size = draw.pbr.w;
        if (has(F_SIZE_ATTENUATION) && frame.camera.w < 0.5) {
            size = size * (frame.viewport.y * 0.5) / -mv.z;
        }
        out.clip = vec4<f32>(out.clip.xy + v.uv * size * 2.0 * frame.viewport.zw * out.clip.w, out.clip.zw);
    }
    out.world_pos = world.xyz;
    var n = mat3x3<f32>(v.n0.xyz, v.n1.xyz, v.n2.xyz) * normal;
    if (has(F_FLIP_SIDED)) {
        n = -n;
    }
    out.world_normal = n;
    var c = vec3<f32>(1.0);
    if (has(F_VERTEX_COLORS)) {
        c = v.color;
    }
    if (has(F_INSTANCE_COLOR)) {
        c = c * v.icolor.rgb;
    }
    out.color = c;
    out.uv = v.uv;
    out.fog_depth = -mv.z;
    // Line geometry carries its distance in normal.x (renderer.rs).
    out.line_distance = draw.layer2.w * v.normal.x;
    out.local_pos = position;
    out.local_normal = v.normal;
    out.model_scale = vec3<f32>(length(v.m0.xyz), length(v.m1.xyz), length(v.m2.xyz));
    return out;
}

// A fullscreen triangle for an environment `background` (uniform, so one
// colour; three draws it first, without depth).
@vertex
fn vs_background(@builtin(vertex_index) i: u32) -> VsOut {
    let p = vec2<f32>(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0;
    var out: VsOut;
    out.clip = vec4<f32>(p, 1.0, 1.0);
    out.world_pos = vec3<f32>(0.0);
    out.world_normal = vec3<f32>(0.0, 0.0, 1.0);
    out.color = vec3<f32>(1.0);
    out.uv = vec2<f32>(0.0);
    out.fog_depth = 0.0;
    out.line_distance = 0.0;
    out.local_pos = vec3<f32>(0.0);
    out.local_normal = vec3<f32>(0.0, 0.0, 1.0);
    out.model_scale = vec3<f32>(1.0);
    return out;
}

// @maps
// ─── Displacement (vertex) ──────────────────────────────────────────────────

struct Displaced {
    position: vec3<f32>,
    normal: vec3<f32>,
};

// A noise bends the normal by its own gradient too; a picture leaves it to the normal map.
fn displaced(p: vec3<f32>, normal: vec3<f32>, uv: vec2<f32>, model: mat4x4<f32>) -> Displaced {
    let len = length(normal);
    let n = select(vec3<f32>(0.0), normal / len, len > 0.0);
    var h: f32;
    var bent = normal;
    if (feat(G_NOISE << 3u)) {
        let k = pattern(3u, p);
        h = k.x;
        let g = k.yzw * draw.disp.x;
        bent = select(normal, normalize(n - (g - n * dot(n, g))) * len, len > 0.0);
    } else {
        let world = has(F_WORLD);
        let q = spot_at(uv, select(p, (model * vec4<f32>(p, 1.0)).xyz, world), select(normal, (model * vec4<f32>(normal, 0.0)).xyz, world));
        if (has(F_PROJECTED)) {
            h = height_at(q.x) * q.w.x + height_at(q.y) * q.w.y + height_at(q.z) * q.w.z;
        } else {
            h = height_at(q.uv);
        }
    }
    return Displaced(p + n * (h * draw.disp.x + draw.disp.y), bent);
}

fn height_at(uv: vec2<f32>) -> f32 {
    return textureSampleLevel(height_tex, height_sampler, flipped(S_HEIGHT, uv), 0.0).x;
}

struct DisplacedShadowU {
    view_proj: mat4x4<f32>,
};
@group(3) @binding(0) var<uniform> displaced_shadow: DisplacedShadowU;

// The shadow pass of a displaced mesh: the same vertices the main pass draws.
@vertex
fn vs_displaced_shadow(v: VsIn) -> @builtin(position) vec4<f32> {
    let model = mat4x4<f32>(v.m0, v.m1, v.m2, v.m3);
    return displaced_shadow.view_proj * model * vec4<f32>(displaced(v.position, v.normal, v.uv, model).position, 1.0);
}
// @end
