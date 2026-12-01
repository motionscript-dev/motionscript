//! Buffers on the renderer's Vulkan device that CUDA can also see: dedicated
//! device-local memory exported as an opaque handle (a Win32 handle on Windows,
//! a file descriptor on Linux), wrapped back into a `wgpu::Buffer` so the
//! frame's NV12 copy lands in it. wgpu-hal enables the matching
//! `VK_KHR_external_memory_*` extension whenever the driver has it.

use ash::vk;
use wgpu::hal::api::Vulkan;

#[cfg(windows)]
const KIND: vk::ExternalMemoryHandleTypeFlags = vk::ExternalMemoryHandleTypeFlags::OPAQUE_WIN32;
#[cfg(target_os = "linux")]
const KIND: vk::ExternalMemoryHandleTypeFlags = vk::ExternalMemoryHandleTypeFlags::OPAQUE_FD;

#[cfg(windows)]
fn extension() -> &'static std::ffi::CStr {
    ash::khr::external_memory_win32::NAME
}
#[cfg(target_os = "linux")]
fn extension() -> &'static std::ffi::CStr {
    ash::khr::external_memory_fd::NAME
}

/// The exported allocation's handle, as the platform names it.
#[cfg(windows)]
pub type Handle = vk::HANDLE;
#[cfg(target_os = "linux")]
pub type Handle = std::ffi::c_int;

pub struct Exported {
    /// wgpu owns the Vulkan buffer and its memory from here on.
    pub buffer: wgpu::Buffer,
    /// The allocation's size, which an importer must name exactly.
    pub alloc_size: u64,
    /// Windows: ours to close. Linux: CUDA's once imported, so `take_handle` hands it over.
    handle: Option<Handle>,
}

impl Exported {
    pub fn take_handle(&mut self) -> Option<Handle> {
        #[cfg(windows)]
        return self.handle;
        #[cfg(target_os = "linux")]
        return self.handle.take();
    }
}

impl Drop for Exported {
    fn drop(&mut self) {
        #[cfg(windows)]
        if let Some(h) = self.handle {
            unsafe { windows_sys::Win32::Foundation::CloseHandle(h as _) };
        }
        #[cfg(target_os = "linux")]
        if let Some(fd) = self.handle {
            unsafe { libc_close(fd) };
        }
    }
}

#[cfg(target_os = "linux")]
unsafe extern "C" {
    #[link_name = "close"]
    fn libc_close(fd: std::ffi::c_int) -> std::ffi::c_int;
}

/// The device's UUID (what CUDA calls the same GPU), or None off Vulkan or
/// without external memory.
pub fn device_uuid(device: &wgpu::Device) -> Option<[u8; 16]> {
    let hal = unsafe { device.as_hal::<Vulkan>() }?;
    if !hal.enabled_device_extensions().contains(&extension()) {
        return None;
    }
    let instance = hal.shared_instance().raw_instance();
    let mut id = vk::PhysicalDeviceIDProperties::default();
    let mut props = vk::PhysicalDeviceProperties2::default().push_next(&mut id);
    unsafe { instance.get_physical_device_properties2(hal.raw_physical_device(), &mut props) };
    Some(id.device_uuid)
}

pub fn export_buffer(device: &wgpu::Device, size: u64, label: &str) -> Result<Exported, String> {
    let (buffer, memory, alloc_size, handle) = unsafe {
        let hal = device.as_hal::<Vulkan>().ok_or("the device is not Vulkan")?;
        let raw = hal.raw_device();
        let instance = hal.shared_instance().raw_instance();
        let mut external = vk::ExternalMemoryBufferCreateInfo::default().handle_types(KIND);
        let info = vk::BufferCreateInfo::default()
            .size(size)
            .usage(vk::BufferUsageFlags::TRANSFER_SRC | vk::BufferUsageFlags::TRANSFER_DST | vk::BufferUsageFlags::STORAGE_BUFFER)
            .sharing_mode(vk::SharingMode::EXCLUSIVE)
            .push_next(&mut external);
        let buffer = raw.create_buffer(&info, None).map_err(|e| format!("vkCreateBuffer: {e}"))?;
        let req = raw.get_buffer_memory_requirements(buffer);
        let props = instance.get_physical_device_memory_properties(hal.raw_physical_device());
        let Some(type_index) = (0..props.memory_type_count).find(|&i| {
            req.memory_type_bits & (1 << i) != 0 && props.memory_types[i as usize].property_flags.contains(vk::MemoryPropertyFlags::DEVICE_LOCAL)
        }) else {
            raw.destroy_buffer(buffer, None);
            return Err("no device-local memory type for an exported buffer".into());
        };
        let mut dedicated = vk::MemoryDedicatedAllocateInfo::default().buffer(buffer);
        let mut export = vk::ExportMemoryAllocateInfo::default().handle_types(KIND);
        let alloc = vk::MemoryAllocateInfo::default()
            .allocation_size(req.size)
            .memory_type_index(type_index)
            .push_next(&mut export)
            .push_next(&mut dedicated);
        let memory = match raw.allocate_memory(&alloc, None) {
            Ok(m) => m,
            Err(e) => {
                raw.destroy_buffer(buffer, None);
                return Err(format!("vkAllocateMemory (exportable): {e}"));
            }
        };
        let fail = |e: String| {
            raw.destroy_buffer(buffer, None);
            raw.free_memory(memory, None);
            e
        };
        raw.bind_buffer_memory(buffer, memory, 0).map_err(|e| fail(format!("vkBindBufferMemory: {e}")))?;
        #[cfg(windows)]
        let handle = {
            let win32 = ash::khr::external_memory_win32::Device::new(instance, raw);
            let get = vk::MemoryGetWin32HandleInfoKHR::default().memory(memory).handle_type(KIND);
            win32.get_memory_win32_handle(&get).map_err(|e| fail(format!("vkGetMemoryWin32HandleKHR: {e}")))?
        };
        #[cfg(target_os = "linux")]
        let handle = {
            let fd = ash::khr::external_memory_fd::Device::new(instance, raw);
            let get = vk::MemoryGetFdInfoKHR::default().memory(memory).handle_type(KIND);
            fd.get_memory_fd(&get).map_err(|e| fail(format!("vkGetMemoryFdKHR: {e}")))?
        };
        (buffer, memory, req.size, handle)
    };
    let hal_buffer = unsafe { wgpu::hal::vulkan::Buffer::from_raw_managed(buffer, memory, 0, alloc_size) };
    let buffer = unsafe {
        device.create_buffer_from_hal::<Vulkan>(
            hal_buffer,
            &wgpu::BufferDescriptor { label: Some(label), size, usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::STORAGE, mapped_at_creation: false },
        )
    };
    Ok(Exported { buffer, alloc_size, handle: Some(handle) })
}
