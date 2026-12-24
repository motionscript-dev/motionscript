// ─── Shadows (shadowmap_pars_fragment, PCF) ─────────────────────────────────

fn interleaved_gradient_noise(p: vec2<f32>) -> f32 {
    return fract(52.9829189 * fract(dot(p, vec2<f32>(0.06711056, 0.00583715))));
}

fn vogel_disk_sample(i: i32, count: i32, phi: f32) -> vec2<f32> {
    let golden = 2.399963229728653;
    let r = sqrt((f32(i) + 0.5) / f32(count));
    let theta = f32(i) * golden + phi;
    return vec2<f32>(cos(theta), sin(theta)) * r;
}

// A point shadow's face for direction `d` (major axis, the renderer's
// CUBE_FACES order) and its uv there.
fn cube_face(d: vec3<f32>) -> vec3<f32> {
    let a = abs(d);
    var face: f32;
    var f: vec3<f32>;
    var up: vec3<f32>;
    if (a.x >= a.y && a.x >= a.z) {
        face = select(1.0, 0.0, d.x > 0.0);
        f = vec3<f32>(sign(d.x), 0.0, 0.0);
        up = vec3<f32>(0.0, 1.0, 0.0);
    } else if (a.y >= a.z) {
        face = select(3.0, 2.0, d.y > 0.0);
        f = vec3<f32>(0.0, sign(d.y), 0.0);
        up = vec3<f32>(0.0, 0.0, 1.0);
    } else {
        face = select(5.0, 4.0, d.z > 0.0);
        f = vec3<f32>(0.0, 0.0, sign(d.z));
        up = vec3<f32>(0.0, 1.0, 0.0);
    }
    let r = cross(f, up);
    let z = dot(d, f);
    let x = dot(d, r) / z;
    let y = dot(d, up) / z;
    return vec3<f32>(x * 0.5 + 0.5, 0.5 - y * 0.5, face);
}

fn get_shadow(slot: i32, world_pos: vec3<f32>, world_normal: vec3<f32>, frag: vec2<f32>) -> f32 {
    let s = frame.shadows[slot];
    let p = world_pos + world_normal * s.params.y;
    let phi = interleaved_gradient_noise(frag) * 2.0 * PI;
    let base = i32(s.extra.w);
    var sum = 0.0;
    if (s.extra.x > 0.5) {
        // getPointShadow: depth along the face's axis, offsets on the direction.
        let to_pos = p - s.matrix[3].xyz;
        let a = abs(to_pos);
        let vz = max(max(a.x, a.y), a.z);
        let near = s.extra.y;
        let far = s.extra.z;
        let dp = far * (vz - near) / (vz * (far - near)) + s.params.x;
        let bd = normalize(to_pos);
        let texel = s.params.z / s.params.w;
        let ab = abs(bd);
        var t = vec3<f32>(1.0, 0.0, 0.0);
        if (ab.x > ab.z) {
            t = vec3<f32>(0.0, 1.0, 0.0);
        }
        let tangent = normalize(cross(bd, t));
        let bitangent = cross(bd, tangent);
        for (var i = 0; i < 5; i = i + 1) {
            let o = vogel_disk_sample(i, 5, phi);
            let c = cube_face(bd + (tangent * o.x + bitangent * o.y) * texel);
            sum = sum + textureSampleCompareLevel(shadow_tex, shadow_sampler, c.xy, base + i32(c.z), dp);
        }
        if (vz <= far && vz >= near) {
            return sum * 0.2;
        }
        return 1.0;
    }
    var coord = s.matrix * vec4<f32>(p, 1.0);
    let c = coord.xyz / coord.w;
    let z = c.z + s.params.x;
    let in_frustum = c.x >= 0.0 && c.x <= 1.0 && c.y >= 0.0 && c.y <= 1.0;
    // Sample unconditionally (uniform control flow), select after.
    let radius = s.params.z / s.params.w;
    for (var i = 0; i < 5; i = i + 1) {
        let uv = c.xy + vogel_disk_sample(i, 5, phi) * radius;
        sum = sum + textureSampleCompareLevel(shadow_tex, shadow_sampler, uv, base, z);
    }
    if (in_frustum && z <= 1.0) {
        return sum * 0.2;
    }
    return 1.0;
}
