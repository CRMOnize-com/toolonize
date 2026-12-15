//! Change watching for launcher roots.
//!
//! Uses the OS-native backend (inotify / ReadDirectoryChangesW via `notify`).
//! Every event, overflow, or rescan hint collapses into one debounced
//! "rescan" callback; the registry diff decides what actually changed.
//! Failure to watch degrades to manual rescan with a visible status.

use crate::sync::Locked;
use notify::event::{EventKind, MetadataKind, ModifyKind};
use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::time::Duration;

pub const DEBOUNCE: Duration = Duration::from_millis(300);

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum WatchStatus {
    Live { roots: usize },
    Degraded { reason: String },
    Off,
}

pub struct WatchHandle {
    _watcher: Option<RecommendedWatcher>,
    status: Arc<Mutex<WatchStatus>>,
}

impl WatchHandle {
    pub fn status(&self) -> WatchStatus {
        self.status.locked().clone()
    }
}

/// Only real changes count. Reading a file or folder (open/close/access-time
/// events) must not trigger a rescan: the scan itself reads every watched
/// root, so counting reads would make each scan trigger the next one.
pub fn is_change(kind: &EventKind) -> bool {
    !matches!(
        kind,
        EventKind::Access(_) | EventKind::Modify(ModifyKind::Metadata(MetadataKind::AccessTime))
    )
}

fn nearest_existing(path: &Path) -> Option<PathBuf> {
    let mut current = path.parent();
    while let Some(p) = current {
        if p.is_dir() {
            return Some(p.to_path_buf());
        }
        current = p.parent();
    }
    None
}

// The inotify backend shuts down asynchronously. A restart can temporarily
// hit the user's instance quota before the previous watcher releases its slot.
// Retry only that startup error, then keep the existing manual-rescan fallback.
#[cfg(target_os = "linux")]
fn retry_inotify_init<T>(
    mut init: impl FnMut() -> notify::Result<T>,
    mut pause: impl FnMut(Duration),
) -> notify::Result<T> {
    for delay_ms in [25, 75, 150] {
        match init() {
            Err(error)
                if matches!(
                    error.kind,
                    notify::ErrorKind::Io(ref io) if io.raw_os_error() == Some(libc::EMFILE)
                ) =>
            {
                pause(Duration::from_millis(delay_ms));
            }
            result => return result,
        }
    }
    init()
}

pub fn start(roots: Vec<PathBuf>, on_change: Arc<dyn Fn() + Send + Sync>) -> WatchHandle {
    let status = Arc::new(Mutex::new(WatchStatus::Off));
    let (tx, rx) = mpsc::channel::<bool>();
    let error_status = status.clone();
    let on_event = move |res: notify::Result<notify::Event>| match res {
        Ok(event) => {
            if is_change(&event.kind) {
                let _ = tx.send(true);
            }
        }
        Err(error) => {
            *error_status.locked() = WatchStatus::Degraded {
                reason: error.to_string(),
            };
            // Overflow and similar errors: a full rescan is the safe answer.
            let _ = tx.send(true);
        }
    };
    #[cfg(target_os = "linux")]
    let watcher = retry_inotify_init(
        || notify::recommended_watcher(on_event.clone()),
        std::thread::sleep,
    );
    #[cfg(not(target_os = "linux"))]
    let watcher = notify::recommended_watcher(on_event);
    let mut watcher = match watcher {
        Ok(w) => w,
        Err(error) => {
            *status.locked() = WatchStatus::Degraded {
                reason: format!("watch service unavailable: {error}"),
            };
            return WatchHandle {
                _watcher: None,
                status,
            };
        }
    };

    let mut watched = 0;
    let mut failures = Vec::new();
    let mut ancestors = Vec::new();
    for root in &roots {
        if root.is_dir() {
            match watcher.watch(root, RecursiveMode::Recursive) {
                Ok(()) => watched += 1,
                Err(error) => failures.push(format!("{}: {error}", root.display())),
            }
        } else if let Some(ancestor) = nearest_existing(root) {
            // Notice the root being created later.
            if !ancestors.contains(&ancestor)
                && watcher
                    .watch(&ancestor, RecursiveMode::NonRecursive)
                    .is_ok()
            {
                ancestors.push(ancestor);
            }
        }
    }
    *status.locked() = if failures.is_empty() {
        WatchStatus::Live { roots: watched }
    } else {
        WatchStatus::Degraded {
            reason: failures.join("; "),
        }
    };

    std::thread::Builder::new()
        .name("launcher-watch-debounce".into())
        .spawn(move || loop {
            match rx.recv() {
                Ok(_) => {}
                Err(_) => return,
            }
            // Coalesce bursts (package installs touch many files).
            loop {
                match rx.recv_timeout(DEBOUNCE) {
                    Ok(_) => continue,
                    Err(RecvTimeoutError::Timeout) => break,
                    Err(RecvTimeoutError::Disconnected) => return,
                }
            }
            on_change();
        })
        .expect("spawn watch debounce thread");

    WatchHandle {
        _watcher: Some(watcher),
        status,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::Instant;

    fn wait_for(counter: &AtomicUsize, at_least: usize) -> bool {
        let deadline = Instant::now() + Duration::from_secs(10);
        while Instant::now() < deadline {
            if counter.load(Ordering::SeqCst) >= at_least {
                return true;
            }
            std::thread::sleep(Duration::from_millis(25));
        }
        false
    }

    #[test]
    fn add_modify_remove_trigger_debounced_rescans_t_disc_lnx_010() {
        let dir = tempfile::tempdir().unwrap();
        let counter = Arc::new(AtomicUsize::new(0));
        let c = counter.clone();
        let handle = start(
            vec![dir.path().to_path_buf()],
            Arc::new(move || {
                c.fetch_add(1, Ordering::SeqCst);
            }),
        );
        assert_eq!(handle.status(), WatchStatus::Live { roots: 1 });
        let file = dir.path().join("org.example.New.desktop");
        std::fs::write(&file, "[Desktop Entry]\n").unwrap();
        assert!(wait_for(&counter, 1), "add noticed");
        std::thread::sleep(DEBOUNCE * 2);
        let after_add = counter.load(Ordering::SeqCst);
        std::fs::write(&file, "[Desktop Entry]\nName=Changed\n").unwrap();
        assert!(wait_for(&counter, after_add + 1), "modify noticed");
        std::thread::sleep(DEBOUNCE * 2);
        let after_modify = counter.load(Ordering::SeqCst);
        std::fs::remove_file(&file).unwrap();
        assert!(wait_for(&counter, after_modify + 1), "remove noticed");
    }

    #[test]
    fn burst_is_coalesced() {
        let dir = tempfile::tempdir().unwrap();
        let counter = Arc::new(AtomicUsize::new(0));
        let c = counter.clone();
        let handle = start(
            vec![dir.path().to_path_buf()],
            Arc::new(move || {
                c.fetch_add(1, Ordering::SeqCst);
            }),
        );
        assert_eq!(handle.status(), WatchStatus::Live { roots: 1 });
        for i in 0..50 {
            std::fs::write(dir.path().join(format!("{i}.desktop")), "x").unwrap();
        }
        assert!(wait_for(&counter, 1));
        std::thread::sleep(DEBOUNCE * 3);
        assert!(counter.load(Ordering::SeqCst) <= 3, "burst coalesced");
    }

    #[test]
    fn missing_root_watches_ancestor_for_creation() {
        let dir = tempfile::tempdir().unwrap();
        let missing = dir.path().join("applications");
        let counter = Arc::new(AtomicUsize::new(0));
        let c = counter.clone();
        let handle = start(
            vec![missing.clone()],
            Arc::new(move || {
                c.fetch_add(1, Ordering::SeqCst);
            }),
        );
        assert_eq!(handle.status(), WatchStatus::Live { roots: 0 });
        std::fs::create_dir(&missing).unwrap();
        assert!(wait_for(&counter, 1), "root creation noticed");
    }

    #[test]
    fn reading_files_does_not_trigger_a_rescan() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("org.example.Read.desktop");
        std::fs::write(&file, "[Desktop Entry]\nName=Read\n").unwrap();
        let counter = Arc::new(AtomicUsize::new(0));
        let c = counter.clone();
        let handle = start(
            vec![dir.path().to_path_buf()],
            Arc::new(move || {
                c.fetch_add(1, Ordering::SeqCst);
            }),
        );
        assert_eq!(handle.status(), WatchStatus::Live { roots: 1 });
        // What a scan does: list the folder and read every entry, repeatedly.
        for _ in 0..5 {
            for entry in std::fs::read_dir(dir.path()).unwrap() {
                let _ = std::fs::read(entry.unwrap().path()).unwrap();
            }
        }
        std::thread::sleep(DEBOUNCE * 4);
        assert_eq!(counter.load(Ordering::SeqCst), 0, "reads are not changes");
        // A real change still triggers exactly one debounced rescan.
        std::fs::write(&file, "[Desktop Entry]\nName=Changed\n").unwrap();
        assert!(wait_for(&counter, 1));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn inotify_retries_a_transient_instance_limit() {
        let mut calls = 0;
        let mut pauses = Vec::new();
        let result = retry_inotify_init(
            || {
                calls += 1;
                if calls < 3 {
                    Err(notify::Error::io(std::io::Error::from_raw_os_error(
                        libc::EMFILE,
                    )))
                } else {
                    Ok(42)
                }
            },
            |delay| pauses.push(delay.as_millis()),
        );
        assert_eq!(result.unwrap(), 42);
        assert_eq!(pauses, [25, 75]);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn inotify_stops_retrying_and_does_not_retry_other_errors() {
        for (errno, expected_attempts) in [(libc::EMFILE, 4), (libc::EACCES, 1)] {
            let mut calls = 0;
            let result = retry_inotify_init(
                || {
                    calls += 1;
                    Err::<(), _>(notify::Error::io(std::io::Error::from_raw_os_error(errno)))
                },
                |_| {},
            );
            assert!(result.is_err());
            assert_eq!(calls, expected_attempts);
        }
    }

    #[test]
    fn access_events_are_not_changes() {
        use notify::event::{AccessKind, CreateKind, RemoveKind};
        assert!(!is_change(&EventKind::Access(AccessKind::Any)));
        assert!(!is_change(&EventKind::Modify(ModifyKind::Metadata(
            MetadataKind::AccessTime
        ))));
        assert!(is_change(&EventKind::Create(CreateKind::File)));
        assert!(is_change(&EventKind::Remove(RemoveKind::Any)));
        assert!(is_change(&EventKind::Modify(ModifyKind::Any)));
        assert!(
            is_change(&EventKind::Any),
            "unknown events rescan to be safe"
        );
    }
}
