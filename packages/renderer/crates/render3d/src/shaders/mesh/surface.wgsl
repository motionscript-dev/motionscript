// ─── What a surface is before light ─────────────────────────────────────────

// Its colour and coverage. Samples in uniform control flow; a draw without a map binds a white texel.
fn base_color(in: VsOut) -> vec4<f32> {
    var c = vec4<f32>(draw.color.rgb * in.color, draw.color.a);
    // map_fragment: diffuseColor *= texture(map, mapTransform * uv).
    var map_uv = vec2<f32>(dot(draw.map0.xyz, vec3<f32>(in.uv, 1.0)), dot(draw.map1.xyz, vec3<f32>(in.uv, 1.0)));
    if (has(F_MAP_FLIP_Y)) {
        map_uv.y = 1.0 - map_uv.y;
    }
    let texel = textureSample(map_tex, map_sampler, map_uv);
    if (has(F_MAP)) {
        c = c * texel;
    }
    // @maps
    if (feat(G_TRIPLANAR)) {
        c = c * tri_sample(map_tex, map_sampler, triplanar(0u, in.local_pos, in.local_normal));
    } else if (feat(G_NOISE)) {
        c = c * mix(draw.noise_lo, draw.noise_hi, pattern(0u, in.local_pos).x);
    }
    if (has(F_ALPHA_MAP)) {
        c.a = c.a * textureSample(alpha_tex, alpha_sampler, other_uv(5u, in.uv)).g;
    }
    // @end
    if (has(F_DASHED)) {
        // linedashed.glsl: mod(vLineDistance, dashSize + gapSize) > dashSize.
        let total = draw.layer1.z + draw.layer1.w;
        let d = in.line_distance - total * floor(in.line_distance / total);
        if (d > draw.layer1.z) {
            discard;
        }
    }
    return c;
}

// normal_fragment_begin. WGSL's dpdy runs down the framebuffer, GL's up, hence the sign.
fn geometry_normal(in: VsOut, front: bool) -> vec3<f32> {
    if (has(F_FLAT)) {
        return -normalize(cross(dpdx(in.world_pos), dpdy(in.world_pos)));
    }
    let n = normalize(in.world_normal);
    return select(n, -n, has(F_DOUBLE_SIDED) && !front);
}
