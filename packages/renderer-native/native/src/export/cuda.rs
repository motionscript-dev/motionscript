//! The CUDA driver API, loaded at run time from the NVIDIA driver (nvcuda.dll,
//! libcuda.so.1), for what NVENC needs: a context on the renderer's GPU, and the
//! renderer's exported Vulkan buffers imported as device pointers.

use std::ffi::{CStr, c_char, c_int, c_uint, c_void};
use std::sync::Arc;

pub type CUdeviceptr = u64;
type CUresult = c_int;
type CUdevice = c_int;
type CUcontext = *mut c_void;
type CUexternalMemory = *mut c_void;

#[cfg(target_os = "linux")]
const CU_EXTERNAL_MEMORY_HANDLE_TYPE_OPAQUE_FD: c_uint = 1;
#[cfg(windows)]
const CU_EXTERNAL_MEMORY_HANDLE_TYPE_OPAQUE_WIN32: c_uint = 2;
const CUDA_EXTERNAL_MEMORY_DEDICATED: c_uint = 1;

#[repr(C)]
struct HandleDesc {
    kind: c_uint,
    /// The union of `fd`, `win32 { handle, name }` and `nvSciBufObject`.
    handle: [*mut c_void; 2],
    size: u64,
    flags: c_uint,
    reserved: [c_uint; 16],
}

#[repr(C)]
struct BufferDesc {
    offset: u64,
    size: u64,
    flags: c_uint,
    reserved: [c_uint; 16],
}

struct Api {
    _lib: libloading::Library,
    device_get_count: unsafe extern "system" fn(*mut c_int) -> CUresult,
    device_get: unsafe extern "system" fn(*mut CUdevice, c_int) -> CUresult,
    device_get_uuid: unsafe extern "system" fn(*mut [u8; 16], CUdevice) -> CUresult,
    primary_ctx_retain: unsafe extern "system" fn(*mut CUcontext, CUdevice) -> CUresult,
    primary_ctx_release: unsafe extern "system" fn(CUdevice) -> CUresult,
    ctx_push: unsafe extern "system" fn(CUcontext) -> CUresult,
    ctx_pop: unsafe extern "system" fn(*mut CUcontext) -> CUresult,
    import: unsafe extern "system" fn(*mut CUexternalMemory, *const HandleDesc) -> CUresult,
    mapped_buffer: unsafe extern "system" fn(*mut CUdeviceptr, CUexternalMemory, *const BufferDesc) -> CUresult,
    destroy_external: unsafe extern "system" fn(CUexternalMemory) -> CUresult,
    mem_free: unsafe extern "system" fn(CUdeviceptr) -> CUresult,
    error_string: unsafe extern "system" fn(CUresult, *mut *const c_char) -> CUresult,
}

struct Inner {
    api: Api,
    device: CUdevice,
    ctx: CUcontext,
}

// The primary context is usable from any thread once pushed there.
unsafe impl Send for Inner {}
unsafe impl Sync for Inner {}

impl Drop for Inner {
    fn drop(&mut self) {
        unsafe { (self.api.primary_ctx_release)(self.device) };
    }
}

#[derive(Clone)]
pub struct Cuda(Arc<Inner>);

fn check(api: &Api, r: CUresult, what: &str) -> Result<(), String> {
    if r == 0 {
        return Ok(());
    }
    let mut s: *const c_char = std::ptr::null();
    unsafe { (api.error_string)(r, &mut s) };
    let msg = if s.is_null() { format!("error {r}") } else { unsafe { CStr::from_ptr(s) }.to_string_lossy().into_owned() };
    Err(format!("{what}: {msg}"))
}

impl Cuda {
    /// The primary context of the CUDA device whose UUID is `uuid` (the
    /// renderer's adapter), or an error when there is none.
    pub fn open(uuid: [u8; 16]) -> Result<Cuda, String> {
        let name = if cfg!(windows) { "nvcuda.dll" } else { "libcuda.so.1" };
        let lib = unsafe { libloading::Library::new(name) }.map_err(|e| format!("no CUDA driver ({name}): {e}"))?;
        macro_rules! sym {
            ($n:literal) => {
                *unsafe { lib.get(concat!($n, "\0").as_bytes()) }.map_err(|e| format!("CUDA driver has no {}: {e}", $n))?
            };
        }
        let init: unsafe extern "system" fn(c_uint) -> CUresult = sym!("cuInit");
        let api = Api {
            device_get_count: sym!("cuDeviceGetCount"),
            device_get: sym!("cuDeviceGet"),
            device_get_uuid: sym!("cuDeviceGetUuid"),
            primary_ctx_retain: sym!("cuDevicePrimaryCtxRetain"),
            primary_ctx_release: sym!("cuDevicePrimaryCtxRelease_v2"),
            ctx_push: sym!("cuCtxPushCurrent_v2"),
            ctx_pop: sym!("cuCtxPopCurrent_v2"),
            import: sym!("cuImportExternalMemory"),
            mapped_buffer: sym!("cuExternalMemoryGetMappedBuffer"),
            destroy_external: sym!("cuDestroyExternalMemory"),
            mem_free: sym!("cuMemFree_v2"),
            error_string: sym!("cuGetErrorString"),
            _lib: lib,
        };
        unsafe {
            check(&api, init(0), "cuInit")?;
            let mut count = 0;
            check(&api, (api.device_get_count)(&mut count), "cuDeviceGetCount")?;
            for ordinal in 0..count {
                let mut device = 0;
                check(&api, (api.device_get)(&mut device, ordinal), "cuDeviceGet")?;
                let mut id = [0u8; 16];
                check(&api, (api.device_get_uuid)(&mut id, device), "cuDeviceGetUuid")?;
                if id != uuid {
                    continue;
                }
                let mut ctx = std::ptr::null_mut();
                check(&api, (api.primary_ctx_retain)(&mut ctx, device), "cuDevicePrimaryCtxRetain")?;
                return Ok(Cuda(Arc::new(Inner { api, device, ctx })));
            }
        }
        Err("the renderer's GPU is not a CUDA device".into())
    }

    pub fn context(&self) -> *mut c_void {
        self.0.ctx
    }

    /// Makes the context current on this thread until the guard drops.
    pub fn push(&self) -> Result<Current, String> {
        check(&self.0.api, unsafe { (self.0.api.ctx_push)(self.0.ctx) }, "cuCtxPushCurrent")?;
        Ok(Current(self.clone()))
    }

    /// Imports `size` bytes of dedicated Vulkan memory exported as an opaque
    /// Win32 handle. The handle stays the caller's to close.
    #[cfg(windows)]
    pub fn import_win32(&self, handle: *mut c_void, size: u64) -> Result<Imported, String> {
        self.import(CU_EXTERNAL_MEMORY_HANDLE_TYPE_OPAQUE_WIN32, [handle, std::ptr::null_mut()], size)
    }

    /// Imports `size` bytes of dedicated Vulkan memory exported as an opaque
    /// file descriptor. CUDA owns the descriptor once the import succeeds.
    #[cfg(target_os = "linux")]
    pub fn import_fd(&self, fd: c_int, size: u64) -> Result<Imported, String> {
        // The union's first member is the `int fd`, in the low bytes of the first pointer-sized slot.
        self.import(CU_EXTERNAL_MEMORY_HANDLE_TYPE_OPAQUE_FD, [fd as isize as *mut c_void, std::ptr::null_mut()], size)
    }

    fn import(&self, kind: c_uint, handle: [*mut c_void; 2], size: u64) -> Result<Imported, String> {
        let api = &self.0.api;
        let _current = self.push()?;
        let desc = HandleDesc { kind, handle, size, flags: CUDA_EXTERNAL_MEMORY_DEDICATED, reserved: [0; 16] };
        let mut external = std::ptr::null_mut();
        check(api, unsafe { (api.import)(&mut external, &desc) }, "cuImportExternalMemory")?;
        let buffer = BufferDesc { offset: 0, size, flags: 0, reserved: [0; 16] };
        let mut ptr = 0;
        if let Err(e) = check(api, unsafe { (api.mapped_buffer)(&mut ptr, external, &buffer) }, "cuExternalMemoryGetMappedBuffer") {
            unsafe { (api.destroy_external)(external) };
            return Err(e);
        }
        Ok(Imported { cuda: self.clone(), external, ptr })
    }
}

pub struct Current(Cuda);

impl Drop for Current {
    fn drop(&mut self) {
        let mut ctx = std::ptr::null_mut();
        unsafe { (self.0.0.api.ctx_pop)(&mut ctx) };
    }
}

/// A Vulkan allocation seen from CUDA. Drop it before the Vulkan memory.
pub struct Imported {
    cuda: Cuda,
    external: CUexternalMemory,
    pub ptr: CUdeviceptr,
}

unsafe impl Send for Imported {}
unsafe impl Sync for Imported {}

impl Drop for Imported {
    fn drop(&mut self) {
        let api = &self.cuda.0.api;
        let _current = self.cuda.push();
        unsafe {
            (api.mem_free)(self.ptr);
            (api.destroy_external)(self.external);
        }
    }
}
