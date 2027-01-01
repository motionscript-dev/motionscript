//! The mesh module with an author's functions hooked into it. The shipped module is left as it is (a scene without user
//! shaders compiles the same code); a user material's module is this text, renamed and followed by the author's source
//! (`ms-renderer`'s `user_shader3d.rs`). Every edit must land: [`hooked`] panics otherwise, and its test runs each.

use crate::bare::narrow;

/// The mesh module, from its parts; a declaration may use any other wherever it stands.
pub const MESH_WGSL: &str = bare!(concat!(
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
    include_str!("shaders/mesh/lamps.wgsl"),
    include_str!("shaders/mesh/tone.wgsl"),
    include_str!("shaders/mesh/layers.wgsl"),
    include_str!("shaders/mesh/pattern.wgsl"),
    include_str!("shaders/mesh/sunk.wgsl"),
    include_str!("shaders/mesh/folds.wgsl"),
    include_str!("shaders/mesh/covers.wgsl"),
    include_str!("shaders/mesh/stack.wgsl"),
    include_str!("shaders/mesh/subsurface.wgsl"),
    include_str!("shaders/mesh/surface.wgsl"),
    include_str!("shaders/mesh/output.wgsl"),
    include_str!("shaders/mesh/author.wgsl"),
    include_str!("shaders/mesh/shade.wgsl"),
    include_str!("shaders/mesh/prepass.wgsl"),
    include_str!("shaders/mesh/panels.wgsl"),
    include_str!("shaders/mesh/trace.wgsl"),
    include_str!("shaders/mesh/hit.wgsl"),
));

/// What works out the folds at each vertex (`renderer/felt.rs`).
pub const FELT_WGSL: &str = bare!(concat!(include_str!("shaders/mesh/folds.wgsl"), include_str!("shaders/felt.wgsl")));

/// The tone curves the mesh module has, and what puts a frame on its canvas with them.
pub const PRESENT_WGSL: &str = bare!(concat!(include_str!("shaders/mesh/tone.wgsl"), include_str!("shaders/present.part.txt")));

/// `from` in `s` made `to`, both as indented here. It has to be there as often as `times`.
fn hook(s: &mut String, from: &str, to: &str, times: usize) {
    let from = narrow(from);
    assert_eq!(s.matches(&from).count(), times, "a shader changed under a hook: {from}");
    *s = s.replace(&from, &narrow(to));
}

/// How a user material's fragment stage runs.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Fragment {
    /// `fn surface`: the standard lit material with the author's surface, and all that may lie over it.
    Surface,
    /// `fn shade` (or a volume's march): the final colour.
    Shade,
    /// The renderer's own, for scripts that answer for steps of it (`parts.rs`).
    Ours,
}

/// Functions the hooks call, for the module that declares them (`user_*`, all renamed like the rest).
pub const HOOK_NAMES: [&str; 5] = ["user_vertex", "user_surface", "user_shade", "user_instance_of", "engine"];

/// The end of a frame with an author's `user_tone` in place of the renderer's curve; `tone_at` is the pixel it is asked about.
pub fn toned() -> String {
    let mut s = PRESENT_WGSL.to_string();
    let mut edit = |from: &str, to: &str, times: usize| hook(&mut s, from, to, times);
    edit("fn tone_map(c: vec3<f32>)", "fn our_curve(c: vec3<f32>)", 1);
    edit("tone_map(", "user_tone(", 5);
    edit("(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {\n", "(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {\n    tone_at = pos;\n", 9);
    s + "\nvar<private> tone_at: vec4<f32>;\n"
}

/// The mesh module without what only built-in materials bind (between `// @maps` and `// @end`), which leaves the bindings
/// to an author's own textures.
pub fn without_maps() -> String {
    without_maps_in(MESH_WGSL)
}

fn without_maps_in(mesh: &str) -> String {
    let mut out = String::new();
    let mut rest = mesh;
    while let Some((before, after)) = rest.split_once("// @maps\n") {
        out.push_str(before);
        rest = after.split_once("// @end\n").expect("mesh shaders: @maps without @end").1;
    }
    out.push_str(rest);
    out
}

pub fn hooked(fragment: Fragment) -> String {
    let ours = fragment == Fragment::Ours;
    let mut s = if fragment == Fragment::Shade { without_maps() } else { MESH_WGSL.to_string() };
    let mut edit = |from: &str, to: &str| hook(&mut s, from, to, 1);
    edit(
        "    @location(6) model_scale: vec3<f32>,\n};",
        "    @location(6) model_scale: vec3<f32>,\n    @location(16) user_local: vec3<f32>,\n    @location(17) @interpolate(flat) user_instance: u32,\n    \
         @location(18) @interpolate(flat) user_n0: vec3<f32>,\n    @location(19) @interpolate(flat) user_n1: vec3<f32>,\n    @location(20) @interpolate(flat) user_n2: vec3<f32>,\n};",
    );
    edit(
        "fn vs_main(v: VsIn, @builtin(vertex_index) vi: u32) -> VsOut {\n",
        &format!(
            "fn vs_main(raw: VsIn, @builtin(instance_index) ii: u32, @builtin(vertex_index) vi: u32) -> VsOut {{\n    let v = {};\n",
            if ours { "stood(raw)" } else { "user_vertex(stood(raw), ii, vi)" }
        ),
    );
    // Where a ray met it, it stands as it does in the picture.
    edit(
        "fn vertex_again(v: VsIn, ii: u32, vi: u32) -> VsOut {\n",
        &format!("fn vertex_again(raw: VsIn, ii: u32, vi: u32) -> VsOut {{\n    let v = {};\n", if ours { "stood(raw)" } else { "user_vertex(stood(raw), ii, vi)" }),
    );
    edit(
        "// @handed\n",
        "    out.user_local = a.user_local * w.x + b.user_local * w.y + c.user_local * w.z;\n    out.user_instance = a.user_instance;\n    \
         out.user_n0 = a.user_n0;\n    out.user_n1 = a.user_n1;\n    out.user_n2 = a.user_n2;\n",
    );
    let seen = match fragment {
        Fragment::Ours => "raw",
        Fragment::Shade => "v",
        Fragment::Surface => "v, raw",
    };
    let mut edit = |from: &str, to: &str, times: usize| hook(&mut s, from, to, times);
    edit(
        "    return seen_vertex(v);",
        &format!(
            "    var out = seen_vertex({seen});\n    out.user_local = raw.position;\n    \
             out.user_instance = user_instance_of(ii);\n    let turns = normals_of(v);\n    out.user_n0 = turns[0];\n    out.user_n1 = turns[1];\n    out.user_n2 = turns[2];\n    return out;"
        ),
        2,
    );
    edit(
        "    return seen_vertex(cluster_vertex(at));",
        &format!(
            "    let raw = cluster_vertex(at);\n    let v = {};\n    var out = seen_vertex({seen});\n    out.user_local = raw.position;\n    \
             out.user_instance = user_instance_of(copy_here);\n    let turns = normals_of(v);\n    out.user_n0 = turns[0];\n    out.user_n1 = turns[1];\n    out.user_n2 = turns[2];\n    return out;",
            if ours { "stood(raw)" } else { "user_vertex(stood(raw), copy_here, vertex_here)" }
        ),
        1,
    );
    if ours {
        return s;
    }
    let mut edit = |from: &str, to: &str| hook(&mut s, from, to, 1);
    // They stand already.
    let stood = "fn seen_vertex(raw: VsIn) -> VsOut {\n    let v = stood(raw);\n";
    if fragment == Fragment::Shade {
        edit(stood, "fn seen_vertex(v: VsIn) -> VsOut {\n");
    } else {
        edit(stood, "fn seen_vertex(v: VsIn, raw: VsIn) -> VsOut {\n");
        edit("    var out = seen_vertex(v);\n    out.clip", "    var out = seen_vertex(stood(v), v);\n    out.clip");
        // It has no picture of its own: its author reads those.
        edit("    if (PICTURED && has(F_MAP)) {", "    if (MAPPED && has(F_MAP)) {");
    }
    let view_n = "    let view_n = (frame.view * vec4<f32>(n, 0.0)).xyz;";
    // The depth and normal pass sees the surface the author made, with what it cuts away.
    let facing = "    var facing = geometry_normal(in, front);\n";
    edit(
        facing,
        &match fragment {
            Fragment::Ours => unreachable!(),
            Fragment::Shade => format!("{facing}    diffuse = user_shade(in, facing, diffuse, front);\n    diffuse.a = select(diffuse.a, 1.0, has(F_OPAQUE));\n    glow = diffuse.rgb;\n    matt = false;\n"),
            Fragment::Surface => format!("{facing}    let us = user_surface(in, facing, diffuse, front);\n    diffuse = vec4<f32>(us.color, us.alpha);\n    facing = us.normal;\n    glow = us.emission;\n"),
        },
    );
    match fragment {
        Fragment::Ours => unreachable!(),
        Fragment::Shade => edit(
            view_n,
            &format!("    if (true) {{\n        let c = user_shade(in, n, diffuse, front);\n        return finish(c.rgb, select(c.a, 1.0, has(F_OPAQUE)), 1.0);\n    }}\n{view_n}"),
        ),
        Fragment::Surface => {
            edit(view_n, &format!("    let us = user_surface(in, n, diffuse, front);\n    diffuse = vec4<f32>(us.color, us.alpha);\n    n = us.normal;\n    \
                 base_roughness = us.roughness;\n    base_metalness = us.metalness;\n    base_emission = us.emission;\n    handed_on = us.data;\n{view_n}"));
        }
    }
    s.push_str("\n@fragment\nfn fs_id(in: VsOut) -> @location(0) vec4<f32> {\n    return vec4<f32>(f32(select(draw.flags.z >> 8u, in.user_instance + engine.first_instance + 1u, draw.flags.z < 256u)), 0.0, 0.0, 1.0);\n}\n");
    s.push_str(bare!(include_str!("shaders/seen.part.txt")));
    s.push_str("\n@fragment\nfn fs_seen(in: VsOut, @builtin(front_facing) front: bool) -> @location(0) vec4<f32> {\n    \
                return seen(geometry_normal(in, front), select(draw.flags.z >> 8u, in.user_instance + engine.first_instance + 1u, draw.flags.z < 256u), 0u);\n}\n");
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
    let mut s = numbered();
    s.push_str(
        "\n@fragment\nfn fs_id(in: VsOut) -> @location(0) vec4<f32> {\n    if (base_color(in).a < draw.pbr.z) {\n        discard;\n    }\n    \
         return vec4<f32>(f32(in.object), 0.0, 0.0, 1.0);\n}\n",
    );
    s.push_str(bare!(include_str!("shaders/shown.part.txt")));
    s.push_str("\n@fragment\nfn fs_shown(in: VsOut) -> @location(0) vec4<f32> {\n    let here = shown(in.world_pos);\n    if (base_color(in).a < draw.pbr.z) {\n        discard;\n    }\n    return here;\n}\n");
    s
}

/// The mesh module with each fragment told which object it is of.
fn numbered() -> String {
    let mut s = MESH_WGSL.to_string();
    let mut edit = |from: &str, to: &str, times: usize| hook(&mut s, from, to, times);
    edit("    @location(6) model_scale: vec3<f32>,\n};", "    @location(6) model_scale: vec3<f32>,\n    @location(7) @interpolate(flat) object: u32,\n};", 1);
    edit("fn vs_main(v: VsIn, @builtin(vertex_index) vi: u32) -> VsOut {\n", "fn vs_main(v: VsIn, @builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> VsOut {\n", 1);
    let told = |at: &str| format!("    out.object = select(draw.flags.z >> 8u, {at} + 1u, draw.flags.z < 256u);\n    return out;");
    edit("    return seen_vertex(v);", &format!("    var out = seen_vertex(v);\n{}", told("ii")), 2);
    edit("    return seen_vertex(cluster_vertex(at));", &format!("    var out = seen_vertex(cluster_vertex(at));\n{}", told("copy_here")), 1);
    s
}

/// Fragments that write what `identified`'s and `traced`'s do where nothing of a material changes it, for any mesh module's
/// vertices: one small shader for all of them, which would each be compiled, and kept, with all that a material is.
pub fn told() -> String {
    let source = bare!(concat!(include_str!("shaders/mesh/frame.wgsl"), include_str!("shaders/shown.part.txt"), include_str!("shaders/moved.part.txt"), include_str!("shaders/told.part.txt")));
    // It reads none, and a pipeline has to say what each there is stands for.
    source.lines().filter(|line| !line.starts_with("override ")).flat_map(|line| [line, "\n"]).collect()
}

/// What picks clusters (`renderer/clusters.rs`).
pub const CLUSTERS_WGSL: &str = bare!(concat!(include_str!("shaders/cut.wgsl"), include_str!("shaders/clusters.wgsl")));

/// What picks the copies whose clusters a view draws (`renderer/crowd.rs`): where they stand is asked of what the vertex stage asks.
pub fn stands() -> String {
    let changed = "the mesh shaders changed under the copies";
    let vertex = without_maps_in(bare!(include_str!("shaders/mesh/vertex.wgsl")));
    let input = vertex.split_once("struct VsIn {").and_then(|(_, after)| after.split_once("\n};\n")).expect(changed).0;
    // The file's last but for what is between `@maps`.
    let copies = vertex.split_once("// @copies\n").expect(changed).1;
    let frame = bare!(include_str!("shaders/mesh/frame.wgsl")).lines().filter(|line| !line.starts_with("override ") || line.contains("COPIES")).flat_map(|line| [line, "\n"]).collect::<String>();
    [frame.as_str(), "struct VsIn {", input, "\n};\n", copies, bare!(concat!(include_str!("shaders/cut.wgsl"), include_str!("shaders/stands.wgsl")))].concat()
}

/// The mesh module whose fragments write which of their materials shows, or how much of one (`traced.part.txt`): only its
/// stack keeps count.
pub fn traced() -> String {
    let mut s = numbered();
    let from = "        let metal = mix(out.metalness, to.y, mask * amounts.y);\n";
    hook(&mut s, from, &format!("        laid(f32(i + 1u), mask);\n{from}"), 1);
    s + bare!(concat!(include_str!("shaders/moved.part.txt"), include_str!("shaders/seen.part.txt"), include_str!("shaders/traced.part.txt")))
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
        let ours = hooked(Fragment::Ours);
        assert!(ours.contains("out.user_instance = user_instance_of(ii);") && ours.contains("normal_tex") && !ours.contains("user_vertex"));
        let lit = hooked(Fragment::Surface);
        assert!(lit.contains("base_emission = us.emission"));
        assert!(lit.contains("paint_stack(") && lit.contains("seen_vertex(v, raw)"));
        assert!(!hooked(Fragment::Shade).contains("normal_tex") && !hooked(Fragment::Shade).contains("@maps"));
    }

    /// Each call is a copy of the whole filter to compile, a tenth of a second and more.
    #[test]
    fn the_shadow_filter_is_called_from_one_place() {
        let mesh = MESH_WGSL;
        let calls = |name: &str| mesh.matches(&format!(" {name}(")).count() - mesh.matches(&format!("fn {name}(")).count();
        assert_eq!([calls("light_shadow"), calls("pixel_shadow"), calls("panel_shadow")], [1, 1, 2]);
    }
}
