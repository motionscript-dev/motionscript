// ─── The soft boxes' pictures ───────────────────────────────────────────────
// What hides each soft box from the points of the wide view (`prepass.wgsl`), by its shadow's slot. Every 8 by 8 texels cast the same
// rays, a part of them each, so their average has neither grain nor anything that changes as things move under it. A quarter of them
// are spread over the panel as well: every 4 by 4 texels cast such a quarter.

struct Panels {
    // How much of its light comes.
    @location(0) seen: vec4<f32>,
    // How sharp what hides it draws its edge: one over the texels it blurs to each side, times how much it hides; below 0 where the box
    // doesn't light the face.
    @location(1) sharp: vec4<f32>,
};

const TILE_RAYS: i32 = 4;
// More than the logarithm of any blur.
const FOUND: f32 = 32.0;
// How many texels a shadow blurs to each side where it begins to be averaged over the quarters too.
const WIDER: f32 = 2.0;

@vertex
fn vs_panels(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
    let uv = vec2<f32>(f32((i << 1u) & 2u), f32(i & 2u));
    return vec4<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, 0.0, 1.0);
}

// `octahedral` undone.
fn unpacked_normal(packed: vec2<f32>) -> vec3<f32> {
    let z = 1.0 - abs(packed.x) - abs(packed.y);
    let t = saturate(-z);
    return normalize(vec3<f32>(packed + select(vec2<f32>(t), vec2<f32>(-t), packed >= vec2<f32>(0.0)), z));
}

// The view-space point `d` along the view at `t`, in texels of the wide view.
fn wide_point(t: vec2<f32>, d: f32) -> vec3<f32> {
    return vec3<f32>((t * frame.wide_rays.xy + frame.wide_rays.zw) * select(d, 1.0, frame.camera.w > 0.5), -d);
}

fn wide_there(texel: vec2<i32>) -> vec3<f32> {
    let shape = textureLoad(wide_tex, texel, 0, 0);
    return wide_point(vec2<f32>(texel) + 0.5, shape.z + shape.w);
}

// Which of the four by four texels, so that neighbours look far from each other, and which of the quarters.
const TILE = array<i32, 16>(0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5);
const QUARTERS = array<i32, 4>(0, 2, 3, 1);

fn nth_of(texel: vec2<i32>) -> i32 {
    return 4 * TILE[(texel.x & 3) + 4 * (texel.y & 3)] + QUARTERS[((texel.x >> 2u) & 1) + 2 * ((texel.y >> 2u) & 1)];
}

// Tells `lit_face` and the rest of a texel of the wide view, and where it is in the world; w 0 where there is nothing.
fn face_of_wide(texel: vec2<i32>) -> vec4<f32> {
    let shape = textureLoad(wide_tex, texel, 0, 0);
    let d = shape.z + shape.w;
    if (d >= WIDE_FAR * 0.99) {
        return vec4<f32>(0.0);
    }
    let p = wide_point(vec2<f32>(texel) + 0.5, d);
    let n = unpacked_normal(shape.xy);
    // The face itself, from the neighbours that are likelier on it.
    let left = p - wide_there(texel - vec2<i32>(1, 0));
    let right = wide_there(texel + vec2<i32>(1, 0)) - p;
    let up = p - wide_there(texel - vec2<i32>(0, 1));
    let down = wide_there(texel + vec2<i32>(0, 1)) - p;
    let dx = select(right, left, abs(left.z) < abs(right.z));
    let dy = select(down, up, abs(up.z) < abs(down.z));
    var face = normalize(cross(dy, dx));
    face = select(n, face, dot(face, n) > 0.9);
    lit_normal = (frame.unview * vec4<f32>(n, 0.0)).xyz;
    lit_face = (frame.unview * vec4<f32>(face, 0.0)).xyz;
    lit_bulge = 0.0;
    // As much of the face as a texel covers where it is seen from the side.
    let flat_view = frame.camera.w > 0.5;
    let toward = select(dot(face, -p) / max(length(p), 1e-12), face.z, flat_view);
    lit_pixel = 0.5 * abs(frame.wide_rays.y) * select(d, 1.0, flat_view) / max(toward, 0.1);
    return vec4<f32>((frame.unview * vec4<f32>(p, 1.0)).xyz, 1.0);
}

// Whether a light is a soft box whose shadow is said here. A face turned away under a normal that isn't is not: the scene's own rays
// know by how much.
fn panel_falls(light: LightU, world: vec3<f32>) -> bool {
    return light.info.x == 5.0 && light.info.y >= 0.0 && panel_shows(light, world, lit_normal);
}

// How far from the face what hides the boxes begins and ends, for four by four texels: the logarithms of its blurs, the most in
// `seen` and less than the least in `sharp`, both 0 where a look at each scale from each texel finds nothing.
@fragment
fn fs_panels_find(@builtin(position) pos: vec4<f32>) -> Panels {
    var out = Panels(vec4<f32>(0.0), vec4<f32>(0.0));
    let last = vec2<i32>(textureDimensions(wide_tex)) - 1;
    for (var k = 0; k < 16; k = k + 1) {
        let texel = vec2<i32>(pos.xy) * 4 + vec2<i32>(k & 3, k >> 2u);
        if (any(texel > last)) {
            continue;
        }
        let world = face_of_wide(texel);
        if (world.w == 0.0) {
            continue;
        }
        let nth = f32(nth_of(texel));
        for (var i = 0u; i < u32(frame.tone.w); i = i + 1u) {
            let light = frame.lights[i];
            if (!panel_falls(light, world.xyz)) {
                continue;
            }
            let slot = i32(light.info.y);
            let q = panel_of(slot, light, world.xyz);
            var w = q.most;
            for (var j = 0; j <= GLANCES; j = j + 1) {
                // And one right there, for what stands on the face.
                var o = vec2<f32>(0.0);
                if (j < GLANCES) {
                    o = 2.0 * fract(vec2<f32>((nth + 0.5) / 64.0, nth * 0.6180340 + f32(j) * 0.3770)) - 1.0;
                }
                let far = w * pow(GLANCE, -fract(nth * 0.7548777 + f32(j) * 0.25));
                let hides = hides_at(q, q.shape * o * far);
                if (hides > 0.0 && hides >= max(abs(o.x), abs(o.y)) * far) {
                    let near = log2(max(hides, 1.0));
                    out.seen = at_slot(out.seen, slot, max(out.seen[slot], FOUND + near));
                    out.sharp = at_slot(out.sharp, slot, max(out.sharp[slot], FOUND - near));
                }
                w = w / GLANCE;
            }
        }
    }
    return out;
}

@fragment
fn fs_panels(@builtin(position) pos: vec4<f32>) -> Panels {
    var out = Panels(vec4<f32>(1.0), vec4<f32>(-1.0));
    let texel = vec2<i32>(pos.xy);
    let world = face_of_wide(texel);
    if (world.w == 0.0) {
        return out;
    }
    // What the four squares nearest found.
    var most = vec4<f32>(0.0);
    var least = vec4<f32>(0.0);
    let square = vec2<i32>(floor(pos.xy * 0.25 - 0.5));
    for (var k = 0; k < 4; k = k + 1) {
        let at = max(square + vec2<i32>(k & 1, k >> 1u), vec2<i32>(0));
        most = max(most, textureLoad(layers, at, 0, 0));
        least = max(least, textureLoad(layers, at, 1, 0));
    }
    for (var i = 0u; i < u32(frame.tone.w); i = i + 1u) {
        let light = frame.lights[i];
        if (!panel_falls(light, world.xyz)) {
            continue;
        }
        let slot = i32(light.info.y);
        out.sharp = at_slot(out.sharp, slot, 0.0);
        if (most[slot] > 0.0) {
            let q = panel_of(slot, light, world.xyz);
            let off = panel_off(slot, light);
            let got = panel_rays(q, light, lit_normal, nth_of(texel), 64, 1.0, off, off, exp2(FOUND - least[slot]), min(1.1 * exp2(most[slot] - FOUND), q.most), TILE_RAYS, vec2<f32>(0.0));
            if (got.y > 0.0) {
                out.seen = at_slot(out.seen, slot, got.x / got.y);
                out.sharp = at_slot(out.sharp, slot, got.z / got.y);
            } else {
                // Its rays go to parts of the box behind the face: nothing to say, which isn't light.
                out.sharp = at_slot(out.sharp, slot, -1.0);
            }
        }
    }
    return out;
}

// The average over the four by four texels around, as far as they lie on the same face.
@fragment
fn fs_panels_even(@builtin(position) pos: vec4<f32>) -> Panels {
    var out = Panels(vec4<f32>(1.0), vec4<f32>(-1.0));
    let texel = vec2<i32>(pos.xy);
    let shape = textureLoad(wide_tex, texel, 0, 0);
    let d = shape.z + shape.w;
    if (d >= WIDE_FAR * 0.99) {
        return out;
    }
    let n = unpacked_normal(shape.xy);
    let plane = dot(wide_point(pos.xy, d), n);
    let near = 1.0 / (3.0 * abs(frame.wide_rays.y) * select(d, 1.0, frame.camera.w > 0.5) + 1e-3 * d);
    var seen = vec4<f32>(0.0);
    var sharp = vec4<f32>(0.0);
    var weight = vec4<f32>(0.0);
    for (var i = 0; i < 25; i = i + 1) {
        // The outer ones count half: those across from each other cast the same rays, and four across have no middle.
        let to = vec2<i32>(i % 5, i / 5) - 2;
        let counts = select(vec2<f32>(1.0), vec2<f32>(0.5), abs(to) == vec2<i32>(2));
        let other = texel + to;
        let there = textureLoad(wide_tex, other, 0, 0);
        let off = dot(wide_point(vec2<f32>(other) + 0.5, there.z + there.w), n) - plane;
        let found = textureLoad(layers, other, 1, 0);
        let w = counts.x * counts.y * max(1.0 - abs(off) * near, 0.0) * saturate(4.0 * dot(unpacked_normal(there.xy), n) - 3.0) * step(vec4<f32>(0.0), found);
        seen = seen + w * textureLoad(layers, other, 0, 0);
        sharp = sharp + w * found;
        weight = weight + w;
    }
    out.seen = select(vec4<f32>(0.5), seen / max(weight, vec4<f32>(1e-3)), weight > vec4<f32>(0.05));
    // Few of the rays make a picture of their own: what is alone on its face is as good as sharp.
    out.sharp = select(vec4<f32>(8.0), sharp / max(weight, vec4<f32>(1e-3)), weight > vec4<f32>(4.0));
    return out;
}

// The same over the four quarters around, where the shadow blurs as wide as they lie.
@fragment
fn fs_panels_wider(@builtin(position) pos: vec4<f32>) -> Panels {
    let texel = vec2<i32>(pos.xy);
    var out = Panels(textureLoad(layers, texel, 0, 0), textureLoad(layers, texel, 1, 0));
    let shape = textureLoad(wide_tex, texel, 0, 0);
    let d = shape.z + shape.w;
    if (d >= WIDE_FAR * 0.99) {
        return out;
    }
    let n = unpacked_normal(shape.xy);
    let plane = dot(wide_point(pos.xy, d), n);
    let near = 1.0 / (3.0 * abs(frame.wide_rays.y) * select(d, 1.0, frame.camera.w > 0.5) + 1e-3 * d);
    var seen = vec4<f32>(0.0);
    var sharp = vec4<f32>(0.0);
    var all = 0.0;
    for (var i = 0; i < 4; i = i + 1) {
        let other = texel + vec2<i32>(i & 1, i >> 1u) * 4 - 2;
        let there = textureLoad(wide_tex, other, 0, 0);
        let off = dot(wide_point(vec2<f32>(other) + 0.5, there.z + there.w), n) - plane;
        let w = max(1.0 - abs(off) * near, 0.0) * saturate(4.0 * dot(unpacked_normal(there.xy), n) - 3.0);
        // Not itself in place of one on another face: at an outline it has only a part of the rays.
        seen = seen + w * textureLoad(layers, other, 0, 0);
        sharp = sharp + w * textureLoad(layers, other, 1, 0);
        all = all + w;
    }
    seen = (seen + 0.01 * out.seen) / (all + 0.01);
    sharp = (sharp + 0.01 * out.sharp) / (all + 0.01);
    let blurs = (1.0 - seen) / max(sharp, vec4<f32>(1e-6));
    let far = smoothstep(vec4<f32>(WIDER), vec4<f32>(2.0 * WIDER), blurs);
    out.seen = mix(out.seen, seen, far);
    out.sharp = mix(out.sharp, sharp, far);
    return out;
}
