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
    /// Kind (0 a sun, 1 a cone, 2 all round), first layer, how many, the filter (`shadows::Filter`).
    pub(super) info: [f32; 4],
    /// The way to the sun, or where the lamp is; how much of a soft box's width and height is around there.
    pub(super) from: [f32; 4],
}

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable, Default, Debug)]
pub(super) struct ShadowLayerU {
    /// World to texels and depth.
    pub(super) matrix: [[f32; 4]; 4],
    /// Texels of blur for the whole depth between what blocks the light and what it falls on; the sharpest filter's width and the
    /// most a blur reaches, in texels; a texel's own width, for a lamp at a distance of one.
    pub(super) reach: [f32; 4],
    /// How far from its middle a wider map begins to take over, and has; how much of it there is; how deep a texel is wide.
    pub(super) blend: [f32; 4],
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
    /// How many of its pixels one of the picture's is wide, and one over that.
    pub(super) pixel: [f32; 4],
    /// -1, then where the layers array holds the mirror's picture and the opaque scene, -1 for none; how many
    /// of a studio's panels follow the lights.
    pub(super) places: [f32; 4],
    /// A mirror pass cuts what is under this plane (normal, offset).
    pub(super) clip_plane: [f32; 4],
    /// Screen-space reflections: reach (0 off), thickness, strength; w a mirror pass's fade height (0 none).
    pub(super) reflections: [f32; 4],
    /// What is painted under the scene, linear, over the exposure (it takes none); w how much of it there is.
    pub(super) under: [f32; 4],
    /// Where the wide view lies (`Indirect::frames`).
    pub(super) wide: [f32; 4],
    pub(super) wide_rays: [f32; 4],
    /// Whether rays found the sky's light; a hit pass' squares, in pixels; from 1, the layer with what rays found is reflected; the
    /// first of the wide view's layers with what lights what light goes through.
    pub(super) rays: [f32; 4],
    /// From 1, the layers with what rays found behind the glass, and with what it reflects.
    pub(super) glass: [f32; 4],
    pub(super) env_turn: [[f32; 4]; 3],
    /// Filled on the GPU (`Surroundings::light`).
    pub(super) env_light: [[f32; 4]; 9],
    pub(super) lights: [LightU; MAX_LIGHTS],
    pub(super) shadows: [ShadowU; MAX_SHADOWS],
    pub(super) shadow_layers: [ShadowLayerU; MAX_SHADOW_LAYERS],
}

/// What the picture's light is multiplied by.
pub(super) fn exposed(settings: &Settings) -> f32 {
    if settings.tone == ToneMapping::None || settings.exposure <= 0.0 { 1.0 } else { settings.exposure }
}

impl FrameU {
    pub(super) fn new(settings: &Settings, eye: &Eye, lighting: &Lighting, around: Option<&environment::Surroundings>, width: u32, height: u32) -> FrameU {
        let fog = if settings.fog > 0 { Vec3::from_array(settings.fog_color.to_array().map(srgb_to_linear)) } else { Vec3::ZERO };
        let exposed = exposed(settings);
        FrameU {
            view: mat(eye.view),
            proj: mat(eye.proj),
            unview: mat(eye.world),
            camera: v4(eye.position(), if eye.ortho { 1.0 } else { 0.0 }),
            camera_dir: v4(eye.world.z_axis.truncate().normalize_or_zero(), settings.env_blur),
            ambient: v4(lighting.ambient, lighting.main.map_or(-1.0, |i| i as f32)),
            env: around.map_or([0.0; 4], |a| v4(Vec3::splat(a.intensity), 1.0)),
            fog: v4(fog, settings.fog as f32),
            fog_params: [settings.fog_near, settings.fog_far, settings.fog_density, if settings.env_background && around.is_some() { 1.0 } else { 1.0 / 2.2 }],
            tone: [settings.tone as u32 as f32, settings.exposure, if settings.shadows { 1.0 } else { 0.0 }, lighting.count as f32],
            viewport: [width as f32, height as f32, 1.0 / width as f32, 1.0 / height as f32],
            pixel: [settings.pixel, settings.pixel, 1.0 / settings.pixel, 1.0 / settings.pixel],
            places: [-1.0, -1.0, -1.0, lighting.studio as f32],
            clip_plane: [0.0; 4],
            reflections: [0.0; 4],
            under: settings.under.map_or([0.0; 4], |c| v4(Vec3::from_array(c.truncate().to_array().map(srgb_to_linear)) / exposed, c.w)),
            wide: [-1.0, 0.0, 1.0, 1.0],
            wide_rays: [0.0; 4],
            rays: [0.0; 4],
            glass: [0.0; 4],
            env_turn: turned(around.map_or(Mat3::IDENTITY, |a| a.rotation), 0.0),
            env_light: [[0.0; 4]; 9],
            lights: lighting.lights,
            shadows: lighting.shadows,
            shadow_layers: std::array::from_fn(|i| lighting.layers.get(i).map_or(ShadowLayerU::default(), |l| l.uniform)),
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
    /// Where the pictures lie, two rows of a 3x2; w the normal map's strength, the occlusion's.
    pub(super) map0: [f32; 4],
    pub(super) map1: [f32; 4],
    /// Coat, its roughness, glass, its thickness.
    pub(super) layer0: [f32; 4],
    /// ior, the depth its tint is for (0: its thickness), dash (a mesh: its mirror's strength), gap.
    pub(super) layer1: [f32; 4],
    /// The glass's tint (linear), dash scale.
    pub(super) layer2: [f32; 4],
    /// The `G_*` bits; each channel's own edges in the surface's pack and the finish's (`Packed::wraps`); the layers.
    pub(super) feat: [u32; 4],
    pub(super) sheen: [f32; 4],
    pub(super) brushed: [f32; 4],
    pub(super) film: [f32; 4],
    pub(super) disp: [f32; 4],
    pub(super) noise: [[f32; 4]; 4],
    pub(super) noise_lo: [f32; 4],
    pub(super) noise_hi: [f32; 4],
    /// How long a unit of the mesh's own space is along each axis (`DrawDesc::unit`); 1 where it is shaded round, 0 where flat.
    pub(super) unit: [f32; 4],
    /// Light inside it: how far each colour goes, how much gets in; the tint of what comes through, and how far off a lamp it lets out is.
    pub(super) within: [f32; 4],
    pub(super) through: [f32; 4],
    /// Of scattered copies (`Field::uniform`).
    pub(super) copies: [[f32; 4]; 6],
    /// Where the colour picture lies by itself (`F_FILL`): rows of a 3x2, from uvs or (`F_FILL_OBJECT`) the mesh's own metres.
    pub(super) fill0: [f32; 4],
    pub(super) fill1: [f32; 4],
    /// Which of the frame's items it is, for the rays that met it.
    pub(super) ray: [u32; 4],
}

/// Per instance: model matrix, colour, and which of its draw's copies it is.
#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
pub(super) struct InstanceU {
    pub(super) model: [[f32; 4]; 4],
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
pub(super) const F_DASHED: u32 = 4096;
pub(super) const F_MAP: u32 = 8192;
pub(super) const F_RAMP: u32 = 16384;
pub(super) const F_NORMAL_MAP: u32 = 32768;
pub(super) const F_EMISSION_MAP: u32 = 65536;
pub(super) const F_OCCLUSION: u32 = 131072;
pub(super) const F_ROUGHNESS: u32 = 262144;
pub(super) const F_METALNESS: u32 = 524288;
pub(super) const F_OPACITY: u32 = 1048576;
pub(super) const F_PROJECTED: u32 = 2097152;
pub(super) const F_WORLD: u32 = 4194304;
/// In the wide view, so it knows of this surface.
pub(super) const F_INDIRECT: u32 = 1 << 23;
/// Blended by its colour alone: not premultiplied.
pub(super) const F_STRAIGHT: u32 = 1 << 24;
/// Its pictures lie by metres on its surface.
pub(super) const F_METRES: u32 = 1 << 25;
/// Added to what is behind it.
pub(super) const F_LIGHT: u32 = 1 << 26;
pub(super) const F_OPEN: u32 = 1 << 27;
/// Its colour picture lies by itself, and over the mesh's box.
pub(super) const F_FILL: u32 = 1 << 28;
pub(super) const F_FILL_OBJECT: u32 = 1 << 29;
/// Its reflections are found by rays, where any are.
pub(super) const F_FACING: u32 = 1 << 30;

pub(super) fn mat(m: Mat4) -> [[f32; 4]; 4] {
    m.to_cols_array_2d()
}

pub(super) fn v4(v: Vec3, w: f32) -> [f32; 4] {
    [v.x, v.y, v.z, w]
}

pub(super) fn buffer(device: &wgpu::Device, label: &str, size: u64, usage: wgpu::BufferUsages) -> wgpu::Buffer {
    device.create_buffer(&wgpu::BufferDescriptor { label: Some(label), size, usage, mapped_at_creation: false })
}

/// As much as is kept of what a buffer holds, to leave out writing the same again.
const KEPT: usize = 1 << 20;

/// `starts_with`, which in WebAssembly goes byte by byte.
fn begins_with(held: &[u8], data: &[u8]) -> bool {
    const AT_ONCE: usize = 64;
    let Some(held) = held.get(..data.len()) else { return false };
    let (a, b) = (held.chunks_exact(AT_ONCE), data.chunks_exact(AT_ONCE));
    let rest = a.remainder() == b.remainder();
    rest && a.zip(b).all(|(a, b)| a.iter().zip(b).fold(0, |differ, (a, b)| differ | (a ^ b)) == 0)
}

#[cfg(test)]
mod tests {
    #[test]
    fn begins_with_what_starts_with() {
        let held: Vec<u8> = (0..200).map(|k| k as u8).collect();
        for n in [0, 1, 63, 64, 65, 130, 200] {
            assert!(super::begins_with(&held, &held[..n]));
            for at in [0, n / 2, n.saturating_sub(1)].into_iter().filter(|at| *at < n) {
                let mut other = held[..n].to_vec();
                other[at] ^= 1;
                assert!(!super::begins_with(&held, &other));
            }
        }
        assert!(!super::begins_with(&held[..64], &held));
    }
}

/// A buffer written anew each frame, as large as the most it held.
pub(super) struct Refilled {
    buf: wgpu::Buffer,
    label: &'static str,
    /// What it begins with; empty where that isn't known.
    held: Vec<u8>,
}

impl Refilled {
    pub(super) fn new(device: &wgpu::Device, label: &'static str, size: u64, usage: wgpu::BufferUsages) -> Refilled {
        Refilled { buf: buffer(device, label, size, usage | wgpu::BufferUsages::COPY_DST), label, held: Vec::new() }
    }

    /// Writes `data` at its beginning; whether it is another buffer now.
    pub(super) fn fill(&mut self, device: &wgpu::Device, queue: &wgpu::Queue, data: &[u8]) -> bool {
        if data.is_empty() || begins_with(&self.held, data) {
            return false;
        }
        let grows = data.len() as u64 > self.buf.size();
        if grows {
            let grown = buffer(device, self.label, (data.len() as u64).next_power_of_two(), self.buf.usage());
            std::mem::replace(&mut self.buf, grown).destroy();
        }
        queue.write_buffer(&self.buf, 0, data);
        self.held.clear();
        if data.len() <= KEPT {
            self.held.extend_from_slice(data);
        }
        grows
    }
}

impl std::ops::Deref for Refilled {
    type Target = wgpu::Buffer;

    fn deref(&self) -> &wgpu::Buffer {
        &self.buf
    }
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
