//! NVENC fed straight from GPU memory. The frame's NV12 lands in a Vulkan
//! buffer whose memory CUDA imports, and an NVENC session (CUDA device type)
//! encodes it in place: no readback, no pipe, no upload. Only the compressed
//! bitstream reaches the CPU, on its way to a muxing ffmpeg (`-c copy`).
//!
//! The render loop submits a frame and hands its slot to a lane. A lane waits
//! for that submission on the CPU, then maps and encodes. Wgpu cannot signal
//! a semaphore CUDA waits on, so this fence wait stands in for one. Several
//! lanes (sessions) take whole GOPs in turn, like `lanes.rs`, and a sequencer
//! writes their frames back in order.

use std::collections::{BTreeMap, VecDeque};
use std::ffi::{CStr, c_void};
use std::io::Write;
use std::process::Child;
use std::sync::{Arc, mpsc};
use std::thread::JoinHandle;

use super::cuda::{Cuda, CUdeviceptr, Imported};
use super::encode::{Codec, Settings};
use super::nvenc_sys as nv;
use super::vkshare::{self, Exported};

const fn ver(v: u32) -> u32 {
    nv::NVENCAPI_VERSION | (v << 16) | (0x7 << 28)
}
const FUNCTION_LIST_VER: u32 = ver(2);
const OPEN_VER: u32 = ver(1);
const PRESET_CONFIG_VER: u32 = ver(4) | (1 << 31);
const CONFIG_VER: u32 = ver(8) | (1 << 31);
const RC_PARAMS_VER: u32 = ver(1);
const INIT_VER: u32 = ver(6) | (1 << 31);
const BITSTREAM_VER: u32 = ver(1);
const REGISTER_VER: u32 = ver(4);
const MAP_VER: u32 = ver(4);
const PIC_VER: u32 = ver(6) | (1 << 31);
const LOCK_VER: u32 = ver(1) | (1 << 31);

const fn guid(d1: u32, d2: u16, d3: u16, d4: [u8; 8]) -> nv::GUID {
    nv::GUID { Data1: d1, Data2: d2, Data3: d3, Data4: d4 }
}
const H264: nv::GUID = guid(0x6bc82762, 0x4e63, 0x4ca4, [0xaa, 0x85, 0x1e, 0x50, 0xf3, 0x21, 0xf6, 0xbf]);
const HEVC: nv::GUID = guid(0x790cdc88, 0x4522, 0x4d7b, [0x94, 0x25, 0xbd, 0xa9, 0x97, 0x5f, 0x76, 0x03]);
const PROFILE_AUTO: nv::GUID = guid(0xbfd6f8e7, 0x233c, 0x4341, [0x8b, 0x3e, 0x48, 0x18, 0x52, 0x38, 0x03, 0xf4]);
const PRESETS: [nv::GUID; 7] = [
    guid(0xfc0a8d3e, 0x45f8, 0x4cf8, [0x80, 0xc7, 0x29, 0x88, 0x71, 0x59, 0x0e, 0xbf]),
    guid(0xf581cfb8, 0x88d6, 0x4381, [0x93, 0xf0, 0xdf, 0x13, 0xf9, 0xc2, 0x7d, 0xab]),
    guid(0x36850110, 0x3a07, 0x441f, [0x94, 0xd5, 0x36, 0x70, 0x63, 0x1f, 0x91, 0xf6]),
    guid(0x90a7b826, 0xdf06, 0x4862, [0xb9, 0xd2, 0xcd, 0x6d, 0x73, 0xa0, 0x86, 0x81]),
    guid(0x21c6e6b4, 0x297a, 0x4cba, [0x99, 0x8f, 0xb6, 0xcb, 0xde, 0x72, 0xad, 0xe3]),
    guid(0x8e75c279, 0x6299, 0x4ab6, [0x83, 0x02, 0x0b, 0x21, 0x5a, 0x33, 0x5c, 0xf5]),
    guid(0x84848c12, 0x6f71, 0x4c13, [0x93, 0x1b, 0x53, 0xe2, 0x83, 0xf5, 0x79, 0x74]),
];

/// NV12 rows on the encoder's side start on this many bytes.
pub const PITCH_ALIGN: u32 = 256;

struct Api {
    _lib: libloading::Library,
    f: nv::NV_ENCODE_API_FUNCTION_LIST,
}

impl Api {
    fn load() -> Result<Api, String> {
        let name = if cfg!(windows) { "nvEncodeAPI64.dll" } else { "libnvidia-encode.so.1" };
        let lib = unsafe { libloading::Library::new(name) }.map_err(|e| format!("no NVENC driver ({name}): {e}"))?;
        unsafe {
            let max_version: libloading::Symbol<unsafe extern "C" fn(*mut u32) -> nv::NVENCSTATUS> =
                lib.get(b"NvEncodeAPIGetMaxSupportedVersion\0").map_err(|e| e.to_string())?;
            let mut max = 0u32;
            max_version(&mut max);
            let need = (nv::NVENCAPI_MAJOR_VERSION << 4) | nv::NVENCAPI_MINOR_VERSION;
            if max < need {
                return Err(format!("the driver's NVENC API is {}.{}, {}.{} is needed", max >> 4, max & 0xf, need >> 4, need & 0xf));
            }
            let create: libloading::Symbol<unsafe extern "C" fn(*mut nv::NV_ENCODE_API_FUNCTION_LIST) -> nv::NVENCSTATUS> =
                lib.get(b"NvEncodeAPICreateInstance\0").map_err(|e| e.to_string())?;
            let mut f = nv::NV_ENCODE_API_FUNCTION_LIST { version: FUNCTION_LIST_VER, ..Default::default() };
            let r = create(&mut f);
            if r != nv::NV_ENC_SUCCESS {
                return Err(format!("NvEncodeAPICreateInstance: status {r}"));
            }
            drop((max_version, create));
            Ok(Api { _lib: lib, f })
        }
    }
}

/// Calls an entry of the function table.
macro_rules! call {
    ($api:expr, $name:ident ( $($arg:expr),* )) => {
        unsafe { ($api.f.$name.expect(stringify!($name)))($($arg),*) }
    };
}

pub struct Config {
    pub codec: Codec,
    pub width: u32,
    pub height: u32,
    pub pitch: u32,
    pub fps_milli: u32,
    pub bitrate: u32,
    pub gop: u32,
    /// 1..=7, NVENC's P1 (fastest) to P7.
    pub preset: usize,
}

struct Session {
    api: Arc<Api>,
    enc: *mut c_void,
    registered: Vec<*mut c_void>,
    bitstreams: Vec<*mut c_void>,
    pitch: u32,
    width: u32,
    height: u32,
}

// The handles are only ever used from one thread at a time.
unsafe impl Send for Session {}

impl Session {
    fn check(&self, r: nv::NVENCSTATUS, what: &str) -> Result<(), String> {
        if r == nv::NV_ENC_SUCCESS {
            return Ok(());
        }
        let detail = call!(self.api, nvEncGetLastErrorString(self.enc));
        let detail = if detail.is_null() { String::new() } else { unsafe { CStr::from_ptr(detail) }.to_string_lossy().into_owned() };
        Err(format!("{what}: NVENC status {r} {detail}"))
    }

    /// Opens a session in `cuda`'s context (current on this thread) and
    /// registers every input slot with it.
    fn open(api: &Arc<Api>, cuda: &Cuda, c: &Config, inputs: &[CUdeviceptr], depth: usize) -> Result<Session, String> {
        let mut open = nv::NV_ENC_OPEN_ENCODE_SESSION_EX_PARAMS {
            version: OPEN_VER,
            deviceType: nv::NV_ENC_DEVICE_TYPE_CUDA,
            device: cuda.context(),
            apiVersion: nv::NVENCAPI_VERSION,
            ..Default::default()
        };
        let mut enc = std::ptr::null_mut();
        let r = call!(api, nvEncOpenEncodeSessionEx(&mut open, &mut enc));
        if r != nv::NV_ENC_SUCCESS {
            return Err(format!("nvEncOpenEncodeSessionEx: status {r}"));
        }
        let mut s = Session { api: api.clone(), enc, registered: Vec::new(), bitstreams: Vec::new(), pitch: c.pitch, width: c.width, height: c.height };
        let codec = if c.codec == Codec::Hevc { HEVC } else { H264 };
        let preset = PRESETS[c.preset.clamp(1, 7) - 1];

        let mut pc: Box<nv::NV_ENC_PRESET_CONFIG> = Box::default();
        pc.version = PRESET_CONFIG_VER;
        pc.presetCfg.version = CONFIG_VER;
        let r = call!(api, nvEncGetEncodePresetConfigEx(enc, codec, preset, nv::NV_ENC_TUNING_INFO_HIGH_QUALITY, &mut *pc));
        s.check(r, "nvEncGetEncodePresetConfigEx")?;
        let mut cfg: Box<nv::NV_ENC_CONFIG> = Box::new(pc.presetCfg);
        cfg.version = CONFIG_VER;
        cfg.profileGUID = PROFILE_AUTO;
        cfg.gopLength = c.gop;
        cfg.frameIntervalP = 1;
        let rc = &mut cfg.rcParams;
        rc.version = RC_PARAMS_VER;
        rc.rateControlMode = nv::NV_ENC_PARAMS_RC_VBR;
        rc.multiPass = nv::NV_ENC_MULTI_PASS_DISABLED;
        rc.averageBitRate = c.bitrate;
        rc.maxBitRate = c.bitrate.saturating_mul(2);
        rc.vbvBufferSize = c.bitrate.saturating_mul(2);
        // As the ffmpeg path asks: BT.709, limited range, parameter sets on every IDR.
        let vui = |v: &mut nv::NV_ENC_CONFIG_H264_VUI_PARAMETERS| {
            v.videoSignalTypePresentFlag = 1;
            v.videoFormat = nv::NV_ENC_VUI_VIDEO_FORMAT_UNSPECIFIED;
            v.videoFullRangeFlag = 0;
            v.colourDescriptionPresentFlag = 1;
            v.colourPrimaries = nv::NV_ENC_VUI_COLOR_PRIMARIES_BT709;
            v.transferCharacteristics = nv::NV_ENC_VUI_TRANSFER_CHARACTERISTIC_BT709;
            v.colourMatrix = nv::NV_ENC_VUI_MATRIX_COEFFS_BT709;
        };
        unsafe {
            if c.codec == Codec::Hevc {
                let h = &mut cfg.encodeCodecConfig.hevcConfig;
                h.idrPeriod = c.gop;
                h.set_repeatSPSPPS(1);
                vui(&mut h.hevcVUIParameters);
            } else {
                let h = &mut cfg.encodeCodecConfig.h264Config;
                h.idrPeriod = c.gop;
                h.set_repeatSPSPPS(1);
                vui(&mut h.h264VUIParameters);
            }
        }
        let mut init = nv::NV_ENC_INITIALIZE_PARAMS {
            version: INIT_VER,
            encodeGUID: codec,
            presetGUID: preset,
            encodeWidth: c.width,
            encodeHeight: c.height,
            darWidth: c.width,
            darHeight: c.height,
            frameRateNum: c.fps_milli,
            frameRateDen: 1000,
            enablePTD: 1,
            encodeConfig: &mut *cfg,
            maxEncodeWidth: c.width,
            maxEncodeHeight: c.height,
            tuningInfo: nv::NV_ENC_TUNING_INFO_HIGH_QUALITY,
            bufferFormat: nv::NV_ENC_BUFFER_FORMAT_NV12,
            ..Default::default()
        };
        let r = call!(api, nvEncInitializeEncoder(enc, &mut init));
        s.check(r, "nvEncInitializeEncoder")?;

        for _ in 0..depth {
            let mut b = nv::NV_ENC_CREATE_BITSTREAM_BUFFER { version: BITSTREAM_VER, ..Default::default() };
            let r = call!(api, nvEncCreateBitstreamBuffer(enc, &mut b));
            s.check(r, "nvEncCreateBitstreamBuffer")?;
            s.bitstreams.push(b.bitstreamBuffer);
        }
        for &ptr in inputs {
            let mut reg = nv::NV_ENC_REGISTER_RESOURCE {
                version: REGISTER_VER,
                resourceType: nv::NV_ENC_INPUT_RESOURCE_TYPE_CUDADEVICEPTR,
                width: c.width,
                height: c.height,
                pitch: c.pitch,
                resourceToRegister: ptr as *mut c_void,
                bufferFormat: nv::NV_ENC_BUFFER_FORMAT_NV12,
                bufferUsage: nv::NV_ENC_INPUT_IMAGE,
                ..Default::default()
            };
            let r = call!(api, nvEncRegisterResource(enc, &mut reg));
            s.check(r, "nvEncRegisterResource")?;
            s.registered.push(reg.registeredResource);
        }
        Ok(s)
    }

    /// Maps `slot` and queues it for encoding into bitstream buffer `bs`.
    fn encode(&mut self, slot: usize, frame: u64, bs: usize, idr: bool) -> Result<*mut c_void, String> {
        let mut map = nv::NV_ENC_MAP_INPUT_RESOURCE { version: MAP_VER, registeredResource: self.registered[slot], ..Default::default() };
        let r = call!(self.api, nvEncMapInputResource(self.enc, &mut map));
        self.check(r, "nvEncMapInputResource")?;
        let mut pic = nv::NV_ENC_PIC_PARAMS {
            version: PIC_VER,
            inputWidth: self.width,
            inputHeight: self.height,
            inputPitch: self.pitch,
            encodePicFlags: if idr { nv::NV_ENC_PIC_FLAG_FORCEIDR | nv::NV_ENC_PIC_FLAG_OUTPUT_SPSPPS } else { 0 } as u32,
            frameIdx: frame as u32,
            inputTimeStamp: frame,
            inputBuffer: map.mappedResource,
            outputBitstream: self.bitstreams[bs],
            bufferFmt: map.mappedBufferFmt,
            pictureStruct: nv::NV_ENC_PIC_STRUCT_FRAME,
            ..Default::default()
        };
        let r = call!(self.api, nvEncEncodePicture(self.enc, &mut pic));
        // No B-frames or lookahead, so every picture comes out in order; "need
        // more input" would only mean its output is not ready yet.
        if r != nv::NV_ENC_ERR_NEED_MORE_INPUT {
            self.check(r, "nvEncEncodePicture")?;
        }
        Ok(map.mappedResource)
    }

    /// Waits for bitstream buffer `bs` and appends its bytes to `out`.
    fn take(&mut self, bs: usize, out: &mut Vec<u8>) -> Result<(), String> {
        let mut lock = nv::NV_ENC_LOCK_BITSTREAM { version: LOCK_VER, outputBitstream: self.bitstreams[bs], ..Default::default() };
        let r = call!(self.api, nvEncLockBitstream(self.enc, &mut lock));
        self.check(r, "nvEncLockBitstream")?;
        out.extend_from_slice(unsafe { std::slice::from_raw_parts(lock.bitstreamBufferPtr as *const u8, lock.bitstreamSizeInBytes as usize) });
        let r = call!(self.api, nvEncUnlockBitstream(self.enc, self.bitstreams[bs]));
        self.check(r, "nvEncUnlockBitstream")
    }

    fn unmap(&mut self, mapped: *mut c_void) -> Result<(), String> {
        let r = call!(self.api, nvEncUnmapInputResource(self.enc, mapped));
        self.check(r, "nvEncUnmapInputResource")
    }

    fn end_of_stream(&mut self) -> Result<(), String> {
        let mut pic = nv::NV_ENC_PIC_PARAMS { version: PIC_VER, encodePicFlags: nv::NV_ENC_PIC_FLAG_EOS as u32, ..Default::default() };
        let r = call!(self.api, nvEncEncodePicture(self.enc, &mut pic));
        self.check(r, "nvEncEncodePicture (end of stream)")
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        for &r in &self.registered {
            call!(self.api, nvEncUnregisterResource(self.enc, r));
        }
        for &b in &self.bitstreams {
            call!(self.api, nvEncDestroyBitstreamBuffer(self.enc, b));
        }
        call!(self.api, nvEncDestroyEncoder(self.enc));
    }
}

struct Job {
    slot: usize,
    frame: u64,
    submission: wgpu::SubmissionIndex,
}

struct Lane {
    tx: Option<mpsc::Sender<Job>>,
    thread: Option<JoinHandle<Result<(), String>>>,
}

/// Bitstreams in flight per session before the oldest is collected.
const DEPTH: usize = 4;

/// GPU memory for frames waiting on an encoder (1080p NV12 is ~3 MB).
const SLOT_BUDGET: u64 = 512 << 20;

pub struct Direct {
    buffers: Vec<wgpu::Buffer>,
    free_rx: mpsc::Receiver<usize>,
    lanes: Vec<Lane>,
    gop: u64,
    frame: u64,
    sequencer: Option<JoinHandle<Result<(), String>>>,
    mux: Option<Child>,
    // Dropped last, in this order: CUDA's view, then the Vulkan memory.
    _imported: Vec<Imported>,
    _exported: Vec<Exported>,
}

impl Direct {
    /// Everything a direct export needs, or why it cannot run here (the
    /// caller then takes the ffmpeg pipe).
    pub fn start(device: &wgpu::Device, s: &Settings, codec: Codec, frame_bytes: u64, pitch: u32, lane_count: usize) -> Result<Direct, String> {
        if !matches!(codec, Codec::Avc | Codec::Hevc) {
            return Err(format!("{codec:?} goes through ffmpeg"));
        }
        let uuid = vkshare::device_uuid(device).ok_or("the renderer is not on Vulkan with external memory")?;
        let cuda = Cuda::open(uuid)?;
        let api = Arc::new(Api::load()?);
        let gop = s.gop.max(1);
        let config = Config { codec, width: s.width, height: s.height, pitch, fps_milli: s.fps_milli, bitrate: s.bitrate, gop, preset: 4 };

        // Lanes take whole GOPs in turn, so the next lane only starts once the
        // loop is a GOP ahead: every lane needs a GOP's worth of slots, or
        // they take turns instead of running together.
        let wanted = if lane_count == 1 { DEPTH + 4 } else { lane_count * (gop as usize + DEPTH) + 2 };
        let slot_count = wanted.min((SLOT_BUDGET / frame_bytes) as usize).max(lane_count * DEPTH + 2);
        let mut exported = Vec::with_capacity(slot_count);
        let mut imported = Vec::with_capacity(slot_count);
        for _ in 0..slot_count {
            let mut e = vkshare::export_buffer(device, frame_bytes, "nv12-nvenc")?;
            let handle = e.take_handle().ok_or("an exported buffer has no handle")?;
            #[cfg(windows)]
            imported.push(cuda.import_win32(handle as *mut c_void, e.alloc_size)?);
            #[cfg(target_os = "linux")]
            imported.push(cuda.import_fd(handle, e.alloc_size)?);
            exported.push(e);
        }
        let ptrs: Vec<CUdeviceptr> = imported.iter().map(|i| i.ptr).collect();
        let sessions = {
            let _current = cuda.push()?;
            (0..lane_count).map(|_| Session::open(&api, &cuda, &config, &ptrs, DEPTH)).collect::<Result<Vec<_>, _>>()?
        };

        let (free_tx, free_rx) = mpsc::channel();
        for i in 0..slot_count {
            let _ = free_tx.send(i);
        }
        let mut mux = super::encode::spawn_mux(s, codec)?;
        let mut mux_in = mux.stdin.take().unwrap();
        let (out_tx, out_rx) = mpsc::channel::<(u64, Vec<u8>)>();
        let sequencer = std::thread::spawn(move || -> Result<(), String> {
            let mut waiting: BTreeMap<u64, Vec<u8>> = BTreeMap::new();
            let mut next = 0u64;
            for (frame, bytes) in out_rx {
                waiting.insert(frame, bytes);
                while let Some(b) = waiting.remove(&next) {
                    mux_in.write_all(&b).map_err(|e| format!("muxer: {e}"))?;
                    next += 1;
                }
            }
            if !waiting.is_empty() {
                return Err(format!("frame {next} never came out of the encoder"));
            }
            Ok(())
        });

        let lanes = sessions
            .into_iter()
            .map(|mut session| {
                let (tx, rx) = mpsc::channel::<Job>();
                let (cuda, device, free, out) = (cuda.clone(), device.clone(), free_tx.clone(), out_tx.clone());
                let gop = gop as u64;
                let thread = std::thread::spawn(move || -> Result<(), String> {
                    let _current = cuda.push()?;
                    let mut pending: VecDeque<(u64, usize, *mut c_void, usize)> = VecDeque::with_capacity(DEPTH);
                    let collect = |session: &mut Session, pending: &mut VecDeque<(u64, usize, *mut c_void, usize)>| -> Result<(), String> {
                        let (frame, bs, mapped, slot) = pending.pop_front().unwrap();
                        let mut bytes = Vec::new();
                        session.take(bs, &mut bytes)?;
                        session.unmap(mapped)?;
                        let _ = free.send(slot);
                        out.send((frame, bytes)).map_err(|_| "the sequencer stopped".to_string())
                    };
                    let mut next_bs = 0;
                    loop {
                        // Idle between this lane's GOPs: hand back what is done rather than hold its slots.
                        let job = match rx.try_recv() {
                            Ok(job) => job,
                            Err(mpsc::TryRecvError::Empty) if !pending.is_empty() => {
                                collect(&mut session, &mut pending)?;
                                continue;
                            }
                            Err(mpsc::TryRecvError::Empty) => match rx.recv() {
                                Ok(job) => job,
                                Err(_) => break,
                            },
                            Err(mpsc::TryRecvError::Disconnected) => break,
                        };
                        device
                            .poll(wgpu::PollType::Wait { submission_index: Some(job.submission), timeout: None })
                            .map_err(|e| format!("poll: {e}"))?;
                        let mapped = session.encode(job.slot, job.frame, next_bs, job.frame % gop == 0)?;
                        pending.push_back((job.frame, next_bs, mapped, job.slot));
                        next_bs = (next_bs + 1) % DEPTH;
                        if pending.len() == DEPTH {
                            collect(&mut session, &mut pending)?;
                        }
                    }
                    session.end_of_stream()?;
                    while !pending.is_empty() {
                        collect(&mut session, &mut pending)?;
                    }
                    Ok(())
                });
                Lane { tx: Some(tx), thread: Some(thread) }
            })
            .collect();
        drop(out_tx);
        Ok(Direct {
            buffers: exported.iter().map(|e| e.buffer.clone()).collect(),
            free_rx,
            lanes,
            gop: gop as u64,
            frame: 0,
            sequencer: Some(sequencer),
            mux: Some(mux),
            _imported: imported,
            _exported: exported,
        })
    }

    /// A free slot, waiting for a lane to finish one if all are in flight.
    pub fn take(&self) -> Result<usize, String> {
        self.free_rx.recv().map_err(|_| "every encoder lane stopped".to_string())
    }

    pub fn buffer(&self, slot: usize) -> &wgpu::Buffer {
        &self.buffers[slot]
    }

    /// `slot` holds the next frame once `submission` completes.
    pub fn push(&mut self, slot: usize, submission: wgpu::SubmissionIndex) -> Result<(), String> {
        let lane = ((self.frame / self.gop) % self.lanes.len() as u64) as usize;
        let job = Job { slot, frame: self.frame, submission };
        self.frame += 1;
        if self.lanes[lane].tx.as_ref().unwrap().send(job).is_err() {
            // The lane died: its error says why.
            let e = self.lanes[lane].thread.take().unwrap().join().unwrap_or(Err("encoder lane panicked".into()));
            return Err(e.err().unwrap_or_else(|| "an encoder lane stopped".into()));
        }
        Ok(())
    }

    pub fn finish(mut self) -> Result<(), String> {
        let mut first: Option<String> = None;
        for lane in &mut self.lanes {
            drop(lane.tx.take());
        }
        for lane in &mut self.lanes {
            if let Some(t) = lane.thread.take() {
                if let Err(e) = t.join().unwrap_or(Err("encoder lane panicked".into())) {
                    first.get_or_insert(e);
                }
            }
        }
        if let Err(e) = self.sequencer.take().unwrap().join().unwrap_or(Err("sequencer panicked".into())) {
            first.get_or_insert(e);
        }
        let status = self.mux.take().unwrap().wait().map_err(|e| e.to_string());
        if let Err(e) = status.and_then(|s| if s.success() { Ok(()) } else { Err(format!("the muxing ffmpeg exited with {s}")) }) {
            first.get_or_insert(e);
        }
        first.map_or(Ok(()), Err)
    }
}

impl Drop for Direct {
    /// An export that failed part-way: the lanes must let go of the slots
    /// before CUDA's view and the Vulkan memory go.
    fn drop(&mut self) {
        for lane in &mut self.lanes {
            drop(lane.tx.take());
        }
        for lane in &mut self.lanes {
            if let Some(t) = lane.thread.take() {
                let _ = t.join();
            }
        }
        if let Some(mut mux) = self.mux.take() {
            let _ = mux.kill();
            let _ = mux.wait();
        }
        if let Some(s) = self.sequencer.take() {
            let _ = s.join();
        }
    }
}
