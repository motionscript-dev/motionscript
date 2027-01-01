//! What a driver makes of a pipeline, kept on disk from one run to the next: `MS_PIPELINES` names the folder, without which nothing
//! is. A driver keeps some itself, but every program shares that and it forgets. Only Vulkan hands it out, and looks in it for just
//! what it is asked to make, so one that is out of date only costs the time to make it again.

use std::hash::{DefaultHasher, Hash, Hasher};

pub fn hash(of: impl Hash) -> u64 {
    let mut h = DefaultHasher::new();
    of.hash(&mut h);
    h.finish()
}

/// `create_render_pipeline`, with what is kept of it. `told`: what `made` doesn't say of it, such as the text of its modules where that
/// is an author's.
pub fn draws(device: &wgpu::Device, told: impl Hash, made: wgpu::RenderPipelineDescriptor) -> wgpu::RenderPipeline {
    let kept = Kept::of(device, || {
        let fragment = made.fragment.as_ref().map(|f| (f.entry_point, format!("{:?} {:?}", f.targets, f.compilation_options.constants)));
        (told, made.label, made.vertex.entry_point, fragment, format!("{:?} {:?} {:?} {:?}", made.vertex.buffers, made.primitive, made.depth_stencil, made.multisample))
    });
    let pipeline = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor { cache: kept.cache(), ..made });
    kept.keep();
    pipeline
}

/// `create_compute_pipeline`, as [`draws`].
pub fn works(device: &wgpu::Device, told: impl Hash, made: wgpu::ComputePipelineDescriptor) -> wgpu::ComputePipeline {
    let kept = Kept::of(device, || (told, made.label, made.entry_point, format!("{:?}", made.compilation_options.constants)));
    let pipeline = device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor { cache: kept.cache(), ..made });
    kept.keep();
    pipeline
}

#[cfg(not(target_arch = "wasm32"))]
use disk::Kept;
#[cfg(not(target_arch = "wasm32"))]
pub use disk::sweep;

#[cfg(target_arch = "wasm32")]
struct Kept;

#[cfg(target_arch = "wasm32")]
impl Kept {
    fn of<T>(_: &wgpu::Device, _: impl FnOnce() -> T) -> Kept {
        Kept
    }

    fn cache(&self) -> Option<&wgpu::PipelineCache> {
        None
    }

    fn keep(self) {}
}

#[cfg(not(target_arch = "wasm32"))]
mod disk {
    use std::fs;
    use std::hash::Hash;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicU32, Ordering};
    use std::time::{Duration, SystemTime};

    use super::hash;

    /// How much is kept, of every project and driver there has been.
    const MOST: u64 = 512 << 20;
    const DAY: Duration = Duration::from_secs(24 * 60 * 60);

    static WRITTEN: AtomicU32 = AtomicU32::new(0);

    fn folder() -> Option<PathBuf> {
        std::env::var_os("MS_PIPELINES").filter(|f| !f.is_empty()).map(PathBuf::from)
    }

    /// What there is of one pipeline: `cache` is what to make it with, and `keep` is for once it is made.
    pub struct Kept(Option<Open>);

    struct Open {
        cache: wgpu::PipelineCache,
        file: PathBuf,
        /// The hash of what was in it.
        had: Option<u64>,
    }

    impl Kept {
        /// `told`: all it is made of, as far as that can be told.
        pub fn of<T: Hash>(device: &wgpu::Device, told: impl FnOnce() -> T) -> Kept {
            Kept(folder().filter(|_| device.features().contains(wgpu::Features::PIPELINE_CACHE)).and_then(|folder| Open::of(device, &folder, hash(told()))))
        }

        pub fn cache(&self) -> Option<&wgpu::PipelineCache> {
            self.0.as_ref().map(|o| &o.cache)
        }

        pub fn keep(self) {
            if let Some(open) = self.0 {
                // It is only ever time that is lost.
                let _ = open.write();
            }
        }
    }

    impl Open {
        fn of(device: &wgpu::Device, folder: &Path, told: u64) -> Option<Open> {
            let info = device.adapter_info();
            let driver = hash((&info.name, &info.driver, &info.driver_info));
            let file = folder.join(format!("{}-{driver:016x}", wgpu::util::pipeline_cache_key(&info)?)).join(format!("{told:016x}"));
            let data = read(&file);
            // SAFETY: it is as `get_data` gave it on this device and driver, by its sum.
            let cache = unsafe { device.create_pipeline_cache(&wgpu::PipelineCacheDescriptor { label: None, data: data.as_deref(), fallback: true }) };
            Some(Open { cache, had: data.map(|d| sum(&d, &file)), file })
        }

        fn write(&self) -> std::io::Result<()> {
            let Some(data) = self.cache.get_data() else { return Ok(()) };
            let sum = sum(&data, &self.file);
            if self.had == Some(sum) {
                return Ok(());
            }
            fs::create_dir_all(self.file.parent().unwrap())?;
            // Another process may read it, or write the same.
            let part = self.file.with_extension(format!("{}-{}", std::process::id(), WRITTEN.fetch_add(1, Ordering::Relaxed)));
            let done = fs::write(&part, [&sum.to_le_bytes()[..], &data].concat()).and_then(|_| fs::rename(&part, &self.file));
            if done.is_err() {
                let _ = fs::remove_file(&part);
            }
            done
        }
    }

    /// Of `data` in `file`, whose path says which device and driver it is of: wgpu refuses to draw with another's.
    fn sum(data: &[u8], file: &Path) -> u64 {
        hash((data, file.file_name(), file.parent().and_then(Path::file_name)))
    }

    /// What was written to `file`, if it is still that.
    fn read(file: &Path) -> Option<Vec<u8>> {
        let mut data = fs::read(file).ok()?;
        let had = u64::from_le_bytes(data.get(..8)?.try_into().ok()?);
        data.drain(..8);
        if sum(&data, file) != had {
            return None;
        }
        // What isn't used goes first.
        if fs::metadata(file).and_then(|m| m.modified()).is_ok_and(|at| at.elapsed().is_ok_and(|age| age > DAY)) {
            let _ = fs::File::options().write(true).open(file).and_then(|f| f.set_modified(SystemTime::now()));
        }
        Some(data)
    }

    /// Lets go of what was used longest ago, where there is too much. Call before the process ends.
    pub fn sweep() {
        if WRITTEN.swap(0, Ordering::Relaxed) > 0
            && let Some(folder) = folder()
        {
            sweep_to(&folder, MOST);
        }
    }

    fn sweep_to(folder: &Path, most: u64) {
        let entries = |of: &Path| fs::read_dir(of).into_iter().flatten().flatten().collect::<Vec<_>>();
        let mut files: Vec<(SystemTime, u64, PathBuf)> = entries(folder)
            .into_iter()
            .flat_map(|driver| entries(&driver.path()))
            .filter_map(|f| f.metadata().ok().and_then(|m| Some((m.modified().ok()?, m.len(), f.path()))))
            .collect();
        let mut whole: u64 = files.iter().map(|f| f.1).sum();
        if whole <= most {
            return;
        }
        files.sort();
        // Well below it, or the next run would have to again.
        for (_, size, file) in files {
            if whole <= most / 2 {
                break;
            }
            if fs::remove_file(file).is_ok() {
                whole -= size;
            }
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn what_was_used_longest_ago_goes_first_and_a_damaged_file_is_none() {
            let folder = std::env::temp_dir().join(format!("ms-kept-{}", std::process::id()));
            let of = |i: u64| folder.join("driver").join(format!("{i}"));
            fs::create_dir_all(folder.join("driver")).unwrap();
            for i in 0..6u64 {
                let data = vec![i as u8; 92];
                fs::write(of(i), [&sum(&data, &of(i)).to_le_bytes()[..], &data].concat()).unwrap();
                fs::File::options().write(true).open(of(i)).unwrap().set_modified(SystemTime::now() - DAY * (10 - i as u32)).unwrap();
            }
            assert_eq!(read(&of(0)), Some(vec![0; 92]));
            sweep_to(&folder, 600);
            assert_eq!((0..6).filter(|i| of(*i).exists()).count(), 6);
            sweep_to(&folder, 500);
            // The first was just read.
            assert_eq!((0..6).filter(|i| of(*i).exists()).collect::<Vec<_>>(), [0, 5]);
            // Another device's or pipeline's, put in its place.
            fs::create_dir_all(folder.join("other")).unwrap();
            for to in [folder.join("other").join("5"), of(1)] {
                fs::copy(of(5), &to).unwrap();
                assert_eq!(read(&to), None);
            }
            fs::write(of(5), [7; 100]).unwrap();
            assert_eq!(read(&of(5)), None);
            fs::write(of(5), [7; 3]).unwrap();
            assert_eq!(read(&of(5)), None);
            fs::remove_dir_all(folder).unwrap();
        }
    }
}
