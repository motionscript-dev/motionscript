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

// Moves what a map would cut off, nearer to the light than it begins, to where it begins: that blocks the light too.
fn onto_map(at: vec4<f32>) -> vec4<f32> {
    return vec4<f32>(at.xy, max(at.z, 0.0), at.w);
}

// Off when the scene has no shadows: all of this is compiled out.
override SHADOWS: bool = true;

// What the light falls on here: the plane of the triangle itself, the normal it is shaded with but for its pictures', and
// half of what the pixel covers.
var<private> lit_face: vec3<f32>;
var<private> lit_normal: vec3<f32>;
var<private> lit_pixel: f32;
// Whether the last shadow was put together from samples, which each pixel takes its own way.
var<private> lit_grain: f32;

fn face_light(p: vec3<f32>, n: vec3<f32>) {
    let dx = dpdx(p);
    let dy = dpdy(p);
    let face = cross(dx, dy);
    let area = length(face);
    lit_normal = n;
    lit_face = n;
    if (area > 0.0) {
        let own = face * (select(1.0, -1.0, dot(face, n) < 0.0) / area);
        // Differences this small are more likely rounding than a face of its own.
        lit_face = select(own, n, dot(own, n) > 0.995);
    }
    lit_grain = 0.0;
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

// As sharp as the map is: every texel in a square `width` wide, each by how much of it is.
fn sharp_shadow(layer: i32, at: vec3<f32>, slope: vec2<f32>, slack: f32, width: f32) -> f32 {
    let first = floor(at.xy - width * 0.5);
    let texel = first + 0.5 - at.xy;
    let steps = vec3<f32>(0.0, 1.0, 2.0);
    // The first and the last are covered in part, the one between them whole.
    let ends = first + 1.0 - at.xy + width * 0.5;
    let wide = vec3<f32>(ends.x, min(width - ends.x, 1.0), max(width - 1.0 - ends.x, 0.0));
    let high = vec3<f32>(ends.y, min(width - ends.y, 1.0), max(width - 1.0 - ends.y, 0.0));
    let along = at.z - slack + slope.x * (texel.x + steps);
    var dark = 0.0;
    for (var y = 0; y < 3; y = y + 1) {
        let row = vec2<i32>(first) + vec2<i32>(0, y);
        let z = vec3<f32>(textureLoad(shadow_tex, row, layer, 0), textureLoad(shadow_tex, row + vec2<i32>(1, 0), layer, 0), textureLoad(shadow_tex, row + vec2<i32>(2, 0), layer, 0));
        let plane = min(along + slope.y * (texel.y + f32(y)), vec3<f32>(1.0));
        dark = dark + high[y] * dot(wide, select(vec3<f32>(0.0), vec3<f32>(1.0), z < plane));
    }
    return 1.0 - dark / (width * width);
}

// How much of the light one map lets through to `world`. `l`: the way to the light.
fn map_shadow(layer: i32, size: f32, filtering: f32, sun: bool, on_map: vec4<f32>, l: vec3<f32>, distance: f32, frag: vec2<f32>) -> f32 {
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
    let c = on_map + matrix * vec4<f32>(lit_normal * draw.unit.w + n * (texel * 0.5), 0.0);
    let at = c.xyz / c.w;

    // How the face's plane falls away over the map: by its tilt against the two ways across, for how it faces the light.
    let forward = vec3<f32>(matrix[0].w, matrix[1].w, matrix[2].w) * (size * 0.5);
    let u = vec3<f32>(matrix[0].x, matrix[1].x, matrix[2].x) - forward;
    let v = vec3<f32>(matrix[0].y, matrix[1].y, matrix[2].y) - forward;
    let facing = dot(n, l) * select(distance, 1.0, sun);
    var slope = vec2<f32>(dot(n, u), dot(n, v)) * (reach.w * frame.shadow_layers[layer].blend.w / max(facing, 1e-6));
    slope = slope * min(1.0, 60.0 * deep / max(length(slope), 1e-20));
    let slack = 0.02 * deep + 3e-7;
    let tilt_across = abs(slope.x) + abs(slope.y);

    let levels = i32(textureNumLevels(shadow_tex));
    let phi = interleaved_gradient_noise(frag) * 2.0 * PI;
    let turned = mat2x2<f32>(cos(phi), sin(phi), -sin(phi), cos(phi));
    if (filtering == FEW) {
        var sum = 0.0;
        for (var i = 0; i < 5; i = i + 1) {
            let o = turned * TAPS[i] * 2.7;
            let z = at.z + dot(slope, o) - tilt_across * 0.5 - slack;
            sum = sum + textureSampleCompareLevel(shadow_tex, shadow_sampler, (at.xy + o) / size, layer, saturate(z));
        }
        return sum * 0.2;
    }

    // As far as anything could blur here, going by what is nearest to the light around; then around no farther than that.
    var most = select(min(at.z * reach.x, reach.z), 0.0, filtering == SHARP);
    for (var i = 0; i < 4 && most > 2.0; i = i + 1) {
        let level = clamp(i32(ceil(log2(most + 2.0))), 2, levels - 1);
        let square = f32(1 << u32(level));
        let corner = floor(at.xy / square);
        let z = textureLoad(shadow_tex, vec2<i32>(corner), layer, level) * 4096.0;
        let near = floor(z) / 4095.0;
        // The face's plane where that is nearest there.
        let plane = at.z + dot(slope, (corner + 0.5) * square - at.xy) - (1.5 * square - 2.0) * tilt_across - slack;
        if (fract(z) * (4096.0 / 4095.0) < plane) {
            // Even what is farthest from the light blocks it.
            return 0.0;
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
        return sharp_shadow(layer, at, slope, slack, reach.y);
    }
    // A lamp off the map's axis looks longer on it, away from the middle.
    var shape = mat2x2<f32>(1.0, 0.0, 0.0, 1.0);
    var round = shape;
    if (!sun) {
        let off = (at.xy - size * 0.5) * reach.w;
        let q = dot(off, off);
        let long = sqrt(1.0 + q);
        let across = mat2x2<f32>(off * off.x, off * off.y) * (1.0 / max(q, 1e-8));
        shape = shape + across * (long - 1.0);
        round = round + across * (1.0 / long - 1.0);
    }
    shape = shape * turned;
    // The average of what blocks the light, looked for in squares a sixteenth of the way across or less.
    let level = clamp(i32(log2(most * 0.125)), 0, levels - 1);
    let square = f32(1 << u32(level));
    let half_tilt = tilt_across * select(1.5 * square - 2.0, 0.5 * (square - 1.0), level < 2);
    let ways = shape * (most / square);
    let middle = at.xy / square;
    var front = 0.0;
    var blockers = 0.0;
    var spread = 0.0;
    for (var i = 0; i < 8; i = i + 4) {
        let a = floor(middle + ways * LOOKS[i]);
        let b = floor(middle + ways * LOOKS[i + 1]);
        let c = floor(middle + ways * LOOKS[i + 2]);
        let d = floor(middle + ways * LOOKS[i + 3]);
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
        let blur = (at.z - z) * reach.x;
        let ox = round[0].x * x + round[1].x * y;
        let oy = round[0].y * x + round[1].y * y;
        let within = max(blur + square, vec4<f32>(0.0));
        // In front of the face, and between here and some part of the light.
        let covered = select(vec4<f32>(0.0), vec4<f32>(1.0), z < min(at.z - slack - half_tilt + slope.x * x + slope.y * y, vec4<f32>(1.0)));
        let hit = select(vec4<f32>(0.0), covered, ox * ox + oy * oy <= within * within);
        front = front + dot(covered, vec4<f32>(1.0));
        blockers = blockers + dot(hit, vec4<f32>(1.0));
        spread = spread + dot(hit, blur);
    }
    let blur = spread / max(blockers, 1.0);
    let radius = max(blur, widest);
    if (radius <= 2.0) {
        return sharp_shadow(layer, at, slope, slack, reach.y);
    }
    // The hardware compares four texels at one depth, so they are held against the plane a little nearer to the light.
    let bias = min(tilt_across * 0.75, 0.5 * radius / max(reach.x, 1e-6)) + slack;
    var sum = 0.0;
    // A tap counts what is far enough off to be between here and that part of the light. Not where all around is covered:
    // what is nearest to the light then hides that what is behind it goes on, and light would come in there.
    let hidden = saturate(front - 7.0) * (1.0 - textureSampleCompareLevel(shadow_tex, shadow_sampler, at.xy / size, layer, saturate(at.z - bias)));
    let nearer = 0.5 * (1.0 - hidden) / max(reach.x, 1e-6);
    let tilt = slope * shape * radius;
    let spot = shape * (radius / size);
    for (var i = 0; i < 16; i = i + 1) {
        let o = TAPS[i];
        let beyond = max(length(o) * blur - 1.5, 0.0) * nearer;
        let z = min(at.z + dot(tilt, o) - bias, at.z - beyond - slack);
        sum = sum + textureSampleCompareLevel(shadow_tex, shadow_sampler, at.xy / size + spot * o, layer, saturate(z));
    }
    // Over few pixels their average would show as squares.
    lit_grain = max(saturate(radius * texel / max(lit_pixel, 1e-9) * 0.1 - 0.5), hidden);
    return sum / 16.0;
}

// How far from a map's middle a point is, in texels; far off one it isn't on.
fn from_middle(on_map: vec4<f32>, size: f32) -> f32 {
    let off = abs(on_map.xy / on_map.w - 0.5 * size);
    return select(1e9, max(off.x, off.y), on_map.w > 0.0);
}

// The average of a shadow over the four pixels drawn together, whose samples lie between one another's.
fn settled(shadow: f32, frag: vec2<f32>) -> f32 {
    let way = 0.5 - vec2<f32>(vec2<i32>(frag) & vec2<i32>(1));
    let row = shadow + way.x * dpdxFine(shadow);
    return mix(shadow, row + way.y * dpdyFine(row), lit_grain);
}

// How much of a light reaches the face `face_light` was told of. `n` is the normal it is shaded with, `bands` for toon.
fn get_shadow(slot: i32, world: vec3<f32>, n: vec3<f32>, frag: vec2<f32>, bands: bool) -> f32 {
    let info = frame.shadows[slot].info;
    let way = frame.shadows[slot].at.xyz - world;
    let distance = length(way);
    let l = select(way / distance, frame.shadows[slot].at.xyz, info.x < 0.5);
    let facing = dot(lit_normal, l);
    if (facing <= 0.0) {
        // Its own far side: bands are drawn there as they are, and nothing else is lit.
        return select(0.0, 1.0, bands);
    }
    // A bump that still faces the light when its surface hardly does fades out with it.
    let under = saturate(4.0 * facing / select(max(dot(n, l), 1e-4), 1.0, bands));
    var layer = i32(info.y);
    var count = i32(info.z);
    if (info.x > 1.5) {
        layer = layer + cube_face(world - frame.shadows[slot].at.xyz);
        count = 1;
    }
    let size = f32(textureDimensions(shadow_tex).x);
    var sum = 0.0;
    var left = 1.0;
    for (var i = 1; i <= count && left > 0.004; i = i + 1) {
        let blend = frame.shadow_layers[layer].blend;
        let on_map = frame.shadow_layers[layer].matrix * vec4<f32>(world, 1.0);
        let far = from_middle(on_map, size);
        var share = left;
        if (i < count) {
            share = left * blend.z * (1.0 - smoothstep(blend.x, blend.y, far));
        } else if (far > 0.5 * size) {
            break;
        }
        if (share > 0.004) {
            sum = sum + share * map_shadow(layer, size, info.w, info.x < 0.5, on_map, l, distance, frag);
            left = left - share;
        }
        layer = layer + 1;
    }
    return select(under * (sum + left), mix(1.0, sum + left, under), bands);
}

// The same for a point in the air, which has no face: one sample, for what adds up many along a ray.
fn air_shadow(slot: i32, world: vec3<f32>) -> f32 {
    let info = frame.shadows[slot].info;
    var layer = i32(info.y);
    let size = f32(textureDimensions(shadow_tex).x);
    var c = vec4<f32>(0.0);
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
