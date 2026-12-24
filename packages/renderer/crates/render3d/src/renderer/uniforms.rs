//! The uniform blocks the mesh shaders read, laid out as `shaders/mesh/frame.wgsl` declares them, and buffers.

use super::*;

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable, Default)]
pub(super) struct LightU {
    pub(super) info: [f32; 4],
    pub(super) color: [f32; 4],
    pub(super) ground: [f32; 4],
    pub(super) position: [f32; 4],
    pub(super) direction: [f32; 4],
    pub(super) params: [f32; 4],
}

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable, Default)]
pub(super) struct ShadowU {
    pub(super) matrix: [[f32; 4]; 4],
    pub(super) params: [f32; 4],
    /// kind (0 2D map, 1 point cube), near, far, first array layer.
    pub(super) extra: [f32; 4],
}

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
pub(super) struct FrameU {
    pub(super) view: [[f32; 4]; 4],
    pub(super) proj: [[f32; 4]; 4],
    pub(super) unview: [[f32; 4]; 4],
    pub(super) camera: [f32; 4],
    pub(super) camera_dir: [f32; 4],
    pub(super) ambient: [f32; 4],
    pub(super) env: [f32; 4],
    pub(super) fog: [f32; 4],
    pub(super) fog_params: [f32; 4],
    pub(super) tone: [f32; 4],
    pub(super) viewport: [f32; 4],
    /// Where the layers array holds the indirect light, the mirror's picture and the opaque scene; -1 for none.
    pub(super) places: [f32; 4],
    /// A mirror pass cuts what is under this plane (normal, offset).
    pub(super) clip_plane: [f32; 4],
    /// Screen-space reflections: reach (0 off), thickness, strength; w a mirror pass's fade height (0 none).
    pub(super) reflections: [f32; 4],
    pub(super) env_turn: [[f32; 4]; 3],
    pub(super) lights: [LightU; MAX_LIGHTS],
    pub(super) shadows: [ShadowU; MAX_SHADOWS],
}

impl FrameU {
    pub(super) fn new(settings: &Settings, eye: &Eye, lighting: &Lighting, sky: bool, width: u32, height: u32) -> FrameU {
        let turn = settings.env_rotation.transpose();
        let env = if sky { Vec3::splat(settings.env_intensity) } else { settings.environment.unwrap_or(Vec3::ZERO) };
        let fog = if settings.fog > 0 { Vec3::from_array(settings.fog_color.to_array().map(srgb_to_linear)) } else { Vec3::ZERO };
        FrameU {
            view: mat(eye.view),
            proj: mat(eye.proj),
            unview: mat(eye.world),
            camera: v4(eye.position(), if eye.ortho { 1.0 } else { 0.0 }),
            camera_dir: v4(eye.world.z_axis.truncate().normalize_or_zero(), settings.env_blur),
            ambient: v4(lighting.ambient, 0.0),
            env: v4(env, if sky { 2.0 } else if settings.environment.is_some() { 1.0 } else { 0.0 }),
            fog: v4(fog, settings.fog as f32),
            fog_params: [settings.fog_near, settings.fog_far, settings.fog_density, sky::SKY_LEVELS as f32],
            tone: [settings.tone as u32 as f32, settings.exposure, if settings.shadows { 1.0 } else { 0.0 }, lighting.count as f32],
            viewport: [width as f32, height as f32, 1.0 / width as f32, 1.0 / height as f32],
            places: [-1.0; 4],
            clip_plane: [0.0; 4],
            reflections: [0.0; 4],
            env_turn: [v4(turn.x_axis, 0.0), v4(turn.y_axis, 0.0), v4(turn.z_axis, 0.0)],
            lights: lighting.lights,
            shadows: lighting.shadows,
        }
    }
}

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
pub(super) struct DrawU {
    pub(super) color: [f32; 4],
    pub(super) emissive: [f32; 4],
    pub(super) pbr: [f32; 4],
    pub(super) flags: [u32; 4],
    /// Phong specular (linear rgb), shininess.
    pub(super) spec: [f32; 4],
    /// The map's uv transform, two rows of a 3x2.
    pub(super) map0: [f32; 4],
    pub(super) map1: [f32; 4],
    /// Physical: clearcoat, clearcoat roughness, transmission, thickness.
    pub(super) layer0: [f32; 4],
    /// ior, attenuation distance (-1 infinite), dashSize, gapSize.
    pub(super) layer1: [f32; 4],
    /// Attenuation colour (linear), dash scale.
    pub(super) layer2: [f32; 4],
    /// The other maps' uv offset and scale.
    pub(super) maps: [[f32; 4]; 6],
    pub(super) layers: LayersU,
}

/// Per instance: model matrix, normal matrix (3 columns), colour.
#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
pub(super) struct InstanceU {
    pub(super) model: [[f32; 4]; 4],
    pub(super) normal: [[f32; 4]; 3],
    pub(super) color: [f32; 4],
}

pub(super) const F_VERTEX_COLORS: u32 = 1;
pub(super) const F_FLAT: u32 = 2;
pub(super) const F_TONE_MAPPED: u32 = 4;
pub(super) const F_RECEIVE_SHADOW: u32 = 8;
pub(super) const F_FOG: u32 = 16;
pub(super) const F_INSTANCE_COLOR: u32 = 32;
pub(super) const F_OPAQUE: u32 = 64;
pub(super) const F_BILLBOARD: u32 = 128;
pub(super) const F_FLIP_SIDED: u32 = 256;
pub(super) const F_DOUBLE_SIDED: u32 = 512;
pub(super) const F_SIZE_ATTENUATION: u32 = 1024;
pub(super) const F_POINTS: u32 = 2048;
pub(super) const F_MAP: u32 = 4096;
pub(super) const F_MAP_FLIP_Y: u32 = 8192;
pub(super) const F_DASHED: u32 = 16384;
pub(super) const F_GRADIENT: u32 = 32768;
pub(super) const F_GRADIENT_FLIP_Y: u32 = 65536;
/// The other maps' flags, from this bit on, in `MaterialDesc::maps`'s order.
pub(super) const F_NORMAL_MAP: u32 = 131072;

/// In the depth and normal pass, so the indirect layer is about this surface.
pub(super) const F_INDIRECT: u32 = 1 << 23;
/// Blended by its colour alone: not premultiplied.
pub(super) const F_STRAIGHT: u32 = 1 << 24;

pub(super) fn mat(m: Mat4) -> [[f32; 4]; 4] {
    m.to_cols_array_2d()
}

pub(super) fn v4(v: Vec3, w: f32) -> [f32; 4] {
    [v.x, v.y, v.z, w]
}

pub(super) fn buffer(device: &wgpu::Device, label: &str, size: u64, usage: wgpu::BufferUsages) -> wgpu::Buffer {
    device.create_buffer(&wgpu::BufferDescriptor { label: Some(label), size, usage, mapped_at_creation: false })
}

pub(super) fn init_buffer(device: &wgpu::Device, queue: &wgpu::Queue, label: &str, data: &[u8], usage: wgpu::BufferUsages) -> wgpu::Buffer {
    let b = buffer(device, label, padded_size(data), usage | wgpu::BufferUsages::COPY_DST);
    fill_buffer(queue, &b, data);
    b
}

pub(super) fn padded_size(data: &[u8]) -> u64 {
    (data.len() as u64).max(4).div_ceil(4) * 4
}

pub(super) fn fill_buffer(queue: &wgpu::Queue, b: &wgpu::Buffer, data: &[u8]) {
    if data.is_empty() {
        return;
    }
    if data.len() % 4 == 0 {
        queue.write_buffer(b, 0, data);
    } else {
        let mut padded = data.to_vec();
        padded.resize(padded_size(data) as usize, 0);
        queue.write_buffer(b, 0, &padded);
    }
}

pub(super) fn make_dyn_group(device: &wgpu::Device, layout: &wgpu::BindGroupLayout, buf: &wgpu::Buffer, label: &str, size: u64) -> wgpu::BindGroup {
    device.create_bind_group(&wgpu::BindGroupDescriptor {
        label: Some(label),
        layout,
        entries: &[wgpu::BindGroupEntry {
            binding: 0,
            resource: wgpu::BindingResource::Buffer(wgpu::BufferBinding { buffer: buf, offset: 0, size: wgpu::BufferSize::new(size) }),
        }],
    })
}
