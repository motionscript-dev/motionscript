struct VsIn {
    @location(0) position: vec3<f32>,
    @location(1) normal: vec3<f32>,
    @location(2) uv: vec2<f32>,
    // and how far the flat triangles here lie under the round shape their normals say they stand for; below 0, the mesh has
    // second uvs, in y and z (`colors` in renderer/meshes.rs)
    @location(3) color: vec4<f32>,
    @location(4) m0: vec4<f32>,
    @location(5) m1: vec4<f32>,
    @location(6) m2: vec4<f32>,
    @location(7) m3: vec4<f32>,
    // and which copy it is
    @location(11) icolor: vec4<f32>,
    // how the uvs lie on the mesh (`charts::Lay`), where the material asks: metres in a unit of u and v and how far they
    // go around once (0 open); the way u runs, and which side of it v is on
    @location(12) lay: vec4<f32>,
    @location(13) tangent: vec4<f32>,
    // how curved the mesh is here, and how thick, where light gets into it; which way it faced and where it was before it moved
    // (`within::Within`)
    @location(14) body: vec4<f32>,
    @location(15) still: vec3<f32>,
};

struct VsOut {
    // Reflectors are drawn a second time over themselves.
    @builtin(position) @invariant clip: vec4<f32>,
    @location(0) world_pos: vec3<f32>,
    @location(1) world_normal: vec3<f32>,
    @location(2) @interpolate(perspective, centroid) color: vec3<f32>,
    @location(3) uv: vec2<f32>,
    // -mvPosition.z; of a line, scale * lineDistance (dashes), of a mesh, how far its flat triangles lie under the round shape they stand for;
    // then, where `SECOND`, its second uv, or its only one
    @location(4) depth_and_off: vec4<f32>,
    // the vertex in the mesh's own metres, and its normal (projections and noise)
    @location(12) local_pos: vec3<f32>,
    @location(13) local_normal: vec3<f32>,
    // @maps
    // where its pictures lie: its uv, in metres where they have a size; and how far across the view it was moved to be wider (`stood_aside`)
    @location(14) place: vec3<f32>,
    // the way u runs, in the world, and which side of it v is on
    @location(15) tangent: vec4<f32>,
    // the first two of `VsIn.body`, in metres; then what `felt` has first, of creases
    @location(8) body: vec4<f32>,
    // how sharply the mesh folds around here, out, how far off that is (`all_felt`) and how much a corner
    @location(5) felt: vec3<f32>,
    // in the mesh's own metres, where it was before anything moved it, and which way it faced; last, which of its copies it is
    @location(9) still_pos: vec3<f32>,
    @location(10) still_normal: vec4<f32>,
    // `VsIn.lay`, the same all over a chart
    @location(11) @interpolate(flat) lay: vec4<f32>,
    // @end
    // the model matrix's axis lengths (transmission thickness)
    @location(6) model_scale: vec3<f32>,
};

// The direction `within::octahedral` wrote as two numbers.
fn unfolded(e: vec2<f32>) -> vec3<f32> {
    let n = vec3<f32>(e, 1.0 - abs(e.x) - abs(e.y));
    return vec3<f32>(n.xy - select(vec2<f32>(-1.0), vec2<f32>(1.0), n.xy >= vec2<f32>(0.0)) * max(-n.z, 0.0), n.z);
}

var<private> vertex_here: u32;

@vertex
fn vs_main(v: VsIn, @builtin(vertex_index) vi: u32) -> VsOut {
    vertex_here = vi;
    return seen_vertex(v);
}

// The clusters a view draws (`clusters.wgsl`): of which copy each is, and where its vertices are named.
@group(1) @binding(4) var<storage, read> cluster_slots: array<vec2<u32>>;
@group(1) @binding(5) var<storage, read> cluster_corners: array<u32>;
// what the vertex buffers hold: positions, normals and uvs; colours; and five a copy, or three of a scattered one
@group(1) @binding(6) var<storage, read> cluster_vertices: array<f32>;
@group(1) @binding(7) var<storage, read> cluster_colors: array<vec4<f32>>;
@group(1) @binding(8) var<storage, read> cluster_copies: array<vec4<f32>>;

// @maps
// what `VsIn` has from its `lay` on, six and seven numbers a vertex, or those of one where nothing asks
@group(1) @binding(9) var<storage, read> cluster_lays: array<u32>;
@group(1) @binding(10) var<storage, read> cluster_bodies: array<f32>;
// @end

var<private> copy_here: u32;

// The same mesh from its clusters: `at` is a slot, and in its last eight bits which of the vertices there.
@vertex
fn vs_clusters(@builtin(vertex_index) at: u32) -> VsOut {
    return seen_vertex(cluster_vertex(at));
}

fn cluster_vertex(at: u32) -> VsIn {
    let slot = cluster_slots[at >> 8u];
    vertex_here = cluster_corners[slot.y + (at & 0xffu)];
    copy_here = slot.x;
    let p = vertex_here * 8u;
    var v: VsIn;
    v.position = vec3<f32>(cluster_vertices[p], cluster_vertices[p + 1u], cluster_vertices[p + 2u]);
    v.normal = vec3<f32>(cluster_vertices[p + 3u], cluster_vertices[p + 4u], cluster_vertices[p + 5u]);
    v.uv = vec2<f32>(cluster_vertices[p + 6u], cluster_vertices[p + 7u]);
    v.color = cluster_colors[vertex_here];
    if (COPIES) {
        v.m0 = cluster_copies[copy_here * 3u];
        v.m1 = cluster_copies[copy_here * 3u + 1u];
        v.m2 = cluster_copies[copy_here * 3u + 2u];
    } else {
        let c = copy_here * 5u;
        v.m0 = cluster_copies[c];
        v.m1 = cluster_copies[c + 1u];
        v.m2 = cluster_copies[c + 2u];
        v.m3 = cluster_copies[c + 3u];
        v.icolor = cluster_copies[c + 4u];
    }
    // @maps
    let l = min(vertex_here, arrayLength(&cluster_lays) / 6u - 1u) * 6u;
    v.lay = bitcast<vec4<f32>>(vec4<u32>(cluster_lays[l], cluster_lays[l + 1u], cluster_lays[l + 2u], cluster_lays[l + 3u]));
    v.tangent = vec4<f32>(unpack2x16snorm(cluster_lays[l + 4u]), unpack2x16snorm(cluster_lays[l + 5u]));
    let b = min(vertex_here, arrayLength(&cluster_bodies) / 7u - 1u) * 7u;
    v.body = vec4<f32>(cluster_bodies[b], cluster_bodies[b + 1u], cluster_bodies[b + 2u], cluster_bodies[b + 3u]);
    v.still = vec3<f32>(cluster_bodies[b + 4u], cluster_bodies[b + 5u], cluster_bodies[b + 6u]);
    // @end
    return v;
}

// What turns its normals: its axes' inverse, transposed.
fn normals_of(v: VsIn) -> mat3x3<f32> {
    if (COPIES) {
        return stood_normals;
    }
    let x = cross(v.m1.xyz, v.m2.xyz);
    let room = dot(v.m0.xyz, x);
    return mat3x3<f32>(x, cross(v.m2.xyz, v.m0.xyz), cross(v.m0.xyz, v.m1.xyz)) * select(0.0, 1.0 / room, room != 0.0);
}

fn seen_vertex(raw: VsIn) -> VsOut {
    let v = stood(raw);
    let model = mat4x4<f32>(v.m0, v.m1, v.m2, v.m3);
    var out: VsOut;
    var world: vec4<f32>;
    var mv: vec4<f32>;
    var position = v.position;
    var normal = v.normal;
    // @maps
    if (MOVED && feat(G_HEIGHT)) {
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
        // points.glsl: a gl_PointSize square, attenuated by scale / -z, or in the picture's pixels.
        var size = draw.pbr.w * frame.pixel.xy;
        if (has(F_SIZE_ATTENUATION) && frame.camera.w < 0.5) {
            size *= frame.viewport.y * 0.5 * frame.pixel.w / -mv.z;
        }
        out.clip = vec4<f32>(out.clip.xy + v.uv * size * 2.0 * frame.viewport.zw * frame.wide.zw * out.clip.w, out.clip.zw);
    }
    out.world_pos = world.xyz;
    var n = normals_of(v) * normal;
    if (has(F_FLIP_SIDED)) {
        n = -n;
    }
    out.world_normal = n;
    var c = vec3<f32>(1.0);
    if (has(F_VERTEX_COLORS)) {
        let root = vec3<f32>(floor(v.color.x / 65536.0), floor(v.color.x / 256.0) % 256.0, v.color.x % 256.0) / 255.0;
        c = select(v.color.rgb, root * root, v.color.w < 0.0);
    }
    if (has(F_INSTANCE_COLOR)) {
        c = c * v.icolor.rgb;
    }
    out.color = c;
    out.uv = v.uv;
    out.local_pos = position * draw.unit.xyz;
    out.local_normal = v.normal;
    // @maps
    out.place = vec3<f32>(laid_uv(v.uv, v.lay), stood_aside);
    out.lay = v.lay;
    let axes = mat3x3<f32>(v.m0.xyz, v.m1.xyz, v.m2.xyz);
    let across = axes * cross(v.normal, v.tangent.xyz) * v.tangent.w;
    out.tangent = vec4<f32>(axes * v.tangent.xyz, select(1.0, -1.0, dot(cross(n, axes * v.tangent.xyz), across) < 0.0));
    // @end
    let scale = vec3<f32>(length(v.m0.xyz), length(v.m1.xyz), length(v.m2.xyz));
    out.model_scale = scale;
    // @maps
    let along = length(axes * v.normal);
    out.body = vec4<f32>(v.body.x * 3.0 / max(scale.x + scale.y + scale.z, 1e-12), select(v.body.y * along, v.body.y, v.body.y < 0.0), 0.0, 0.0);
    let moves = v.body.z <= 1.5;
    out.still_pos = select(raw.position, v.still, moves) * draw.unit.xyz;
    out.still_normal = vec4<f32>(select(raw.normal, unfolded(v.body.zw), moves), select(v.icolor.w, raw.m2.w * 977.0, COPIES));
    if (WORN) {
        // As one that doesn't know, where nobody asked.
        var f = vec4<u32>(0u, UNKNOWN, 0u, UNKNOWN);
        if (HIT) {
            f = felt_again(vertex_here);
        }
        if (!HIT && !CLUSTERED) {
            f = select(f, felt[vertex_here + 1u], felt[0].x > 0u);
        }
        out.felt = vec3<f32>(unpack2x16float(f.x), bitcast<f32>(f.y)).xzy;
        out.body.z = unpack2x16float(f.z).x;
        out.body.w = bitcast<f32>(f.w);
    }
    // @end
    // Line geometry carries its distance in normal.x (renderer.rs).
    var off = 0.0;
    if (CUTS || SHADOWS) {
        let bulge = max(v.color.w, -1.0 - v.color.w);
        off = draw.layer2.w * v.normal.x + draw.unit.w * bulge * max(scale.x, max(scale.y, scale.z));
    }
    out.depth_and_off = vec4<f32>(-mv.z, off, vec2<f32>(0.0));
    if (SECOND) {
        out.depth_and_off = vec4<f32>(out.depth_and_off.xy, select(v.uv, v.color.yz, v.color.w < 0.0));
    }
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
    out.depth_and_off = vec4<f32>(0.0);
    out.local_pos = vec3<f32>(0.0);
    out.local_normal = vec3<f32>(0.0, 0.0, 1.0);
    // @maps
    out.place = vec3<f32>(0.0);
    out.tangent = vec4<f32>(0.0);
    out.body = vec4<f32>(0.0);
    out.still_pos = vec3<f32>(0.0);
    out.felt = vec3<f32>(0.0);
    out.still_normal = vec4<f32>(0.0);
    out.lay = vec4<f32>(0.0);
    // @end
    out.model_scale = vec3<f32>(1.0);
    return out;
}

// ─── Scattered copies ───────────────────────────────────────────────────────
// @copies

// The least share of tall things and of round ones that is left far off (`LEAST` in renderer/copies.rs).
const LEAST_TALL: f32 = 0.0625;
const LEAST_ROUND: f32 = 0.125;

// Set while a shadow map is drawn: what is seen from its light.
var<private> light_view: mat4x4<f32>;
var<private> from_light: bool = false;

// An instance as the rest of the stage takes it, whether it is the frame's or a set's copy.
fn stood(raw: VsIn) -> VsIn {
    if (!COPIES) {
        return raw;
    }
    if (from_light) {
        return stood_in(raw, light_view);
    }
    return stood_in(raw, frame.proj * frame.view);
}

// What turns its normals, lit as it was before it was made wider.
var<private> stood_normals: mat3x3<f32>;
// How far across the view a vertex of a copy far off was moved.
var<private> stood_aside: f32 = 0.0;

// How many pixels a metre is at `foot` (`Pixels` in renderer/copies.rs). A shadow map goes by the picture's, not its own texels, or
// there would be copies without a shadow and shadows without a copy. The wide view's own lines aside too. Beside and behind the
// eye it goes by how far off that is, which nothing in the picture is nearer than.
fn pixels_at(foot: vec3<f32>) -> f32 {
    let seen = transpose(frame.proj * frame.view);
    var away = dot(seen[3], vec4<f32>(foot, 1.0));
    if (frame.camera.w < 0.5) {
        away = max(away, distance(foot, frame.camera.xyz) / length(vec3<f32>(1.0 / frame.proj[0].x, 1.0 / frame.proj[1].y, 1.0)));
    }
    return length(seen[1].xyz) * 0.5 * frame.viewport.y / frame.wide.w / max(away, 1e-4);
}

fn turned_by(q: vec4<f32>, v: vec3<f32>) -> vec3<f32> {
    return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v);
}

// How much of a blade's width shows on average, whichever way it is turned: 2 / pi.
const SHOWN: f32 = 0.6366;
// A tuft whose blades stand for `n` of them is n to the power of the first times as wide, and its blades to that of the second:
// more than n, as they then lie over each other. Drawn at random, that covers as much of the ground within a tenth or so.
const TUFT_WIDER: f32 = 0.3333;
const BLADES_WIDER: f32 = 1.3;

// The way across a blade of grass, in x and z, out of how it is shaded: by so much away from the way it leans, and by so much
// to its sides (`grassGeometry3D`). `side`: 0 or 1, as its uv.
fn blade_across(normal: vec3<f32>, side: f32) -> vec2<f32> {
    let n = normal.xz / max(normal.y, 1e-3);
    let round = (side - 0.5) * 0.9;
    let back = sqrt(max(dot(n, n) - round * round, 0.0));
    return round * n - back * vec2<f32>(-n.y, n.x);
}

// A copy where it stands, seen by `view`. A set's copy comes as its position and size, a quaternion, its
// colour and its rank, which is as good as a number drawn at random.
fn stood_in(raw: VsIn, view: mat4x4<f32>) -> VsIn {
    if (!COPIES) {
        return raw;
    }
    let onto = transpose(mat3x4<f32>(draw.copies[0], draw.copies[1], draw.copies[2]));
    let whole = mat3x3<f32>(onto[0], onto[1], onto[2]);
    let rank = raw.m2.w;
    let base = draw.copies[3].x;
    let high = draw.copies[3].y;
    let tall = draw.copies[3].w > 0.5;
    let foot = onto * vec4<f32>(raw.m0.xyz, 1.0);

    // Far off, where the finest of it is under a pixel, fewer are left, and those cover as much as all did.
    let metre = pixels_at(foot);
    let fine = clamp(draw.copies[4].x * metre, select(LEAST_ROUND, LEAST_TALL, tall), 1.0);
    let left = select(fine * fine, fine, tall) * saturate(draw.copies[4].y * metre * 16.0 - 1.0);
    let shrunk = saturate((left * 1.25 - rank) / max(left * 0.25, 1e-6));

    // Each grows in its own time.
    let grown = smoothstep(0.0, 1.0, saturate(draw.copies[3].z * 1.6 - fract(rank * 61.7) * 0.6));
    let size = raw.m0.w * shrunk * grown;
    // Round ones are larger, tall ones wider to whoever sees them, from above as from the side.
    let scale = select(size / fine, size, tall);
    let aside = normalize(transpose(view)[0].xyz);
    let grass = draw.copies[3].w - 1.0;
    let spread = select(1.0 / fine, pow(1.0 / fine, TUFT_WIDER), grass > 0.0);
    let wider = select(0.0, spread - 1.0, tall);

    var out = raw;
    // Bent by the wind, more the higher up, and no longer for it.
    let blows = draw.copies[5];
    if (blows.y > 0.0 && high > 0.0) {
        let way = vec3<f32>(cos(blows.x), 0.0, -sin(blows.x));
        let along = dot(foot, way);
        let across = dot(foot, vec3<f32>(way.z, 0.0, -way.x));
        let turn = 6.2831853;
        let gust = 0.5 + 0.5 * sin(turn * (along / blows.w - blows.z) + 1.4 * sin(across / blows.w * 2.3) + rank);
        let shiver = sin(draw.copies[4].z * (5.0 + 4.0 * rank) + rank * 97.0);
        let force = blows.y * (0.25 + 0.6 * gust * gust + (0.05 + 0.1 * gust) * shiver);
        let up = saturate((raw.position.y - base) / high);
        let to = turned_by(vec4<f32>(-raw.m1.xyz, raw.m1.w), normalize(way * whole));
        let bend = force * up * up * high;
        out.position += to * bend - vec3<f32>(0.0, 0.5 * bend * bend / max(up * high, 1e-6), 0.0);
        out.normal -= vec3<f32>(0.0, dot(raw.normal, to) * 2.0 * force * up, 0.0);
    }

    let x = whole * turned_by(raw.m1, vec3<f32>(scale, 0.0, 0.0));
    let y = whole * turned_by(raw.m1, vec3<f32>(0.0, scale, 0.0));
    let z = whole * turned_by(raw.m1, vec3<f32>(0.0, 0.0, scale));
    out.m0 = vec4<f32>(x + aside * dot(aside, x) * wider, 0.0);
    out.m1 = vec4<f32>(y + aside * dot(aside, y) * wider, 0.0);
    out.m2 = vec4<f32>(z + aside * dot(aside, z) * wider, 0.0);
    out.m3 = vec4<f32>(foot - (y + aside * dot(aside, y) * wider) * base, 1.0);
    // Of grass each blade gets wider about its own middle, and the tuft only a little, so that it keeps its shape.
    if (grass > 0.0 && fine < 1.0) {
        let foot_width = grass * high * length(x);
        let along = dot(x * blade_across(raw.normal, raw.uv.x).x + z * blade_across(raw.normal, raw.uv.x).y, aside);
        let way = select(-1.0, 1.0, along >= 0.0);
        out.m3 += vec4<f32>(aside * (way * (raw.uv.x - 0.5) * foot_width * (1.0 - 0.7 * raw.uv.y * raw.uv.y) * SHOWN * (pow(1.0 / fine, BLADES_WIDER) - spread)), 0.0);
    }
    // @maps
    // As thick and as round as it was before it was made larger or wider, or less light would come through it far off.
    let p = out.position;
    let moved = out.m0.xyz * p.x + out.m1.xyz * p.y + out.m2.xyz * p.z + out.m3.xyz - (x * p.x + y * (p.y - base) + z * p.z + foot);
    stood_aside = dot(moved, aside);
    let own = select(fine, 1.0, tall);
    let lengths = length(x) + length(y) + length(z);
    let n = raw.normal;
    out.body.x *= (length(out.m0.xyz) + length(out.m1.xyz) + length(out.m2.xyz)) / max(lengths * own, 1e-12);
    if (raw.body.y > 0.0) {
        out.body.y *= length(x * n.x + y * n.y + z * n.z) * own / max(length(out.m0.xyz * n.x + out.m1.xyz * n.y + out.m2.xyz * n.z), 1e-12);
    }
    // @end
    // The inverse, transposed, but for its length.
    let room = dot(x, cross(y, z));
    let by = select(0.0, 1.0 / room, abs(room) > 1e-30) * scale;
    stood_normals = mat3x3<f32>(cross(y, z) * by, cross(z, x) * by, cross(x, y) * by);
    out.icolor = vec4<f32>(raw.m2.rgb, 1.0);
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
    return uv * laid_by(lay, draw.map0.xy, draw.map1.xy);
}

// What `uv` is multiplied by for that, where these rows make tiles of metres.
fn laid_by(lay: vec4<f32>, row0: vec2<f32>, row1: vec2<f32>) -> vec2<f32> {
    let around = lay.zw * lay.xy * vec2<f32>(length(vec2<f32>(row0.x, row1.x)), length(vec2<f32>(row0.y, row1.y)));
    let tiles = round(around);
    let stretch = tiles / max(around, vec2<f32>(1e-6));
    let closes = (tiles >= vec2<f32>(1.0)) & (abs(stretch - 1.0) <= vec2<f32>(MOST_STRETCH));
    return select(vec2<f32>(1.0), lay.xy * select(vec2<f32>(1.0), stretch, closes), lay.xy > vec2<f32>(0.0));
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
    var h = 0.0;
    var bent = normal;
    if (NOISY && feat(G_NOISE << 3u)) {
        let k = pattern(3u, p * unit);
        h = k.x;
        let g = k.yzw * draw.disp.x;
        bent = select(normal, normalize(n - (g - n * dot(n, g))) * unit * len, len > 0.0);
    } else if (!HIT) {
        // Faces meeting at a hard edge read a picture at different places: the edge stays put.
        if (!(PROJECTED && has(F_PROJECTED)) && dot(normal, normal) > 2.25) {
            return Displaced(p, bent);
        }
        let world = has(F_WORLD);
        var q = spot_at(uv, select(p * unit, (model * vec4<f32>(p, 1.0)).xyz, world), select(normal, (model * vec4<f32>(normal, 0.0)).xyz, world));
        if (BROKEN && draw.flags.w != 0u) {
            q = broken_up(q);
        }
        if (PROJECTED && has(F_PROJECTED)) {
            h = height_at(q.x, q.moves[0], q.mixed.x, 0.0) * q.w.x + height_at(q.y, q.moves[1], q.mixed.y, 0.0) * q.w.y + height_at(q.z, q.moves[2], q.mixed.z, 0.0) * q.w.z;
        } else {
            h = height_at(q.uv, q.moves[0], q.mixed.x, 0.0);
        }
    }
    return Displaced(p + n * (h * draw.disp.x + draw.disp.y) / unit, bent);
}

fn height_at(uv: vec2<f32>, moves: vec4<f32>, mixed: f32, level: f32) -> f32 {
    let h = textureSampleLevel(height_tex, height_sampler, flipped(S_HEIGHT, uv + moves.xy), level).x;
    if (mixed == 0.0) {
        return h;
    }
    return mix(h, textureSampleLevel(height_tex, height_sampler, flipped(S_HEIGHT, uv + moves.zw), level).x, mixed);
}

struct DressedShadowU {
    view_proj: mat4x4<f32>,
};
@group(3) @binding(0) var<uniform> dressed_shadow: DressedShadowU;

// The shadow pass of a mesh its heights move, or that is cut out: the same vertices the main pass draws.
@vertex
fn vs_dressed_shadow(v: VsIn) -> VsOut {
    return dressed(v);
}

@vertex
fn vs_dressed_clusters(@builtin(vertex_index) at: u32) -> VsOut {
    return dressed(cluster_vertex(at));
}

fn dressed(v: VsIn) -> VsOut {
    light_view = dressed_shadow.view_proj;
    from_light = true;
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
