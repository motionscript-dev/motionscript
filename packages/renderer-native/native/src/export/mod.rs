//! Video export on the renderer's own device: each frame is drawn into a
//! target at the supersampled size, averaged down and converted to NV12 on the
//! GPU (`convert.rs`), then either read back into a ring of slots
//! (`readback.rs`) and piped from a writer thread into ffmpeg (`encode.rs`, or
//! several NVENC encoders taking GOPs in turn, `lanes.rs`), or, on an NVIDIA GPU
//! under Vulkan (Windows, Linux), encoded by NVENC where it lies in GPU memory
//! (`nvenc.rs`). The next frame draws while the last one encodes.

mod convert;
pub mod encode;
mod lanes;
mod readback;
#[cfg(any(windows, target_os = "linux"))]
mod cuda;
#[cfg(any(windows, target_os = "linux"))]
mod nvenc;
#[cfg(any(windows, target_os = "linux"))]
mod nvenc_sys;
#[cfg(any(windows, target_os = "linux"))]
mod vkshare;
#[cfg(windows)]
mod winpipe;

use std::path::{Path, PathBuf};

use ms_renderer::native::NativeRenderer;

use encode::{Codec, Container, Encoder, Family, Settings};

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
    /// Keep what is see-through: VP9 in WebM, by the CPU (no GPU encodes alpha).
    pub transparent: bool,
    /// NVENC encoders taking GOPs in turn (`None`: two on the GPU-memory route, one through ffmpeg).
    pub lanes: Option<usize>,
    /// Allow NVENC from GPU memory where the renderer is on an NVIDIA GPU under Vulkan.
    #[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
    pub direct: bool,
    pub out: PathBuf,
}

enum Sink {
    One(Encoder),
    Lanes(lanes::Lanes),
}

/// Where converted frames go: read back and piped to ffmpeg, or encoded by NVENC where they are.
enum Route {
    Readback { slots: readback::Slots, sink: Sink },
    #[cfg(any(windows, target_os = "linux"))]
    Direct(nvenc::Direct),
}

pub struct VideoExport {
    _target: wgpu::Texture,
    target_view: wgpu::TextureView,
    convert: convert::Converter,
    route: Route,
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
        if o.transparent && (o.codec != Codec::Vp9 || o.container != Container::Webm) {
            return Err("a see-through video is VP9 in WebM".into());
        }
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
        let video = with_suffix(&o.out, &format!("video.{}", o.container.extension()));
        let wide = o.width.next_multiple_of(if o.transparent { 8 } else { 4 });
        let mut settings = Settings {
            ffmpeg: o.ffmpeg.clone(),
            encoder: String::new(),
            codec: o.codec,
            container: o.container,
            width: o.width,
            height: o.height,
            pitch: wide,
            transparent: o.transparent,
            fps_milli: o.fps_milli,
            bitrate: o.bitrate,
            gop: o.gop.max(1),
            out: video.clone(),
        };

        #[cfg(any(windows, target_os = "linux"))]
        {
            // NVENC from GPU memory where the renderer is on an NVIDIA GPU: no readback, no pipe.
            let nvenc_wanted = o.encoder.as_deref().is_none_or(|e| Family::of(e) == Family::Nvenc);
            if o.direct && nvenc_wanted && !o.prefer_software && o.container == Container::Mp4 && matches!(o.codec, Codec::Avc | Codec::Hevc) && r.adapter_vendor() == 0x10de {
                let pitch = o.width.next_multiple_of(nvenc::PITCH_ALIGN);
                let convert = convert::Converter::new(device, &target_view, wide, o.height, ss, pitch, false);
                let lanes = o.lanes.unwrap_or(2);
                // GeForce cards with two NVENC engines run two sessions side by side; others take one.
                let started = nvenc::Direct::start(device, &settings, o.codec, convert.frame_bytes, pitch, lanes).or_else(|e| {
                    if o.lanes.is_none() && lanes > 1 { nvenc::Direct::start(device, &settings, o.codec, convert.frame_bytes, pitch, 1) } else { Err(e) }
                });
                if let Ok(direct) = started {
                    let encoder_name = format!("{} direct", if o.codec == Codec::Hevc { "hevc_nvenc" } else { "h264_nvenc" });
                    return Ok(VideoExport {
                        _target: target, target_view, convert, route: Route::Direct(direct),
                        ffmpeg: o.ffmpeg, container: o.container, video, out: o.out, encoder_name,
                    });
                }
            }
        }

        let encoder_name = match o.encoder {
            Some(name) => name,
            None => encode::detect(&o.ffmpeg, r.adapter_vendor(), o.codec, o.prefer_software || o.transparent)?,
        };
        settings.encoder = encoder_name.clone();
        let convert = convert::Converter::new(device, &target_view, wide, o.height, ss, wide, o.transparent);
        let slots = readback::Slots::new(device, convert.frame_bytes, (SLOT_BYTES / convert.frame_bytes).clamp(4, 64) as usize);
        // Pipe lanes split GOPs by NVENC's access unit delimiters, so only NVENC's H.264 and HEVC take them.
        let lanes = o.lanes.unwrap_or(1);
        let sink = if lanes > 1 && Family::of(&encoder_name) == Family::Nvenc && matches!(o.codec, Codec::Avc | Codec::Hevc) && o.container == Container::Mp4 {
            Sink::Lanes(lanes::Lanes::start(&settings, o.codec, lanes)?)
        } else {
            Sink::One(Encoder::start(&settings)?)
        };
        Ok(VideoExport {
            _target: target, target_view, convert, route: Route::Readback { slots, sink },
            ffmpeg: o.ffmpeg, container: o.container, video, out: o.out, encoder_name,
        })
    }

    /// Draws the renderer's current scene, converts it and queues it for the encoder. Waits only when every slot is
    /// still on its way to ffmpeg: the encoder's backpressure.
    pub fn frame(&mut self, r: &mut NativeRenderer) -> Result<(), String> {
        let (slot, dst) = match &self.route {
            Route::Readback { slots, .. } => {
                let slot = slots.take()?;
                (slot, slots.buffer(slot).clone())
            }
            #[cfg(any(windows, target_os = "linux"))]
            Route::Direct(d) => {
                let slot = d.take()?;
                (slot, d.buffer(slot).clone())
            }
        };
        r.render_into(&self.target_view, None);
        r.check()?;
        let mut enc = r.device().create_command_encoder(&Default::default());
        self.convert.record(&mut enc, &dst);
        let submission = r.queue().submit([enc.finish()]);
        match &mut self.route {
            Route::Readback { slots, sink } => {
                let frame = slots.map(r.device(), slot, submission);
                let _ = r.device().poll(wgpu::PollType::Poll);
                match sink {
                    Sink::One(e) => e.push(frame),
                    Sink::Lanes(l) => l.push(frame),
                }
            }
            #[cfg(any(windows, target_os = "linux"))]
            Route::Direct(d) => d.push(slot, submission),
        }
    }

    /// Waits for the encoder and writes `out`, muxing `audio` (`sample rate, channels, interleaved f32 PCM`) when given.
    pub fn finish(self, audio: Option<(u32, u32, &[u8])>, audio_bitrate: u32) -> Result<(), String> {
        let VideoExport { route, ffmpeg, container, video, out, .. } = self;
        let encoded = match route {
            Route::Readback { sink: Sink::One(e), .. } => e.finish(),
            Route::Readback { sink: Sink::Lanes(l), .. } => l.finish(),
            #[cfg(any(windows, target_os = "linux"))]
            Route::Direct(d) => d.finish(),
        };
        let result = encoded.and_then(|()| match audio {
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
        match self.route {
            Route::Readback { sink: Sink::One(e), .. } => e.abort(),
            Route::Readback { sink: Sink::Lanes(l), .. } => l.abort(),
            #[cfg(any(windows, target_os = "linux"))]
            Route::Direct(d) => drop(d),
        }
        let _ = std::fs::remove_file(&self.video);
    }
}

fn with_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.file_name().map(|n| n.to_os_string()).unwrap_or_default();
    name.push(format!(".{suffix}"));
    path.with_file_name(name)
}
