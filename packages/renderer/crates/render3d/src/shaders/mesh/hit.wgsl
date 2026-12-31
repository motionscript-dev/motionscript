// ─── Where a ray met it ─────────────────────────────────────────────────────
// A mesh shaded where a ray met it, by all that shades it in the picture: its vertices are stood where the vertex stage stands
// them, and what that hands on is worked out for the place.

@group(0) @binding(12) var<storage, read> ray_world: array<vec4<f32>>;
// Two a pixel: how far it went, which triangle it met of which copy, and what that is drawn as; where it came from, and which way.
@group(0) @binding(13) var<storage, read> ray_hits: array<vec4<u32>>;

// Where the ray that sees this came from.
var<private> ray_from: vec3<f32>;

// Where this is seen from.
fn seen_from() -> vec3<f32> {
    if (HIT) {
        return ray_from;
    }
    return frame.camera.xyz;
}

// Whether all of it is seen along one way.
fn seen_along() -> bool {
    if (HIT) {
        return false;
    }
    return frame.camera.w > 0.5;
}

// A square of `frame.rays.y` pixels, by its corner: x, and above bit 16 y, in such squares.
@vertex
fn vs_hit(@location(0) corner: u32) -> @builtin(position) vec4<f32> {
    let at = vec2<f32>(vec2<u32>(corner & 0xffffu, corner >> 16u)) * frame.rays.y * frame.viewport.zw * 2.0 - 1.0;
    return vec4<f32>(at.x, -at.y, 0.0, 1.0);
}

fn vertex_again(v: VsIn, ii: u32, vi: u32) -> VsOut {
    vertex_here = vi;
    return seen_vertex(v);
}

fn ray_float(at: u32) -> f32 {
    return ray_world[at >> 2u][at & 3u];
}

// @maps
// What a mesh knows of the folds near a vertex (`felt`), for a hit.
fn felt_again(vi: u32) -> vec4<u32> {
    if (felt_from == 0u) {
        return vec4<u32>(0u, UNKNOWN, 0u, UNKNOWN);
    }
    return bitcast<vec4<u32>>(ray_world[felt_from + vi + 1u]);
}

var<private> felt_from: u32;
// @end

// `place`: where that vertex of the triangle is, in the mesh's own space.
fn stood_again(ids: vec4<u32>, copy: u32, vi: u32, place: vec3<f32>) -> VsOut {
    let a = ray_world[ids.z + vi * 2u];
    let b = ray_world[ids.z + vi * 2u + 1u];
    let at = copy_instance(copy);
    let more = ray_more(copy);
    // @maps
    felt_from = more.y;
    // @end
    var lay = vec4<f32>(0.0);
    var tangent = vec4<f32>(0.0);
    if (more.z != 0u) {
        // `charts::Lay`, six words.
        let i = more.z * 4u + vi * 6u;
        lay = vec4<f32>(ray_float(i), ray_float(i + 1u), ray_float(i + 2u), ray_float(i + 3u));
        tangent = vec4<f32>(unpack2x16snorm(bitcast<u32>(ray_float(i + 4u))), unpack2x16snorm(bitcast<u32>(ray_float(i + 5u))));
    }
    // `Within::UNKNOWN`.
    var body = vec4<f32>(0.0, -2.0, 2.0, 2.0);
    var still = vec3<f32>(0.0);
    if (more.w != 0u) {
        // `within::Within`, seven.
        let i = more.w * 4u + vi * 7u;
        body = vec4<f32>(ray_float(i), ray_float(i + 1u), ray_float(i + 2u), ray_float(i + 3u));
        still = vec3<f32>(ray_float(i + 4u), ray_float(i + 5u), ray_float(i + 6u));
    }
    let v = VsIn(
        a.xyz, vec3<f32>(a.w, b.xy), b.zw, ray_world[ids.w + vi],
        ray_world[at], ray_world[at + 1u], ray_world[at + 2u], ray_world[at + 3u],
        ray_world[at + 4u], ray_world[at + 5u], ray_world[at + 6u], ray_world[at + 7u],
        lay, tangent, body, still,
    );
    var out = vertex_again(v, ray_drawn(copy).y, vi);
    if (MOVED) {
        out.world_pos = (mat4x4<f32>(v.m0, v.m1, v.m2, v.m3) * vec4<f32>(place, 1.0)).xyz;
        out.local_pos = place * draw.unit.xyz;
    }
    return out;
}

// Where each vertex of what moves them stands, one to a pixel, for the trees rays go through (stood.wgsl).
@vertex
fn vs_stand(v: VsIn, @builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> VsOut {
    var out = vertex_again(v, ii, vi);
    let at = draw.ray.y + ii * draw.ray.z + vi;
    let pixel = vec2<f32>(vec2<u32>(at % 4096u, at / 4096u)) + 0.5;
    out.clip = vec4<f32>(pixel.x / 2048.0 - 1.0, 1.0 - pixel.y / f32(draw.ray.w) * 2.0, 0.5, 1.0);
    return out;
}

@fragment
fn fs_stand(in: VsOut) -> @location(0) vec4<f32> {
    return vec4<f32>(in.world_pos, 1.0);
}

// ─── What is cut away of it ─────────────────────────────────────────────────
// A square for each triangle, u across it and v down, as its own scripts have it there. Rays then go by that (`ray_solid`).

struct Cell {
    @builtin(position) clip: vec4<f32>,
    @location(0) at: vec2<f32>,
    // the triangle, and which copy it is looked at on
    @location(1) @interpolate(flat) whose: vec2<u32>,
};

// `square`: its corner in the picture of all, x and above bit 16 y; the triangle; the copy; how many cells along a side, and above bit 16 how high that picture is.
@vertex
fn vs_cells(@location(0) square: vec4<u32>, @builtin(vertex_index) i: u32) -> Cell {
    let at = vec2<f32>(f32((i & 1u)), f32((0x34u >> i) & 1u));
    let pixel = vec2<f32>(vec2<u32>(square.x & 0xffffu, square.x >> 16u)) + at * f32(square.w & 0xffffu);
    return Cell(vec4<f32>(pixel.x / 1024.0 - 1.0, 1.0 - pixel.y / f32(square.w >> 16u) * 2.0, 0.5, 1.0), at, square.yz);
}

@fragment
fn fs_cells(in: Cell) -> @location(0) vec4<f32> {
    ray_blind = true;
    ray_from = frame.camera.xyz;
    let ids = ray_ids(in.whose.y);
    let at = ids.y + in.whose.x * 3u;
    let r0 = ray_world[at];
    let r1 = ray_world[at + 1u];
    let r2 = ray_world[at + 2u];
    let a = stood_again(ids, in.whose.y, bitcast<u32>(r0.w), r0.xyz);
    let b = stood_again(ids, in.whose.y, bitcast<u32>(r1.w), r1.xyz);
    let c = stood_again(ids, in.whose.y, bitcast<u32>(r2.w), r2.xyz);
    let here = between(a, b, c, vec3<f32>(1.0 - in.at.x - in.at.y, in.at), in.clip);
    return vec4<f32>(1.0 + unlit(here, true).diffuse.a * 0.0);
}

fn between(a: VsOut, b: VsOut, c: VsOut, w: vec3<f32>, clip: vec4<f32>) -> VsOut {
    var out: VsOut;
    out.clip = clip;
    out.world_pos = a.world_pos * w.x + b.world_pos * w.y + c.world_pos * w.z;
    out.world_normal = a.world_normal * w.x + b.world_normal * w.y + c.world_normal * w.z;
    out.color = a.color * w.x + b.color * w.y + c.color * w.z;
    out.uv = a.uv * w.x + b.uv * w.y + c.uv * w.z;
    out.depth_and_off = a.depth_and_off * w.x + b.depth_and_off * w.y + c.depth_and_off * w.z;
    out.local_pos = a.local_pos * w.x + b.local_pos * w.y + c.local_pos * w.z;
    out.local_normal = a.local_normal * w.x + b.local_normal * w.y + c.local_normal * w.z;
    // @maps
    out.place = a.place * w.x + b.place * w.y + c.place * w.z;
    out.tangent = a.tangent * w.x + b.tangent * w.y + c.tangent * w.z;
    out.body = a.body * w.x + b.body * w.y + c.body * w.z;
    out.felt = a.felt * w.x + b.felt * w.y + c.felt * w.z;
    out.still_pos = a.still_pos * w.x + b.still_pos * w.y + c.still_pos * w.z;
    out.still_normal = a.still_normal * w.x + b.still_normal * w.y + c.still_normal * w.z;
    out.lay = a.lay;
    // @end
    // @handed
    out.model_scale = a.model_scale;
    return out;
}

struct Hit {
    met: vec4<u32>,
    start: vec3<f32>,
    way: vec3<f32>,
};

fn hit_of(p: vec2<u32>) -> Hit {
    let i = (p.y * u32(frame.viewport.x) + p.x) * 2u;
    let ray = ray_hits[i + 1u];
    return Hit(ray_hits[i], bitcast<vec3<f32>>(ray.xyz), unpacked_way(ray.w));
}

var<private> hit_front: bool;

// How far what a highlight goes by turns from one ray to the next, squared; none for what the eye sees.
fn turned_between(n: vec3<f32>, p: vec3<f32>) -> f32 {
    // Not left early: FXC trips over what would lie dead behind that.
    var turned = 0.0;
    if (HIT) {
        let way = (frame.view * vec4<f32>(normalize(p - ray_from), 0.0)).xyz;
        let across = dpdx(n) - dpdx(way) * 0.5;
        let down = dpdy(n) - dpdy(way) * 0.5;
        turned = min(dot(across, across) + dot(down, down), 0.18);
    }
    return turned;
}

// `roughness` with that in it. A lamp's glint thinner than a ray is between two in one frame and on one in the next, and what is
// softened over many pixels would all flicker with it.
fn spread(roughness: f32, turned: f32) -> f32 {
    if (HIT) {
        return sqrt(sqrt(pow2(pow2(roughness)) + turned));
    }
    return roughness;
}

// What stands at this pixel's end of its ray, if it is this mesh. Beside its edge a pixel that met another thing goes on in the plane
// its neighbour met, as a triangle's pixels do past its edge: what is looked at of a pattern hangs on how it changes from one to the next.
fn hit_here(at: vec4<f32>) -> VsOut {
    let p = vec2<u32>(at.xy);
    let hit = hit_of(p);
    ray_from = hit.start;
    var met = hit.met;
    let own = draw.ray.x;
    if (met.w != own) {
        let across = hit_of(p ^ vec2<u32>(1u, 0u)).met;
        let down = hit_of(p ^ vec2<u32>(0u, 1u)).met;
        met = select(select(hit_of(p ^ vec2<u32>(1u, 1u)).met, down, down.w == own), across, across.w == own);
    }
    if (met.w != own) {
        discard;
    }
    let ids = ray_ids(met.z);
    let triangle = ids.y + met.y * 3u;
    let r0 = ray_world[triangle];
    let r1 = ray_world[triangle + 1u];
    let r2 = ray_world[triangle + 2u];
    let o = into_copy(met.z, vec4<f32>(hit.start, 1.0));
    let d = into_copy(met.z, vec4<f32>(hit.way, 0.0));
    let e1 = r1.xyz - r0.xyz;
    let e2 = r2.xyz - r0.xyz;
    let q = cross(d, e2);
    let det = dot(e1, q);
    let s = o - r0.xyz;
    let by = select(1.0 / det, 0.0, det == 0.0);
    let u = dot(s, q) * by;
    let v = dot(d, cross(s, e1)) * by;
    // Which way it winds in the world, where a copy may be mirrored.
    hit_front = (det > 0.0) != ((ray_drawn(met.z).z & RAY_MIRRORED) != 0u);
    let a = stood_again(ids, met.z, bitcast<u32>(r0.w), r0.xyz);
    let b = stood_again(ids, met.z, bitcast<u32>(r1.w), r1.xyz);
    let c = stood_again(ids, met.z, bitcast<u32>(r2.w), r2.xyz);
    var out = between(a, b, c, vec3<f32>(1.0 - u - v, u, v), at);
    out.depth_and_off = vec2<f32>(bitcast<f32>(hit.met.x), out.depth_and_off.y);
    return out;
}

fn hit_missed(at: vec4<f32>) -> bool {
    return hit_of(vec2<u32>(at.xy)).met.w != draw.ray.x;
}

@fragment
fn fs_hit(@builtin(position) at: vec4<f32>) -> @location(0) vec4<f32> {
    let here = hit_here(at);
    let light = shade_fragment(here, hit_front).color;
    if (hit_missed(at)) {
        discard;
    }
    return light;
}

struct Matt {
    // What it sends to anywhere, as if it were matt, of its own light and of what comes straight from lights.
    @location(0) light: vec4<f32>,
    // How much it sends back of the rest.
    @location(1) color: vec4<f32>,
};

@fragment
fn fs_hit_matt(@builtin(position) at: vec4<f32>) -> Matt {
    let here = hit_here(at);
    let sent = sends(here, unlit(here, hit_front), hit_front);
    if (hit_missed(at)) {
        discard;
    }
    return Matt(vec4<f32>(clamp(sent.direct + sent.own, vec3<f32>(0.0), vec3<f32>(WIDE_BRIGHTEST)), 1.0), vec4<f32>(select(vec3<f32>(0.0), sent.color, draw.flags.x == 1u || draw.flags.x == 5u), 1.0));
}
