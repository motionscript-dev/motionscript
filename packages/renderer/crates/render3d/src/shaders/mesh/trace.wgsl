// ─── What a ray meets ───────────────────────────────────────────────────────
// `ray_world` (renderer/rays.rs): one vec4 that says where the tree of things begins, the things, what some are as glass, that tree, then
// each mesh's tree, triangles, vertices and colours. A thing is `COPY_WORDS` vec4s: three rows into its own space, where its mesh lies, what it is
// drawn as, where the rest that is known of it lies, and its instance (15 of them slow every ray by an eighth). What light goes through comes last, and has a
// tree of its own.

const COPY_WORDS: u32 = 11u;
const RAY_NOTHING: u32 = 0xffffffffu;
const RAY_LEAF: u32 = 0x80000000u;

// Of `ray_drawn(copy).z`: its triangles wind the other way; they are only drawn from one side; it has an inside.
const RAY_MIRRORED: u32 = 1u;
const RAY_NO_FRONT: u32 = 2u;
const RAY_NO_BACK: u32 = 4u;
const RAY_CLOSED: u32 = 8u;
// Its own scripts cut some of it away; from this bit up, how many cells along a triangle's side say where, as a power of two.
const RAY_CUT: u32 = 16u;
const RAY_CELLS_FROM: u32 = 8u;
// It bends light that goes through it (`ray_glass`); it is shaded flat.
const RAY_BENDS: u32 = 32u;
const RAY_FLAT: u32 = 64u;

// Triangles are met from the side they aren't drawn from as well.
var<private> ray_sees_both: bool = false;
// An author's rays meet nothing: what they would go through is being made.
var<private> ray_blind: bool = false;
// Where they are asked on a surface: the place, outward from it, and how far a pixel goes along it.
var<private> ray_place: vec3<f32> = vec3<f32>(0.0);
var<private> ray_side: vec3<f32> = vec3<f32>(0.0);
var<private> ray_pixel: f32 = 0.0;

struct Met {
    // In lengths of the ray's direction.
    t: f32,
    triangle: u32,
    copy: u32,
};

fn ray_ids(copy: u32) -> vec4<u32> {
    return bitcast<vec4<u32>>(ray_world[1u + copy * COPY_WORDS + 3u]);
}

fn ray_drawn(copy: u32) -> vec4<u32> {
    return bitcast<vec4<u32>>(ray_world[1u + copy * COPY_WORDS + 4u]);
}

// Where its cells begin, what is known of its folds, how its uvs lie, and what is known of its inside: each 0 where there is none.
fn ray_more(copy: u32) -> vec4<u32> {
    return bitcast<vec4<u32>>(ray_world[1u + copy * COPY_WORDS + 5u]);
}

// Of what light goes through: its ior, how often its tint is taken for each metre, that tint and its colour, each as the root of what it is.
fn ray_glass(copy: u32) -> vec4<f32> {
    let heads = bitcast<vec4<u32>>(ray_world[0]);
    return ray_world[1u + heads.y * COPY_WORDS + copy - heads.w];
}

// A vertex's colour, which one with second uvs has in one number (`colors` in renderer/meshes.rs).
fn ray_color(at: u32) -> vec4<f32> {
    let c = ray_world[at];
    let root = vec3<f32>(floor(c.x / 65536.0), floor(c.x / 256.0) % 256.0, c.x % 256.0) / 255.0;
    return vec4<f32>(select(c.rgb, root * root, c.w < 0.0), 0.0);
}

// Of what is solid, where scripts send rays: the colour it was given and the light it gives off.
fn ray_look(copy: u32, triangle: u32, p: vec3<f32>) -> array<vec3<f32>, 2> {
    let heads = bitcast<vec4<u32>>(ray_world[0]);
    let at = 1u + heads.y * COPY_WORDS + heads.y - heads.w + copy * 2u;
    var color = ray_world[at];
    if (color.w > 0.0) {
        let ids = ray_ids(copy);
        let i = ids.y + triangle * 3u;
        let r0 = ray_world[i];
        let r1 = ray_world[i + 1u];
        let r2 = ray_world[i + 2u];
        let face = cross(r1.xyz - r0.xyz, r2.xyz - r0.xyz);
        let s = into_copy(copy, vec4<f32>(p, 1.0)) - r0.xyz;
        let over = 1.0 / max(dot(face, face), 1e-37);
        let v = saturate(dot(cross(s, r2.xyz - r0.xyz), face) * over);
        let w = saturate(dot(cross(r1.xyz - r0.xyz, s), face) * over);
        color *= ray_color(ids.w + bitcast<u32>(r0.w)) * (1.0 - v - w) + ray_color(ids.w + bitcast<u32>(r1.w)) * v + ray_color(ids.w + bitcast<u32>(r2.w)) * w;
    }
    return array<vec3<f32>, 2>(color.rgb, ray_world[at + 1u].rgb);
}

fn copy_instance(copy: u32) -> u32 {
    return 1u + copy * COPY_WORDS + 6u;
}

// Whether a triangle is there at a place on it.
fn ray_solid(cells: u32, side: u32, triangle: u32, at: vec2<f32>) -> bool {
    let cell = min(vec2<u32>(at * f32(side)), vec2<u32>(side - 1u));
    let bit = (triangle * side + cell.y) * side + cell.x;
    return ((bitcast<vec4<u32>>(ray_world[cells + (bit >> 7u)])[(bit >> 5u) & 3u] >> (bit & 31u)) & 1u) != 0u;
}

fn into_copy(copy: u32, p: vec4<f32>) -> vec3<f32> {
    let at = 1u + copy * COPY_WORDS;
    return vec3<f32>(dot(ray_world[at], p), dot(ray_world[at + 1u], p), dot(ray_world[at + 2u], p));
}

fn turned_over(way: vec3<f32>) -> vec3<f32> {
    let least = vec3<f32>(1e-20);
    return 1.0 / select(way, select(-least, least, way >= vec3<f32>(0.0)), abs(way) < least);
}

// The nearest thing the ray meets before `most`.
fn meet(origin: vec3<f32>, way: vec3<f32>, most: f32) -> Met {
    return meet_in(bitcast<u32>(ray_world[0].x), origin, way, most, RAY_NOTHING);
}

// The same of one thing alone.
fn meet_of(origin: vec3<f32>, way: vec3<f32>, most: f32, only: u32) -> Met {
    let heads = bitcast<vec4<u32>>(ray_world[0]);
    return meet_in(select(heads.x, heads.z, only >= heads.w), origin, way, most, only);
}

// Of the things in the tree at `top`, or `only` one of them.
fn meet_in(top: u32, origin: vec3<f32>, way: vec3<f32>, most: f32, only: u32) -> Met {
    var best = Met(most, 0u, RAY_NOTHING);
    let world_over = turned_over(way);
    var o = origin;
    var d = way;
    var over = world_over;
    var nodes = top;
    var triangles = 0u;
    var copy = RAY_NOTHING;
    var leave = 0u;
    var cells = 0u;
    var side = 0u;
    // Which way the triangles it doesn't meet wind: those with a determinant times this above 0.
    var unseen = 0.0;
    var stack: array<u32, 64>;
    var height = 0u;
    var at = 0u;
    if (only != RAY_NOTHING) {
        at = RAY_LEAF | only;
    }
    loop {
        if ((at & RAY_LEAF) == 0u) {
            let i = nodes + at * 4u;
            let a = ray_world[i];
            let b = ray_world[i + 1u];
            let c = ray_world[i + 2u];
            let e = ray_world[i + 3u];
            let a0 = (a.xyz - o) * over;
            let a1 = (b.xyz - o) * over;
            let b0 = (c.xyz - o) * over;
            let b1 = (e.xyz - o) * over;
            let near = vec2<f32>(max3_of(min(a0, a1)), max3_of(min(b0, b1)));
            let far = vec2<f32>(min3_of(max(a0, a1)), min3_of(max(b0, b1)));
            // A little wider than it is, lest rounding hides what is as near as the nearest.
            let hit = (max(near, vec2<f32>(0.0)) <= min(far, vec2<f32>(best.t)) * 1.000001);
            let first = bitcast<u32>(a.w);
            let second = bitcast<u32>(b.w);
            if (hit.x && hit.y) {
                let swap = near.y < near.x;
                stack[height] = select(second, first, swap);
                height = min(height + 1u, 63u);
                at = select(first, second, swap);
                continue;
            }
            if (hit.x) {
                at = first;
                continue;
            }
            if (hit.y) {
                at = second;
                continue;
            }
        } else if (copy == RAY_NOTHING) {
            copy = at & 0x0fffffffu;
            let ids = ray_ids(copy);
            o = into_copy(copy, vec4<f32>(origin, 1.0));
            d = into_copy(copy, vec4<f32>(way, 0.0));
            over = turned_over(d);
            nodes = ids.x;
            triangles = ids.y;
            let flags = ray_drawn(copy).z;
            unseen = select(unseen_of(flags), 0.0, ray_sees_both);
            cells = 0u;
            if ((flags & RAY_CUT) != 0u) {
                cells = ray_more(copy).x;
                side = 1u << ((flags >> RAY_CELLS_FROM) & 15u);
            }
            leave = height;
            at = 0u;
            continue;
        } else {
            let first = at & 0x0fffffffu;
            let count = ((at >> 28u) & 3u) + 1u;
            for (var k = 0u; k < count; k = k + 1u) {
                let i = triangles + (first + k) * 3u;
                let a = ray_world[i].xyz;
                let e1 = ray_world[i + 1u].xyz - a;
                let e2 = ray_world[i + 2u].xyz - a;
                let p = cross(d, e2);
                let det = dot(e1, p);
                let s = o - a;
                let q = cross(s, e1);
                let by = 1.0 / det;
                let u = dot(s, p) * by;
                let v = dot(d, q) * by;
                let t = dot(e2, q) * by;
                if (u >= 0.0 && v >= 0.0 && u + v <= 1.0 && t > 0.0 && t <= best.t && det * unseen <= 0.0) {
                    if (t == best.t && !comes_before(copy, i, best)) {
                        continue;
                    }
                    if (cells == 0u || ray_solid(cells, side, first + k, vec2<f32>(u, v))) {
                        best = Met(t, first + k, copy);
                    }
                }
            }
        }
        if (copy != RAY_NOTHING && height == leave) {
            copy = RAY_NOTHING;
            o = origin;
            d = way;
            over = world_over;
            nodes = top;
        }
        if (height == 0u) {
            break;
        }
        height = height - 1u;
        at = stack[height];
    }
    return best;
}

// Which of two things as near as each other a ray meets, whichever it came to first: that is another one in another tree over the same.
fn comes_before(copy: u32, at: u32, best: Met) -> bool {
    if (copy != best.copy) {
        return copy < best.copy;
    }
    let other = ray_ids(best.copy).y + best.triangle * 3u;
    for (var k = 0u; k < 3u; k = k + 1u) {
        let a = bitcast<u32>(ray_world[at + k].w);
        let b = bitcast<u32>(ray_world[other + k].w);
        if (a != b) {
            return a < b;
        }
    }
    return false;
}

fn unseen_of(flags: u32) -> f32 {
    let front = select(0.0, 1.0, (flags & RAY_NO_FRONT) != 0u) - select(0.0, 1.0, (flags & RAY_NO_BACK) != 0u);
    return select(front, -front, (flags & RAY_MIRRORED) != 0u);
}

fn max3_of(v: vec3<f32>) -> f32 {
    return max(v.x, max(v.y, v.z));
}

fn min3_of(v: vec3<f32>) -> f32 {
    return min(v.x, min(v.y, v.z));
}

fn corner_normal(at: u32) -> vec3<f32> {
    return vec3<f32>(ray_world[at].w, ray_world[at + 1u].xy);
}

struct Surface {
    // to the side it is seen from
    face: vec3<f32>,
    // the same, as it is shaded
    round: vec3<f32>,
    // from behind
    rear: bool,
};

// The surface of `triangle` at `p`, seen along `way`.
fn surface_at(copy: u32, triangle: u32, p: vec3<f32>, way: vec3<f32>) -> Surface {
    let ids = ray_ids(copy);
    let i = ids.y + triangle * 3u;
    let r0 = ray_world[i];
    let r1 = ray_world[i + 1u];
    let r2 = ray_world[i + 2u];
    let e1 = r1.xyz - r0.xyz;
    let e2 = r2.xyz - r0.xyz;
    let s = into_copy(copy, vec4<f32>(p, 1.0)) - r0.xyz;
    let face = cross(e1, e2);
    let over = 1.0 / max(dot(face, face), 1e-37);
    let v = saturate(dot(cross(s, e2), face) * over);
    let w = saturate(dot(cross(e1, s), face) * over);
    // The rows into its own space are the columns that turn its normals.
    let m = 1u + copy * COPY_WORDS;
    let turn = mat3x3<f32>(ray_world[m].xyz, ray_world[m + 1u].xyz, ray_world[m + 2u].xyz);
    var flat_n = turn * face;
    flat_n = flat_n / max(length(flat_n), 1e-37);
    let behind = dot(flat_n, way) > 0.0;
    flat_n = select(flat_n, -flat_n, dot(flat_n, way) > 0.0);
    let n = turn * (corner_normal(ids.z + bitcast<u32>(r0.w) * 2u) * (1.0 - v - w) + corner_normal(ids.z + bitcast<u32>(r1.w) * 2u) * v + corner_normal(ids.z + bitcast<u32>(r2.w) * 2u) * w);
    let long = length(n);
    var round = flat_n;
    if (long > 0.0) {
        round = n / long;
        round = select(round, -round, dot(round, flat_n) < 0.0);
    }
    return Surface(flat_n, round, behind);
}

// A direction as two numbers in one word, and back.
fn packed_way(way: vec3<f32>) -> u32 {
    let n = way / (abs(way.x) + abs(way.y) + abs(way.z));
    let side = select(vec2<f32>(-1.0), vec2<f32>(1.0), n.xy >= vec2<f32>(0.0));
    return pack2x16snorm(select((1.0 - abs(n.yx)) * side, n.xy, n.z >= 0.0));
}

fn unpacked_way(word: u32) -> vec3<f32> {
    let e = unpack2x16snorm(word);
    let n = vec3<f32>(e, 1.0 - abs(e.x) - abs(e.y));
    return normalize(vec3<f32>(n.xy - select(vec2<f32>(-1.0), vec2<f32>(1.0), n.xy >= vec2<f32>(0.0)) * max(-n.z, 0.0), n.z));
}
