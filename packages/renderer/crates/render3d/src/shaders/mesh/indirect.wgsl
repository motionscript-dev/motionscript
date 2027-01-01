// ─── Indirect light ─────────────────────────────────────────────────────────

struct Indirect {
    // light bounced off the scene nearby, as a white matt surface sends it back
    bounce: vec3<f32>,
    // how much of the environment the surface sees
    visibility: f32,
};

// Packs a point of the wide view (`prepass.wgsl`): its view normal, octahedral, and its distance in two halves, which half floats
// have too few digits for in one.
fn packed_shape(n: vec3<f32>, distance: f32) -> vec4<f32> {
    let d = clamp(distance, 1e-6, WIDE_FAR);
    let step = exp2(floor(log2(d)) - 9.0);
    let coarse = floor(d / step) * step;
    // Of what shuts nothing in the second half is below 0.
    let whole = coarse + select(0.0, step, has(F_OPEN));
    return vec4<f32>(octahedral(n), whole, d - whole);
}

fn octahedral(n: vec3<f32>) -> vec2<f32> {
    let p = n.xy / (abs(n.x) + abs(n.y) + abs(n.z));
    let folded = (1.0 - abs(p.yx)) * select(vec2<f32>(-1.0), vec2<f32>(1.0), p >= vec2<f32>(0.0));
    return select(folded, p, n.z >= 0.0);
}

// Past all the wide view holds.
const WIDE_FAR: f32 = 60000.0;

// Where the wide view is looked at for this pixel, how much of what it shows there is near the face, and how much faces its way too.
var<private> wide_at: vec2<f32>;
var<private> wide_near: f32 = 0.0;
var<private> wide_same: f32 = 0.0;

// Finds the point at `pixel`, `distance` along the view, in the wide view: among its four nearest texels, by how near each lies to the
// plane through the point, and faces its way. `normal` is in view space.
fn find_wide(pixel: vec2<f32>, distance: f32, normal: vec3<f32>) {
    if (frame.wide.x < 0.0) {
        return;
    }
    if (HIT) {
        // What rays met has its own, pixel by pixel.
        wide_at = pixel * frame.viewport.zw;
        wide_near = 1.0;
        wide_same = 1.0;
        return;
    }
    let at = pixel * frame.wide.y + frame.wide.x;
    let corner = floor(at - 0.5) + 1.0;
    let texel = 1.0 / vec2<f32>(textureDimensions(wide_tex));
    let there = textureGather(2, wide_tex, lin_sampler, corner * texel, 0);
    let flat_view = frame.camera.w > 0.5;
    // How far each texel's point is off the plane, as many times as two texels are wide there.
    let x = (vec4<f32>(-0.5, 0.5, 0.5, -0.5) + corner.x) * frame.wide_rays.x + frame.wide_rays.z;
    let y = (vec4<f32>(0.5, 0.5, -0.5, -0.5) + corner.y) * frame.wide_rays.y + frame.wide_rays.w;
    let plane = dot(vec3<f32>((at * frame.wide_rays.xy + frame.wide_rays.zw) * select(distance, 1.0, flat_view), -distance), normal);
    let off = select(there, vec4<f32>(1.0), flat_view) * (x * normal.x + y * normal.y) - there * normal.z - plane;
    let near = max(1.0 - abs(off) / (2.0 * abs(frame.wide_rays.y) * select(distance, 1.0, flat_view) + 1e-3 * distance), vec4<f32>(0.0));
    let own = octahedral(normal);
    let turned = abs(textureGather(0, wide_tex, lin_sampler, corner * texel, 0) - own.x) + abs(textureGather(1, wide_tex, lin_sampler, corner * texel, 0) - own.y);
    let part = at + 0.5 - corner;
    let share = vec4<f32>(1.0 - part.x, part.x, part.x, 1.0 - part.x) * vec4<f32>(part.y, part.y, 1.0 - part.y, 1.0 - part.y);
    // All of them alike where none is near. Then one look between the four, as far to each as it counts.
    let same = near * saturate(1.5 - 2.0 * turned);
    let w = share * (same + 1e-3);
    let to = vec2<f32>(w.y + w.z, w.x + w.y) / dot(w, vec4<f32>(1.0));
    wide_at = (corner - 0.5 + to) * texel;
    wide_near = dot(share, near);
    wide_same = dot(share, same);
}

// The indirect light where `find_wide` was told.
fn indirect_light() -> Indirect {
    if (frame.wide.x < 0.0) {
        return Indirect(vec3<f32>(0.0), 1.0);
    }
    var c = textureSampleLevel(wide_tex, lin_sampler, wide_at, 2, 0.0);
    if (!has(F_INDIRECT)) {
        var own = vec4<f32>(0.0, 0.0, 0.0, 1.0);
        if (frame.rays.w > 0.0) {
            let told = textureSampleLevel(wide_tex, lin_sampler, wide_at, i32(frame.rays.w) + 1, 0.0).a;
            own = select(own, textureSampleLevel(wide_tex, lin_sampler, wide_at, i32(frame.rays.w), 0.0) / told, told > 0.001);
        }
        c = mix(own, c, wide_told());
    }
    return Indirect(c.rgb, c.a);
}

// How far the wide view speaks for a surface that isn't in it itself: by what it lies on.
fn wide_told() -> f32 {
    return smoothstep(0.0, 0.05, wide_near);
}

// Whether rays found what the sky sends each surface past all that stands in its way.
fn sky_traced() -> bool {
    return frame.rays.x > 0.5;
}

// That light, as a white matt surface sends it back, where `find_wide` was told: over how much of the environment it sees, which
// it is multiplied by again. `whole`: that of the whole sky.
fn sky_seen(visibility: f32, whole: vec3<f32>) -> vec3<f32> {
    let sky = textureSampleLevel(wide_tex, lin_sampler, wide_at, 1, 0.0);
    if (HIT && sky.a == 0.0) {
        return whole;
    }
    let found = sky.rgb / max(visibility, 1e-3);
    if (!has(F_INDIRECT)) {
        var own = whole;
        if (frame.rays.w > 0.0) {
            let through = textureSampleLevel(wide_tex, lin_sampler, wide_at, i32(frame.rays.w) + 1, 0.0);
            own = select(whole, through.rgb / (through.a * max(visibility, 1e-3)), through.a > 0.001);
        }
        return mix(own, found, wide_told());
    }
    return found;
}

// What a surface reflects of its surroundings: the scene where `reflection` (premultiplied) found it, and the
// environment `env` in the rest, as far as nothing hides it (`visibility`). What hides it is lit as `bounce` says. Every
// source of indirect specular light joins here, added up, so none can take away light another never gave. `told`: how much of it
// rays speak for, and where they met nothing with that, nothing hides the environment.
fn specular_surroundings(env: vec3<f32>, reflection: vec4<f32>, told: f32, visibility: f32, bounce: vec3<f32>) -> vec3<f32> {
    let rest = env * visibility + bounce * (1.0 - visibility);
    return reflection.rgb + env * max(told - reflection.a, 0.0) + rest * (1.0 - max(told, reflection.a));
}

// computeSpecularOcclusion: how much of a reflection the same visibility leaves.
fn specular_visibility(dot_nv: f32, visibility: f32, roughness: f32) -> f32 {
    return saturate(pow(dot_nv + visibility, exp2(-16.0 * roughness - 1.0)) - 1.0 + visibility);
}
