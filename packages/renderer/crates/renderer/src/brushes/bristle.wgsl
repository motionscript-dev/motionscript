// Hairs across the stroke, each with its own place, thickness and shade, that
// start raggedly and run dry at their own time.

struct Params {
    count: f32,
    load: f32,
    variation: f32,
}

fn brush(in: BrushIn) -> vec4f {
    let hairs = max(u.count, 1.0);
    let foot = 1.0 / max(in.scale, 1e-4);
    let pitch = in.width / hairs;
    // Where this is across the hairs, from the left.
    let v = (in.across * 0.5 + 0.5) * hairs;
    let cell = i32(floor(v));
    var out = vec4f(0.0);
    for (var n = -3; n <= 3; n++) {
        let i = cell + n;
        if (i < 0 || i >= i32(hairs)) {
            continue;
        }
        let drift = 0.45 * wander(in.distance / 70.0, 100u + u32(i) * 2u, in.seed) + 0.2 * wander(in.distance / 19.0, 101u + u32(i) * 2u, in.seed);
        let centre = f32(i) + 0.5 + 0.8 * (rand(i, 1u, in.seed) - 0.5) + drift;
        let edge = abs(f32(i) + 0.5 - hairs * 0.5) / (hairs * 0.5);
        let thick = pitch * (0.55 + (0.25 + 1.1 * u.variation) * rand(i, 2u, in.seed)) * (1.0 + 0.25 * wander(in.distance / 33.0, 300u + u32(i), in.seed));
        // A hair's end is its tip: it thins over about its own width.
        let start = (0.15 + 0.85 * edge) * rand(i, 3u, in.seed) * min(in.width * 0.5, in.length * 0.06);
        let held = 1.0 - 0.18 * rand(i, 4u, in.seed) * min(in.width * 0.6, in.length * 0.1) / max(in.length * 0.1, 1e-3);
        let load = u.load * (0.7 + 0.95 * rand(i, 5u, in.seed)) * (1.0 - 0.15 * edge * edge);
        let lasts = min(max(load, 0.02), 1.0);
        let spent = in.along / lasts;
        let finish = select(lasts, held, u.load >= 0.999) * in.length;
        // Dry: gaps open in the trail, longer and commoner as the hair empties.
        let gaps = wander(in.distance / (9.0 + 22.0 * rand(i, 6u, in.seed)), 500u + u32(i), in.seed) * 0.62 + 0.38 * wander(in.distance / 4.5, 700u + u32(i), in.seed);
        let dryness = mix(-0.92, 0.28, smoothstep(0.2, 1.0, in.along / min(max(load, 0.02), 1.25)) * select(1.0, 0.25, u.load >= 0.999));
        let wet = smoothstep(dryness - 0.12, dryness + 0.06, gaps);
        let turn = ms_rib.leg + (1.0 - 0.7 * rand(i, 8u, in.seed)) * in.width * 0.15;
        let run = min(min(in.distance - start, min(finish, in.length - 0.3 * start) - in.distance), turn);
        let taper = clamp(run / max(thick * 2.0, foot), 0.0, 1.0);
        let half = thick * 0.5 * sqrt(taper) * mix(0.55, 1.0, wet);
        let away = abs(v - centre) * pitch;
        let cover = clamp((half - away) * in.scale + 0.5, 0.0, 1.0) * min(1.0, half * 2.0 * in.scale);
        let alpha = cover * wet * step(0.0, run) * mix(1.0, 0.72, smoothstep(0.5, 1.0, spent)) * 0.94;
        if (alpha <= 0.0) {
            continue;
        }
        // Lighter or darker, with a lit ridge and a shaded side along the hair.
        let ridge = (v - centre) * pitch / max(half, 1e-3);
        let tone = u.variation * ((rand(i, 7u, in.seed) - 0.5) * 1.1 - 0.22 * ridge);
        let target_tone = select(vec3f(0.0), vec3f(in.paint.a), tone > 0.0);
        let hair = vec4f(mix(in.paint.rgb, target_tone, abs(tone)), in.paint.a) * alpha;
        out = hair + out * (1.0 - hair.a);
    }
    return out;
}
