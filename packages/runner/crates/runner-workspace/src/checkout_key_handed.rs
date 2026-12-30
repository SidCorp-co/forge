//! Which checkout credential paths a live process on this box was handed under
//! `$FORGE_BORROW_FROM`, read once per sweep from `/proc/<pid>/environ` (ISS-2386).

use std::cell::OnceCell;
use std::collections::HashSet;
use std::path::{Path, PathBuf};

#[derive(Default)]
pub struct Live(OnceCell<Option<HashSet<PathBuf>>>);

impl Live {
    /// Whether a live process names `path`; `None` where this box's processes cannot be read.
    pub fn names(&self, path: &Path) -> Option<bool> {
        let handed = self.0.get_or_init(scan).as_ref()?;
        Some(handed.contains(&normal(path)))
    }
}

fn normal(path: &Path) -> PathBuf {
    match (path.parent().map(std::fs::canonicalize), path.file_name()) {
        (Some(Ok(dir)), Some(name)) => dir.join(name),
        _ => path.to_path_buf(),
    }
}

#[cfg(target_os = "linux")]
fn scan() -> Option<HashSet<PathBuf>> {
    use std::os::unix::ffi::OsStrExt;
    use std::os::unix::fs::MetadataExt;
    let me = std::fs::metadata("/proc/self").ok()?.uid();
    let want = format!("{}=", crate::mcp::config::CLI_BORROW_VAR);
    let mut handed = HashSet::new();
    for entry in std::fs::read_dir("/proc").ok()?.flatten() {
        let is_pid = entry.file_name().as_bytes().iter().all(u8::is_ascii_digit);
        if !is_pid || entry.metadata().map_or(true, |m| m.uid() != me) {
            continue;
        }
        let Ok(env) = std::fs::read(entry.path().join("environ")) else {
            continue;
        };
        for var in env.split(|b| *b == 0) {
            if let Some(value) = var.strip_prefix(want.as_bytes()) {
                handed.insert(normal(Path::new(std::ffi::OsStr::from_bytes(value))));
            }
        }
    }
    Some(handed)
}

#[cfg(not(target_os = "linux"))]
fn scan() -> Option<HashSet<PathBuf>> {
    None
}
