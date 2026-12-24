fn finish(rgb_in: vec3<f32>, alpha: f32, fog_depth: f32) -> vec4<f32> {
    var rgb = rgb_in;
    if (has(F_TONE_MAPPED) && frame.tone.x > 0.5) {
        rgb = tone_map(rgb);
    }
    if (frame.trans.w < 0.5) {
        rgb = srgb_oetf(rgb);
    }
    let fog_kind = frame.fog.w;
    if (has(F_FOG) && fog_kind > 0.5 && frame.trans.w < 2.5) {
        var factor: f32;
        if (fog_kind > 1.5) {
            let d = frame.fog_params.z;
            factor = 1.0 - exp(-d * d * fog_depth * fog_depth);
        } else {
            factor = smoothstep(frame.fog_params.x, frame.fog_params.y, fog_depth);
        }
        rgb = mix(rgb, select(frame.fog.rgb, frame.backdrop.rgb, frame.trans.w > 1.5), factor);
    }
    // Faded in a mirror pass: an opaque surface's colour with its alpha (premultiplied), a blended one's alpha alone.
    if (has(F_OPAQUE)) {
        rgb = rgb * mirror_keep;
    }
    return vec4<f32>(rgb, alpha * mirror_keep);
}

// ─── Fragment ───────────────────────────────────────────────────────────────

@fragment
fn fs_main(in: VsOut, @builtin(front_facing) front: bool) -> @location(0) vec4<f32> {
    let kind = draw.flags.x;
    if (kind != 4u && dot(frame.clip_plane.xyz, in.world_pos) < frame.clip_plane.w) {
        discard;
    }
    if (REFLECTIONS && frame.reflections.w > 0.0 && kind != 4u) {
        mirror_keep = pow2(saturate(1.0 - (dot(frame.clip_plane.xyz, in.world_pos) - frame.clip_plane.w) / frame.reflections.w));
    }
    var diffuse = vec4<f32>(draw.color.rgb * in.color, draw.color.a);
    // map_fragment: diffuseColor *= texture(map, mapTransform * uv). Sampled
    // in uniform control flow; a draw without a map binds a white texel.
    var map_uv = vec2<f32>(dot(draw.map0.xyz, vec3<f32>(in.uv, 1.0)), dot(draw.map1.xyz, vec3<f32>(in.uv, 1.0)));
    if (has(F_MAP_FLIP_Y)) {
        map_uv.y = 1.0 - map_uv.y;
    }
    let texel = textureSample(map_tex, map_sampler, map_uv);
    if (has(F_MAP)) {
        diffuse = diffuse * texel;
    }
    // @maps
    if (feat(G_TRIPLANAR)) {
        diffuse = diffuse * tri_sample(map_tex, map_sampler, triplanar(0u, in.local_pos, in.local_normal));
    } else if (feat(G_NOISE)) {
        diffuse = diffuse * mix(draw.noise_lo, draw.noise_hi, pattern(0u, in.local_pos).x);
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

    // Geometry normal (normal_fragment_begin). WGSL's dpdy runs down the
    // framebuffer, GL's up, hence the sign.
    var n: vec3<f32>;
    if (has(F_FLAT)) {
        n = -normalize(cross(dpdx(in.world_pos), dpdy(in.world_pos)));
    } else {
        n = normalize(in.world_normal);
        if (has(F_DOUBLE_SIDED) && !front) {
            n = -n;
        }
    }
    var base_roughness = draw.pbr.x;
    var base_metalness = draw.pbr.y;
    var base_emission = draw.emissive.rgb;
    var occlusion = 1.0;
    // @maps
    if (has(F_ALPHA_MAP)) {
        diffuse.a = diffuse.a * textureSample(alpha_tex, alpha_sampler, other_uv(5u, in.uv)).g;
    }
    g_geometry_n = n;
    // @end
    let view_n = (frame.view * vec4<f32>(n, 0.0)).xyz;
    let dxy = max(abs(dpdx(view_n)), abs(dpdy(view_n)));
    let geometry_roughness = max(max(dxy.x, dxy.y), dxy.z);
    if (diffuse.a < draw.pbr.z) {
        discard;
    }

    // @maps
    if (has(F_NORMAL_MAP)) {
        let uv = other_uv(0u, in.uv);
        var m = textureSample(normal_tex, normal_sampler, uv).xyz * 2.0 - 1.0;
        m = vec3<f32>(m.xy * vec2<f32>(draw.map0.w, draw.map1.w), m.z);
        n = perturbed(n, in.world_pos, uv, m);
    }
    if (has(F_ROUGHNESS_MAP)) {
        base_roughness = base_roughness * textureSample(roughness_tex, roughness_sampler, other_uv(1u, in.uv)).g;
    }
    if (feat(G_TRIPLANAR << 2u)) {
        n = tri_normal(n, in.world_pos, triplanar(2u, in.local_pos, in.local_normal));
    } else if (feat(G_NOISE << 2u)) {
        // A bump: the noise's gradient, carried to the screen by the mesh's own position's derivatives.
        let g = pattern(2u, in.local_pos).yzw * (draw.map0.w * NOISE_BUMP);
        n = bumped(n, in.world_pos, dot(g, dpdx(in.local_pos)), dot(g, dpdy(in.local_pos)));
    }
    if (feat(G_TRIPLANAR << 1u)) {
        base_roughness = base_roughness * tri_sample(roughness_tex, roughness_sampler, triplanar(1u, in.local_pos, in.local_normal)).g;
    } else if (feat(G_NOISE << 1u)) {
        base_roughness = base_roughness * pattern(1u, in.local_pos).x;
    }
    if (has(F_METALNESS_MAP)) {
        base_metalness = base_metalness * textureSample(metalness_tex, metalness_sampler, other_uv(2u, in.uv)).b;
    }
    if (has(F_EMISSION_MAP)) {
        base_emission = base_emission * textureSample(emission_tex, emission_sampler, other_uv(3u, in.uv)).rgb;
    }
    if (has(F_AO_MAP)) {
        occlusion = (textureSample(ao_tex, ao_sampler, other_uv(4u, in.uv)).r - 1.0) * bitcast<f32>(draw.flags.w) + 1.0;
    }
    if (draw.feat.w > 0u) {
        let painted = paint_stack(Painted(diffuse.rgb, base_roughness, base_metalness), n, in.world_pos, in.local_pos, in.uv);
        diffuse = vec4<f32>(painted.color, diffuse.a);
        base_roughness = painted.roughness;
        base_metalness = painted.metalness;
    }
    // @end
    var shadow_mask = 1.0;
    var outgoing = diffuse.rgb;
    let light_count = u32(frame.tone.w);
    let shadows_on = frame.tone.z > 0.5 && has(F_RECEIVE_SHADOW);

    if (kind == 7u) {
        // meshdepth.glsl (BasicDepthPacking): 1 - gl_FragCoord.z, raw; our
        // depth is reversed, so that is the fragment's own z.
        return vec4<f32>(vec3<f32>(in.clip.z), diffuse.a);
    }

    if (kind == 1u || kind == 5u || kind == 6u) {
        var v: vec3<f32>;
        if (frame.camera.w > 0.5) {
            v = frame.camera_dir.xyz;
        } else {
            v = normalize(frame.camera.xyz - in.world_pos);
        }
        let metal = base_metalness;
        var m: Material;
        m.diffuse_color = diffuse.rgb;
        m.diffuse_contribution = diffuse.rgb * (1.0 - metal);
        m.metalness = metal;
        m.roughness = min(max(base_roughness, 0.0525) + geometry_roughness, 1.0);
        let ior = draw.layer1.x;
        m.specular_color = vec3<f32>(0.04);
        if (ior != 1.5) {
            m.specular_color = vec3<f32>(min(pow2((ior - 1.0) / (ior + 1.0)), 1.0));
        }
        m.specular_blended = mix(m.specular_color, diffuse.rgb, metal);
        m.specular_f90 = 1.0;
        // @maps
        if (feat(G_ANISOTROPY)) {
            setup_anisotropy(in.world_pos, in.local_pos, in.local_normal, in.uv, m.roughness, front);
        }
        if (feat(G_IRIDESCENCE)) {
            setup_iridescence(n, v, m, in.uv);
        }
        // @end

        var direct_diffuse = vec3<f32>(0.0);
        var direct_specular = vec3<f32>(0.0);
        var irradiance = frame.ambient.rgb;
        let clearcoat = draw.layer0.x;
        let cc_roughness = min(max(draw.layer0.y, 0.0525) + geometry_roughness, 1.0);
        var cc_direct = vec3<f32>(0.0);

        for (var i = 0u; i < MAX_LIGHTS; i = i + 1u) {
            if (i >= light_count) {
                break;
            }
            let light = frame.lights[i];
            let lk = u32(light.info.x);
            if (lk == 1u) {
                let w = 0.5 * dot(n, light.position.xyz) + 0.5;
                irradiance = irradiance + mix(light.ground.rgb, light.color.rgb, w);
                continue;
            }
            if (lk == 5u) {
                // RE_Direct_RectArea_Physical: standard/physical only.
                if (kind == 1u) {
                    let c = light.position.xyz;
                    let hw = light.direction.xyz;
                    let hh = light.ground.xyz;
                    let ff = ltc_diffuse(n, v, in.world_pos, c + hw - hh, c - hw - hh, c - hw + hh, c + hw + hh);
                    direct_diffuse = direct_diffuse + light.color.rgb * m.diffuse_contribution * ff;
                }
                continue;
            }
            var l: vec3<f32>;
            var color = light.color.rgb;
            if (lk == 2u) {
                l = light.position.xyz;
            } else {
                let lv = light.position.xyz - in.world_pos;
                l = normalize(lv);
                let d = length(lv);
                if (lk == 4u) {
                    let angle_cos = dot(l, light.direction.xyz);
                    color = color * smoothstep(light.params.z, light.params.w, angle_cos);
                }
                color = color * distance_attenuation(d, light.params.x, light.params.y);
            }
            let slot = i32(light.info.y);
            if (shadows_on && slot >= 0 && any(color != vec3<f32>(0.0))) {
                color = color * get_shadow(slot, in.world_pos, n, in.clip.xy);
            }
            let dot_nl = saturate(dot(n, l));
            var irr = dot_nl * color;
            if (kind == 1u) {
                if (clearcoat > 0.0) {
                    cc_direct = cc_direct + irr * brdf_ggx_clearcoat(l, v, n, cc_roughness);
                }
                // @maps
                if (feat(G_SHEEN)) {
                    // The light the sheen reflects is not there for the layers under it.
                    let sr = draw.sheen.w;
                    g_sheen_light = g_sheen_light + irr * brdf_sheen(l, v, n, draw.sheen.rgb, sr);
                    irr = irr * (1.0 - max3(draw.sheen.rgb) * max(ibl_sheen(n, v, sr), ibl_sheen(n, l, sr)));
                }
                // @end
                direct_specular = direct_specular + irr * brdf_ggx_multiscatter(l, v, n, m);
                direct_diffuse = direct_diffuse + irr * RECIPROCAL_PI * m.diffuse_contribution;
            } else if (kind == 6u) {
                // getGradientIrradiance: the gradient map's red at
                // (dotNL * 0.5 + 0.5, 0), or a 0.7 / 1.0 step anti-aliased by fwidth.
                let coord = dot(n, l) * 0.5 + 0.5;
                let fw = fwidth(coord) * 0.5;
                var gy = 0.0;
                if (has(F_GRADIENT_FLIP_Y)) {
                    gy = 1.0;
                }
                let g = textureSampleLevel(grad_tex, grad_sampler, vec2<f32>(coord, gy), 0.0).r;
                var step = mix(0.7, 1.0, smoothstep(0.7 - fw, 0.7 + fw, coord));
                if (has(F_GRADIENT)) {
                    step = g;
                }
                direct_diffuse = direct_diffuse + step * color * RECIPROCAL_PI * diffuse.rgb;
            } else {
                if (draw.spec.w > 0.0) {
                    direct_specular = direct_specular + irr * brdf_blinn_phong(l, v, n, draw.spec.rgb, draw.spec.w);
                }
                direct_diffuse = direct_diffuse + irr * RECIPROCAL_PI * diffuse.rgb;
            }
        }
        if (kind == 5u || kind == 6u) {
            // r185 gives Phong and Lambert the scene environment as diffuse
            // irradiance (lights_fragment_end: irradiance += iblIrradiance);
            // toon takes none.
            if (kind == 5u) {
                irradiance = irradiance + PI * env_radiance(n, 1.0);
            }
            outgoing = direct_diffuse + irradiance * RECIPROCAL_PI * diffuse.rgb * occlusion + direct_specular + base_emission;
            return finish(outgoing, select(diffuse.a, 1.0, has(F_OPAQUE)), in.fog_depth);
        }

        let indirect_diffuse_amb = irradiance * RECIPROCAL_PI * m.diffuse_contribution;
        // Environment: three's PMREM of a uniform room is uniform, so the
        // irradiance and radiance lookups are both the constant radiance.
        let ibl_irradiance = PI * env_radiance(n, 1.0);
        let radiance = env_radiance(reflect(-v, n), m.roughness);
        var spec_radiance = radiance;
        var fr_dielectric = m.specular_color;
        var fr_metal = m.diffuse_color;
        // @maps
        if (feat(G_ANISOTROPY)) {
            spec_radiance = env_radiance(reflect(-v, bent_normal(v, n, m.roughness)), m.roughness);
        }
        if (feat(G_IRIDESCENCE)) {
            fr_dielectric = mix(fr_dielectric, g_irid_f0_dielectric, g_irid);
            fr_metal = mix(fr_metal, g_irid_f0_metal, g_irid);
        }
        // @end
        let d = multiscattering(n, v, fr_dielectric, m.specular_f90, m.roughness);
        let mm = multiscattering(n, v, fr_metal, m.specular_f90, m.roughness);
        let single = mix(d.single, mm.single, metal);
        let multi = mix(d.multi, mm.multi, metal);
        let total_d = d.single + d.multi;
        let cos_w = ibl_irradiance * RECIPROCAL_PI;
        var indirect_specular = spec_radiance * single + multi * cos_w;
        var indirect_diffuse = indirect_diffuse_amb + m.diffuse_contribution * (1.0 - total_d) * cos_w;
        // @maps
        if (feat(G_SHEEN)) {
            let albedo = ibl_sheen(n, v, draw.sheen.w);
            g_sheen_ambient = (irradiance + ibl_irradiance) * draw.sheen.rgb * albedo * RECIPROCAL_PI;
            let comp = 1.0 - max3(draw.sheen.rgb) * albedo;
            indirect_diffuse = indirect_diffuse * comp;
            indirect_specular = indirect_specular * comp;
        }
        // @end
        // @maps
        if (has(F_AO_MAP)) {
            // aomap_fragment, with three's computeSpecularOcclusion.
            let dot_nv = saturate(dot(n, v));
            indirect_diffuse = indirect_diffuse * occlusion;
            indirect_specular = indirect_specular * saturate(pow(dot_nv + occlusion, exp2(-16.0 * m.roughness - 1.0)) - 1.0 + occlusion);
            g_sheen_ambient = g_sheen_ambient * occlusion;
        }
        // @end
        if (REFLECTIONS) {
            let tilt = (frame.view * vec4<f32>(n, 0.0)).xy - view_n.xy;
            indirect_specular = indirect_specular + (reflected(spec_radiance, in.world_pos, in.clip.xy, n, v, tilt, base_roughness, m.roughness) - spec_radiance) * single;
        }

        var total_diffuse = direct_diffuse + indirect_diffuse;
        var alpha_t = 1.0;
        let transmission = draw.layer0.z;
        if (transmission > 0.0) {
            // transmission_fragment: refract through the thickness, sample the
            // opaque scene at the exit point with roughness-based lods.
            let tv = normalize(frame.camera.xyz - in.world_pos);
            let ray = normalize(refract(-tv, n, 1.0 / ior)) * draw.layer0.w * in.model_scale;
            let ndc = frame.proj * frame.view * vec4<f32>(in.world_pos + ray, 1.0);
            var uv = ndc.xy / ndc.w * 0.5 + 0.5;
            // GL's texture rows run up from the bottom, ours down from the top.
            uv.y = 1.0 - uv.y;
            let lod = log2(frame.trans.x) * m.roughness * clamp(ior * 2.0 - 2.0, 0.0, 1.0);
            var ts = texture_bicubic(trans_tex, uv, lod);
            if (frame.trans.z < 0.5) {
                // No scene behind (a mirror pass): what is refracted is the environment.
                ts = vec4<f32>(env_radiance(refract(-tv, n, 1.0 / ior), m.roughness), 1.0);
            }
            var transmittance = m.diffuse_contribution;
            if (draw.layer1.y > 0.0) {
                let coeff = -log(draw.layer2.rgb) / draw.layer1.y;
                transmittance = transmittance * exp(-coeff * length(ray));
            }
            let f = environment_brdf(n, tv, m.specular_blended, m.specular_f90, m.roughness);
            let tf = (transmittance.r + transmittance.g + transmittance.b) / 3.0;
            let transmitted = vec4<f32>((1.0 - f) * transmittance * ts.rgb, 1.0 - (1.0 - ts.a) * tf);
            alpha_t = mix(1.0, transmitted.a, transmission);
            total_diffuse = mix(total_diffuse, transmitted.rgb, transmission);
        }
        outgoing = total_diffuse + direct_specular + indirect_specular + base_emission;
        // @maps
        if (feat(G_SHEEN)) {
            outgoing = outgoing + g_sheen_light + g_sheen_ambient;
        }
        // @end
        if (clearcoat > 0.0) {
            let cc_indirect = radiance * environment_brdf(n, v, vec3<f32>(0.04), 1.0, cc_roughness);
            let fcc = f_schlick(vec3<f32>(0.04), 1.0, saturate(dot(n, v)));
            outgoing = outgoing * (1.0 - clearcoat * fcc) + (cc_direct + cc_indirect) * clearcoat;
        }
        diffuse.a = diffuse.a * alpha_t;
    } else if (kind == 2u) {
        // meshnormal.glsl writes the packed normal raw: no tone mapping,
        // colour space conversion or fog.
        var a = diffuse.a;
        if (has(F_OPAQUE)) {
            a = 1.0;
        }
        return vec4<f32>(normalize(view_n) * 0.5 + 0.5, a);
    } else if (kind == 3u) {
        if (frame.tone.z > 0.5 && has(F_RECEIVE_SHADOW)) {
            for (var i = 0u; i < MAX_LIGHTS; i = i + 1u) {
                if (i >= light_count) {
                    break;
                }
                let slot = i32(frame.lights[i].info.y);
                if (slot >= 0) {
                    shadow_mask = shadow_mask * get_shadow(slot, in.world_pos, n, in.clip.xy);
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
    return finish(outgoing, alpha, in.fog_depth);
}
