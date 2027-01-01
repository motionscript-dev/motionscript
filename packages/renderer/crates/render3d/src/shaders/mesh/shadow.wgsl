// ─── Shadows ────────────────────────────────────────────────────────────────
// A map holds what is nearest to its light, whichever way it faces. A point asks it twice: first what blocks the light
// near the way to it, and how far off that is, then over as wide a disk as the light's own width makes of that distance.
// Each texel is held against the plane of the face the point is on, at that texel, so a surface never blocks itself and
// what stands on it does from the first texel.

fn interleaved_gradient_noise(p: vec2<f32>) -> f32 {
    return fract(52.9829189 * fract(dot(p, vec2<f32>(0.06711056, 0.00583715))));
}

// What a reduction's depths are rounded to.
const STEP: f32 = 1.0 / 4095.0;
const SOFT: f32 = 0.0;
const SHARP: f32 = 1.0;
const FEW: f32 = 2.0;
// How a shadow's slope follows from its samples: 3 at the middle of a straight edge's blur, more towards its ends.
const KEEP: f32 = 3.5;
// How much nearer to the light than the face, in texels, may be what lies a texel off: a wall rises like that from the floor it
// meets, and blocks nothing.
const CORNER: f32 = 0.7;
// What a texel may be off by, of its width.
const SLACK: f32 = 0.02;
// How many texels wide the narrowest blur is that counts as one.
const LEAST_BLUR: f32 = 3.0;
// Vogel's spiral, turned by each pixel its own way: `LOOKS` closer together near the middle, `TAPS` evenly over the disk.
const LOOKS = array<vec2<f32>, 8>(
    vec2<f32>(0.0625, 0.0000), vec2<f32>(-0.1383, 0.1267), vec2<f32>(0.0273, -0.3113), vec2<f32>(0.2662, 0.3472),
    vec2<f32>(-0.5539, -0.0980), vec2<f32>(0.5801, -0.3690), vec2<f32>(-0.2109, 0.7846), vec2<f32>(-0.4321, -0.8320),
);
const TAPS = array<vec2<f32>, 16>(
    vec2<f32>(0.1768, 0.0000), vec2<f32>(-0.2258, 0.2068), vec2<f32>(0.0346, -0.3938), vec2<f32>(0.2846, 0.3712),
    vec2<f32>(-0.5222, -0.0924), vec2<f32>(0.4947, -0.3147), vec2<f32>(-0.1655, 0.6155), vec2<f32>(-0.3156, -0.6076),
    vec2<f32>(0.6846, 0.2500), vec2<f32>(-0.7123, 0.2940), vec2<f32>(0.3434, -0.7337), vec2<f32>(0.2537, 0.8089),
    vec2<f32>(-0.7647, -0.4432), vec2<f32>(0.8971, -0.1972), vec2<f32>(-0.5475, 0.7788), vec2<f32>(-0.1265, -0.9761),
);

// Where the map of light `m` holds a point. What is nearer to a sun than its map begins still blocks it, and is moved to
// there; a lamp's map begins nearer than anything that casts, and a corner moved there would bend a triangle that reaches
// past the lamp.
fn onto_map(m: mat4x4<f32>, world: vec4<f32>) -> vec4<f32> {
    let at = m * world;
    let sun = all(vec3<f32>(m[0].w, m[1].w, m[2].w) == vec3<f32>(0.0));
    return vec4<f32>(at.xy, select(at.z, max(at.z, 0.0), sun), at.w);
}

// Off when the scene has no shadows: all of this is compiled out.
override SHADOWS: bool;

// What the light falls on here: the plane of the triangle itself, the normal it is shaded with but for its pictures', how
// far it lies under the round shape it stands for, and half of what the pixel covers.
var<private> lit_face: vec3<f32>;
var<private> lit_normal: vec3<f32>;
var<private> lit_bulge: f32;
var<private> lit_pixel: f32;

fn face_light(p: vec3<f32>, n: vec3<f32>, bulge: f32) {
    lit_bulge = bulge;
    let dx = world_dx(p);
    let dy = world_dy(p);
    let face = cross(dx, dy);
    let area = length(face);
    lit_normal = n;
    lit_face = n;
    if (area > 0.0) {
        let own = face * (select(1.0, -1.0, dot(face, n) < 0.0) / area);
        // Differences this small are more likely rounding than a face of its own.
        lit_face = select(own, n, dot(own, n) > 0.995);
    }
    lit_pixel = 0.5 * min(length(dx), length(dy));
}

// A point shadow's face for direction `d`: major axis, the renderer's CUBE_FACES order.
fn cube_face(d: vec3<f32>) -> i32 {
    let a = abs(d);
    if (a.x >= a.y && a.x >= a.z) {
        return select(1, 0, d.x > 0.0);
    }
    if (a.y >= a.z) {
        return select(3, 2, d.y > 0.0);
    }
    return select(5, 4, d.z > 0.0);
}

// A point on a map, and what a look around there found.
struct Found {
    // How much light comes; less than none where that takes samples over the light's disk.
    lit: f32,
    at: vec3<f32>,
    // How the face falls away over a texel.
    slope: vec2<f32>,
    slack: f32,
    // What a pixel covers of the map.
    widest: f32,
    // How wide what blocks the light blurs: over all looks its number, sum, and sums of its squares and cubes.
    looks: vec4<f32>,
    // How many looks are in front of the face, and of those that are too far aside to block light here, how wide they blur,
    // summed.
    front: f32,
    aside: f32,
    // No blur is wider.
    most: f32,
}

fn known(lit: f32) -> Found {
    var out: Found;
    out.lit = lit;
    return out;
}

// The most a lamp's blur has room for on its map. A sun's map has room for all that anything known to it blurs.
fn widest_blur(layer: i32, sun: bool) -> f32 {
    return select(frame.shadow_layers[layer].reach.z, 1e9, sun);
}

// A lamp off the map's axis looks longer on it, away from the middle: which way, and by how much; and that taken back.
fn lamp_shape(layer: i32, at: vec2<f32>, size: f32, sun: bool) -> vec4<f32> {
    if (sun) {
        return vec4<f32>(0.0);
    }
    let off = (at - size * 0.5) * frame.shadow_layers[layer].reach.w;
    let q = max(dot(off, off), 1e-8);
    let long = sqrt(1.0 + q);
    return vec4<f32>(off, (long - 1.0) / q, (1.0 / long - 1.0) / q);
}

fn onto_lamp(shape: vec4<f32>, v: vec2<f32>) -> vec2<f32> {
    return v + shape.xy * (dot(shape.xy, v) * shape.z);
}

fn off_lamp(shape: vec4<f32>, v: vec2<f32>) -> vec2<f32> {
    return v + shape.xy * (dot(shape.xy, v) * shape.w);
}

// As sharp as the map is: the average over a square `reach.y` texels wide, from four samples of one texel each. The hardware holds
// the texels around a sample against one depth, so the face's plane comes nearer to the light by what it falls away among them.
fn sharp_shadow(layer: i32, size: f32, at: vec3<f32>, slope: vec2<f32>, slack: f32) -> f32 {
    let aside = 0.5 * frame.shadow_layers[layer].reach.y - 0.5;
    let z = at.z - slack - 0.5 * (abs(slope.x) + abs(slope.y)) - slack * (CORNER / SLACK);
    let along = vec2<f32>(slope.x + slope.y, slope.x - slope.y) * aside;
    let p = at.xy / size;
    let o = vec2<f32>(aside, -aside) / size;
    return 0.25 * (textureSampleCompareLevel(shadow_tex, shadow_sampler, p + o.xx, layer, saturate(z + along.x))
        + textureSampleCompareLevel(shadow_tex, shadow_sampler, p + o.xy, layer, saturate(z + along.y))
        + textureSampleCompareLevel(shadow_tex, shadow_sampler, p + o.yx, layer, saturate(z - along.y))
        + textureSampleCompareLevel(shadow_tex, shadow_sampler, p + o.yy, layer, saturate(z - along.x)));
}

// What of the light one map lets through to `world`, as far as looking for what blocks it tells. `l`: the way to the light.
fn seek(layer: i32, size: f32, filtering: f32, sun: bool, on_map: vec4<f32>, l: vec3<f32>, distance: f32, turned: mat2x2<f32>) -> Found {
    let matrix = frame.shadow_layers[layer].matrix;
    let reach = frame.shadow_layers[layer].reach;
    let away = on_map.w;
    let texel = reach.w * away;
    // How deep a texel is wide.
    let deep = frame.shadow_layers[layer].blend.w / away;
    // The face of a round shape can look away from a light its normal still faces.
    var n = lit_normal;
    if (dot(lit_face, l) > 0.05) {
        n = lit_face;
    }
    let c = on_map + matrix * vec4<f32>(lit_normal * lit_bulge + n * (texel * 0.5), 0.0);
    let at = c.xyz / c.w;

    // How the face's plane falls away over the map: by its tilt against the two ways across, for how it faces the light.
    let forward = vec3<f32>(matrix[0].w, matrix[1].w, matrix[2].w) * (size * 0.5);
    let u = vec3<f32>(matrix[0].x, matrix[1].x, matrix[2].x) - forward;
    let v = vec3<f32>(matrix[0].y, matrix[1].y, matrix[2].y) - forward;
    let facing = dot(n, l) * select(distance, 1.0, sun);
    var slope = vec2<f32>(dot(n, u), dot(n, v)) * (reach.w * frame.shadow_layers[layer].blend.w / max(facing, 1e-6));
    slope = slope * min(1.0, 60.0 * deep / max(length(slope), 1e-20));
    let slack = SLACK * deep + 3e-7;
    let tilt_across = abs(slope.x) + abs(slope.y);

    let levels = i32(textureNumLevels(shadow_tex));
    if (filtering == FEW) {
        var sum = 0.0;
        for (var i = 0; i < 5; i = i + 1) {
            let o = turned * TAPS[i] * 2.7;
            let z = at.z + dot(slope, o) - tilt_across * 0.5 - slack;
            sum = sum + textureSampleCompareLevel(shadow_tex, shadow_sampler, (at.xy + o) / size, layer, saturate(z));
        }
        return known(sum * 0.2);
    }

    // As far as anything could blur here, going by what is nearest to the light around; then around no farther than that.
    var most = select(min(at.z * reach.x, reach.z), 0.0, filtering == SHARP);
    for (var i = 0; i < 4 && most > 2.0; i = i + 1) {
        let level = clamp(i32(ceil(log2(most + 2.0))), 2, levels - 1);
        let square = f32(1 << u32(level));
        let corner = floor(at.xy / square);
        let z = textureLoad(shadow_tex, vec2<i32>(corner), layer, level) * 4096.0;
        let near = floor(z) / 4095.0;
        // The face's plane where that is nearest there, or the map's far end, past which nothing is known to block.
        let plane = min(at.z + dot(slope, (corner + 0.5) * square - at.xy) - (1.5 * square - 2.0) * tilt_across - slack, 1.0);
        if (fract(z) * (4096.0 / 4095.0) < plane) {
            // Even what is farthest from the light blocks it.
            return known(0.0);
        }
        let before = most;
        most = min(max(at.z - near, 0.0) * reach.x, most);
        if (most < 4.0 && near >= plane - STEP) {
            // As good as sharp: what little hides within the plane's own tilt blurs no wider.
            most = 0.0;
        }
        if (most > 0.8 * before) {
            break;
        }
    }
    let widest = select(min(lit_pixel / texel, 8.0), 0.0, filtering == SHARP);
    if (max(most, widest) <= 2.0) {
        return known(sharp_shadow(layer, size, at, slope, slack));
    }
    let shape = lamp_shape(layer, at.xy, size, sun);
    // The average of what blocks the light, looked for in squares a sixteenth of the way across or less.
    let level = clamp(i32(log2(most * 0.125)), 0, levels - 1);
    let square = f32(1 << u32(level));
    let half_tilt = tilt_across * select(1.5 * square - 2.0, 0.5 * (square - 1.0), level < 2);
    let middle = at.xy / square;
    let ways = turned * (most / square);
    let one = vec4<f32>(1.0);
    var looks = vec4<f32>(0.0);
    var front = 0.0;
    var aside = 0.0;
    for (var i = 0; i < 8; i = i + 4) {
        let a = floor(middle + onto_lamp(shape, ways * LOOKS[i]));
        let b = floor(middle + onto_lamp(shape, ways * LOOKS[i + 1]));
        let c = floor(middle + onto_lamp(shape, ways * LOOKS[i + 2]));
        let d = floor(middle + onto_lamp(shape, ways * LOOKS[i + 3]));
        var z = vec4<f32>(
            textureLoad(shadow_tex, vec2<i32>(a), layer, level),
            textureLoad(shadow_tex, vec2<i32>(b), layer, level),
            textureLoad(shadow_tex, vec2<i32>(c), layer, level),
            textureLoad(shadow_tex, vec2<i32>(d), layer, level),
        );
        if (level > 0) {
            z = floor(z * 4096.0) / 4095.0 + STEP;
        }
        let x = (vec4<f32>(a.x, b.x, c.x, d.x) + 0.5) * square - at.x;
        let y = (vec4<f32>(a.y, b.y, c.y, d.y) + 0.5) * square - at.y;
        // No wider than was looked: what stands close to a lamp would blur past its map.
        let blur = min((at.z - z) * reach.x, vec4<f32>(widest_blur(layer, sun)));
        let off = (shape.x * x + shape.y * y) * shape.w;
        let ox = x + shape.x * off;
        let oy = y + shape.y * off;
        let within = max(blur + square, vec4<f32>(0.0));
        // In front of the face, and between here and some part of the light.
        let covered = select(vec4<f32>(0.0), vec4<f32>(1.0), z < min(at.z - slack - half_tilt + slope.x * x + slope.y * y, vec4<f32>(1.0)));
        let hit = select(vec4<f32>(0.0), covered, ox * ox + oy * oy <= within * within);
        let wide = hit * blur;
        looks = looks + vec4<f32>(dot(hit, one), dot(wide, one), dot(wide, blur), dot(wide * blur, blur));
        front = front + dot(covered, one);
        aside = aside + dot(covered - hit, blur);
    }
    return Found(-1.0, at, slope, slack, widest, looks, front, aside, most);
}

// The step a height is on, by how wide it blurs: each is twice as high as the one before, and the lowest is as good as sharp.
fn step_of(blur: f32) -> u32 {
    return u32(clamp(floor(log2(max(blur, 1e-3) / LEAST_BLUR)) + 1.0, 0.0, 11.0));
}

fn foot_of(step: u32) -> f32 {
    return LEAST_BLUR * exp2(f32(step) - 1.0);
}

// A number for each of twelve steps, in five bits.
fn one_at(step: u32) -> vec2<u32> {
    return select(vec2<u32>(1u, 0u), vec2<u32>(0u, 1u), step > 5u) << vec2<u32>((step % 6u) * 5u);
}

fn count_at(counts: vec2<u32>, step: u32) -> f32 {
    return f32((select(counts.x, counts.y, step > 5u) >> ((step % 6u) * 5u)) & 31u);
}

// How wide what the map holds `aside` blurs on the face; 0 for the face itself.
fn stands(f: Found, layer: i32, aside: vec2<f32>) -> f32 {
    let p = floor(f.at.xy + aside);
    let z = textureLoad(shadow_tex, vec2<i32>(p), layer, 0);
    let face = f.at.z - f.slack - 0.5 * (abs(f.slope.x) + abs(f.slope.y)) + dot(f.slope, p + 0.5 - f.at.xy);
    return select(0.0, (f.at.z - z) * frame.shadow_layers[layer].reach.x, z < min(face, 1.0));
}

// Where things of several heights block the light: each way to the lamp is followed through the map from the top down, and a thing
// is in the way where it is as high as the way is there. What hides behind something higher is most likely as it is on the
// other ways. Two blurs laid over each other instead would tear where one gives way to the other.
fn by_height(f: Found, layer: i32, shape: vec4<f32>, turned: mat2x2<f32>) -> vec4<f32> {
    let top = step_of(f.most);
    // On how many ways each step is blocked, and free, and where something of it goes out of sight behind something higher.
    var blocked = vec2<u32>(0u);
    var free = vec2<u32>(0u);
    var goes_on = vec2<u32>(0u);
    var hiding = 0.0;
    // Of each way: the steps it does not see, a bit each, and above them the one that blocks it, and one.
    var ways: array<u32, 16>;
    for (var i = 0; i < 16; i = i + 1) {
        let o = onto_lamp(shape, turned * TAPS[i]);
        var step = top;
        var high = foot_of(top);
        var before = 1e9;
        // What was last seen below the way, and what was where something higher began to hide it.
        var under = 0.0;
        var seen = false;
        var last_seen = -1.0;
        var counted = 99u;
        var way = 0u;
        for (var n = 0; n < 24; n = n + 1) {
            let lowest = step == 0u;
            let h = stands(f, layer, o * max(select(high, LEAST_BLUR * 0.6, lowest), f.widest));
            if (h < select(high * 0.98, 1e-6, lowest)) {
                under = h;
                seen = true;
                free = free + select(one_at(step), vec2<u32>(0u), counted == step);
                counted = step;
            } else {
                var hit = h < before * 1.02;
                // Less than three times as high, or a little lower where it should be, it is a slanting surface going on.
                if (!hit) {
                    way = way | select(0u, 1u << step, h > high * 3.0);
                    last_seen = select(last_seen, under, seen);
                    seen = false;
                } else if (!lowest && h > high * 1.1) {
                    hit = stands(f, layer, o * max(min(h, before), f.widest)) >= h * 0.7;
                }
                under = 0.0;
                if (hit) {
                    blocked = blocked + one_at(step);
                    free = free - select(vec2<u32>(0u), one_at(step), counted == step);
                    way = way | ((step + 1u) << 16u);
                    break;
                }
            }
            if (lowest) {
                break;
            }
            if (under < foot_of(step) * 1.02) {
                before = foot_of(step);
                step = step - 1u;
            }
            high = max(foot_of(step), select(under, 0.0, step == 0u));
        }
        ways[i] = way;
        hiding = hiding + select(0.0, 1.0, last_seen >= 0.0);
        goes_on = goes_on + select(vec2<u32>(0u), one_at(step_of(last_seen)), last_seen > 0.0);
    }
    var lit = 0.0;
    var slide = vec2<f32>(0.0);
    var middle = vec2<f32>(0.0);
    var steeps = 0.0;
    for (var i = 0; i < 16; i = i + 1) {
        let o = turned * TAPS[i];
        let by = ways[i] >> 16u;
        var open = select(1.0, 0.0, by > 0u);
        var steep = (1.0 - open) / max(foot_of(by) * 0.7, f.widest);
        for (var left = ways[i] & 0xffffu; left != 0u; left = left & (left - 1u)) {
            let step = firstTrailingBit(left);
            let clear = count_at(free, step);
            let part = (clear + 2.0 - 2.0 * count_at(goes_on, step) / max(hiding, 1.0)) / (clear + count_at(blocked, step) + 2.0);
            steep = steep + open * (1.0 - part) / max(foot_of(step) * 1.4, f.widest);
            open = open * part;
        }
        lit = lit + open;
        slide = slide - o * steep;
        middle = middle + o;
        steeps = steeps + steep;
    }
    // Where hardly any light is left, no edge changes much.
    return vec4<f32>(lit / 16.0, off_lamp(shape, slide + middle * (steeps / 16.0)) * (KEEP / 16.0 * min(lit * 0.25, 1.0)), 1.0);
}

// The samples of what `seek` left open: how much light comes, how fast that changes over the map, a texel on, and whether it
// is a blur at all. `looks`, `front` and `aside` are the point's own, or what more of them say.
fn sampled(f: Found, layer: i32, size: f32, sun: bool, looks: vec4<f32>, front: f32, aside: f32, turned: mat2x2<f32>) -> vec4<f32> {
    let deep = 1.0 / max(frame.shadow_layers[layer].reach.x, 1e-6);
    // Near and far things may block the light together. Two widths, and how many are the wider, have these three averages.
    let average = looks.yzw / max(looks.x, 0.25);
    let blur = average.x;
    let spread = sqrt(max(average.y - blur * blur, 0.0));
    let lean = (average.z - 3.0 * blur * average.y + 2.0 * blur * blur * blur) / max(spread * spread * spread, 1e-6);
    let odds = clamp(0.5 - 0.5 * lean / sqrt(4.0 + lean * lean), 0.02, 0.98);
    let wider = max(min(blur + spread * sqrt((1.0 - odds) / odds), widest_blur(layer, sun)), f.widest);
    if (wider <= 2.0) {
        return vec4<f32>(sharp_shadow(layer, size, f.at, f.slope, f.slack), 0.0, 0.0, 0.0);
    }
    let steep = (abs(f.slope.x) + abs(f.slope.y)) * 0.75;
    let at = f.at.xy / size;
    let shape = lamp_shape(layer, f.at.xy, size, sun);
    // What shows around the edge of what blocks the light too, and whether all of it blurs alike.
    let others = max(front - looks.x, 0.0);
    let uneven = max(spread, abs(aside - others * blur) / max(others, 1.0)) > 0.12 * blur;
    let wide = max(wider, aside / max(others, 1.0)) > 4.0;
    if (uneven && wide) {
        return by_height(f, layer, shape, turned);
    }
    if (spread > 0.12 * blur) {
        let narrower = max(blur - spread * sqrt(odds / (1.0 - odds)), 0.0);
        let near = max(max(narrower, f.widest), 0.75);
        let split = saturate(f.at.z - 0.5 * (narrower + wider) * deep);
        let front_of = f.at.z - min(steep, 0.5 * near * deep) - f.slack;
        let tilt = onto_lamp(shape, f.slope) * near;
        // Each sum also counts which way over the lamp its samples lie.
        var past = vec3<f32>(0.0);
        var hides = vec3<f32>(0.0);
        var passes = vec3<f32>(0.0);
        var both = vec2<f32>(0.0);
        var middle = vec2<f32>(0.0);
        for (var i = 0; i < 16; i = i + 1) {
            // One part of the lamp: whether something far off blocks it, and something near by, where nothing far off hides that.
            let o = turned * TAPS[i];
            let on = onto_lamp(shape, o) / size;
            let a = textureSampleCompareLevel(shadow_tex, shadow_sampler, at + on * wider, layer, split);
            let b = textureSampleCompareLevel(shadow_tex, shadow_sampler, at + on * near, layer, split);
            // What is near by counts only if it is far enough off to be between here and that part.
            let beyond = max(length(o) * near - 1.5, 0.0) * 0.5 * deep;
            let c = textureSampleCompareLevel(shadow_tex, shadow_sampler, at + on * near, layer, saturate(max(min(front_of + dot(tilt, o), f.at.z - beyond - f.slack), split)));
            past = past + a * vec3<f32>(1.0, o);
            hides = hides + b * vec3<f32>(1.0, o);
            passes = passes + c * vec3<f32>(1.0, o);
            both = both + a * vec2<f32>(c, 1.0 - b);
            middle = middle + o;
        }
        let open = passes.x / max(hides.x, 1e-3);
        let slide = (past.yz - middle * (past.x / 16.0)) * (open / wider) + (passes.yz - open * hides.yz) * (past.x / (16.0 * near));
        return vec4<f32>((both.x + both.y * open) / 16.0, off_lamp(shape, slide) * (KEEP / 16.0), 1.0);
    }
    let radius = max(blur, f.widest);
    // The hardware compares four texels at one depth, so they are held against the plane a little nearer to the light.
    let front_of = f.at.z - min(steep, 0.5 * radius * deep) - f.slack;
    // A tap counts what is far enough off to be between here and that part of the light. Not where all around is covered:
    // what is nearest to the light then hides that what is behind it goes on, and light would come in there. By degrees, or a pixel
    // with one look past it all would be a bright dot.
    let behind = 1.0 - textureSampleCompareLevel(shadow_tex, shadow_sampler, at, layer, saturate(front_of));
    let hidden = saturate(front * 1.5 - 9.75) * behind;
    let nearer = 0.5 * (1.0 - hidden) * deep;
    let tilt = onto_lamp(shape, f.slope) * radius;
    var sum = 0.0;
    var more = vec2<f32>(0.0);
    var middle = vec2<f32>(0.0);
    for (var i = 0; i < 16; i = i + 1) {
        let o = turned * TAPS[i];
        let beyond = max(length(o) * blur - 1.5, 0.0) * nearer;
        let z = min(front_of + dot(tilt, o), f.at.z - beyond - f.slack);
        let lit = textureSampleCompareLevel(shadow_tex, shadow_sampler, at + onto_lamp(shape, o) * (radius / size), layer, saturate(z));
        sum = sum + lit;
        more = more + lit * o;
        middle = middle + o;
    }
    let slide = (more - middle * (sum / 16.0)) / radius;
    // What shows around the edge of that, nearer to the face and blurring at least a third as wide, most likely goes on behind
    // it too: a table under a ball. Light then only passes where neither is.
    let goes_on = select(1.0, 0.0, wide) * saturate((aside / max(others * blur, 1.0) - 0.25) * 10.0) * saturate(front * 1.5 - 9.75) * behind;
    let open = (1.0 - goes_on * others / max(8.0 - looks.x, 0.01)) / 16.0;
    return vec4<f32>(sum * open, off_lamp(shape, slide) * (KEEP * open), 1.0);
}

// The average over the four pixels drawn together.
fn pooled(v: vec4<f32>, way: vec2<f32>) -> vec4<f32> {
    let row = v + way.x * dpdxFine(v);
    return row + way.y * dpdyFine(row);
}

// How far from a map's middle a point is, in texels; far off one it isn't on.
fn from_middle(on_map: vec4<f32>, size: f32) -> f32 {
    let off = abs(on_map.xy / on_map.w - 0.5 * size);
    return select(1e9, max(off.x, off.y), on_map.w > 0.0);
}

// A light as the face `face_light` was told of sees it.
struct Toward {
    way: vec3<f32>,
    distance: f32,
    sun: bool,
    faces: bool,
    // What of it a surface lets through that hardly faces it: a bump that still does fades out with it.
    under: f32,
    // Its first map, and how many it has here.
    layer: i32,
    count: i32,
    filtering: f32,
}

// `n` is the normal the face is shaded with, `bands` for toon.
fn toward(slot: i32, world: vec3<f32>, n: vec3<f32>, bands: bool) -> Toward {
    let info = frame.shadows[slot].info;
    let there = frame.shadows[slot].at.xyz;
    let distance = length(there - world);
    let sun = info.x < 0.5;
    let way = select((there - world) / distance, there, sun);
    let facing = dot(lit_normal, way);
    let under = saturate(4.0 * facing / select(max(dot(n, way), 1e-4), 1.0, bands));
    var layer = i32(info.y);
    var count = i32(info.z);
    if (info.x > 1.5) {
        layer = layer + cube_face(world - there);
        count = 1;
    }
    return Toward(way, distance, sun, facing > 0.0, under, layer, count, info.w);
}

// What of `left` one map has to say, and what it finds.
struct Part {
    share: f32,
    found: Found,
}

fn part(t: Toward, i: i32, left: f32, size: f32, world: vec3<f32>, turned: mat2x2<f32>) -> Part {
    let layer = t.layer + i;
    let blend = frame.shadow_layers[layer].blend;
    let on_map = frame.shadow_layers[layer].matrix * vec4<f32>(world, 1.0);
    let far = from_middle(on_map, size);
    var share = select(left, 0.0, far > select(0.5 * size, blend.y, t.sun && i == t.count - 1));
    if (i < t.count - 1) {
        share = left * blend.z * (1.0 - smoothstep(blend.x, blend.y, far));
    }
    if (share <= 0.004) {
        return Part(0.0, known(1.0));
    }
    return Part(share, seek(layer, size, t.filtering, t.sun, on_map, t.way, t.distance, turned));
}

fn own_turn(frag: vec2<f32>) -> mat2x2<f32> {
    let phi = interleaved_gradient_noise(frag) * 2.0 * PI;
    return mat2x2<f32>(cos(phi), sin(phi), -sin(phi), cos(phi));
}

// How much of a light reaches the face `face_light` was told of.
fn get_shadow(slot: i32, world: vec3<f32>, n: vec3<f32>, frag: vec2<f32>, bands: bool) -> f32 {
    let t = toward(slot, world, n, bands);
    if (!t.faces) {
        // Its own far side: bands are drawn there as they are, and nothing else is lit.
        return select(0.0, 1.0, bands);
    }
    let size = f32(textureDimensions(shadow_tex).x);
    let turned = own_turn(frag);
    var sum = 0.0;
    var left = 1.0;
    for (var i = 0; i < t.count && left > 0.004; i = i + 1) {
        let p = part(t, i, left, size, world, turned);
        var lit = p.found.lit;
        if (lit < 0.0) {
            lit = sampled(p.found, t.layer + i, size, t.sun, p.found.looks, p.found.front, p.found.aside, turned).x;
        }
        sum = sum + p.share * lit;
        left = left - p.share;
    }
    return select(t.under * (sum + left), mix(1.0, sum + left, t.under), bands);
}

// The same with less noise, put together from what the four pixels drawn together find: for where all four come by, whether
// `wanted` or not.
fn pixel_shadow(slot: i32, world: vec3<f32>, n: vec3<f32>, frag: vec2<f32>, bands: bool, wanted: bool) -> f32 {
    let t = toward(slot, world, n, bands);
    let count = select(i32(frame.shadows[slot].info.z), 1, frame.shadows[slot].info.x > 1.5);
    let size = f32(textureDimensions(shadow_tex).x);
    let turned = own_turn(frag);
    let to_middle = 0.5 - vec2<f32>(vec2<i32>(frag) & vec2<i32>(1));
    var sum = 0.0;
    var left = 1.0;
    for (var i = 0; i < count; i = i + 1) {
        let layer = t.layer + i;
        var p = Part(0.0, known(1.0));
        if (wanted && t.faces && left > 0.004) {
            p = part(t, i, left, size, world, turned);
        }
        // Those that blur share their looks, where they are on one map.
        let blurs = select(0.0, 1.0, p.found.lit < 0.0);
        var looks = pooled(p.found.looks, to_middle);
        var about = pooled(vec4<f32>(1.0, f32(layer), p.found.front, p.found.aside) * blurs, to_middle);
        let alike = abs(about.y - f32(layer) * about.x) < 0.01;
        if (!alike || blurs == 0.0) {
            looks = p.found.looks;
            about = vec4<f32>(1.0, 0.0, p.found.front, p.found.aside);
        }
        var got = vec4<f32>(p.found.lit, 0.0, 0.0, 0.0);
        if (p.found.lit < 0.0) {
            got = sampled(p.found, layer, size, t.sun, looks / about.x, about.z / about.x, about.w / about.x, turned);
        }
        // Then their samples: each pixel's average, moved along the shadow's slope to where the pixel is.
        let all = pooled(vec4<f32>(got.xyz, 1.0) * got.w, to_middle);
        let place = pooled(vec4<f32>(p.found.at.xy * got.w, 0.0, 0.0), to_middle);
        var lit = got.x;
        if (got.w > 0.0 && alike) {
            lit = saturate((all.x + dot(all.yz, p.found.at.xy - place.xy / all.w)) / all.w);
        }
        sum = sum + p.share * lit;
        left = left - p.share;
    }
    if (!(wanted && t.faces)) {
        return select(0.0, 1.0, bands || !wanted);
    }
    return select(t.under * (sum + left), mix(1.0, sum + left, t.under), bands);
}

// The same for a point in the air, which has no face: one sample, for what adds up many along a ray.
fn air_shadow(slot: i32, world: vec3<f32>) -> f32 {
    let info = frame.shadows[slot].info;
    var layer = i32(info.y);
    let size = f32(textureDimensions(shadow_tex).x);
    var c = vec4<f32>(0.0);
    if (AREA && frame.shadows[slot].at.w > 0.0) {
        // A soft box's map may lie in a level that a comparison doesn't read.
        c = frame.shadow_layers[layer].matrix * vec4<f32>(world, 1.0);
        let level = i32(frame.shadow_layers[layer].blend.y);
        let at = c.xy / c.w;
        if (from_middle(c, size / f32(1 << u32(level))) > 0.5 * size / f32(1 << u32(level))) {
            return 1.0;
        }
        return select(0.0, 1.0, (c.z - frame.shadow_layers[layer].blend.w) / c.w <= textureLoad(shadow_tex, vec2<i32>(at), layer, level));
    }
    if (info.x > 1.5) {
        layer = layer + cube_face(world - frame.shadows[slot].at.xyz);
        c = frame.shadow_layers[layer].matrix * vec4<f32>(world, 1.0);
    } else {
        let last = layer + i32(info.z) - 1;
        c = frame.shadow_layers[layer].matrix * vec4<f32>(world, 1.0);
        while (layer < last && from_middle(c, size) > frame.shadow_layers[layer].blend.y) {
            layer = layer + 1;
            c = frame.shadow_layers[layer].matrix * vec4<f32>(world, 1.0);
        }
        if (from_middle(c, size) > 0.5 * size) {
            return 1.0;
        }
    }
    let z = c.z / c.w - frame.shadow_layers[layer].blend.w / c.w;
    return textureSampleCompareLevel(shadow_tex, shadow_sampler, c.xy / c.w / size, layer, saturate(z));
}

// The same on a face, from far enough off it that it is not in its own shadow.
fn rough_shadow(slot: i32, world: vec3<f32>, n: vec3<f32>) -> f32 {
    let info = frame.shadows[slot].info;
    let wide = frame.shadow_layers[i32(info.y)].reach.w * select(length(frame.shadows[slot].at.xyz - world), 1.0, info.x < 0.5);
    return air_shadow(slot, world + n * (2.0 * wide));
}
