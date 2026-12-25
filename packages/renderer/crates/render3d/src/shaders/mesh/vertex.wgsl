struct VsIn {
    @location(0) position: vec3<f32>,
    @location(1) normal: vec3<f32>,
    @location(2) uv: vec2<f32>,
    // and how far the flat triangles here lie under the round shape their normals say they stand for
    @location(3) color: vec4<f32>,
    @location(4) m0: vec4<f32>,
    @location(5) m1: vec4<f32>,
    @location(6) m2: vec4<f32>,
    @location(7) m3: vec4<f32>,
    @location(8) n0: vec4<f32>,
    @location(9) n1: vec4<f32>,
    @location(10) n2: vec4<f32>,
    @location(11) icolor: vec4<f32>,
    // how the uvs lie on the mesh (`charts::Lay`), where the material asks: metres in a unit of u and v and how far they
    // go around once (0 open); the way u runs, and which side of it v is on
    @location(12) lay: vec4<f32>,
    @location(13) tangent: vec4<f32>,
    // how curved the mesh is here, and how thick (`within::Within`), where light gets into it
    @location(14) body: vec2<f32>,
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
    // of a line, scale * lineDistance (dashes); of a mesh, how far its flat triangles lie under the round shape they stand for
    @location(5) off_true: f32,
    // the vertex in the mesh's own metres, and its normal (projections and noise)
    @location(12) local_pos: vec3<f32>,
    @location(13) local_normal: vec3<f32>,
    // @maps
    // where its pictures lie: its uv, in metres where they have a size
    @location(14) place_uv: vec2<f32>,
    // the way u runs, in the world, and which side of it v is on
    @location(15) tangent: vec4<f32>,
    // `VsIn.body`, in metres
    @location(8) body: vec2<f32>,
    // @end
    // the model matrix's axis lengths (transmission thickness)
    @location(6) model_scale: vec3<f32>,
};

@vertex
fn vs_main(v: VsIn) -> VsOut {
    return seen_vertex(v);
}

fn seen_vertex(v: VsIn) -> VsOut {
    let model = mat4x4<f32>(v.m0, v.m1, v.m2, v.m3);
    var out: VsOut;
    var world: vec4<f32>;
    var mv: vec4<f32>;
    var position = v.position;
    var normal = v.normal;
    // @maps
    if (feat(G_HEIGHT)) {
        let d = displaced(v.position, v.normal, laid_uv(v.uv, v.lay), model);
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
        out.clip = vec4<f32>(out.clip.xy + v.uv * size * 2.0 * frame.viewport.zw * frame.wide.zw * out.clip.w, out.clip.zw);
    }
    out.world_pos = world.xyz;
    var n = mat3x3<f32>(v.n0.xyz, v.n1.xyz, v.n2.xyz) * normal;
    if (has(F_FLIP_SIDED)) {
        n = -n;
    }
    out.world_normal = n;
    var c = vec3<f32>(1.0);
    if (has(F_VERTEX_COLORS)) {
        c = v.color.rgb;
    }
    if (has(F_INSTANCE_COLOR)) {
        c = c * v.icolor.rgb;
    }
    out.color = c;
    out.uv = v.uv;
    out.fog_depth = -mv.z;
    out.local_pos = position * draw.unit.xyz;
    out.local_normal = v.normal;
    // @maps
    out.place_uv = laid_uv(v.uv, v.lay);
    let axes = mat3x3<f32>(v.m0.xyz, v.m1.xyz, v.m2.xyz);
    let across = axes * cross(v.normal, v.tangent.xyz) * v.tangent.w;
    out.tangent = vec4<f32>(axes * v.tangent.xyz, select(1.0, -1.0, dot(cross(n, axes * v.tangent.xyz), across) < 0.0));
    // @end
    out.model_scale = vec3<f32>(length(v.m0.xyz), length(v.m1.xyz), length(v.m2.xyz));
    // @maps
    let along = length(axes * v.normal);
    out.body = vec2<f32>(v.body.x * 3.0 / max(out.model_scale.x + out.model_scale.y + out.model_scale.z, 1e-12), select(v.body.y * along, v.body.y, v.body.y < 0.0));
    // @end
    // Line geometry carries its distance in normal.x (renderer.rs).
    out.off_true = draw.layer2.w * v.normal.x + draw.unit.w * v.color.w * max(out.model_scale.x, max(out.model_scale.y, out.model_scale.z));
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
    out.off_true = 0.0;
    out.local_pos = vec3<f32>(0.0);
    out.local_normal = vec3<f32>(0.0, 0.0, 1.0);
    // @maps
    out.place_uv = vec2<f32>(0.0);
    out.tangent = vec4<f32>(0.0);
    out.body = vec2<f32>(0.0);
    // @end
    out.model_scale = vec3<f32>(1.0);
    return out;
}

// @maps
// ─── Where the pictures lie (vertex) ────────────────────────────────────────

// How far a tile may be stretched for a whole number of them to close around a shape: enough for any that is at most
// one and a half times around it, where a seam would be seen before the stretch.
const MOST_STRETCH: f32 = 0.5;

// `uv` in metres on the surface where the pictures have a size, and stretched a little where it closes on itself, so
// that a whole number of tiles goes around and shows no seam. How far around it is counts in tiles, whichever way they
// are turned, so turning them never changes how many there are.
fn laid_uv(uv: vec2<f32>, lay: vec4<f32>) -> vec2<f32> {
    if (!has(F_METRES)) {
        return uv;
    }
    let around = lay.zw * lay.xy * vec2<f32>(length(vec2<f32>(draw.map0.x, draw.map1.x)), length(vec2<f32>(draw.map0.y, draw.map1.y)));
    let tiles = round(around);
    let stretch = tiles / max(around, vec2<f32>(1e-6));
    let closes = (tiles >= vec2<f32>(1.0)) & (abs(stretch - 1.0) <= vec2<f32>(MOST_STRETCH));
    return uv * select(vec2<f32>(1.0), lay.xy * select(vec2<f32>(1.0), stretch, closes), lay.xy > vec2<f32>(0.0));
}

// ─── Displacement (vertex) ──────────────────────────────────────────────────

struct Displaced {
    position: vec3<f32>,
    normal: vec3<f32>,
};

// A noise bends the normal by its own gradient too; a picture leaves it to the normal map.
fn displaced(p: vec3<f32>, normal: vec3<f32>, uv: vec2<f32>, model: mat4x4<f32>) -> Displaced {
    // In metres, as everything in it is; the mesh may count in others.
    let unit = draw.unit.xyz;
    let len = length(normal / unit);
    let n = select(vec3<f32>(0.0), normal / unit / len, len > 0.0);
    var h: f32;
    var bent = normal;
    if (feat(G_NOISE << 3u)) {
        let k = pattern(3u, p * unit);
        h = k.x;
        let g = k.yzw * draw.disp.x;
        bent = select(normal, normalize(n - (g - n * dot(n, g))) * unit * len, len > 0.0);
    } else {
        let world = has(F_WORLD);
        let q = spot_at(uv, select(p * unit, (model * vec4<f32>(p, 1.0)).xyz, world), select(normal, (model * vec4<f32>(normal, 0.0)).xyz, world));
        if (has(F_PROJECTED)) {
            h = height_at(q.x) * q.w.x + height_at(q.y) * q.w.y + height_at(q.z) * q.w.z;
        } else {
            h = height_at(q.uv);
        }
    }
    return Displaced(p + n * (h * draw.disp.x + draw.disp.y) / unit, bent);
}

fn height_at(uv: vec2<f32>) -> f32 {
    return textureSampleLevel(height_tex, height_sampler, flipped(S_HEIGHT, uv), 0.0).x;
}

struct DressedShadowU {
    view_proj: mat4x4<f32>,
};
@group(3) @binding(0) var<uniform> dressed_shadow: DressedShadowU;

// The shadow pass of a mesh its heights move, or that is cut out: the same vertices the main pass draws.
@vertex
fn vs_dressed_shadow(v: VsIn) -> VsOut {
    var out = seen_vertex(v);
    out.clip = onto_map(dressed_shadow.view_proj, vec4<f32>(out.world_pos, 1.0));
    return out;
}

@fragment
fn fs_cut_shadow(in: VsOut) {
    if (base_color(in).a < draw.pbr.z) {
        discard;
    }
}
// @end
