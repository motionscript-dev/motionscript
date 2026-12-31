// Which clusters of a mesh a view draws, of every copy it may see, and the indices that draw them all at once. As
// `ms_clusters::cut` does it. What comes out hangs on the view alone, in the same order every time.

struct CutU {
    // the planes around the view, which is on the positive side of them
    sides: array<vec4<f32>, 5>,
    eye: vec3<f32>,
    // pixels a length of one takes up at a distance of one, or anywhere in an orthographic view
    scale: f32,
    // the largest error drawn
    pixels: f32,
    across: u32,
    items: u32,
    clusters: u32,
    // where in `mesh` they begin
    groups_at: u32,
    triangles_at: u32,
    // how far its shader may move a vertex, as the mesh counts
    moved: f32,
    pad0: u32,
};

struct Place {
    // the first three rows of its matrix
    x: vec4<f32>,
    y: vec4<f32>,
    z: vec4<f32>,
    // the eye as the mesh has it
    eye: vec3<f32>,
    // its longest axis
    size: f32,
    instance: u32,
    // what faces away from the eye isn't drawn
    one_sided: u32,
    pad0: u32,
    pad1: u32,
};

@group(0) @binding(0) var<uniform> u: CutU;
@group(0) @binding(1) var<storage, read> places: array<Place>;
// a place, and which 64 clusters of it are looked at
@group(0) @binding(2) var<storage, read> items: array<vec2<u32>>;
// `ms_clusters::Cluster`s, then `Group`s, then the corners of each triangle in a word
@group(0) @binding(3) var<storage, read> mesh: array<u32>;
// four words an item: which of its clusters are drawn, and how many clusters and triangles that is, then how many come before them in
// their block of 256; then the same two words before each block
@group(0) @binding(4) var<storage, read_write> tally: array<u32>;
// what `cluster_vertex` reads
@group(0) @binding(5) var<storage, read_write> slots: array<vec2<u32>>;
@group(0) @binding(6) var<storage, read_write> indices: array<u32>;
@group(0) @binding(7) var<storage, read_write> args: array<u32, 5>;

const ACROSS = 32768u;
const BLOCK = 256u;
const NONE = 0xffffffffu;
const CLUSTER = 10u;

var<workgroup> found: array<u32, 64>;

fn sphere(at: u32) -> vec4<f32> {
    return vec4<f32>(bitcast<f32>(mesh[at]), bitcast<f32>(mesh[at + 1u]), bitcast<f32>(mesh[at + 2u]), bitcast<f32>(mesh[at + 3u]));
}

fn placed(p: Place, s: vec4<f32>) -> vec4<f32> {
    let at = vec4<f32>(s.xyz, 1.0);
    return vec4<f32>(dot(p.x, at), dot(p.y, at), dot(p.z, at), (s.w + u.moved) * p.size);
}

// Asked of a group both by what it was made into and by what it was made from: one answer, or there is a hole.
fn fine(p: Place, group: u32) -> bool {
    let at = u.groups_at + group * 5u;
    // What was between two vertices is no longer moved, or not as it was.
    let error = (bitcast<f32>(mesh[at + 4u]) + u.moved) * p.size * u.scale;
    let s = placed(p, sphere(at));
    return error <= u.pixels * select(max(distance(s.xyz, u.eye) - s.w, 1e-6 * s.w), 1.0, u.across != 0u);
}

fn drawn(p: Place, c: u32) -> bool {
    let at = c * CLUSTER;
    let made = mesh[at + 5u];
    let parent = mesh[at + 6u];
    if (made != NONE && !fine(p, made)) {
        return false;
    }
    if (parent != NONE && fine(p, parent)) {
        return false;
    }
    let own = sphere(at);
    let s = placed(p, own);
    for (var i = 0; i < 5; i++) {
        if (dot(u.sides[i], vec4<f32>(s.xyz, 1.0)) < -s.w) {
            return false;
        }
    }
    let cone = (vec4<i32>(bitcast<i32>(mesh[at + 4u])) << vec4<u32>(24u, 16u, 8u, 0u)) >> vec4<u32>(24u);
    if (p.one_sided != 0u && cone.w < 127) {
        let d = own.xyz - p.eye;
        return dot(d, vec3<f32>(cone.xyz) / 127.0) < f32(cone.w) / 127.0 * length(d) + own.w;
    }
    return true;
}

fn triangles_of(c: u32) -> u32 {
    return (mesh[c * CLUSTER + 9u] >> 8u) & 0xffu;
}

@compute @workgroup_size(64)
fn mark(@builtin(workgroup_id) w: vec3<u32>, @builtin(local_invocation_index) i: u32) {
    let k = w.x + w.y * ACROSS;
    if (k < u.items) {
        let c = items[k].y * 64u + i;
        if (c < u.clusters && drawn(places[items[k].x], c)) {
            found[i] = triangles_of(c);
        }
    }
    workgroupBarrier();
    if (i == 0u && k < u.items) {
        var here = vec2<u32>(0u);
        var count = vec2<u32>(0u);
        for (var j = 0u; j < 64u; j++) {
            if (found[j] > 0u) {
                here[j >> 5u] |= 1u << (j & 31u);
                count += vec2<u32>(1u, found[j]);
            }
        }
        tally[k * 4u] = here.x;
        tally[k * 4u + 1u] = here.y;
        tally[k * 4u + 2u] = count.x;
        tally[k * 4u + 3u] = count.y;
    }
}

@compute @workgroup_size(1)
fn add(@builtin(workgroup_id) w: vec3<u32>) {
    var before = vec2<u32>(0u);
    for (var k = w.x * BLOCK; k < min((w.x + 1u) * BLOCK, u.items); k++) {
        let here = vec2<u32>(tally[k * 4u + 2u], tally[k * 4u + 3u]);
        tally[k * 4u + 2u] = before.x;
        tally[k * 4u + 3u] = before.y;
        before += here;
    }
    let at = u.items * 4u + w.x * 2u;
    tally[at] = before.x;
    tally[at + 1u] = before.y;
}

@compute @workgroup_size(1)
fn total() {
    var before = vec2<u32>(0u);
    for (var at = u.items * 4u; at < u.items * 4u + (u.items + BLOCK - 1u) / BLOCK * 2u; at += 2u) {
        let here = vec2<u32>(tally[at], tally[at + 1u]);
        tally[at] = before.x;
        tally[at + 1u] = before.y;
        before += here;
    }
    args[0] = before.y * 3u;
    args[1] = 1u;
    args[2] = 0u;
    args[3] = 0u;
    args[4] = 0u;
}

@compute @workgroup_size(64)
fn write(@builtin(workgroup_id) w: vec3<u32>, @builtin(local_invocation_index) i: u32) {
    let k = w.x + w.y * ACROSS;
    var here = vec2<u32>(0u);
    var c = 0u;
    if (k < u.items) {
        here = vec2<u32>(tally[k * 4u], tally[k * 4u + 1u]);
        c = items[k].y * 64u + i;
        if (((here[i >> 5u] >> (i & 31u)) & 1u) != 0u) {
            found[i] = triangles_of(c);
        }
    }
    workgroupBarrier();
    let count = found[i];
    if (count == 0u) {
        return;
    }
    let block = u.items * 4u + k / BLOCK * 2u;
    var slot = tally[block] + tally[k * 4u + 2u];
    var at = tally[block + 1u] + tally[k * 4u + 3u];
    for (var j = 0u; j < i; j++) {
        slot += u32(found[j] > 0u);
        at += found[j];
    }
    slots[slot] = vec2<u32>(places[items[k].x].instance, mesh[c * CLUSTER + 7u]);
    let first = u.triangles_at + mesh[c * CLUSTER + 8u];
    for (var t = 0u; t < count; t++) {
        let corners = mesh[first + t];
        let into = (at + t) * 3u;
        indices[into] = (slot << 8u) | (corners & 0xffu);
        indices[into + 1u] = (slot << 8u) | ((corners >> 8u) & 0xffu);
        indices[into + 2u] = (slot << 8u) | ((corners >> 16u) & 0xffu);
    }
}
