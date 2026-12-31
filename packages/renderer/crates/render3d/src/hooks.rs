//! The mesh module with an author's functions hooked into it. The shipped module is left as it is (a scene without user
//! shaders compiles the same code); a user material's module is this text, renamed and followed by the author's source
//! (`ms-renderer`'s `user_shader3d.rs`). Every edit must land: [`hooked`] panics otherwise, and its test runs each.

/// The mesh module, from its parts; a declaration may use any other wherever it stands.
pub const MESH_WGSL: &str = concat!(
    include_str!("shaders/mesh/frame.wgsl"),
    include_str!("shaders/mesh/vertex.wgsl"),
    include_str!("shaders/mesh/brdf.wgsl"),
    include_str!("shaders/mesh/area.wgsl"),
    include_str!("shaders/mesh/environment.wgsl"),
    include_str!("shaders/mesh/capture.wgsl"),
    include_str!("shaders/mesh/indirect.wgsl"),
    include_str!("shaders/mesh/reflection.wgsl"),
    include_str!("shaders/mesh/shadow.wgsl"),
    include_str!("shaders/mesh/panel.wgsl"),
    include_str!("shaders/mesh/light.wgsl"),
    include_str!("shaders/mesh/tone.wgsl"),
    include_str!("shaders/mesh/layers.wgsl"),
    include_str!("shaders/mesh/pattern.wgsl"),
    include_str!("shaders/mesh/folds.wgsl"),
    include_str!("shaders/mesh/covers.wgsl"),
    include_str!("shaders/mesh/stack.wgsl"),
    include_str!("shaders/mesh/subsurface.wgsl"),
    include_str!("shaders/mesh/surface.wgsl"),
    include_str!("shaders/mesh/output.wgsl"),
    include_str!("shaders/mesh/shade.wgsl"),
    include_str!("shaders/mesh/prepass.wgsl"),
    include_str!("shaders/mesh/panels.wgsl"),
);

/// What works out the folds at each vertex (`renderer/felt.rs`).
pub const FELT_WGSL: &str = concat!(include_str!("shaders/mesh/folds.wgsl"), include_str!("shaders/felt.wgsl"));

/// The tone curves the mesh module has, and what puts a frame on its canvas with them.
pub const PRESENT_WGSL: &str = concat!(include_str!("shaders/mesh/tone.wgsl"), include_str!("shaders/present.part.txt"));

/// `include_str!` takes the file as checked out, and the edits below match across lines: with `\r\n` line ends (git on
/// Windows) none would land.
fn lf(src: &str) -> String {
    src.replace("\r\n", "\n")
}

/// How a user material's fragment stage runs.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Fragment {
    /// `fn surface`: the standard lit material with the author's surface.
    Surface,
    /// `fn shade` (or a volume's march): the final colour.
    Shade,
}

/// Functions the hooks call, for the module that declares them (`user_*`, all renamed like the rest).
pub const HOOK_NAMES: [&str; 5] = ["user_vertex", "user_surface", "user_shade", "user_instance_of", "engine"];

/// The mesh module without what only built-in materials bind (between `// @maps` and `// @end`), which leaves the bindings
/// to an author's own textures.
pub fn without_maps() -> String {
    without_maps_in(MESH_WGSL)
}

fn without_maps_in(mesh: &str) -> String {
    let mesh = lf(mesh);
    let mut out = String::new();
    let mut rest = mesh.as_str();
    while let Some((before, after)) = rest.split_once("// @maps\n") {
        out.push_str(before);
        rest = after.split_once("// @end\n").expect("mesh shaders: @maps without @end").1;
    }
    out.push_str(rest);
    out
}

pub fn hooked(fragment: Fragment) -> String {
    hooked_in(MESH_WGSL, fragment)
}

fn hooked_in(mesh: &str, fragment: Fragment) -> String {
    let mut s = without_maps_in(mesh);
    let mut edit = |from: &str, to: &str| {
        assert_eq!(s.matches(from).count(), 1, "the mesh shaders changed under a hook: {from}");
        s = s.replace(from, to);
    };
    edit(
        "    @location(6) model_scale: vec3<f32>,\n};",
        "    @location(6) model_scale: vec3<f32>,\n    @location(7) user_local: vec3<f32>,\n    @location(8) @interpolate(flat) user_instance: u32,\n    \
         @location(9) @interpolate(flat) user_n0: vec3<f32>,\n    @location(10) @interpolate(flat) user_n1: vec3<f32>,\n    @location(11) @interpolate(flat) user_n2: vec3<f32>,\n};",
    );
    edit(
        "fn vs_main(v: VsIn, @builtin(vertex_index) vi: u32) -> VsOut {\n",
        "fn vs_main(raw: VsIn, @builtin(instance_index) ii: u32, @builtin(vertex_index) vi: u32) -> VsOut {\n    let v = user_vertex(stood(raw), ii, vi);\n",
    );
    edit(
        "    return seen_vertex(v);",
        "    var out = seen_vertex(v);\n    out.user_local = raw.position;\n    \
         out.user_instance = user_instance_of(ii);\n    out.user_n0 = v.n0.xyz;\n    out.user_n1 = v.n1.xyz;\n    out.user_n2 = v.n2.xyz;\n    return out;",
    );
    edit(
        "    return seen_vertex(cluster_vertex(at));",
        "    let raw = cluster_vertex(at);\n    let v = user_vertex(stood(raw), copy_here, vertex_here);\n    var out = seen_vertex(v);\n    out.user_local = raw.position;\n    \
         out.user_instance = user_instance_of(copy_here);\n    out.user_n0 = v.n0.xyz;\n    out.user_n1 = v.n1.xyz;\n    out.user_n2 = v.n2.xyz;\n    return out;",
    );
    // They stand already.
    edit("    let v = stood(raw);\n", "    let v = raw;\n");
    let view_n = "    let view_n = (frame.view * vec4<f32>(n, 0.0)).xyz;";
    // The depth and normal pass sees the surface the author made, with what it cuts away.
    let facing = "    var facing = geometry_normal(in, front);\n";
    edit(
        facing,
        &match fragment {
            Fragment::Shade => format!("{facing}    diffuse = user_shade(in, facing, diffuse, front);\n    diffuse.a = select(diffuse.a, 1.0, has(F_OPAQUE));\n    glow = diffuse.rgb;\n    matt = false;\n"),
            Fragment::Surface => format!("{facing}    let us = user_surface(in, facing, diffuse, front);\n    diffuse = vec4<f32>(us.color, us.alpha);\n    facing = us.normal;\n    glow = us.emission;\n"),
        },
    );
    match fragment {
        Fragment::Shade => edit(
            view_n,
            &format!("    if (true) {{\n        let c = user_shade(in, n, diffuse, front);\n        return finish(c.rgb, select(c.a, 1.0, has(F_OPAQUE)), 1.0);\n    }}\n{view_n}"),
        ),
        Fragment::Surface => {
            edit(view_n, &format!("    let us = user_surface(in, n, diffuse, front);\n    diffuse = vec4<f32>(us.color, us.alpha);\n    n = us.normal;\n    \
                 base_roughness = us.roughness;\n    base_metalness = us.metalness;\n    base_emission = us.emission;\n{view_n}"));
        }
    }
    s.push_str("\n@fragment\nfn fs_id(in: VsOut) -> @location(0) vec4<f32> {\n    return vec4<f32>(f32(select(draw.flags.z >> 8u, in.user_instance + engine.first_instance + 1u, draw.flags.z < 256u)), 0.0, 0.0, 1.0);\n}\n");
    // The shadow pass draws through the same vertex stage, so a displaced surface casts its own shadow.
    s.push_str(
        "\n@vertex\nfn vs_shadow(raw: VsIn, @builtin(instance_index) ii: u32, @builtin(vertex_index) vi: u32) -> @builtin(position) vec4<f32> {\n    \
         let v = user_vertex(stood_in(raw, engine.shadow_vp), ii, vi);\n    let model = mat4x4<f32>(v.m0, v.m1, v.m2, v.m3);\n    return onto_map(engine.shadow_vp, model * vec4<f32>(v.position, 1.0));\n}\n",
    );
    s.push_str(
        "\n@vertex\nfn vs_shadow_clusters(@builtin(vertex_index) at: u32) -> @builtin(position) vec4<f32> {\n    \
         let v = user_vertex(stood_in(cluster_vertex(at), engine.shadow_vp), copy_here, vertex_here);\n    let model = mat4x4<f32>(v.m0, v.m1, v.m2, v.m3);\n    return onto_map(engine.shadow_vp, model * vec4<f32>(v.position, 1.0));\n}\n",
    );
    s
}

/// The mesh module whose fragments write which object they are, for outlines (`draw.flags.z`'s high bits, else the instance's place in the frame, from 1), or that they are there (`shown.part.txt`).
pub fn identified() -> String {
    identified_in(MESH_WGSL)
}

fn identified_in(mesh: &str) -> String {
    let mut s = lf(mesh);
    let mut edit = |from: &str, to: &str| {
        assert_eq!(s.matches(from).count(), 1, "the mesh shaders changed under a hook: {from}");
        s = s.replace(from, to);
    };
    edit("    @location(6) model_scale: vec3<f32>,\n};", "    @location(6) model_scale: vec3<f32>,\n    @location(7) @interpolate(flat) object: u32,\n};");
    edit("fn vs_main(v: VsIn, @builtin(vertex_index) vi: u32) -> VsOut {\n", "fn vs_main(v: VsIn, @builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> VsOut {\n");
    edit(
        "    return seen_vertex(v);",
        "    var out = seen_vertex(v);\n    out.object = select(draw.flags.z >> 8u, ii + 1u, draw.flags.z < 256u);\n    return out;",
    );
    s.push_str(
        "\n@fragment\nfn fs_id(in: VsOut) -> @location(0) vec4<f32> {\n    if (base_color(in).a < draw.pbr.z) {\n        discard;\n    }\n    \
         return vec4<f32>(f32(in.object), 0.0, 0.0, 1.0);\n}\n",
    );
    s.push_str(&lf(include_str!("shaders/shown.part.txt")));
    s.push_str("\n@fragment\nfn fs_shown(in: VsOut) -> @location(0) vec4<f32> {\n    let here = shown(in.world_pos);\n    if (base_color(in).a < draw.pbr.z) {\n        discard;\n    }\n    return here;\n}\n");
    s
}

/// Fragments that write what `identified`'s and `traced`'s do where nothing of a material changes it, for any mesh module's
/// vertices: one small shader for all of them, which would each be compiled, and kept, with all that a material is.
pub fn told() -> String {
    let source = lf(concat!(include_str!("shaders/mesh/frame.wgsl"), include_str!("shaders/shown.part.txt"), include_str!("shaders/told.part.txt")));
    // It reads none, and a pipeline has to say what each there is stands for.
    source.lines().filter(|line| !line.starts_with("override ")).flat_map(|line| [line, "\n"]).collect()
}

/// What picks clusters (`renderer/clusters.rs`).
pub const CLUSTERS_WGSL: &str = concat!(include_str!("shaders/cut.wgsl"), include_str!("shaders/clusters.wgsl"));

/// What picks the copies whose clusters a view draws (`renderer/crowd.rs`): where they stand is asked of what the vertex stage asks.
pub fn stands() -> String {
    stands_in(include_str!("shaders/mesh/frame.wgsl"), include_str!("shaders/mesh/vertex.wgsl"))
}

fn stands_in(frame: &str, vertex: &str) -> String {
    let vertex = without_maps_in(vertex);
    let part = |from: &str, to: &str| {
        let after = vertex.split_once(from).unwrap_or_else(|| panic!("the mesh shaders changed under a hook: {from}")).1;
        format!("{from}{}{to}", after.split_once(to).unwrap_or_else(|| panic!("the mesh shaders changed under a hook: {to}")).0)
    };
    // The section is the file's last but for what is between `@maps`.
    let (input, copies) = (part("struct VsIn {", "\n};\n"), vertex.split_once("// The least share of tall things").expect("the mesh shaders changed under a hook: the copies").1);
    let frame: String = lf(frame).lines().filter(|line| !line.starts_with("override ") || line.contains("COPIES")).flat_map(|line| [line, "\n"]).collect();
    [&frame, &input, "// ", copies, &lf(include_str!("shaders/cut.wgsl")), &lf(include_str!("shaders/stands.wgsl"))].concat()
}

/// The mesh module whose fragments write which of their materials shows, or how much of one (`traced.part.txt`): only its
/// stack keeps count.
pub fn traced() -> String {
    traced_in(MESH_WGSL)
}

fn traced_in(mesh: &str) -> String {
    let mesh = lf(mesh);
    let from = "        let metal = mix(out.metalness, to.y, mask * amounts.y);\n";
    assert_eq!(mesh.matches(from).count(), 1, "the mesh shaders changed under a hook: {from}");
    mesh.replace(from, &format!("        laid(f32(i + 1u), mask);\n{from}")) + &lf(include_str!("shaders/traced.part.txt"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_hook_lands() {
        assert!(identified().contains("out.object ="));
        assert!(traced().contains("laid(f32(i + 1u), mask);"));
        for f in [Fragment::Surface, Fragment::Shade] {
            let s = hooked(f);
            assert!(s.contains("let v = user_vertex(stood(raw), ii, vi);"));
        }
        let lit = hooked(Fragment::Surface);
        assert!(lit.contains("base_emission = us.emission"));
        assert!(!lit.contains("normal_tex") && !lit.contains("@maps"));
    }

    /// Each call is a copy of the whole filter to compile, a tenth of a second and more.
    #[test]
    fn the_shadow_filter_is_called_from_one_place() {
        let mesh = lf(MESH_WGSL);
        let calls = |name: &str| mesh.matches(&format!(" {name}(")).count() - mesh.matches(&format!("fn {name}(")).count();
        assert_eq!([calls("light_shadow"), calls("pixel_shadow"), calls("panel_shadow")], [1, 1, 2]);
    }

    #[test]
    fn every_hook_lands_on_a_crlf_checkout() {
        let unix = lf(MESH_WGSL);
        let windows = unix.replace('\n', "\r\n");
        assert_eq!(without_maps_in(&windows), without_maps_in(&unix));
        assert_eq!(identified_in(&windows), identified_in(&unix));
        assert_eq!(traced_in(&windows), traced_in(&unix));
        for f in [Fragment::Surface, Fragment::Shade] {
            assert_eq!(hooked_in(&windows, f), hooked_in(&unix, f));
        }
    }
}
