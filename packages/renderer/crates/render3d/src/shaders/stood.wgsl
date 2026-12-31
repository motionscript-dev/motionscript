// What the GPU writes itself of the world rays go through (mesh/trace.wgsl): the triangles of what its own scripts or heights move, as
// the vertex stage stood them, with the boxes around them; and where each thing is cut away.

struct StoodU {
    // how many copies, how many triangles each has, the texel of the first one's first vertex, and how many vertices each has
    copies: vec4<u32>,
    // the mesh's tree and its triangles
    mesh: vec4<u32>,
    // the vec4 where the list of nodes begins and how many are before it, how many nodes; the vec4 where the copies' places are listed
    nodes: vec4<u32>,
};

@group(0) @binding(0) var<uniform> u: StoodU;
@group(0) @binding(1) var<storage, read_write> ray_world: array<vec4<f32>>;
// Where each vertex stands, `STOOD_WIDE` a row (`vs_stand`); or what isn't cut away (`fs_cells`).
@group(0) @binding(2) var stood_tex: texture_2d<f32>;

const STOOD_WIDE: u32 = 4096u;
// How many invocations a row of a dispatch has (`ROW` in renderer/stood.rs).
const ROW: u32 = 64u * 1024u;

fn listed(at: u32, i: u32) -> u32 {
    return bitcast<u32>(ray_world[at + (i >> 2u)][i & 3u]);
}

fn slot_of(copy: u32) -> u32 {
    return listed(u.nodes.w, copy);
}

@compute @workgroup_size(64)
fn stand_triangles(@builtin(global_invocation_id) id: vec3<u32>) {
    let i = id.y * ROW + id.x;
    let count = u.copies.y;
    if (i >= u.copies.x * count) {
        return;
    }
    let copy = i / count;
    let triangle = i % count;
    let slot = slot_of(copy);
    // One squeezed flat is in no tree.
    if (slot == RAY_NOTHING) {
        return;
    }
    let own = ray_ids(slot).y;
    for (var k = 0u; k < 3u; k = k + 1u) {
        let vertex = bitcast<u32>(ray_world[u.mesh.y + triangle * 3u + k].w);
        let at = u.copies.z + copy * u.copies.w + vertex;
        let p = into_copy(slot, vec4<f32>(textureLoad(stood_tex, vec2<u32>(at % STOOD_WIDE, at / STOOD_WIDE), 0).xyz, 1.0));
        // What is nowhere is out of every ray's way.
        ray_world[own + triangle * 3u + k] = vec4<f32>(select(vec3<f32>(0.0), p, abs(p) < vec3<f32>(1e30)), bitcast<f32>(vertex));
    }
}

struct Bounds {
    lo: vec3<f32>,
    hi: vec3<f32>,
};

fn both_of(node: u32) -> Bounds {
    let a = ray_world[node];
    let b = ray_world[node + 1u];
    let c = ray_world[node + 2u];
    let d = ray_world[node + 3u];
    // A child that isn't there is far away.
    if (c.x >= 1e30) {
        return Bounds(a.xyz, b.xyz);
    }
    return Bounds(min(a.xyz, c.xyz), max(b.xyz, d.xyz));
}

fn around_child(child: u32, nodes: u32, triangles: u32) -> Bounds {
    if ((child & RAY_LEAF) == 0u) {
        return both_of(nodes + child * 4u);
    }
    var out = Bounds(vec3<f32>(1e30), vec3<f32>(-1e30));
    let first = triangles + (child & 0x0fffffffu) * 3u;
    let count = (((child >> 28u) & 3u) + 1u) * 3u;
    for (var k = 0u; k < count; k = k + 1u) {
        let p = ray_world[first + k].xyz;
        out.lo = min(out.lo, p);
        out.hi = max(out.hi, p);
    }
    return out;
}

// The boxes of one row of nodes, those with nothing but finished ones under them.
@compute @workgroup_size(64)
fn stand_nodes(@builtin(global_invocation_id) id: vec3<u32>) {
    let i = id.y * ROW + id.x;
    let count = u.nodes.z;
    if (i >= u.copies.x * count) {
        return;
    }
    let copy = i / count;
    let node = listed(u.nodes.x, u.nodes.y + i % count) * 4u;
    let slot = slot_of(copy);
    if (slot == RAY_NOTHING) {
        return;
    }
    let own = ray_ids(slot);
    let first = bitcast<u32>(ray_world[u.mesh.x + node].w);
    let second = bitcast<u32>(ray_world[u.mesh.x + node + 1u].w);
    let a = around_child(first, own.x, own.y);
    ray_world[own.x + node] = vec4<f32>(a.lo, bitcast<f32>(first));
    ray_world[own.x + node + 1u] = vec4<f32>(a.hi, bitcast<f32>(second));
    let away = ray_world[u.mesh.x + node + 2u];
    if (away.x >= 1e30) {
        ray_world[own.x + node + 2u] = away;
        ray_world[own.x + node + 3u] = ray_world[u.mesh.x + node + 3u];
        return;
    }
    let b = around_child(second, own.x, own.y);
    ray_world[own.x + node + 2u] = vec4<f32>(b.lo, 0.0);
    ray_world[own.x + node + 3u] = vec4<f32>(b.hi, 0.0);
}

fn around_thing(child: u32) -> Bounds {
    if ((child & RAY_LEAF) == 0u) {
        return both_of(u.mesh.x + child * 4u);
    }
    let slot = child & 0x0fffffffu;
    let own = both_of(ray_ids(slot).x);
    let middle = (own.lo + own.hi) * 0.5;
    let half = (own.hi - own.lo) * 0.5;
    let m = copy_instance(slot);
    let x = ray_world[m].xyz;
    let y = ray_world[m + 1u].xyz;
    let z = ray_world[m + 2u].xyz;
    let at = x * middle.x + y * middle.y + z * middle.z + ray_world[m + 3u].xyz;
    let reach = abs(x) * half.x + abs(y) * half.y + abs(z) * half.z;
    return Bounds(at - reach, at + reach);
}

// The same of the tree over the things, in its place.
@compute @workgroup_size(64)
fn stand_things(@builtin(global_invocation_id) id: vec3<u32>) {
    let i = id.y * ROW + id.x;
    if (i >= u.nodes.z) {
        return;
    }
    let node = u.mesh.x + listed(u.nodes.x, u.nodes.y + i) * 4u;
    let first = bitcast<u32>(ray_world[node].w);
    let second = bitcast<u32>(ray_world[node + 1u].w);
    let a = around_thing(first);
    ray_world[node] = vec4<f32>(a.lo, bitcast<f32>(first));
    ray_world[node + 1u] = vec4<f32>(a.hi, bitcast<f32>(second));
    if (ray_world[node + 2u].x < 1e30) {
        let b = around_thing(second);
        ray_world[node + 2u] = vec4<f32>(b.lo, 0.0);
        ray_world[node + 3u] = vec4<f32>(b.hi, 0.0);
    }
}

// Writes where triangles are there, a bit for each of their cells. Here `copies` is how many squares, cells along each one's side,
// the row of texels where all of them begin, and how many are in a row; `mesh` the vec4 where the bits begin, and how many squares are
// before these.
@compute @workgroup_size(64)
fn pack_cells(@builtin(global_invocation_id) id: vec3<u32>) {
    let i = id.y * ROW + id.x;
    let side = u.copies.y;
    let words = side * side / 32u;
    if (i >= u.copies.x * words) {
        return;
    }
    let square = i / words + u.mesh.y;
    let corner = vec2<u32>(square % u.copies.w, square / u.copies.w) * side + vec2<u32>(0u, u.copies.z);
    var bits = 0u;
    for (var k = 0u; k < 32u; k = k + 1u) {
        let cell = (i % words) * 32u + k;
        bits = bits | (select(0u, 1u, textureLoad(stood_tex, corner + vec2<u32>(cell % side, cell / side), 0).x > 0.5) << k);
    }
    ray_world[u.mesh.x + (i >> 2u)][i & 3u] = bitcast<f32>(bits);
}
