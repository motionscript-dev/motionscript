//! A frame in parts. A system takes a GPU that is busy with one submission for seconds for one that hangs, and resets it, so a
//! picture whose pixels are dear is drawn tile by tile, each sent by itself. The picture is the same in any number of tiles.

use std::sync::Arc;
use std::sync::atomic::{AtomicU32, Ordering::Relaxed};

const MOST: u32 = 256;

/// What a GPU is trusted with.
#[derive(Clone, Copy)]
struct Trust {
    /// Pixels in a tile while nothing is known.
    tile: f32,
    /// Milliseconds a tile may take on average.
    each: f32,
}

/// A card of its own. In tiles a frame takes a twentieth longer.
const CARD: Trust = Trust { tile: 640.0 * 640.0, each: 100.0 };

/// One in a processor, or unknown. A tile of 320 x 320 full of a script's sixteen rays took three seconds, and what the next frame shows may
/// be two hundred times as dear.
const OTHER: Trust = Trust { tile: 160.0 * 160.0, each: 15.0 };

/// x, y, width and height.
pub type Tile = [u32; 4];

/// How long the frames of a scene take: from when the last of one is sent, which its pipelines may have waited for, until the GPU is done.
pub struct Pace {
    trust: Trust,
    /// Of the last known, in milliseconds a pixel, as bits; 0 while none is.
    took: Arc<AtomicU32>,
    pixels: Option<f32>,
}

impl Pace {
    pub fn new(device: &wgpu::Device) -> Pace {
        Pace { trust: if is_card(device) { CARD } else { OTHER }, took: Default::default(), pixels: None }
    }

    /// The tiles of a frame that begins now.
    pub fn begin(&mut self, width: u32, height: u32) -> Vec<Tile> {
        let pixels = width as f32 * height as f32;
        self.pixels = Some(pixels);
        tiles(count(self.trust, f32::from_bits(self.took.load(Relaxed)), pixels), width, height)
    }

    /// The frame is submitted.
    pub fn sent(&mut self, queue: &wgpu::Queue) {
        let Some(pixels) = self.pixels.take() else { return };
        let (took, begun) = (self.took.clone(), now());
        queue.on_submitted_work_done(move || took.store((((now() - begun) as f32).max(0.01) / pixels).to_bits(), Relaxed));
    }
}

pub(crate) fn is_card(device: &wgpu::Device) -> bool {
    #[cfg(target_arch = "wasm32")]
    {
        // A page isn't told, but this vendor's are.
        device.as_webgpu().map(|d| d.adapter_info()).filter(|i| !i.is_undefined()).is_some_and(|i| i.vendor() == "nvidia")
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        device.adapter_info().device_type == wgpu::DeviceType::DiscreteGpu
    }
}

fn count(trust: Trust, took: f32, pixels: f32) -> u32 {
    let n = if took > 0.0 { took * pixels / trust.each } else { pixels / trust.tile };
    (n.ceil() as u32).clamp(1, MOST)
}

/// About `count` of them, about square.
fn tiles(count: u32, width: u32, height: u32) -> Vec<Tile> {
    let rows = ((count as f32 * height as f32 / width as f32).sqrt().round() as u32).clamp(1, count.min(height));
    let columns = count.div_ceil(rows).min(width);
    let cut = |k: u32, n: u32, size: u32| (size as u64 * k as u64 / n as u64) as u32;
    (0..rows * columns)
        .map(|k| {
            let (x, y) = (k % columns, k / columns);
            let (from, to) = ((cut(x, columns, width), cut(y, rows, height)), (cut(x + 1, columns, width), cut(y + 1, rows, height)));
            [from.0, from.1, to.0 - from.0, to.1 - from.1]
        })
        .collect()
}

#[cfg(target_arch = "wasm32")]
fn now() -> f64 {
    js_sys::Date::now()
}

#[cfg(not(target_arch = "wasm32"))]
fn now() -> f64 {
    static START: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();
    START.get_or_init(std::time::Instant::now).elapsed().as_secs_f64() * 1e3
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tiles_cover_every_pixel_once() {
        for (n, w, h) in [(1, 1920, 1080), (2, 1080, 1920), (7, 333, 100), (64, 3840, 2160), (256, 5, 3), (256, 1, 900)] {
            let all = tiles(n, w, h);
            assert_eq!(all.iter().map(|t| t[2] as u64 * t[3] as u64).sum::<u64>(), w as u64 * h as u64, "{n} {w} {h}");
            assert!(all.iter().all(|t| t[2] > 0 && t[3] > 0 && t[0] + t[2] <= w && t[1] + t[3] <= h));
            assert!(all.iter().enumerate().all(|(i, a)| all[i + 1..].iter().all(|b| a[0] + a[2] <= b[0] || b[0] + b[2] <= a[0] || a[1] + a[3] <= b[1] || b[1] + b[3] <= a[1])));
        }
    }

    #[test]
    fn a_frame_that_was_quick_is_whole() {
        let hd = 1920.0 * 1080.0;
        assert_eq!(count(OTHER, 0.0, 100.0 * 100.0), 1);
        assert_eq!((count(OTHER, 0.0, hd), count(CARD, 0.0, hd)), (81, 6));
        assert_eq!(count(OTHER, 8.0 / hd, hd), 1);
        assert_eq!((count(OTHER, 8.0 / hd, hd * 4.0), count(CARD, 8.0 / hd, hd * 4.0)), (3, 1));
        assert_eq!(count(OTHER, 60_000.0 / hd, hd), MOST);
    }
}
