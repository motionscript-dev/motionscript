//! What the passes read: each pass's numbers, in slots of one buffer.

use super::*;

#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
pub(super) struct ViewportU {
    pub(super) size: [f32; 2],
    pub(super) origin: [f32; 2],
    /// Where this region starts inside its (atlas) texture.
    pub(super) offset: [f32; 2],
    pub(super) _pad: [f32; 2],
    pub(super) flags: [u32; 4],
}

#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable, Default)]
pub(super) struct CompU {
    pub(super) dst: [f32; 4],
    pub(super) uv: [f32; 4],
    pub(super) tint: [f32; 4],
    pub(super) params: [f32; 4],
    pub(super) back: [f32; 4],
    pub(super) mask: [f32; 4],
}

/// Uniforms of one effect pass (`EffectU` in effects/_header.wgsl).
#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable, Default)]
pub(super) struct EffectU {
    pub(super) src_rect: [f32; 4],
    pub(super) src_origin: [f32; 2],
    pub(super) src_page: [f32; 2],
    pub(super) dst_off: [f32; 2],
    pub(super) dst_origin: [f32; 2],
    pub(super) blur_rect: [f32; 4],
    pub(super) blur_page: [f32; 2],
    pub(super) blur_scale: f32,
    pub(super) clip: f32,
    pub(super) box_: [f32; 4],
    pub(super) scale: f32,
    pub(super) time: f32,
    pub(super) aux_size: [f32; 2],
    /// The distance field: device origin of texel (0,0), device px per texel,
    /// max distance (0 = none); its size in texels.
    pub(super) field: [f32; 4],
    pub(super) field_size: [f32; 2],
    pub(super) _pad: [f32; 2],
    pub(super) p: [[f32; 4]; 16],
    pub(super) node: [[f32; 4]; 2],
}

/// Per-frame uniform arena bound with dynamic offsets. Each value takes as
/// many 256-byte steps as it needs (most take one), but every binding is
/// `SLOT` bytes wide, so the arena keeps `SLOT` bytes past the last offset.
#[derive(Default)]
pub(super) struct Uniforms {
    pub(super) bytes: Vec<u8>,
    next: usize,
}

impl Uniforms {
    pub(super) fn push<T: bytemuck::Pod>(&mut self, v: &T) -> u32 {
        self.push_bytes(bytemuck::bytes_of(v))
    }

    pub(super) fn push_bytes(&mut self, b: &[u8]) -> u32 {
        let off = self.next;
        if self.bytes.len() < off + SLOT as usize {
            self.bytes.resize(off + SLOT as usize, 0);
        }
        self.bytes[off..off + b.len()].copy_from_slice(b);
        self.next = off + b.len().div_ceil(256) * 256;
        off as u32
    }
}
