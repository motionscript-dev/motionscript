// Which copies of a mesh a view may see, and which 64s of its clusters it looks at of each: what a processor does for a few
// (`choose` in renderer/clusters.rs). It has where copies stand from the vertex stage's own functions, in front of this.

@group(2) @binding(0) var<uniform> u: CutU;
// copies one after another, 64 at most: the first, and how many
@group(2) @binding(1) var<storage, read> blocks: array<vec2<u32>>;
// as the vertex stage has them, eight vectors each, or three of a scattered one
@group(2) @binding(2) var<storage, read> copies: array<vec4<f32>>;
// of each 64 clusters the least error that made one, the largest of a parent, and a parent's longest edge
@group(2) @binding(3) var<storage, read> spans: array<vec4<f32>>;
@group(2) @binding(4) var<storage, read_write> places: array<Place>;
// how many items come before each block
@group(2) @binding(5) var<storage, read_write> counts: array<u32>;
@group(2) @binding(6) var<storage, read_write> items: array<vec2<u32>>;
// what `mark` and `write` are sent out for, and then `add`
@group(2) @binding(7) var<storage, read_write> sizes: array<u32, 6>;

// `SLACK` in crates/clusters/src/pack.rs.
const SLACK: f32 = 1.01;

fn copy_of(k: u32) -> VsIn {
    var v: VsIn;
    if (COPIES) {
        v.m0 = copies[k * 3u];
        v.m1 = copies[k * 3u + 1u];
        v.m2 = copies[k * 3u + 2u];
        return stood_in(v, u.view_proj);
    }
    v.m0 = copies[k * 5u];
    v.m1 = copies[k * 5u + 1u];
    v.m2 = copies[k * 5u + 2u];
    v.m3 = copies[k * 5u + 3u];
    return v;
}

fn place_of(k: u32) -> Place {
    let v = copy_of(k);
    var p: Place;
    let rows = transpose(mat4x4<f32>(v.m0, v.m1, v.m2, v.m3));
    p.x = rows[0];
    p.y = rows[1];
    p.z = rows[2];
    // A tall one far off is wider across the view, along none of its axes.
    let aside = normalize(vec3<f32>(u.view_proj[0].x, u.view_proj[1].x, u.view_proj[2].x));
    p.size = max(max(length(v.m0.xyz), length(v.m1.xyz)), max(length(v.m2.xyz), length(aside * mat3x3<f32>(v.m0.xyz, v.m1.xyz, v.m2.xyz))));
    p.instance = k;
    let room = dot(v.m0.xyz, cross(v.m1.xyz, v.m2.xyz));
    if (u.front * room > 0.0 && u.across == 0u) {
        let d = u.eye - v.m3.xyz;
        p.eye = vec3<f32>(dot(cross(v.m1.xyz, v.m2.xyz), d), dot(cross(v.m2.xyz, v.m0.xyz), d), dot(cross(v.m0.xyz, v.m1.xyz), d)) / room;
        p.one_sided = 1u;
    }
    return p;
}

// The errors a pixel is worth where the copy is nearest and farthest; no such pair where it isn't seen.
fn worth(p: Place) -> vec2<f32> {
    let at = vec4<f32>(u.sphere.xyz, 1.0);
    let middle = vec3<f32>(dot(p.x, at), dot(p.y, at), dot(p.z, at));
    let reach = (u.sphere.w + u.moved + u.swayed) * p.size;
    for (var i = 0; i < 5; i++) {
        if (dot(u.sides[i], vec4<f32>(middle, 1.0)) < -reach) {
            return vec2<f32>(0.0, -1.0);
        }
    }
    if (p.size <= 0.0) {
        return vec2<f32>(0.0, -1.0);
    }
    let off = distance(middle, u.eye);
    let far = select(vec2<f32>(max(off - reach, 0.0), off + reach), vec2<f32>(1.0), u.across != 0u);
    let w = min(u.pixels / (u.scale * p.size) * far * vec2<f32>(1.0 / SLACK, SLACK) - u.moved, vec2<f32>(1e30));
    // Too near for any but the finest, those are still to be drawn.
    return vec2<f32>(w.x, max(w.y, 0.0));
}

fn looks(w: vec2<f32>, k: u32) -> bool {
    let s = spans[k];
    return s.x * u.stretch <= w.y && s.y * u.stretch + u.bent * s.z * s.z > w.x;
}

var<workgroup> before: array<u32, 64>;

@compute @workgroup_size(64)
fn stand(@builtin(workgroup_id) id: vec3<u32>, @builtin(local_invocation_index) i: u32) {
    let b = id.x + id.y * ACROSS;
    var count = 0u;
    if (b < u.blocks && i < blocks[b].y) {
        var p = place_of(blocks[b].x + i);
        let w = worth(p);
        if (w.y >= 0.0) {
            for (var k = 0u; k < u.clusters / 64u; k++) {
                count += u32(looks(w, k));
            }
        }
        p.count = count;
        places[b * 64u + i] = p;
    }
    before[i] = count;
    storageBarrier();
    workgroupBarrier();
    if (i == 0u && b < u.blocks) {
        var all = 0u;
        for (var j = 0u; j < blocks[b].y; j++) {
            places[b * 64u + j].before = all;
            all += before[j];
        }
        counts[b] = all;
    }
}

@compute @workgroup_size(1)
fn gather() {
    var all = 0u;
    for (var b = 0u; b < u.blocks; b++) {
        let here = counts[b];
        counts[b] = all;
        all += here;
    }
    items[0] = vec2<u32>(all, 0u);
    sizes = array<u32, 6>(min(all, ACROSS), (all + ACROSS - 1u) / ACROSS, 1u, (all + BLOCK - 1u) / BLOCK, 1u, 1u);
}

@compute @workgroup_size(64)
fn spread(@builtin(workgroup_id) id: vec3<u32>, @builtin(local_invocation_index) i: u32) {
    let b = id.x + id.y * ACROSS;
    if (b >= u.blocks || i >= blocks[b].y) {
        return;
    }
    let p = places[b * 64u + i];
    if (p.count == 0u) {
        return;
    }
    let w = worth(p);
    var at = counts[b] + p.before + 1u;
    for (var k = 0u; k < u.clusters / 64u; k++) {
        if (looks(w, k)) {
            items[at] = vec2<u32>(b * 64u + i, k);
            at += 1u;
        }
    }
}
