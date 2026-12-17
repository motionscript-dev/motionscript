// A tip printed again and again. Each quad draws the prints on its own stretch
// of spine, wherever they reach, and the quads blend as the prints would, so
// every print lands once however tightly the path turns.

struct Params {
    // 0 round, 1 soft, 2 rough, 3 chalk, 4 an image.
    tip: f32,
    // Tip sizes between prints, as authored; `stride` of them between those drawn.
    spacing: f32,
    stride: f32,
    flow: f32,
    scatter: f32,
    size_jitter: f32,
    // Radians either way.
    angle_jitter: f32,
    size_pressure: f32,
    flow_pressure: f32,
    // The stroke's widest, px.
    widest: f32,
    // The tip image's width over its height.
    tip_aspect: f32,
    // 0 none, 1 paper, 2 canvas, 3 an image.
    grain: f32,
    grain_scale: f32,
    grain_depth: f32,
    // 1: the grain is fixed to the tip.
    grain_tip: f32,
    // The grain image's size, px.
    grain_size: vec2f,
}

const TILT_WIDEN: f32 = 1.5;
const TILT_FADE: f32 = 0.6;

fn tip_at(q: vec2f, id: i32, seed: f32, aa: f32) -> f32 {
    let r = length(q);
    if (u.tip < 0.5) {
        return clamp((1.0 - r) / aa + 0.5, 0.0, 1.0);
    }
    if (u.tip < 1.5) {
        let k = max(1.0 - r * r, 0.0);
        return k * sqrt(k);
    }
    let off = vec2f(rand(id, 20u, seed), rand(id, 21u, seed)) * 60.0;
    if (u.tip < 2.5) {
        let ragged = r + 0.28 * (noise(q * 2.6 + off) - 0.5);
        let body = 1.0 - smoothstep(0.35, 0.95, ragged);
        return body * mix(1.0, smoothstep(0.2, 0.5, noise(q * 4.5 + off.yx)), 0.55);
    }
    if (u.tip < 3.5) {
        let ragged = r + 0.7 * (noise(q * 2.2 + off) - 0.5) + 0.3 * (noise(q * 6.0 + off.yx) - 0.5);
        let body = 1.0 - smoothstep(0.55, 0.95, ragged);
        return body * smoothstep(0.4, 0.55, noise(q * 4.0 + off.yx + 9.0));
    }
    let uv = q * vec2f(max(1.0, 1.0 / u.tip_aspect), max(1.0, u.tip_aspect)) * 0.5 + 0.5;
    if (any(uv < vec2f(0.0)) || any(uv > vec2f(1.0))) {
        return 0.0;
    }
    let level = log2(max(aa * 0.5 * f32(textureDimensions(ms_image_tex, 0).x), 1.0));
    return textureSampleLevel(ms_image_tex, ms_image_samp, uv, level).a;
}

fn grain_at(p: vec2f, foot: f32) -> f32 {
    let g = p / u.grain_scale;
    let f = foot / u.grain_scale;
    if (u.grain < 1.5) {
        return paper(g, f);
    }
    if (u.grain < 2.5) {
        return canvas(g, f);
    }
    let c = sample_grain(g / max(u.grain_size, vec2f(1.0)));
    // Dark or see-through is a hollow, light a peak.
    return 1.0 - dot(c.rgb, vec3f(0.299, 0.587, 0.114));
}

fn brush(in: BrushIn) -> vec4f {
    let a = ms_rib.a;
    let b = ms_rib.b;
    let step = ms_rib.step;
    let foot = 1.0 / max(in.scale, 1e-4);
    let delta = b.pos - a.pos;
    let len = length(delta);
    let dir = select(a.tangent, delta / max(len, 1e-9), len > 1e-6);
    let left = vec2f(dir.y, -dir.x);
    var height = 0.5;
    if (u.grain > 0.5 && u.grain_tip < 0.5) {
        height = grain_at(in.local, foot);
    }
    var clear = 1.0;
    let first = i32(ceil(a.d / step));
    for (var n = 0; n < 64; n++) {
        let i = first + n;
        let d = f32(i) * step;
        if (d > b.d || (d == b.d && b.d < in.length - 1e-3)) {
            break;
        }
        if (d < a.d) {
            continue;
        }
        // Numbered as if every print were drawn, so a coarser step keeps the ones it shares.
        let id = i * i32(u.stride);
        let t = select(0.0, (d - a.d) / (b.d - a.d), b.d > a.d);
        let side = mix(a.side, b.side, t);
        let pressure = mix(a.pressure, b.pressure, t);
        // Leant over, a tip lays its side: wider and fainter.
        let tilt = mix(a.tilt, b.tilt, t);
        let full = mix(u.widest, side.x + side.y, u.size_pressure) * (1.0 + TILT_WIDEN * tilt);
        let size = full * (1.0 - u.size_jitter * rand(id, 1u, in.seed));
        if (size <= 0.0) {
            continue;
        }
        let stray = u.scatter * ms_rib.weight;
        let at = mix(a.pos, b.pos, t) + left * ((side.x - side.y) * 0.5 + stray * (rand(id, 2u, in.seed) * 2.0 - 1.0)) + dir * stray * 0.5 * (rand(id, 3u, in.seed) * 2.0 - 1.0);
        let p = in.local - at;
        let radius = size * 0.5;
        // Finer than a device px, a tip is a px wide and as much fainter.
        let drawn = max(radius, foot * 0.5);
        if (dot(p, p) > (drawn + foot) * (drawn + foot) * 2.0) {
            continue;
        }
        let angle = u.angle_jitter * (rand(id, 4u, in.seed) * 2.0 - 1.0);
        let c = cos(angle);
        let s = sin(angle);
        let q0 = vec2f(dot(p, dir), -dot(p, left));
        let q = vec2f(q0.x * c + q0.y * s, q0.y * c - q0.x * s) / drawn;
        let strength = mix(1.0, pressure, u.flow_pressure) * (1.0 - TILT_FADE * tilt);
        var mark = tip_at(q, id, in.seed, foot / drawn) * (radius / drawn) * (radius / drawn);
        if (u.grain > 0.5) {
            if (u.grain_tip > 0.5) {
                // Dragged along, it leaves streaks.
                height = grain_at(vec2f(q0.x * 0.06, q0.y + in.seed * 13.0), foot);
            }
            // Little paint, or little pressure, only finds the peaks.
            let level = mark * strength * min(0.5 + 2.0 * u.flow, 1.15);
            mark *= mix(1.0, smoothstep(height - 0.08, height + 0.08, level), u.grain_depth);
        }
        // Prints laid closer or further than authored lay as much paint over a stretch.
        // What the paper's hollows miss, its peaks take.
        let share = step / max(u.spacing * full, 1e-3) * select(1.0, 1.0 + 1.6 * u.grain_depth, u.grain > 0.5);
        let flow = 1.0 - pow(max(1.0 - u.flow * strength, 0.0), share);
        clear *= 1.0 - mark * select(clamp(flow, 0.0, 1.0), 1.0, u.flow * strength >= 1.0);
    }
    return in.paint * (1.0 - clear);
}
