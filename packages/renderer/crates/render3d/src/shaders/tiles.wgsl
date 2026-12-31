// Which squares of a picture of hits each drawn thing was met in, so that it is drawn there and nowhere else (`vs_hit`): counted for
// each, then laid out one thing after the other.

struct TilesU {
    // width and height of the picture, how many things are drawn, how many pairs there is room for
    size: vec4<u32>,
};

@group(0) @binding(0) var<uniform> u: TilesU;
@group(0) @binding(1) var<storage, read> hits: array<vec4<u32>>;
// How many pairs there are, then of each thing how many squares it is in.
@group(0) @binding(2) var<storage, read_write> counts: array<atomic<u32>>;
// A thing and a square.
@group(0) @binding(3) var<storage, read_write> pairs: array<vec2<u32>>;
@group(0) @binding(4) var<storage, read_write> corners: array<u32>;
// The spots there are (`counts` in bounced.wgsl), or the squares to look at (`squares` in reflected.wgsl).
@group(0) @binding(5) var<storage, read> spots: array<u32>;
// The arguments of `lay`, then those of each thing's draw.
@group(1) @binding(0) var<storage, read_write> args: array<u32>;

const NOTHING: u32 = 0xffffffffu;
const COLOURED: u32 = 2u;

fn pair(thing: u32, square: vec2<u32>) {
    let n = atomicAdd(&counts[0], 1u);
    if (n < u.size.w) {
        pairs[n] = vec2<u32>(thing, square.x | (square.y << 16u));
        atomicAdd(&counts[thing + 1u], 1u);
    }
}

// Each coloured spot is a square of its own, two pixels wide.
@compute @workgroup_size(64)
fn sort_spots(@builtin(global_invocation_id) id: vec3<u32>) {
    let row = u.size.x / 2u;
    if (id.x >= min(spots[COLOURED * 4u], row * u.size.y / 2u)) {
        return;
    }
    let square = vec2<u32>(id.x % row, id.x / row);
    let thing = hits[(square.y * u.size.x + square.x) * 4u].w;
    if (thing != NOTHING) {
        pair(thing, square);
    }
}

const SIDE: u32 = 8u;
var<workgroup> there: array<u32, 64>;

// A picture where each pixel's ray went its own way, in squares of eight by eight.
@compute @workgroup_size(SIDE, SIDE)
fn sort_pixels(@builtin(workgroup_id) group: vec3<u32>, @builtin(local_invocation_id) at: vec3<u32>, @builtin(local_invocation_index) l: u32) {
    var thing = NOTHING;
    let k = group.y * 64u + group.x;
    let word = spots[4u + min(k, spots[3])];
    let square = vec2<u32>(word & 0xffffu, word >> 16u);
    let id = square * SIDE + at.xy;
    if (k < spots[3] && all(id < u.size.xy)) {
        thing = hits[(id.y * u.size.x + id.x) * 2u].w;
    }
    there[l] = thing;
    workgroupBarrier();
    if (thing == NOTHING) {
        return;
    }
    for (var k = 0u; k < l; k = k + 1u) {
        if (there[k] == thing) {
            return;
        }
    }
    pair(thing, square);
}

@compute @workgroup_size(1)
fn sum() {
    let all = min(atomicLoad(&counts[0]), u.size.w);
    args[0] = (all + 63u) / 64u;
    args[1] = 1u;
    args[2] = 1u;
    args[3] = all;
    var at = 0u;
    for (var i = 0u; i < u.size.z; i = i + 1u) {
        let n = atomicLoad(&counts[i + 1u]);
        args[4u + i * 4u] = n * 6u;
        args[5u + i * 4u] = 1u;
        args[6u + i * 4u] = at * 6u;
        args[7u + i * 4u] = 0u;
        atomicStore(&counts[i + 1u], at);
        at = at + n;
    }
}

@compute @workgroup_size(64)
fn lay(@builtin(global_invocation_id) id: vec3<u32>) {
    if (id.x >= min(atomicLoad(&counts[0]), u.size.w)) {
        return;
    }
    let one = pairs[id.x];
    let at = atomicAdd(&counts[one.x + 1u], 1u) * 6u;
    let c = one.y;
    corners[at] = c;
    corners[at + 1u] = c + 65536u;
    corners[at + 2u] = c + 1u;
    corners[at + 3u] = c + 1u;
    corners[at + 4u] = c + 65536u;
    corners[at + 5u] = c + 65537u;
}
