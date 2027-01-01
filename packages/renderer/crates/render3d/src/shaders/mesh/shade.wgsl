// ─── Fragment ───────────────────────────────────────────────────────────────

// How much of the light on a surface that is no metal comes back as its sheen, where it is seen from the front.
const SHEEN: f32 = 0.02;
// The part of the ground to each side over which it fades out: `ground.rs`' `FADE`.
const GROUND_FADE: f32 = 0.1;

@fragment
fn fs_main(in: VsOut, @builtin(front_facing) front: bool) -> @location(0) vec4<f32> {
    return shade_fragment(met(in, front), front).color;
}

@fragment
fn fs_marked(in: VsOut, @builtin(front_facing) front: bool) -> Shaded {
    return shade_fragment(met(in, front), front);
}

@fragment
fn fs_data(in: VsOut, @builtin(front_facing) front: bool) -> Handed {
    let s = shade_fragment(met(in, front), front);
    return Handed(s.color, s.marks, clamp(handed_on, vec4<f32>(-60000.0), vec4<f32>(60000.0)));
}

// The same of something see-through that leaves no depth: where nothing of it is, what is behind it keeps its own.
@fragment
fn fs_data_thin(in: VsOut, @builtin(front_facing) front: bool) -> Handed {
    let s = shade_fragment(met(in, front), front);
    if (all(s.color == vec4<f32>(0.0))) {
        discard;
    }
    return Handed(s.color, s.marks, clamp(handed_on, vec4<f32>(-60000.0), vec4<f32>(60000.0)));
}

// The normal a ray off the surface is sent by: never into the triangle itself, which is flat where its normals are not.
fn mirroring(n: vec3<f32>, v: vec3<f32>, p: vec3<f32>) -> vec3<f32> {
    let across = cross(dpdx(p), dpdy(p));
    let long = length(across);
    if (long == 0.0) {
        return n;
    }
    let face = across * (select(-1.0, 1.0, dot(across, v) >= 0.0) / long);
    let r = reflect(-v, n);
    let under = 0.02 - dot(r, face);
    return select(n, normalize(v + normalize(r + face * under)), under > 0.0);
}

// Its distance, its roughness and the normal a ray off it is sent by, for `reflected.wgsl`.
@fragment
fn fs_facing(in: VsOut, @builtin(front_facing) front: bool) -> @location(0) vec4<f32> {
    return shade_fragment(met(in, front), front).color;
}

// The same of glass, and what it is made of (`glass_tex` in bent.wgsl).
@fragment
fn fs_facing_glass(in: VsOut, @builtin(front_facing) front: bool) -> Shaded {
    return shade_fragment(met(in, front), front);
}

// How much of what is behind the glass its own ray shows.
@fragment
fn fs_clears(in: VsOut, @builtin(front_facing) front: bool) -> @location(0) vec4<f32> {
    return vec4<f32>(0.0, 0.0, 0.0, unlit(met(in, front), front).diffuse.a);
}

@fragment
fn fs_clears_marked(in: VsOut, @builtin(front_facing) front: bool) -> Shaded {
    let covers = vec4<f32>(0.0, 0.0, 0.0, unlit(met(in, front), front).diffuse.a);
    return Shaded(covers, covers);
}

fn shade_fragment(in: VsOut, front: bool) -> Shaded {
    let kind = draw.flags.x;
    if (CUTS && kind != 4u && dot(frame.clip_plane.xyz, in.world_pos) < frame.clip_plane.w) {
        discard;
    }
    if (REFLECTIONS && frame.reflections.w > 0.0 && kind != 4u) {
        mirror_keep = pow2(saturate(1.0 - (dot(frame.clip_plane.xyz, in.world_pos) - frame.clip_plane.w) / frame.reflections.w));
    }
    fog_here = fog_at(in.depth_and_off.x);
    var diffuse = base_color(in);
    var n = geometry_normal(in, front);
    // Lacquer lies smooth over the grain under it.
    let coat_n = n;
    if (SHADOWS && frame.tone.z > 0.5) {
        face_light(in.world_pos, n, in.depth_and_off.y);
    }
    let environment = draw.emissive.w;
    var base_roughness = draw.pbr.x;
    var base_metalness = draw.pbr.y;
    var base_emission = draw.emissive.rgb;
    var occlusion = 1.0;
    // @maps
    g_geometry_n = n;
    // @end
    let view_n = (frame.view * vec4<f32>(n, 0.0)).xyz;
    let dxy = max(abs(dpdx(view_n)), abs(dpdy(view_n)));
    let geometry_roughness = max(max(dxy.x, dxy.y), dxy.z);
    let between_rays = turned_between(view_n, in.world_pos);
    if (!FACING && (LIT || TOON || GROUND)) {
        find_wide(in.clip.xy, in.depth_and_off.x, view_n);
    }
    if (CUTS && diffuse.a < draw.pbr.z) {
        discard;
    }

    made = made_itself();
    // @maps
    if (BRUSHED || FILMED) {
        read_finish();
    }
    var unseen = 0.0;
    if (MAPPED && has(F_NORMAL_MAP)) {
        let mapped = mapped_normal(n, in.world_pos);
        n = mapped.xyz;
        unseen = mapped.w;
    } else if (NOISY && feat(G_NOISE << 2u)) {
        // A bump: the noise's gradient, carried to the screen by the mesh's own position's derivatives.
        let g = pattern(2u, in.local_pos).yzw * (draw.map0.w * NOISE_BUMP * rise(in));
        n = bumped(n, in.world_pos, dot(g, local_dx(in)), dot(g, local_dy(in)));
    }
    if (MAPPED) {
        if (has(F_OCCLUSION | F_ROUGHNESS | F_METALNESS)) {
            let orm = look(orm_tex, orm_sampler, S_ORM);
            if (has(F_OCCLUSION)) {
                occlusion = (occluded(orm) - 1.0) * draw.map1.w + 1.0;
            }
            if (has(F_ROUGHNESS)) {
                base_roughness = base_roughness * orm.g;
            }
            if (has(F_METALNESS)) {
                base_metalness = base_metalness * orm.b;
            }
        }
        if (has(F_EMISSION_MAP)) {
            base_emission = base_emission * look(emission_tex, emission_sampler, S_EMISSION).rgb;
        }
    }
    if (NOISY && feat(G_NOISE << 1u)) {
        base_roughness = base_roughness * pattern(1u, in.local_pos).x;
    }
    if (STACKED && layer_count() > 0u) {
        made.emission = base_emission;
        made.occlusion = occlusion;
        made.unseen = unseen;
        let painted = paint_stack(Painted(diffuse.rgb, base_roughness, base_metalness, n), in, true, front);
        diffuse = vec4<f32>(painted.color, diffuse.a);
        base_roughness = painted.roughness;
        base_metalness = painted.metalness;
        if (WORN || MASKED || RICH) {
            n = painted.normal;
        }
        if (RICH) {
            diffuse.a = diffuse.a * made.solid;
            base_emission = made.emission;
            occlusion = made.occlusion;
            unseen = made.unseen;
        }
    }
    if (unseen > 0.0) {
        base_roughness = widened(base_roughness, unseen);
    }
    // @end
    var shadow_mask = 1.0;
    var through = 1.0;
    var outgoing = diffuse.rgb;
    let light_count = u32(frame.tone.w);
    let shadows_on = frame.tone.z > 0.5 && has(F_RECEIVE_SHADOW);

    if (kind == 6u) {
        // Nearer is whiter: our depth is reversed, so it is the fragment's own z.
        return finish_raw(vec3<f32>(in.clip.z), diffuse.a);
    }

    let ground = GROUND && draw.pbr.y > 0.5;
    // Even light is not mirrored, so it lights the colour as it is.
    let sheenless = diffuse.rgb * (1.0 - base_metalness);
    var contribution = sheenless;
    if (LIT && made.measured < 1.0) {
        contribution = mix(under_sheen_of(diffuse.rgb), diffuse.rgb, made.measured) * (1.0 - base_metalness);
    }
    // @maps
    if (SCATTER) {
        enter_body(in.body.xy, g_geometry_n, own_face(in), contribution);
    }
    // @end
    if (SHADOWS && (shadows_on || ground)) {
        find_shadows(in, n, ground);
    }

    if (LIT || TOON) {
        var v: vec3<f32>;
        if (seen_along()) {
            v = frame.camera_dir.xyz;
        } else {
            v = normalize(seen_from() - in.world_pos);
        }
        let metal = base_metalness;
        var m: Material;
        m.diffuse_color = diffuse.rgb;
        m.diffuse_contribution = contribution;
        m.metalness = metal;
        m.roughness = spread(min(max(base_roughness, 0.0525) + geometry_roughness, 1.0), between_rays);
        if (FACING) {
            // As smooth as it says: a ray shows a mirror sharp, where the highlight of a lamp that is a point has to have some width.
            let rough = max(base_roughness, 1e-3);
            var made_of = vec4<f32>(0.0);
            if (GLASSY) {
                let scale = length(in.model_scale) * 0.57735027;
                let tint = vec3<u32>(sqrt(saturate(made.tint)) * 255.0 + 0.5);
                // A pane has as much of its tint as without rays; so deep a thing, by how far light goes in it.
                let whole = select(scale, 0.0, made.glass.z > 0.0);
                made_of = vec4<f32>(made.ior, made.glass.y * scale, select(whole, 1.0 / select(made.glass.y * scale, made.glass.z, made.glass.z > 0.0), made.glass.y > 0.0), f32(tint.x | (tint.y << 8u) | (tint.z << 16u)));
            }
            return Shaded(vec4<f32>(in.depth_and_off.x, min(rough + geometry_roughness, max(rough, RAYS_FADE)), octahedral(mirroring(n, v, in.world_pos))), made_of);
        }
        let ior = made.ior;
        m.specular_color = vec3<f32>(0.04);
        if (ior != 1.5) {
            m.specular_color = vec3<f32>(min(pow2((ior - 1.0) / (ior + 1.0)), 1.0));
        }
        m.specular_blended = mix(m.specular_color, diffuse.rgb, metal);
        m.specular_f90 = 1.0;
        // @maps
        if (BRUSHED && feat(G_BRUSHED)) {
            setup_brushed(in, n, m.roughness, front);
        }
        if (FILMED && feat(G_FILM)) {
            setup_film(n, v, m);
        }
        // @end

        var direct_diffuse = vec3<f32>(0.0);
        var direct_specular = vec3<f32>(0.0);
        var irradiance = frame.ambient.rgb;
        // @maps
        let kept_normal = lit_normal;
        let kept_face = lit_face;
        let kept_pixel = lit_pixel;
        // @end
        if (RESPONDS || BOUNCES) {
            author_here(in, coat_n, n, diffuse, base_roughness, metal, base_emission, front);
        }
        let coat = made.coat.x;
        let coat_roughness = spread(min(max(made.coat.y, 0.0525) + geometry_roughness, 1.0), between_rays);
        var coat_direct = vec3<f32>(0.0);
        let dfg_v = dfg(m.roughness, saturate(dot(n, v)));

        // With an author's lighting, only what lies over the surface.
        if (AREA && LIT && (!RESPONDS || COATED)) {
            // Soft boxes by themselves: a GPU has few registers to spare beside the other lights.
            var lobe: Lobe;
            if (!RESPONDS) {
                lobe = highlight_of(n, v, m);
            }
            var coat_lobe: Lobe;
            if (COATED && coat > 0.0) {
                coat_lobe = lobe_of(coat_n, v, coat_roughness, PLASTIC, vec4<f32>(0.0));
            }
            for (var i = 0u; i < MAX_LIGHTS; i = i + 1u) {
                if (i >= light_count) {
                    break;
                }
                let light = frame.lights[i];
                if (light.info.x != 5.0 || for_others(i, light.position.w)) {
                    continue;
                }
                let shows = (!RESPONDS && panel_shows(light, in.world_pos, n)) || (COATED && coat > 0.0 && panel_shows(light, in.world_pos, coat_n));
                var seen = 1.0;
                var shares: Shares;
                if (shows && !RESPONDS) {
                    shares = shares_of(light, in.world_pos, n, lobe.space);
                }
                if (SHADOWS && shadows_on && slot_of(light) >= 0 && RESPONDS) {
                    seen = seen_by[slot_of(light)];
                } else if (SHADOWS && shadows_on && light.info.y >= 0.0) {
                    var place = in.world_pos;
                    // @maps
                    let to_middle = direction_of(light.position.xyz - place);
                    place = on_flat(place, to_middle);
                    // @end
                    var faces = n;
                    var flux = dot(shares.flux, n);
                    var asks = shows;
                    // @maps
                    if (SCATTER) {
                        let toward = panel_light(light, in.world_pos);
                        let off = raise_face(kept_normal, kept_face, kept_pixel, toward.xyz);
                        if (off > 0.0) {
                            place = place + kept_normal * off;
                            faces = lit_normal;
                            flux = dot(toward.xyz, faces) * toward.w;
                            asks = true;
                        }
                    }
                    // @end
                    seen = panel_shadow(light, place, faces, in.clip.xy, flux, asks);
                    // @maps
                    if (SUNK && asks) {
                        seen = seen * own_shade(to_middle);
                    }
                    if (SCATTER) {
                        seen_by = at_slot(seen_by, i32(light.info.y), select(0.0, seen, asks));
                    }
                    // @end
                }
                // @maps
                if (SUNK && SHADOWS && shadows_on && light.info.y < -1.0 && shows && !RESPONDS) {
                    seen = own_shade(direction_of(light.position.xyz - in.world_pos));
                }
                // @end
                var color = light.color.rgb * seen;
                if (SHADES && SHADOWS && shadows_on && light.info.y >= 0.0) {
                    if (!RESPONDS) {
                        color = light.color.rgb * shaded(light, in.world_pos, in.clip.xy, seen);
                    }
                    color = color * shade_hue(i32(light.info.y));
                }
                if (shows && COATED && coat > 0.0) {
                    coat_direct = coat_direct + color * (shares_of(light, in.world_pos, coat_n, coat_lobe.space).shown * coat_lobe.sent.y);
                }
                if (shows && !RESPONDS) {
                    let l = direction_of(shares.flux);
                    var irr = color * (PI * saturate(dot(shares.flux, n)));
                    var highlight = color * shares.shown * sent_by(lobe, m);
                    // @maps
                    if (SHEENED && feat(G_SHEEN)) {
                        let under = under_sheen_light(irr, l, v, n);
                        irr = irr * under;
                        highlight = highlight * under;
                    }
                    // @end
                    direct_specular = direct_specular + highlight + irr * brdf_multiscatter(saturate(dot(n, l)), dfg_v, m);
                    direct_diffuse = direct_diffuse + irr * RECIPROCAL_PI * m.diffuse_contribution;
                }
            }
        }

        var near = 0u;
        var turns: Turns;
        if (MANY) {
            near = lamps_near(in.world_pos);
            if (TOON) {
                turns = Turns(dpdx(n), dpdy(n), dpdx(in.world_pos), dpdy(in.world_pos));
            }
        }
        for (var i = 0u; i < MAX_LIGHTS + u32(MANY) * NO_LIGHT; i = i + 1u) {
            if (MANY) {
                if (i >= light_count + u32(RESPONDS) * u32(max(frame.places.w, 0.0))) {
                    i = next_lamp(near, i);
                    if (i == NO_LIGHT) {
                        break;
                    }
                }
            } else if (RESPONDS) {
                // An author answers for a studio's panels as for any light; they come after the scene's own.
                if (i >= light_count + u32(max(frame.places.w, 0.0))) {
                    break;
                }
            } else if (i >= light_count) {
                break;
            }
            let light = light_by(i, in.world_pos);
            if (for_others(i, light.position.w)) {
                continue;
            }
            let lk = u32(light.info.x);
            if (lk == 1u) {
                let w = 0.5 * dot(n, light.position.xyz) + 0.5;
                irradiance = irradiance + mix(light.ground.rgb, light.color.rgb, w);
                continue;
            }
            if (AREA && LIT && lk == 5u && !RESPONDS) {
                continue;
            }
            let slot = slot_of(light);
            var incident = incident_light(light, in.world_pos);
            if (MANY && all(incident.color == vec3<f32>(0.0))) {
                continue;
            }
            // The environment has a panel's mirror image already.
            if (RESPONDS && lk == 6u) {
                incident.color = incident.color * PI;
            }
            let l = incident.direction;
            var seen = 1.0;
            if (SHADOWS && shadows_on && slot >= 0) {
                seen = seen_by[slot];
                if (SHADES) {
                    incident.color = incident.color * shade_hue(slot);
                }
            }
            let color = incident.color * seen;
            let dot_nl = saturate(dot(n, l));
            var irr = dot_nl * color;
            if (LIT) {
                if (COATED && coat > 0.0 && !(RESPONDS && (lk == 6u || (AREA && lk == 5u)))) {
                    coat_direct = coat_direct + saturate(dot(coat_n, l)) * color * brdf_coat(l, v, coat_n, coat_roughness);
                }
                var under = 1.0;
                // @maps
                if (SHEENED && feat(G_SHEEN) && !(RESPONDS && lk == 6u)) {
                    under = under_sheen_light(irr, l, v, n);
                    irr = irr * under;
                }
                // @end
                if (RESPONDS) {
                    if (!RELIT) {
                        direct_diffuse = direct_diffuse + author_respond(incident, seen) * under;
                    }
                } else {
                    direct_specular = direct_specular + irr * (brdf_ggx(l, v, n, m) + brdf_multiscatter(saturate(dot(n, l)), dfg_v, m));
                    direct_diffuse = direct_diffuse + irr * RECIPROCAL_PI * m.diffuse_contribution;
                }
            } else {
                // The ramp's red from dark to bright, or two bands, their edge anti-aliased by fwidth.
                let coord = dot(n, l) * 0.5 + 0.5;
                var fw = 0.0;
                if (MANY) {
                    fw = turn_width(turns, light, in.world_pos, n, l) * 0.5;
                } else {
                    fw = fwidth(coord) * 0.5;
                }
                var gy = 0.0;
                if ((draw.flags.z & (1u << S_RAMP)) != 0u) {
                    gy = 1.0;
                }
                let g = textureSampleLevel(ramp_tex, ramp_sampler, vec2<f32>(coord, gy), 0.0).r;
                var step = mix(0.7, 1.0, smoothstep(0.7 - fw, 0.7 + fw, coord));
                if (has(F_RAMP)) {
                    step = g;
                }
                direct_diffuse = direct_diffuse + step * color * RECIPROCAL_PI * diffuse.rgb;
            }
        }
        let indirect = indirect_light();
        let visibility = occlusion * indirect.visibility;
        // What a picture hides is hidden by the surface itself, and nothing near lights it there.
        let bounce = indirect.bounce * occlusion;
        if (TOON) {
            // The environment has no direction to make bands of, but for a studio's panels.
            outgoing = direct_diffuse + (irradiance * RECIPROCAL_PI * visibility + toon_surroundings(n, environment, visibility, indirect.visibility, shadows_on) + bounce) * diffuse.rgb + direct_specular + base_emission;
            return finish(outgoing, select(diffuse.a, 1.0, has(F_OPAQUE)), 1.0);
        }

        // @maps
        if (SCATTER) {
            // By itself after the lights, which leave a GPU few registers to spare.
            lit_normal = kept_normal;
            lit_face = kept_face;
            lit_pixel = kept_pixel;
            if ((MAPPED && has(F_NORMAL_MAP)) || (NOISY && feat(G_NOISE << 2u))) {
                body_n = soft_normal(g_geometry_n, in);
            }
            let more = inside(n, in.world_pos, shadows_on);
            var under = made.body.w;
            if (SHEENED && feat(G_SHEEN)) {
                under = under * (1.0 - max3(made.sheen.rgb) * ibl_sheen(n, v, made.sheen.w));
            }
            direct_diffuse = max(direct_diffuse + more.direct * (under * RECIPROCAL_PI) * m.diffuse_contribution, vec3<f32>(0.0));
            irradiance = max(irradiance + more.around * made.body.w, vec3<f32>(0.0));
        }
        // @end
        let indirect_diffuse_amb = irradiance * RECIPROCAL_PI * sheenless;
        var around = env_diffuse(n);
        var dimmed = 1.0;
        if (frame.places.w > 0.0) {
            // Nine colours and a panel don't agree to the last bit, and light also comes back off what stands around.
            let left = max(around - studio_shade(n, shadows_on), around * 0.1);
            dimmed = luminance(left) / max(luminance(around), 1e-6);
            around = left;
        }
        if (sky_traced()) {
            around = sky_seen(indirect.visibility, around);
        }
        let ibl_irradiance = PI * around * environment;
        // A rough surface mirrors all that lights it, a smooth one what it faces, whoever stands in the light.
        let radiance = env_radiance(reflect(-v, n), m.roughness) * environment * mix(1.0, dimmed, m.roughness);
        var spec_radiance = radiance;
        var fr_dielectric = m.specular_color;
        var fr_metal = m.diffuse_color;
        // @maps
        if (BRUSHED && feat(G_BRUSHED)) {
            spec_radiance = env_radiance(reflect(-v, bent_normal(v, n, m.roughness)), m.roughness) * environment;
        }
        if (FILMED && feat(G_FILM)) {
            fr_dielectric = mix(fr_dielectric, g_film_f0_dielectric, g_film);
            fr_metal = mix(fr_metal, g_film_f0_metal, g_film);
        }
        // @end
        let d = multiscattering(n, v, fr_dielectric, m.specular_f90, m.roughness);
        let mm = multiscattering(n, v, fr_metal, m.specular_f90, m.roughness);
        let single = mix(d.single, mm.single, metal);
        let multi = mix(d.multi, mm.multi, metal);
        let total_d = d.single + d.multi;
        let cos_w = ibl_irradiance * RECIPROCAL_PI;
        var matt_around = cos_w;
        // @maps
        if (SCATTER) {
            matt_around = max(cos_w + (body_around() - env_diffuse(n)) * (made.body.w * dimmed * environment), vec3<f32>(0.0));
        }
        // @end
        var reflection = vec4<f32>(0.0);
        if (REFLECTIONS) {
            let tilt = (frame.view * vec4<f32>(n, 0.0)).xy - view_n.xy;
            reflection = reflected(in.world_pos, in.clip.xy, n, v, tilt, base_roughness, m.roughness);
        }
        var specular_seen = 1.0;
        var rough_seen = 1.0;
        if (visibility < 1.0) {
            specular_seen = specular_visibility(saturate(dot(n, v)), visibility, m.roughness);
            if (REFLECTIONS) {
                // A mirror of its own shows what is there, and where it shows nothing, nothing is.
                specular_seen = mix(specular_seen, 1.0, saturate(draw.layer1.z));
                // A ray says it of the mirror's way alone, not of what comes from all around.
                rough_seen = mix(specular_seen, visibility, reflection_told);
                specular_seen = mix(specular_seen, 1.0, reflection_told);
            } else {
                rough_seen = specular_seen;
            }
        }
        // What hides the rest is lit as what lights the surface from there is.
        let nearby = bounce / max(1.0 - visibility, 0.02);
        var indirect_specular = specular_surroundings(spec_radiance, reflection, specular_seen, nearby) * single + multi * mix(nearby, cos_w, rough_seen);
        var indirect_diffuse = indirect_diffuse_amb + m.diffuse_contribution * (1.0 - total_d) * matt_around;
        // What a sheen leaves of the light for the layers under it.
        var under_sheen = 1.0;
        // @maps
        if (SHEENED && feat(G_SHEEN)) {
            let albedo = ibl_sheen(n, v, made.sheen.w);
            g_sheen_ambient = (irradiance + ibl_irradiance) * made.sheen.rgb * albedo * RECIPROCAL_PI;
            under_sheen = 1.0 - max3(made.sheen.rgb) * albedo;
            indirect_diffuse = indirect_diffuse * under_sheen;
            indirect_specular = indirect_specular * under_sheen;
        }
        // @end
        indirect_diffuse = indirect_diffuse * visibility + bounce * m.diffuse_contribution * (1.0 - total_d) * under_sheen;
        // @maps
        if (SHEENED && feat(G_SHEEN)) {
            g_sheen_ambient = g_sheen_ambient * visibility + bounce * made.sheen.rgb * ibl_sheen(n, v, made.sheen.w);
        }
        // @end
        if (BOUNCES) {
            let from_around = (irradiance * RECIPROCAL_PI + matt_around) * visibility + bounce;
            indirect_specular = vec3<f32>(0.0);
            if (RELIT) {
                indirect_diffuse = author_lighting(from_around) * under_sheen;
            } else {
                indirect_diffuse = author_bounce(from_around) * under_sheen;
            }
        }

        var total_diffuse = direct_diffuse + indirect_diffuse;
        var alpha_t = 1.0;
        let transmission = made.glass.x;
        if (GLASSY && transmission > 0.0) {
            // Refracted through the thickness: the opaque scene where the ray comes out, blurred by roughness.
            let by_rays = frame.glass.x > 0.0 && has(F_FACING);
            let bent = normalize(refract(-v, n, 1.0 / ior)) * in.model_scale;
            let ray = bent * made.glass.y;
            let ndc = frame.proj * frame.view * vec4<f32>(in.world_pos + ray, 1.0);
            var uv = ndc.xy / ndc.w * 0.5 + 0.5;
            // GL's texture rows run up from the bottom, ours down from the top.
            uv.y = 1.0 - uv.y;
            if (HIT) {
                // Seen by a ray, it shows what that meets behind it.
                uv = in.clip.xy * frame.viewport.zw;
            }
            var ts: vec4<f32>;
            if (by_rays) {
                ts = textureLoad(layers, vec2<i32>(in.clip.xy), i32(frame.glass.x) - 1, 0);
            } else if (frame.places.z < 0.0) {
                // No scene behind (a mirror pass): what is refracted is the environment.
                ts = vec4<f32>(env_radiance(refract(-v, n, 1.0 / ior), m.roughness) * environment, 1.0);
            } else {
                let lod = log2(frame.viewport.x) * m.roughness * clamp(ior * 2.0 - 2.0, 0.0, 1.0);
                ts = behind(layer_bicubic(frame.places.z, uv, lod));
            }
            // The tint is what is left at its depth: the glass's own thickness, however thin, where it has none of its own.
            var depths = length(bent);
            if (made.glass.z > 0.0) {
                depths = depths * made.glass.y / made.glass.z;
            }
            if (by_rays) {
                // Taken from what they found, by how far they went in it.
                depths = 0.0;
            }
            let transmittance = m.diffuse_contribution * pow(max(made.tint, vec3<f32>(1e-5)), vec3<f32>(depths)) * under_sheen;
            // Coloured, it can't let what is painted under the scene through by its alpha, which is one number: it draws that itself.
            let clearest = min(transmittance.r, min(transmittance.g, transmittance.b));
            let under = (1.0 - ts.a) * frame.under.a * saturate((1.0 - clearest) * 16.0);
            ts = ts + vec4<f32>(frame.under.rgb * under, under);
            let f = environment_brdf(n, v, m.specular_blended, m.specular_f90, m.roughness);
            let tf = (transmittance.r + transmittance.g + transmittance.b) / 3.0;
            let transmitted = vec4<f32>((1.0 - f) * transmittance * ts.rgb, 1.0 - (1.0 - ts.a) * tf);
            alpha_t = mix(1.0, transmitted.a, transmission);
            total_diffuse = mix(total_diffuse, transmitted.rgb, transmission);
        }
        outgoing = total_diffuse + direct_specular + indirect_specular + base_emission;
        // @maps
        if (SHEENED && feat(G_SHEEN)) {
            outgoing = outgoing + g_sheen_light + g_sheen_ambient;
        }
        // @end
        if (COATED && coat > 0.0) {
            // What the coat sends back is not there for what lies under it.
            let sent = coat * environment_brdf(coat_n, v, vec3<f32>(0.04), 1.0, coat_roughness);
            let coat_seen = specular_visibility(saturate(dot(coat_n, v)), visibility, coat_roughness);
            let mirrored = specular_surroundings(env_radiance(reflect(-v, coat_n), coat_roughness) * environment, vec4<f32>(0.0), coat_seen, nearby);
            outgoing = outgoing * (1.0 - sent) + mirrored * sent + coat_direct * coat;
        }
        if (alpha_t < 1.0) {
            // With nothing behind, a reflection is light of its own: it covers as much as it is bright.
            through = max(alpha_t, saturate(max(outgoing.r, max(outgoing.g, outgoing.b))));
        }
    } else if (kind == 2u) {
        // As it is: no tone mapping, colour space conversion or fog.
        var a = diffuse.a;
        if (has(F_OPAQUE)) {
            a = 1.0;
        }
        return finish_raw(normalize(view_n) * 0.5 + 0.5, a);
    } else if (GROUND) {
        if (ground) {
            // The ground's: over what is painted under the scene, in the page's own colours.
            // Past all the shadows it is made for (`ground.rs`), so that one cut off there has no edge.
            let edge = smoothstep(vec2<f32>(0.0), vec2<f32>(GROUND_FADE), min(in.uv, 1.0 - in.uv));
            shadow_mask = mix(1.0, pow(ground_light(in.world_pos, n, indirect_light()), frame.fog_params.w), edge.x * edge.y);
        } else if (frame.tone.z > 0.5 && has(F_RECEIVE_SHADOW)) {
            for (var i = 0u; i < MAX_LIGHTS; i = i + 1u) {
                if (i >= light_count) {
                    break;
                }
                if (SHADOWS && frame.lights[i].info.y >= 0.0 && !for_others(i, frame.lights[i].position.w)) {
                    shadow_mask = shadow_mask * seen_by[i32(frame.lights[i].info.y)];
                }
            }
        }
        diffuse.a = diffuse.a * (1.0 - shadow_mask);
    } else if (kind == 4u) {
        outgoing = env_radiance(background_dir(in.clip.xy), frame.camera_dir.w);
    }

    var alpha = diffuse.a;
    if (has(F_OPAQUE)) {
        alpha = 1.0;
    }
    return finish(outgoing, alpha, through);
}

// What a surface scatters so that, with the white sheen it has besides, it is the colour written for it. A picture's
// colours are measured without a sheen.
fn under_sheen_of(color: vec3<f32>) -> vec3<f32> {
    let least = min(color.r, min(color.g, color.b));
    return color - select(SHEEN, least - least * least / (4.0 * SHEEN), least < 2.0 * SHEEN) * (1.0 - color);
}

// A studio's light on a toon surface: its strongest panel in two bands, and the rest from everywhere alike.
fn toon_surroundings(n: vec3<f32>, environment: f32, visibility: f32, open: f32, shadows_on: bool) -> vec3<f32> {
    if (frame.env.w < 0.5) {
        return vec3<f32>(0.0);
    }
    let even = frame.env_light[0].rgb * frame.env.rgb;
    if (sky_traced()) {
        return sky_seen(open, even) * environment * visibility;
    }
    if (frame.places.w < 1.0) {
        return even * environment * visibility;
    }
    let key = frame.lights[u32(frame.tone.w)];
    var band = panel_band(n, key);
    let slot = slot_of(key);
    if (SHADOWS && shadows_on && slot >= 0) {
        band = band * seen_by[slot];
    }
    return (even * visibility + key.color.rgb * (band - 0.3)) * environment;
}

// How the normal and the place change from pixel to pixel, to the right and down.
struct Turns {
    n_x: vec3<f32>,
    n_y: vec3<f32>,
    p_x: vec3<f32>,
    p_y: vec3<f32>,
};

// `fwidth` of half of dot(n, l) for the way `l` to `light`: Direct3D's older compiler takes none in a loop it can't unroll.
fn turn_width(t: Turns, light: LightU, p: vec3<f32>, n: vec3<f32>, l: vec3<f32>) -> f32 {
    // A sun and a sky look the same way from everywhere.
    let near = select(1.0 / max(length(light.position.xyz - p), 1e-5), 0.0, light.info.x == 2.0 || light.info.x == 6.0);
    let across = (l * dot(n, l) - n) * near;
    return 0.5 * (abs(dot(t.n_x, l) + dot(t.p_x, across)) + abs(dot(t.n_y, l) + dot(t.p_y, across)));
}

// Whether a toon surface is on the bright side of a studio's panel.
fn panel_band(n: vec3<f32>, key: LightU) -> f32 {
    let coord = dot(n, key.position.xyz) * 0.5 + 0.5;
    let fw = fwidth(coord) * 0.5;
    return smoothstep(0.6 - fw, 0.6 + fw, coord);
}

// Fills `seen_by` with what the surface asks for: of every light, and of a studio's panels past them.
fn find_shadows(in: VsOut, n: vec3<f32>, ground: bool) {
    let count = u32(frame.tone.w);
    // @maps
    let kept_normal = lit_normal;
    let kept_face = lit_face;
    let kept_pixel = lit_pixel;
    // @end
    for (var i = 0u; i < min(count + u32(max(frame.places.w, 0.0)), MAX_LIGHTS); i = i + 1u) {
        let light = frame.lights[i];
        let slot = slot_of(light);
        // A soft box lights by its parts, in a loop of its own.
        if (slot < 0 || for_others(i, light.position.w) || (AREA && LIT && !RESPONDS && light.info.x == 5.0)) {
            continue;
        }
        var place = in.world_pos;
        var way = light.position.xyz;
        var faces = n;
        var bands = TOON || RESPONDS;
        var wanted = true;
        if (i >= count) {
            if ((TOON && i > count) || (GROUND && !ground)) {
                break;
            }
            if (TOON) {
                wanted = panel_band(n, light) > 0.0;
            } else {
                wanted = dot(n, light.position.xyz) > 0.0;
            }
        } else if (GROUND && !ground) {
            bands = light.info.x == 5.0;
        } else {
            let incident = incident_light(light, place);
            way = incident.direction;
            if (ground) {
                wanted = luminance(incident.color) * saturate(dot(n, incident.direction)) * RECIPROCAL_PI > 0.0;
            } else {
                wanted = any(incident.color != vec3<f32>(0.0));
            }
            // @maps
            if (SCATTER) {
                let off = raise_face(kept_normal, kept_face, kept_pixel, incident.direction);
                if (off > 0.0) {
                    place = place + kept_normal * off;
                    faces = lit_normal;
                }
            }
            // @end
        }
        // @maps
        if (SCATTER && i >= count) {
            lit_normal = kept_normal;
            lit_face = kept_face;
            lit_pixel = kept_pixel;
        }
        // @end
        // @maps
        place = on_flat(place, way);
        // @end
        var seen = 1.0;
        if (!SUNK || light.info.y >= 0.0) {
            seen = light_shadow(light, place, faces, in.clip.xy, bands, wanted);
        }
        // @maps
        if (SUNK && wanted) {
            seen = seen * own_shade(way);
        }
        // @end
        if (SHADES) {
            seen = shaded(light, in.world_pos, in.clip.xy, seen);
        }
        seen_by = at_slot(seen_by, slot, seen);
    }
    // @maps
    lit_normal = kept_normal;
    lit_face = kept_face;
    lit_pixel = kept_pixel;
    // @end
}
