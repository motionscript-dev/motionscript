// ─── Relief by pixels ───────────────────────────────────────────────────────
// The mesh stays flat, and each pixel looks for where its ray meets the heights (parallax occlusion mapping, Tatarchuk 2006). All
// that is asked of the surface is then asked there. How a value goes from pixel to pixel is asked of the flat mesh: from one height
// to the next it jumps, and a picture read by that would show the jump as a line.

struct Flat {
    world_dx: vec3<f32>,
    world_dy: vec3<f32>,
    local_dx: vec3<f32>,
    local_dy: vec3<f32>,
    still_dx: vec3<f32>,
    still_dy: vec3<f32>,
    uv_dx: vec2<f32>,
    uv_dy: vec2<f32>,
    // Its pictures', of each side (`Spot`) and of the mesh's second uvs (`SECOND_SIDE`).
    laid_dx: array<vec2<f32>, 4>,
    laid_dy: array<vec2<f32>, 4>,
};
var<private> flat_mesh: Flat;

fn world_dx(world: vec3<f32>) -> vec3<f32> {
    if (SUNK) {
        return flat_mesh.world_dx;
    }
    return dpdx(world);
}

fn world_dy(world: vec3<f32>) -> vec3<f32> {
    if (SUNK) {
        return flat_mesh.world_dy;
    }
    return dpdy(world);
}

// What a pixel shows: the fragment itself, or where its ray meets the heights.
fn met(in: VsOut, front: bool) -> VsOut {
    // @maps
    if (SUNK) {
        return sunk(in, front);
    }
    // @end
    return in;
}

// @maps
fn local_dx(in: VsOut) -> vec3<f32> {
    if (SUNK) {
        return flat_mesh.local_dx;
    }
    return dpdx(in.local_pos);
}

fn local_dy(in: VsOut) -> vec3<f32> {
    if (SUNK) {
        return flat_mesh.local_dy;
    }
    return dpdy(in.local_pos);
}

fn uv_dx(in: VsOut) -> vec2<f32> {
    if (SUNK) {
        return flat_mesh.uv_dx;
    }
    return dpdx(in.uv);
}

fn uv_dy(in: VsOut) -> vec2<f32> {
    if (SUNK) {
        return flat_mesh.uv_dy;
    }
    return dpdy(in.uv);
}

// Of `uv`, where the picture in `slot` lies on a side.
fn laid_dx(uv: vec2<f32>, slot: u32, side: u32) -> vec2<f32> {
    if (SUNK) {
        return flat_mesh.laid_dx[side] * vec2<f32>(1.0, upright(slot));
    }
    return dpdx(uv);
}

fn laid_dy(uv: vec2<f32>, slot: u32, side: u32) -> vec2<f32> {
    if (SUNK) {
        return flat_mesh.laid_dy[side] * vec2<f32>(1.0, upright(slot));
    }
    return dpdy(uv);
}

// How many steps a ray takes at most, from the top of the heights to their bottom: more where it runs along them.
const MOST_STEPS: f32 = 48.0;
const LEAST_STEPS: f32 = 6.0;
const SHADE_STEPS: f32 = 16.0;

// What the ray goes through: the way the mesh faces, up; how high the heights' top is over the mesh, and how deep they are; whether
// white is the top. Then what it found: how far across the picture it went, in pixels, how much of the way down, and that in metres
// under the mesh.
struct Heights {
    n: vec3<f32>,
    top: f32,
    deep: f32,
    white_up: bool,
    level: vec3<f32>,
    // Where the pixel is on the flat mesh.
    local: vec3<f32>,
    spot: Spot,
    across: vec2<f32>,
    down: f32,
    under: f32,
};
var<private> heights: Heights;

// How many pixels, across and down, `way` along the flat mesh is.
fn in_pixels(way: vec3<f32>) -> vec2<f32> {
    let a = flat_mesh.world_dx;
    let b = flat_mesh.world_dy;
    let face = cross(a, b);
    return vec2<f32>(dot(cross(way, b), face), dot(cross(a, way), face)) / max(dot(face, face), 1e-37);
}

fn side_of(at: vec2<f32>, side: u32, across: vec2<f32>) -> vec2<f32> {
    return at + flat_mesh.laid_dx[side] * across.x + flat_mesh.laid_dy[side] * across.y;
}

// How far down the surface is there, 0 its top and 1 its bottom.
fn depth_at(across: vec2<f32>) -> f32 {
    let s = heights.spot;
    var h = 0.0;
    if (NOISY && feat(G_NOISE << 3u)) {
        h = pattern(3u, heights.local + flat_mesh.local_dx * across.x + flat_mesh.local_dy * across.y).x;
    } else if (PROJECTED && has(F_PROJECTED)) {
        if (s.w.x > 0.004) {
            h = height_at(side_of(s.x, 0u, across), s.moves[0], s.mixed.x, heights.level.x) * s.w.x;
        }
        if (s.w.y > 0.004) {
            h = h + height_at(side_of(s.y, 1u, across), s.moves[1], s.mixed.y, heights.level.y) * s.w.y;
        }
        if (s.w.z > 0.004) {
            h = h + height_at(side_of(s.z, 2u, across), s.moves[2], s.mixed.z, heights.level.z) * s.w.z;
        }
    } else {
        h = height_at(side_of(s.uv, 0u, across), s.moves[0], s.mixed.x, heights.level.x);
    }
    return select(h, 1.0 - h, heights.white_up);
}

// The finest level that a pixel's narrower side has room for: along the ray it is the steps that say how fine.
fn height_level(side: u32) -> f32 {
    let size = vec2<f32>(textureDimensions(height_tex));
    let a = flat_mesh.laid_dx[side] * size;
    let b = flat_mesh.laid_dy[side] * size;
    return 0.5 * log2(max(min(dot(a, a), dot(b, b)), 1.0));
}

// `in` where its pixel's ray meets the heights, and `spot` with it.
fn sunk(in: VsOut, front: bool) -> VsOut {
    let at = own_spot(in);
    var sides_dx = array<vec2<f32>, 4>(dpdx(at.uv), vec2<f32>(0.0), vec2<f32>(0.0), dpdx(second));
    var sides_dy = array<vec2<f32>, 4>(dpdy(at.uv), vec2<f32>(0.0), vec2<f32>(0.0), dpdy(second));
    if (PROJECTED && has(F_PROJECTED)) {
        sides_dx = array<vec2<f32>, 4>(dpdx(at.x), dpdx(at.y), dpdx(at.z), sides_dx[3]);
        sides_dy = array<vec2<f32>, 4>(dpdy(at.x), dpdy(at.y), dpdy(at.z), sides_dy[3]);
    }
    let none = vec3<f32>(0.0);
    flat_mesh = Flat(dpdx(in.world_pos), dpdy(in.world_pos), dpdx(in.local_pos), dpdy(in.local_pos), none, none, dpdx(in.uv), dpdy(in.uv), sides_dx, sides_dy);
    if (WORN) {
        flat_mesh.still_dx = dpdx(in.still_pos);
        flat_mesh.still_dy = dpdy(in.still_pos);
    }
    spot = at;
    heights.n = geometry_normal(in, front);
    if (!feat(G_SUNK)) {
        return in;
    }
    // Up from the mesh as its vertices would go, whichever side of it this is.
    let turned = (has(F_FLIP_SIDED) != (has(F_DOUBLE_SIDED) && !front));
    let metre = rise(in) * select(1.0, -1.0, turned);
    let high = draw.disp.x * metre;
    heights.white_up = high > 0.0;
    heights.top = draw.disp.y * metre + max(high, 0.0);
    heights.deep = abs(high);
    heights.spot = at;
    heights.local = in.local_pos;
    heights.level = vec3<f32>(height_level(0u), 0.0, 0.0);
    if (PROJECTED && has(F_PROJECTED)) {
        heights.level = vec3<f32>(heights.level.x, height_level(1u), height_level(2u));
    }
    var v = frame.camera_dir.xyz;
    if (frame.camera.w < 0.5) {
        v = normalize(frame.camera.xyz - in.world_pos);
    }
    let up = max(dot(heights.n, v), 0.02);
    // For each metre down.
    let way = in_pixels(heights.n - v / up);
    let start = way * -heights.top;
    let through = way * heights.deep;
    let steps = clamp(ceil(length(through)), LEAST_STEPS, ceil(mix(MOST_STEPS, 0.25 * MOST_STEPS, up)));
    var above = 0.0;
    var gap_above = depth_at(start);
    var below = 0.0;
    var gap_below = 0.0;
    if (gap_above > 0.0) {
        for (var i = 1.0; i <= steps; i = i + 1.0) {
            below = i / steps;
            gap_below = depth_at(start + through * below) - below;
            if (gap_below <= 0.0) {
                break;
            }
            above = below;
            gap_above = gap_below;
        }
        // Between the last above it and the first under it.
        for (var i = 0; i < 3; i = i + 1) {
            let t = mix(above, below, clamp(gap_above / max(gap_above - gap_below, 1e-6), 0.02, 0.98));
            let gap = depth_at(start + through * t) - t;
            if (gap > 0.0) {
                above = t;
                gap_above = gap;
            } else {
                below = t;
                gap_below = gap;
            }
        }
    }
    let down = saturate(mix(above, below, saturate(gap_above / max(gap_above - min(gap_below, 0.0), 1e-6))));
    let across = start + through * down;
    heights.across = across;
    heights.down = down;
    heights.under = down * heights.deep - heights.top;

    var out = in;
    let own = normalize(in.local_normal / max(draw.unit.xyz, vec3<f32>(1e-9)));
    out.world_pos = in.world_pos + flat_mesh.world_dx * across.x + flat_mesh.world_dy * across.y - heights.n * heights.under;
    out.local_pos = in.local_pos + flat_mesh.local_dx * across.x + flat_mesh.local_dy * across.y - own * (heights.under / metre);
    out.still_pos = in.still_pos + flat_mesh.still_dx * across.x + flat_mesh.still_dy * across.y;
    out.uv = in.uv + flat_mesh.uv_dx * across.x + flat_mesh.uv_dy * across.y;
    spot.uv = side_of(at.uv, 0u, across);
    if (SECOND) {
        second = side_of(second, SECOND_SIDE, across);
    }
    if (PROJECTED && has(F_PROJECTED)) {
        spot.x = side_of(at.x, 0u, across);
        spot.y = side_of(at.y, 1u, across);
        spot.z = side_of(at.z, 2u, across);
    }
    if (NOISY && feat(G_NOISE << 3u) && !has(F_FLAT)) {
        // A noise bends the normal by its own gradient too; a picture leaves it to the normal map.
        let g = pattern(3u, out.local_pos).yzw * high;
        let n = bent(heights.n, flat_mesh.world_dx, flat_mesh.world_dy, dot(g, flat_mesh.local_dx), dot(g, flat_mesh.local_dy));
        out.world_normal = select(n, -n, has(F_DOUBLE_SIDED) && !front);
    }
    return out;
}

// The place on the flat mesh that light from `way` crosses to get to `p`: its shadow maps hold the mesh, not the heights.
fn on_flat(p: vec3<f32>, way: vec3<f32>) -> vec3<f32> {
    if (!SUNK) {
        return p;
    }
    return p + way * (heights.under / max(dot(heights.n, way), 0.1));
}

// How much light from `way` gets past the heights around, softly towards the edge of their shade.
fn own_shade(way: vec3<f32>) -> f32 {
    if (!SUNK) {
        return 1.0;
    }
    let up = dot(heights.n, way);
    // Grit a few hundredths of the depth high throws no shade.
    if (!feat(G_SUNK) || up <= 0.0 || heights.down <= 0.05) {
        return 1.0;
    }
    let out = in_pixels(way / max(up, 0.05) - heights.n) * (heights.deep * heights.down);
    var most = 0.0;
    for (var i = 1.0; i < SHADE_STEPS; i = i + 1.0) {
        let t = i / SHADE_STEPS;
        most = max(most, heights.down * (1.0 - t) - depth_at(heights.across + out * t));
    }
    return 1.0 - smoothstep(0.05, 0.15, most);
}
// @end
