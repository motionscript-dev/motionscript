//! ffmpeg as the encoder: raw NV12 frames into its stdin from a writer thread,
//! so a full pipe never stalls the GPU loop. The encoder is the GPU's own where
//! one opens (NVENC, AMF, Quick Sync, VideoToolbox), else the CPU's.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
#[cfg(not(windows))]
use std::process::ChildStdin;
use std::sync::mpsc;
use std::sync::{Arc, Mutex, OnceLock};
use std::thread::JoinHandle;

use super::readback::Frame;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Codec {
    Avc,
    Hevc,
    Av1,
    Vp9,
}

impl Codec {
    pub fn from_name(name: &str) -> Result<Codec, String> {
        match name {
            "avc" => Ok(Codec::Avc),
            "hevc" => Ok(Codec::Hevc),
            "av1" => Ok(Codec::Av1),
            "vp9" => Ok(Codec::Vp9),
            other => Err(format!("unknown codec {other}")),
        }
    }

    fn label(self) -> &'static str {
        match self {
            Codec::Avc => "avc",
            Codec::Hevc => "hevc",
            Codec::Av1 => "av1",
            Codec::Vp9 => "vp9",
        }
    }

    /// The CPU encoders, best first.
    fn software(self) -> &'static [&'static str] {
        match self {
            Codec::Avc => &["libx264"],
            Codec::Hevc => &["libx265"],
            Codec::Av1 => &["libsvtav1", "libaom-av1"],
            Codec::Vp9 => &["libvpx-vp9"],
        }
    }

    /// This codec's encoder in a hardware `family`, if the family has one.
    fn hardware(self, family: Family) -> Option<String> {
        let codec = match self {
            Codec::Avc => "h264",
            Codec::Hevc => "hevc",
            Codec::Av1 if family != Family::VideoToolbox => "av1",
            _ => return None,
        };
        Some(format!("{codec}_{}", family.suffix()))
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Container {
    Mp4,
    Webm,
}

impl Container {
    pub fn from_name(name: &str) -> Result<Container, String> {
        match name {
            "mp4" => Ok(Container::Mp4),
            "webm" => Ok(Container::Webm),
            other => Err(format!("unknown container {other}")),
        }
    }

    pub fn extension(self) -> &'static str {
        match self {
            Container::Mp4 => "mp4",
            Container::Webm => "webm",
        }
    }

    fn args(self) -> &'static [&'static str] {
        match self {
            Container::Mp4 => &["-movflags", "+faststart"],
            Container::Webm => &[],
        }
    }

    /// Opus runs at 48 kHz whatever the mix was rendered at.
    fn audio(self) -> &'static [&'static str] {
        match self {
            Container::Mp4 => &["-c:a", "aac"],
            Container::Webm => &["-c:a", "libopus", "-ar", "48000"],
        }
    }
}

/// Who makes an encoder: a GPU vendor's media engine, or the CPU.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Family {
    Nvenc,
    Amf,
    Qsv,
    VideoToolbox,
    Software,
}

impl Family {
    fn suffix(self) -> &'static str {
        match self {
            Family::Nvenc => "nvenc",
            Family::Amf => "amf",
            Family::Qsv => "qsv",
            Family::VideoToolbox => "videotoolbox",
            Family::Software => "",
        }
    }

    pub fn of(encoder: &str) -> Family {
        [Family::Nvenc, Family::Amf, Family::Qsv, Family::VideoToolbox]
            .into_iter()
            .find(|f| encoder.ends_with(&format!("_{}", f.suffix())))
            .unwrap_or(Family::Software)
    }

    /// The hardware encoder of the GPU with this PCI vendor id.
    fn of_vendor(vendor: u32) -> Option<Family> {
        match vendor {
            0x10de => Some(Family::Nvenc),
            0x1002 | 0x1022 => Some(Family::Amf),
            0x8086 => Some(Family::Qsv),
            0x106b => Some(Family::VideoToolbox),
            _ => None,
        }
    }
}

/// The encoders to try, best first: the rendering GPU's own, then any other
/// GPU's this platform can have (a laptop's integrated one), then the CPU's;
/// `prefer_software` puts the CPU's first.
pub fn candidates(vendor: u32, codec: Codec, prefer_software: bool) -> Vec<String> {
    let platform: &[Family] = if cfg!(target_os = "macos") { &[Family::VideoToolbox] } else { &[Family::Nvenc, Family::Amf, Family::Qsv] };
    let mut order: Vec<Family> = Family::of_vendor(vendor).into_iter().filter(|f| platform.contains(f)).collect();
    let first = order.first().copied();
    order.extend(platform.iter().copied().filter(|f| Some(*f) != first));
    let hardware = order.into_iter().filter_map(|f| codec.hardware(f));
    let software = codec.software().iter().map(|s| s.to_string());
    if prefer_software { software.chain(hardware).collect() } else { hardware.chain(software).collect() }
}

fn probed() -> &'static Mutex<HashMap<(PathBuf, String), bool>> {
    static PROBED: OnceLock<Mutex<HashMap<(PathBuf, String), bool>>> = OnceLock::new();
    PROBED.get_or_init(Default::default)
}

/// Whether `encoder` opens on this machine (a tenth of a second of black,
/// once per process): ffmpeg lists hardware encoders in builds that have them
/// whether or not this GPU and driver do.
pub fn encoder_works(ffmpeg: &Path, encoder: &str) -> bool {
    let key = (ffmpeg.to_path_buf(), encoder.to_string());
    if let Some(known) = probed().lock().unwrap().get(&key) {
        return *known;
    }
    let works = Command::new(ffmpeg)
        .args(["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=black:s=256x256:d=0.1", "-frames:v", "2"])
        .args(["-pix_fmt", "yuv420p", "-c:v", encoder, "-f", "null", "-"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|s| s.success());
    probed().lock().unwrap().insert(key, works);
    works
}

/// Each candidate and whether it opens, probed at once, in preference order.
pub fn probe(ffmpeg: &Path, vendor: u32, codec: Codec, prefer_software: bool) -> Vec<(String, bool)> {
    let names = candidates(vendor, codec, prefer_software);
    let works: Vec<bool> = std::thread::scope(|s| {
        let probes: Vec<_> = names.iter().map(|n| s.spawn(move || encoder_works(ffmpeg, n))).collect();
        probes.into_iter().map(|p| p.join().unwrap_or(false)).collect()
    });
    names.into_iter().zip(works).collect()
}

/// The best encoder that opens, or an error a host can recognise by its `[no-encoder]` prefix.
pub fn detect(ffmpeg: &Path, vendor: u32, codec: Codec, prefer_software: bool) -> Result<String, String> {
    let tried = probe(ffmpeg, vendor, codec, prefer_software);
    tried.iter().find(|(_, ok)| *ok).map(|(n, _)| n.clone()).ok_or_else(|| {
        let names: Vec<&str> = tried.iter().map(|(n, _)| n.as_str()).collect();
        format!("[no-encoder] this ffmpeg has no {} encoder that runs here ({})", codec.label(), names.join(", "))
    })
}

pub struct Settings {
    pub ffmpeg: PathBuf,
    pub encoder: String,
    pub codec: Codec,
    pub container: Container,
    /// The output size; frames arrive `pitch` pixels wide and are cropped back to it.
    pub width: u32,
    pub height: u32,
    pub pitch: u32,
    /// Frames are `yuva420p` rather than NV12, and so is the video.
    pub transparent: bool,
    /// Frames per second × 1000.
    pub fps_milli: u32,
    pub bitrate: u32,
    /// Frames between key frames.
    pub gop: u32,
    pub out: PathBuf,
}

/// The last 4 KB ffmpeg wrote to stderr, for an error worth reading.
#[derive(Clone, Default)]
pub struct Log(Arc<Mutex<Vec<u8>>>);

impl Log {
    fn follow(&self, mut from: impl Read + Send + 'static) {
        let log = self.0.clone();
        std::thread::spawn(move || {
            let mut chunk = [0u8; 1024];
            while let Ok(n) = from.read(&mut chunk) {
                if n == 0 {
                    break;
                }
                let mut l = log.lock().unwrap();
                l.extend_from_slice(&chunk[..n]);
                let excess = l.len().saturating_sub(4096);
                l.drain(..excess);
            }
        });
    }

    pub fn tail(&self) -> String {
        let l = self.0.lock().unwrap();
        String::from_utf8_lossy(&l).trim().lines().rev().take(4).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join(" | ")
    }
}

pub struct Encoder {
    child: Child,
    log: Log,
    /// The named pipe frames go through (Windows), to unblock its connect if ffmpeg dies first.
    #[cfg_attr(not(windows), allow(dead_code))]
    pipe_name: Option<String>,
    tx: Option<mpsc::Sender<Frame>>,
    writer: Option<JoinHandle<Result<(), String>>>,
}

/// The Windows frame pipe's buffer: a few frames of 1080p NV12. An inherited anonymous pipe caps near 340 fps.
#[cfg(windows)]
const PIPE_BUFFER: u32 = 16 << 20;

fn rate(fps_milli: u32) -> String {
    if fps_milli % 1000 == 0 { format!("{}", fps_milli / 1000) } else { format!("{fps_milli}/1000") }
}

impl Encoder {
    pub fn start(s: &Settings) -> Result<Encoder, String> {
        let mut args: Vec<String> = ["-hide_banner", "-loglevel", "error", "-y", "-f", "rawvideo", "-pix_fmt", if s.transparent { "yuva420p" } else { "nv12" }].map(String::from).to_vec();
        // The input's own colour, before `-i`: raw YUV is otherwise taken as BT.601, and a software encoder's
        // conversion to planar 4:2:0 would then re-matrix it to the BT.709 the output is tagged with (red 97 -> 83 luma).
        args.extend(["-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709", "-color_range", "tv"].map(String::from));
        args.extend(["-s".into(), format!("{}x{}", s.pitch, s.height), "-r".into(), rate(s.fps_milli), "-thread_queue_size".into(), "64".into()]);
        #[cfg(windows)]
        let pipe = super::winpipe::Pipe::create(PIPE_BUFFER).map_err(|e| format!("named pipe: {e}"))?;
        #[cfg(windows)]
        args.extend(["-i".into(), pipe.name.clone()]);
        #[cfg(not(windows))]
        args.extend(["-i".into(), "-".into()]);
        if s.pitch != s.width {
            args.extend(["-vf".into(), format!("crop={}:{}:0:0", s.width, s.height)]);
        }
        args.extend(["-c:v".into(), s.encoder.clone(), "-b:v".into(), s.bitrate.to_string(), "-g".into(), s.gop.to_string()]);
        args.extend(encoder_args(s));
        args.extend(["-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709", "-color_range", "tv"].map(String::from));
        if s.codec == Codec::Hevc && s.container == Container::Mp4 {
            // `hvc1` so QuickTime and Safari play it, as they would WebCodecs' output.
            args.extend(["-tag:v", "hvc1"].map(String::from));
        }
        args.extend(s.container.args().iter().map(|a| a.to_string()));
        args.push(s.out.to_string_lossy().into_owned());
        #[cfg_attr(windows, allow(unused_mut))]
        let mut child = Command::new(&s.ffmpeg)
            .args(&args)
            .stdin(if cfg!(windows) { Stdio::null() } else { Stdio::piped() })
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("could not start ffmpeg ({}): {e}", s.ffmpeg.display()))?;
        let log = Log::default();
        log.follow(child.stderr.take().unwrap());
        #[cfg(windows)]
        let (pipe_name, mut input) = (Some(pipe.name.clone()), pipe);
        #[cfg(not(windows))]
        let (pipe_name, mut input): (Option<String>, ChildStdin) = (None, child.stdin.take().unwrap());
        // Unbounded: the readback slots bound what is in flight.
        let (tx, rx) = mpsc::channel::<Frame>();
        let writer = std::thread::spawn(move || -> Result<(), String> {
            #[cfg(windows)]
            input.connect().map_err(|e| format!("ffmpeg did not open the frame pipe: {e}"))?;
            for frame in rx {
                frame.write_to(&mut input).map_err(|e| format!("ffmpeg stopped taking frames: {e}"))?;
            }
            input.flush().map_err(|e| e.to_string())
        });
        Ok(Encoder { child, log, pipe_name, tx: Some(tx), writer: Some(writer) })
    }

    pub fn push(&self, frame: Frame) -> Result<(), String> {
        self.tx.as_ref().unwrap().send(frame).map_err(|_| format!("ffmpeg stopped taking frames: {}", self.log.tail()))
    }

    /// Ends the input and waits for the file; ffmpeg's own words on failure.
    pub fn finish(mut self) -> Result<(), String> {
        drop(self.tx.take());
        #[cfg(windows)]
        if let (Some(name), Ok(Some(_))) = (&self.pipe_name, self.child.try_wait()) {
            super::winpipe::Pipe::unblock(name);
        }
        let written = self.writer.take().unwrap().join().map_err(|_| "the ffmpeg writer panicked".to_string())?;
        let status = self.child.wait().map_err(|e| e.to_string())?;
        if !status.success() {
            return Err(format!("ffmpeg failed to encode ({status}): {}", self.log.tail()));
        }
        written
    }

    pub fn abort(mut self) {
        drop(self.tx.take());
        let _ = self.child.kill();
        let _ = self.child.wait();
        #[cfg(windows)]
        if let Some(name) = &self.pipe_name {
            super::winpipe::Pipe::unblock(name);
        }
        if let Some(w) = self.writer.take() {
            let _ = w.join();
        }
    }
}

/// An ffmpeg that copies an Annex-B elementary stream from its stdin into
/// `s.out`, at exact frame times: the raw stream's own drift by a tick, which
/// pairs the wrong frames in a comparison. The times are in the input's own
/// time base (`TB`): FFmpeg 9 ignores `setts`'s `time_base` on a stream copy.
#[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
pub fn spawn_mux(s: &Settings, codec: Codec) -> Result<Child, String> {
    let elementary = if codec == Codec::Hevc { "hevc" } else { "h264" };
    let tick = format!("1000/({}*TB)", s.fps_milli);
    let mut cmd = Command::new(&s.ffmpeg);
    cmd.args(["-hide_banner", "-loglevel", "error", "-y", "-f", elementary, "-framerate", &rate(s.fps_milli), "-i", "-", "-c", "copy"])
        .args(["-bsf:v".to_string(), format!("setts=pts=N*{tick}:dts=N*{tick}:duration={tick}"), "-video_track_timescale".into(), s.fps_milli.to_string()])
        .args(["-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709", "-color_range", "tv"]);
    if codec == Codec::Hevc {
        cmd.args(["-tag:v", "hvc1"]);
    }
    cmd.args(s.container.args())
        .arg(&s.out)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::inherit())
        .spawn()
        .map_err(|e| format!("could not start the muxing ffmpeg: {e}"))
}

/// Each family's settings: VBR at the target bitrate (peaks to twice it), the
/// caller's GOP, no B-frames; a CPU encoder at a preset that keeps up.
fn encoder_args(s: &Settings) -> Vec<String> {
    let peak = (s.bitrate as u64 * 2).to_string();
    let mut a: Vec<String> = match Family::of(&s.encoder) {
        Family::Nvenc => vec!["-preset", "p4", "-tune", "hq", "-rc", "vbr", "-bf", "0"],
        Family::Amf => vec!["-usage", "transcoding", "-quality", "balanced", "-rc", "vbr_peak", "-bf", "0"],
        Family::Qsv => vec!["-preset", "medium", "-look_ahead", "0", "-bf", "0"],
        Family::VideoToolbox => return ["-realtime", "0", "-allow_sw", "0", "-bf", "0"].map(String::from).to_vec(),
        Family::Software => {
            let own: &[&str] = match s.encoder.as_str() {
                "libx264" | "libx265" => &["-preset", "veryfast"],
                "libsvtav1" => &["-preset", "8"],
                "libaom-av1" => &["-cpu-used", "6", "-row-mt", "1"],
                "libvpx-vp9" => &["-row-mt", "1", "-deadline", "good", "-cpu-used", "4"],
                _ => &[],
            };
            // libvpx makes no frames of its own between those it is given where there is alpha.
            let pixels: &[&str] = if s.transparent { &["-pix_fmt", "yuva420p", "-auto-alt-ref", "0"] } else { &["-pix_fmt", "yuv420p"] };
            return own.iter().chain(pixels).map(|x| x.to_string()).collect();
        }
    }
    .into_iter()
    .map(String::from)
    .collect();
    a.extend(["-maxrate".into(), peak.clone(), "-bufsize".into(), peak]);
    a
}

/// Writes 32-bit float interleaved PCM as a WAV file.
pub fn write_wav(path: &Path, rate: u32, channels: u32, samples: &[u8]) -> Result<(), String> {
    let mut f = std::fs::File::create(path).map_err(|e| e.to_string())?;
    let data = samples.len() as u32;
    let mut h = Vec::with_capacity(44);
    h.extend_from_slice(b"RIFF");
    h.extend_from_slice(&(36 + data).to_le_bytes());
    h.extend_from_slice(b"WAVEfmt ");
    h.extend_from_slice(&16u32.to_le_bytes());
    h.extend_from_slice(&3u16.to_le_bytes()); // IEEE float
    h.extend_from_slice(&(channels as u16).to_le_bytes());
    h.extend_from_slice(&rate.to_le_bytes());
    h.extend_from_slice(&(rate * channels * 4).to_le_bytes());
    h.extend_from_slice(&((channels * 4) as u16).to_le_bytes());
    h.extend_from_slice(&32u16.to_le_bytes());
    h.extend_from_slice(b"data");
    h.extend_from_slice(&data.to_le_bytes());
    f.write_all(&h).and_then(|_| f.write_all(samples)).map_err(|e| e.to_string())
}

/// Muxes `audio` (WAV) into `video` as AAC (MP4) or Opus (WebM), copying the video stream.
pub fn mux_audio(ffmpeg: &Path, container: Container, video: &Path, audio: &Path, bitrate: u32, out: &Path) -> Result<(), String> {
    let output = Command::new(ffmpeg)
        .args(["-hide_banner", "-loglevel", "error", "-y", "-i"])
        .arg(video)
        .arg("-i")
        .arg(audio)
        .args(["-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy"])
        .args(container.audio())
        .args(["-b:a".to_string(), bitrate.to_string(), "-shortest".to_string()])
        .args(container.args())
        .arg(out)
        .stdin(Stdio::null())
        .output()
        .map_err(|e| e.to_string())?;
    if output.status.success() {
        Ok(())
    } else {
        Err(format!("ffmpeg failed to mux the audio ({}): {}", output.status, String::from_utf8_lossy(&output.stderr).trim()))
    }
}
