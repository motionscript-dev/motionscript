// ─── What a surface is before light ─────────────────────────────────────────

// @maps
// Where its pictures lie at this fragment.
fn own_spot(in: VsOut) -> Spot {
    var p = vec3<f32>(0.0);
    var faces = vec3<f32>(0.0);
    if (PROJECTED) {
        let world = has(F_WORLD);
        p = select(in.local_pos, in.world_pos, world);
        faces = select(in.local_normal, in.world_normal, world);
    }
    let at = spot_at(in.place.xy, p, faces);
    if (SECOND) {
        second = in.depth_and_off.zw;
    }
    // A shadow's cutout has every switch on, so the material says too.
    if (BROKEN && draw.flags.w != 0u) {
        return broken_up(at);
    }
    return at;
}
// @end

// Its colour and coverage.
fn base_color(in: VsOut) -> vec4<f32> {
    var c = draw.color;
    if (COLORED) {
        c = vec4<f32>(c.rgb * in.color, c.a);
    }
    // @maps
    // Relief by pixels found it already.
    if (PICTURED && !SUNK) {
        spot = own_spot(in);
    }
    if (PICTURED && has(F_MAP)) {
        if (has(F_FILL)) {
            let at = vec3<f32>(select(in.uv, in.local_pos.xy, has(F_FILL_OBJECT)), 1.0);
            let laid = flipped(S_COLOR, vec2<f32>(dot(draw.fill0.xyz, at), dot(draw.fill1.xyz, at)));
            if (SUNK) {
                let dx = select(uv_dx(in), local_dx(in).xy, has(F_FILL_OBJECT));
                let dy = select(uv_dy(in), local_dy(in).xy, has(F_FILL_OBJECT));
                c = c * textureSampleGrad(map_tex, map_sampler, laid, vec2<f32>(dot(draw.fill0.xy, dx), dot(draw.fill1.xy, dx)), vec2<f32>(dot(draw.fill0.xy, dy), dot(draw.fill1.xy, dy)));
            } else {
                c = c * textureSample(map_tex, map_sampler, laid);
            }
        } else {
            c = c * look(map_tex, map_sampler, S_COLOR);
        }
    }
    if (NOISY && feat(G_NOISE)) {
        c = c * mix(draw.noise_lo, draw.noise_hi, pattern(0u, in.local_pos).x);
    }
    if (MAPPED && has(F_OPACITY)) {
        c.a = c.a * look(orm_tex, orm_sampler, S_ORM).a;
    }
    // @end
    if (CUTS && has(F_DASHED)) {
        // linedashed.glsl: mod(vLineDistance, dashSize + gapSize) > dashSize.
        let total = draw.layer1.z + draw.layer1.w;
        let d = in.depth_and_off.y - total * floor(in.depth_and_off.y / total);
        if (d > draw.layer1.z) {
            discard;
        }
    }
    return c;
}

// normal_fragment_begin. WGSL's dpdy runs down the framebuffer, GL's up, hence the sign.
fn geometry_normal(in: VsOut, front: bool) -> vec3<f32> {
    if (has(F_FLAT)) {
        return -normalize(cross(world_dx(in.world_pos), world_dy(in.world_pos)));
    }
    let n = normalize(in.world_normal);
    return select(n, -n, has(F_DOUBLE_SIDED) && !front);
}
