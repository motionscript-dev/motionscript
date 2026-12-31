//! What rays meet, shaded by its own scripts: over the hits of a picture each thing is drawn in the tiles it was met in
//! (`hit.wgsl`), so it costs a draw for each thing met and a script for each pixel, however many scripts there are.

/// A hit pass' tiles, by their corners (`vs_hit`).
pub(super) const CORNERS: [Option<wgpu::VertexBufferLayout<'static>>; 1] =
    [Some(wgpu::VertexBufferLayout { array_stride: 4, step_mode: wgpu::VertexStepMode::Vertex, attributes: &[wgpu::VertexAttribute { format: wgpu::VertexFormat::Uint32, offset: 0, shader_location: 0 }] })];

#[cfg(test)]
mod tests {
    #[test]
    fn a_compute_pass_can_follow_a_ray() {
        let source = concat!(
            include_str!("../shaders/mesh/trace.wgsl"),
            "@group(0) @binding(0) var<storage, read> ray_world: array<vec4<f32>>;\n@group(0) @binding(1) var<storage, read_write> met: array<u32>;\n\
             @compute @workgroup_size(1) fn main() { let m = meet(vec3<f32>(0.0), unpacked_way(packed_way(vec3<f32>(0.0, 0.0, 1.0))), 1e9); met[0] = m.triangle + m.copy; }\n",
        );
        let module = wgpu::naga::front::wgsl::parse_str(source).unwrap_or_else(|e| panic!("{}", e.emit_to_string(source)));
        let mut validator = wgpu::naga::valid::Validator::new(wgpu::naga::valid::ValidationFlags::all(), wgpu::naga::valid::Capabilities::empty());
        validator.validate(&module).unwrap_or_else(|e| panic!("{}", e.emit_to_string(source)));
    }
}
