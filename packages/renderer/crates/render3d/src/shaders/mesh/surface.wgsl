// ─── What a surface is before light ─────────────────────────────────────────

// Its colour and coverage.
fn base_color(in: VsOut) -> vec4<f32> {
    var c = vec4<f32>(draw.color.rgb * in.color, draw.color.a);
    // @maps
    let world = has(F_WORLD);
    spot = spot_at(in.place.xy, select(in.local_pos, in.world_pos, world), select(in.local_normal, in.world_normal, world));
    // A shadow's cutout has every switch on, so the material says too.
    if (BROKEN && draw.flags.w != 0u) {
        spot = broken_up(spot);
    }
    if (has(F_MAP)) {
        c = c * look(map_tex, map_sampler, S_COLOR);
    }
    if (MAPPED) {
        if (feat(G_NOISE)) {
            c = c * mix(draw.noise_lo, draw.noise_hi, pattern(0u, in.local_pos).x);
        }
        if (has(F_OPACITY)) {
            c.a = c.a * look(orm_tex, orm_sampler, S_ORM).a;
        }
    }
    // @end
    if (CUTS && has(F_DASHED)) {
        // linedashed.glsl: mod(vLineDistance, dashSize + gapSize) > dashSize.
        let total = draw.layer1.z + draw.layer1.w;
        let d = in.fog_depth_off_true.y - total * floor(in.fog_depth_off_true.y / total);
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
