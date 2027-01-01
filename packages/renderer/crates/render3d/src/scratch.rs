//! The small uniforms a frame's own passes read, in one buffer kept from frame to frame.

use std::cell::RefCell;

pub const ALIGN: u64 = 256;

/// Handed out from the start again each frame. One that fills up is replaced, and destroyed at the next frame: passes
/// already recorded read it.
pub struct Scratch {
    device: wgpu::Device,
    queue: wgpu::Queue,
    state: RefCell<State>,
}

struct State {
    buffers: Vec<wgpu::Buffer>,
    at: u64,
}

/// Bytes in a [`Scratch`].
pub struct Slice {
    pub buffer: wgpu::Buffer,
    pub offset: u32,
    size: u64,
}

impl Slice {
    pub fn binding(&self) -> wgpu::BindingResource<'_> {
        wgpu::BindingResource::Buffer(wgpu::BufferBinding { buffer: &self.buffer, offset: self.offset as u64, size: wgpu::BufferSize::new(self.size) })
    }
}

fn make(device: &wgpu::Device, size: u64) -> wgpu::Buffer {
    let usage = wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_DST;
    device.create_buffer(&wgpu::BufferDescriptor { label: Some("r3d-scratch"), size, usage, mapped_at_creation: false })
}

impl Scratch {
    pub fn new(device: &wgpu::Device, queue: &wgpu::Queue) -> Scratch {
        let state = RefCell::new(State { buffers: vec![make(device, 16 * ALIGN)], at: 0 });
        Scratch { device: device.clone(), queue: queue.clone(), state }
    }

    /// The frame before is submitted: its bytes can be written over.
    pub fn begin(&self) {
        let mut s = self.state.borrow_mut();
        let current = s.buffers.len() - 1;
        s.buffers.drain(..current).for_each(|b| b.destroy());
        s.at = 0;
    }

    /// `bytes`, which must be a multiple of four long.
    pub fn push(&self, bytes: &[u8]) -> Slice {
        let mut s = self.state.borrow_mut();
        let size = bytes.len().max(16) as u64;
        let mut buffer = s.buffers.last().unwrap().clone();
        if s.at + size > buffer.size() {
            buffer = make(&self.device, (buffer.size() * 2).max(size.next_power_of_two()));
            s.buffers.push(buffer.clone());
            s.at = 0;
        }
        self.queue.write_buffer(&buffer, s.at, bytes);
        let offset = s.at as u32;
        s.at = (s.at + size).next_multiple_of(ALIGN);
        Slice { buffer, offset, size }
    }

    pub fn destroy(&self) {
        self.state.borrow().buffers.iter().for_each(wgpu::Buffer::destroy);
    }
}
