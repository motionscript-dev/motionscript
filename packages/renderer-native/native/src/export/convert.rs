//! RGBA8 render target → NV12 (BT.709, limited range) on the GPU, box-filtering
//! a supersampled render down to the output size in the same pass, so only
//! 1.5 bytes per output pixel cross back to the CPU (a quarter of RGBA at 2×
//! supersampling would be 16 bytes). A see-through export takes the other
//! shader: planar 4:2:0 with an alpha plane, its colours not premultiplied.

const WGSL: &str = r#"
struct P { out_w: u32, out_h: u32, ss: u32, y_bytes: u32, pitch: u32, _a: u32, _b: u32, _c: u32 }
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var<storage, read_write> dst: array<u32>;
@group(0) @binding(2) var<uniform> p: P;

fn px(x: u32, y: u32) -> vec3f {
    var acc = vec3f(0.0);
    for (var j = 0u; j < p.ss; j++) {
        for (var i = 0u; i < p.ss; i++) {
            acc += textureLoad(src, vec2u(x * p.ss + i, y * p.ss + j), 0).rgb;
        }
    }
    return acc / f32(p.ss * p.ss);
}

fn luma(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
fn q(v: f32) -> u32 { return u32(clamp(round(v), 0.0, 255.0)); }

// One invocation: a 4×2 block of output pixels (two Y words, one UV word).
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
    let bx = id.x; let by = id.y;
    if (bx * 4u >= p.out_w || by * 2u >= p.out_h) { return; }
    var uv = 0u;
    var ys = array<u32, 2>(0u, 0u);
    for (var k = 0u; k < 2u; k++) {
        // One chroma sample per 2×2: the mean of its four pixels.
        var c = vec3f(0.0);
        for (var r = 0u; r < 2u; r++) {
            for (var s = 0u; s < 2u; s++) {
                let x = bx * 4u + k * 2u + s;
                let rgb = px(x, by * 2u + r);
                c += rgb;
                ys[r] |= q(16.0 + 219.0 * luma(rgb)) << (8u * (k * 2u + s));
            }
        }
        c *= 0.25;
        let yl = luma(c);
        let cb = q(128.0 + 224.0 * (c.b - yl) / 1.8556);
        let cr = q(128.0 + 224.0 * (c.r - yl) / 1.5748);
        uv |= (cb | (cr << 8u)) << (16u * k);
    }
    let row0 = (by * 2u * p.pitch + bx * 4u) / 4u;
    dst[row0] = ys[0];
    dst[row0 + p.pitch / 4u] = ys[1];
    dst[(p.y_bytes + by * p.pitch + bx * 4u) / 4u] = uv;
}
"#;

// The same size and head as `P` above. One invocation: an 8×2 block of output pixels (four Y words, a U and a V one,
// four of alpha). A pixel with nothing in it takes the block's own colour, so an edge has no dark fringe in it.
const WGSL_ALPHA: &str = r#"
struct P { out_w: u32, out_h: u32, ss: u32, y_bytes: u32, pitch: u32, _a: u32, _b: u32, _c: u32 }
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var<storage, read_write> dst: array<u32>;
@group(0) @binding(2) var<uniform> p: P;

fn px(x: u32, y: u32) -> vec4f {
    var acc = vec4f(0.0);
    for (var j = 0u; j < p.ss; j++) {
        for (var i = 0u; i < p.ss; i++) {
            acc += textureLoad(src, vec2u(x * p.ss + i, y * p.ss + j), 0);
        }
    }
    return acc / f32(p.ss * p.ss);
}

fn own(c: vec4f, other: vec3f) -> vec3f { return select(other, saturate(c.rgb / max(c.a, 1e-6)), c.a > 0.0); }
fn luma(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
fn q(v: f32) -> u32 { return u32(clamp(round(v), 0.0, 255.0)); }

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
    let at = vec2u(id.x * 8u, id.y * 2u);
    if (at.x >= p.out_w || at.y >= p.out_h) { return; }
    var c: array<vec4f, 16>;
    var all = vec4f(0.0);
    for (var i = 0u; i < 16u; i++) {
        c[i] = px(at.x + i % 8u, at.y + i / 8u);
        all += c[i];
    }
    let mean = own(all, vec3f(0.0));
    var ys: array<u32, 4>;
    var alphas: array<u32, 4>;
    for (var i = 0u; i < 16u; i++) {
        ys[i / 4u] |= q(16.0 + 219.0 * luma(own(c[i], mean))) << (8u * (i % 4u));
        alphas[i / 4u] |= q(255.0 * c[i].a) << (8u * (i % 4u));
    }
    var u = 0u;
    var v = 0u;
    for (var k = 0u; k < 4u; k++) {
        let rgb = own(c[k * 2u] + c[k * 2u + 1u] + c[k * 2u + 8u] + c[k * 2u + 9u], mean);
        let y = luma(rgb);
        u |= q(128.0 + 224.0 * (rgb.b - y) / 1.8556) << (8u * k);
        v |= q(128.0 + 224.0 * (rgb.r - y) / 1.5748) << (8u * k);
    }
    let row = p.pitch / 4u;
    let luma_at = (at.y * p.pitch + at.x) / 4u;
    let half_at = (id.y * (p.pitch / 2u) + at.x / 2u) / 4u;
    let planes = p.y_bytes / 4u;
    for (var i = 0u; i < 4u; i++) {
        let place = luma_at + (i / 2u) * row + i % 2u;
        dst[place] = ys[i];
        dst[planes + planes / 2u + place] = alphas[i];
    }
    dst[planes + half_at] = u;
    dst[planes + planes / 4u + half_at] = v;
}
"#;

/// Frames on their way to an encoder: NV12, or with alpha `yuva420p`.
pub struct Converter {
    pub out_w: u32,
    pub out_h: u32,
    pub frame_bytes: u64,
    /// Output pixels an invocation takes a row of.
    block: u32,
    pipeline: wgpu::ComputePipeline,
    group: wgpu::BindGroup,
    pub buffer: wgpu::Buffer,
}

impl Converter {
    /// `out_w` must be a multiple of 4 and `out_h` even; `src` is `ss` times
    /// both. Rows are `pitch` bytes apart (a multiple of 4, at least `out_w`).
    /// A frame whose width is not a multiple of 4 converts at the next one up
    /// (the extra columns read past `src`, which loads zero) and is cropped back
    /// by the encoder. With `alpha` it is 8, for `out_w` and `pitch` alike.
    pub fn new(device: &wgpu::Device, src: &wgpu::TextureView, out_w: u32, out_h: u32, ss: u32, pitch: u32, alpha: bool) -> Converter {
        let block = if alpha { 8 } else { 4 };
        assert!(out_w % block == 0 && out_h % 2 == 0, "output {out_w}x{out_h} must be a multiple of {block} wide and even high");
        assert!(pitch % block == 0 && pitch >= out_w, "pitch {pitch} for a {out_w}-wide frame");
        let y_bytes = pitch * out_h;
        let frame_bytes = (y_bytes + y_bytes / 2 + if alpha { y_bytes } else { 0 }) as u64;
        let module = device.create_shader_module(wgpu::ShaderModuleDescriptor { label: Some("nv12"), source: wgpu::ShaderSource::Wgsl(if alpha { WGSL_ALPHA } else { WGSL }.into()) });
        let pipeline = device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
            label: Some("nv12"),
            layout: None,
            module: &module,
            entry_point: Some("main"),
            compilation_options: Default::default(),
            cache: None,
        });
        let buffer = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("nv12"),
            size: frame_bytes,
            usage: wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_SRC,
            mapped_at_creation: false,
        });
        let params: [u32; 8] = [out_w, out_h, ss, y_bytes, pitch, 0, 0, 0];
        let uniform = wgpu::util::DeviceExt::create_buffer_init(
            device,
            &wgpu::util::BufferInitDescriptor { label: Some("nv12-params"), contents: bytemuck::cast_slice(&params), usage: wgpu::BufferUsages::UNIFORM },
        );
        let group = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("nv12"),
            layout: &pipeline.get_bind_group_layout(0),
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::TextureView(src) },
                wgpu::BindGroupEntry { binding: 1, resource: buffer.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 2, resource: uniform.as_entire_binding() },
            ],
        });
        Converter { out_w, out_h, frame_bytes, block, pipeline, group, buffer }
    }

    /// Records the conversion, then a copy of the result into `readback`.
    pub fn record(&self, enc: &mut wgpu::CommandEncoder, readback: &wgpu::Buffer) {
        {
            let mut pass = enc.begin_compute_pass(&wgpu::ComputePassDescriptor { label: Some("nv12"), timestamp_writes: None });
            pass.set_pipeline(&self.pipeline);
            pass.set_bind_group(0, &self.group, &[]);
            pass.dispatch_workgroups((self.out_w / self.block).div_ceil(8), (self.out_h / 2).div_ceil(8), 1);
        }
        enc.copy_buffer_to_buffer(&self.buffer, 0, readback, 0, self.frame_bytes);
    }
}
