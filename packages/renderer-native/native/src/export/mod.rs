//! Video export on the renderer's own device: each frame is drawn into a
//! target at the supersampled size, averaged down and converted to NV12 on the
//! GPU (`convert.rs`), read back into a ring of slots (`readback.rs`) and piped
//! from a writer thread into ffmpeg (`encode.rs`), so the next frame draws while
//! the last one encodes. Only 1.5 bytes per output pixel cross to the CPU.

mod convert;
pub mod encode;
mod readback;

use std::path::{Path, PathBuf};

use ms_renderer::native::NativeRenderer;

use encode::{Codec, Container, Encoder, Settings};

/// Frames converted and waiting for the pipe, by memory: enough to ride out an encoder's stalls at 1080p.
const SLOT_BYTES: u64 = 192 << 20;

pub struct Options {
    /// The encoded size; the renderer draws at a whole multiple of it.
    pub width: u32,
    pub height: u32,
    pub fps_milli: u32,
    pub codec: Codec,
    pub container: Container,
    pub bitrate: u32,
    pub gop: u32,
    pub ffmpeg: PathBuf,
    /// An ffmpeg encoder by name, else the best that opens (`encode::detect`).
    pub encoder: Option<String>,
    pub prefer_software: bool,
    pub out: PathBuf,
}

pub struct VideoExport {
    _target: wgpu::Texture,
    target_view: wgpu::TextureView,
    convert: convert::Nv12,
    slots: readback::Slots,
    encoder: Encoder,
    ffmpeg: PathBuf,
    container: Container,
    /// Where the silent video is written; the audio, if any, is muxed from it into `out`.
    video: PathBuf,
    out: PathBuf,
    pub encoder_name: String,
}

impl VideoExport {
    pub fn begin(r: &NativeRenderer, o: Options) -> Result<VideoExport, String> {
        let (rw, rh) = r.size();
        let ss = rw / o.width.max(1);
        if ss == 0 || rw != o.width * ss || rh != o.height * ss || o.height % 2 != 0 {
            return Err(format!("video export: the renderer is {rw}x{rh}, not an even {}x{} times a whole factor", o.width, o.height));
        }
        let encoder_name = match o.encoder {
            Some(name) => name,
            None => encode::detect(&o.ffmpeg, r.adapter_vendor(), o.codec, o.prefer_software)?,
        };
        let device = r.device();
        let target = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("export-target"),
            size: wgpu::Extent3d { width: rw, height: rh, depth_or_array_layers: 1 },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: wgpu::TextureFormat::Rgba8Unorm,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::TEXTURE_BINDING,
            view_formats: &[],
        });
        let target_view = target.create_view(&Default::default());
        let pitch = o.width.next_multiple_of(4);
        let convert = convert::Nv12::new(device, &target_view, pitch, o.height, ss, pitch);
        let slots = readback::Slots::new(device, convert.frame_bytes, (SLOT_BYTES / convert.frame_bytes).clamp(4, 64) as usize);
        let video = with_suffix(&o.out, &format!("video.{}", o.container.extension()));
        let encoder = Encoder::start(&Settings {
            ffmpeg: o.ffmpeg.clone(),
            encoder: encoder_name.clone(),
            codec: o.codec,
            container: o.container,
            width: o.width,
            height: o.height,
            pitch,
            fps_milli: o.fps_milli,
            bitrate: o.bitrate,
            gop: o.gop.max(1),
            out: video.clone(),
        })?;
        Ok(VideoExport { _target: target, target_view, convert, slots, encoder, ffmpeg: o.ffmpeg, container: o.container, video, out: o.out, encoder_name })
    }

    /// Draws the renderer's current scene, converts it and queues it for the encoder. Waits only when every slot is
    /// still on its way to ffmpeg: the encoder's backpressure.
    pub fn frame(&mut self, r: &mut NativeRenderer) -> Result<(), String> {
        let slot = self.slots.take()?;
        let dst = self.slots.buffer(slot).clone();
        r.render_into(&self.target_view, None);
        let mut enc = r.device().create_command_encoder(&Default::default());
        self.convert.record(&mut enc, &dst);
        let submission = r.queue().submit([enc.finish()]);
        let frame = self.slots.map(r.device(), slot, submission);
        let _ = r.device().poll(wgpu::PollType::Poll);
        self.encoder.push(frame)
    }

    /// Waits for the encoder and writes `out`, muxing `audio` (`sample rate, channels, interleaved f32 PCM`) when given.
    pub fn finish(self, audio: Option<(u32, u32, &[u8])>, audio_bitrate: u32) -> Result<(), String> {
        let VideoExport { encoder, ffmpeg, container, video, out, .. } = self;
        let result = encoder.finish().and_then(|()| match audio {
            Some((rate, channels, pcm)) if !pcm.is_empty() => {
                let wav = with_suffix(&out, "audio.wav");
                let muxed = encode::write_wav(&wav, rate, channels, pcm).and_then(|()| encode::mux_audio(&ffmpeg, container, &video, &wav, audio_bitrate, &out));
                let _ = std::fs::remove_file(&wav);
                muxed
            }
            _ => std::fs::rename(&video, &out).map_err(|e| format!("{}: {e}", out.display())),
        });
        let _ = std::fs::remove_file(&video);
        result
    }

    /// Stops ffmpeg and removes what it wrote.
    pub fn abort(self) {
        self.encoder.abort();
        let _ = std::fs::remove_file(&self.video);
    }
}

fn with_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.file_name().map(|n| n.to_os_string()).unwrap_or_default();
    name.push(format!(".{suffix}"));
    path.with_file_name(name)
}
