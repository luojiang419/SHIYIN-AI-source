//! 只回收已安装版本的更新缓存；保留待安装版本、活动事务和所有链接目标。
use super::*;

#[derive(Default)]
pub(super) struct CleanupReport {
    pub files: u64,
    pub bytes: u64,
    pub errors: Vec<String>,
}

fn linked(metadata: &fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    metadata.file_type().is_symlink() || metadata.file_attributes() & 0x400 != 0
}

fn plain_directory(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|meta| meta.is_dir() && !linked(&meta))
}

fn entries(path: &Path, report: &mut CleanupReport) -> Vec<PathBuf> {
    if !plain_directory(path) {
        return Vec::new();
    }
    match fs::read_dir(path) {
        Ok(entries) => entries
            .filter_map(|entry| match entry {
                Ok(entry) => Some(entry.path()),
                Err(error) => {
                    report.errors.push(format!("{}: {error}", path.display()));
                    None
                }
            })
            .collect(),
        Err(error) => {
            report.errors.push(format!("{}: {error}", path.display()));
            Vec::new()
        }
    }
}

// 逐项删除，不进入符号链接或 Windows junction；占用、权限失败均保留并继续其他项。
fn remove_entry(path: &Path, report: &mut CleanupReport) -> bool {
    let result = (|| -> io::Result<bool> {
        let metadata = match fs::symlink_metadata(path) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(true),
            Err(error) => return Err(error),
        };
        if linked(&metadata) {
            return Ok(false);
        }
        if metadata.is_dir() {
            let mut complete = true;
            for entry in fs::read_dir(path)? {
                complete &= remove_entry(&entry?.path(), report);
            }
            if complete {
                fs::remove_dir(path)?;
            }
            Ok(complete)
        } else if metadata.is_file() {
            fs::remove_file(path)?;
            report.files += 1;
            report.bytes += metadata.len();
            Ok(true)
        } else {
            Ok(false)
        }
    })();
    match result {
        Ok(complete) => complete,
        Err(error) => {
            report.errors.push(format!("{}: {error}", path.display()));
            false
        }
    }
}

pub(super) fn clean(
    data: &Path,
    installed_hot: &str,
    desktop_version: &str,
    active_hot: Option<&str>,
    pending: Option<&PendingUpdate>,
) -> CleanupReport {
    let mut report = CleanupReport::default();
    let update = update_dir(data);
    if !plain_directory(data) || !plain_directory(&update) {
        return report;
    }

    if valid_release_id(installed_hot) {
        for dir in entries(&update.join("hot"), &mut report) {
            let name = dir.file_name().and_then(OsStr::to_str).unwrap_or("");
            if !valid_release_id(name)
                || name > installed_hot
                || !plain_directory(&dir)
                || active_hot == Some(name)
                || pending.is_some_and(|p| p.kind == "hot" && p.version == name)
                || fs::symlink_metadata(dir.join("journal.json")).is_ok()
            {
                continue;
            }
            remove_entry(&dir, &mut report);
        }
    }

    if normalize_version(desktop_version).is_some() {
        for file in entries(&update.join("downloads"), &mut report) {
            let name = file.file_name().and_then(OsStr::to_str).unwrap_or("");
            let version = name.strip_prefix(INSTALLER_PREFIX).and_then(|name| {
                name.strip_suffix(".exe")
                    .or_else(|| name.strip_suffix(".part"))
            });
            let Some(version) = version.filter(|v| {
                normalize_version(v).as_deref() == Some(*v)
                    && v.split('.').all(|part| part.parse::<u64>().is_ok())
            }) else {
                continue;
            };
            if version_is_newer(version, desktop_version)
                || pending.is_some_and(|p| p.kind == "full" && p.version == version)
                || !fs::symlink_metadata(&file).is_ok_and(|meta| meta.is_file() && !linked(&meta))
            {
                continue;
            }
            remove_entry(&file, &mut report);
        }
    }

    // 独立更新器无法删除自身；后续启动仅回收一天前的副本，避开复制/启动交接窗口。
    let current_exe = std::env::current_exe().ok();
    for file in entries(&update.join("helper"), &mut report) {
        let name = file.file_name().and_then(OsStr::to_str).unwrap_or("");
        let id = name
            .strip_prefix("SHIYIN-AI-updater-")
            .and_then(|name| name.strip_suffix(".exe"));
        if !id.is_some_and(|id| Uuid::parse_str(id).is_ok()) || current_exe.as_ref() == Some(&file)
        {
            continue;
        }
        let old = fs::symlink_metadata(&file).is_ok_and(|meta| {
            meta.is_file()
                && !linked(&meta)
                && meta
                    .modified()
                    .ok()
                    .and_then(|time| time.elapsed().ok())
                    .is_some_and(|age| age >= Duration::from_secs(86400))
        });
        if old {
            remove_entry(&file, &mut report);
        }
    }
    report
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            Self(std::env::temp_dir().join(format!("shiyin-update-cleanup-{}", Uuid::new_v4())))
        }
        fn put(&self, name: &str) -> PathBuf {
            let file = self.0.join(name);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(&file, b"cache-or-user-data").unwrap();
            file
        }
        fn clean(&self, active: Option<&str>, pending: Option<&PendingUpdate>) -> CleanupReport {
            clean(
                &self.0.join("data"),
                "20261018090000",
                "2.0.7",
                active,
                pending,
            )
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn pending(kind: &str, version: &str) -> PendingUpdate {
        PendingUpdate {
            kind: kind.into(),
            version: version.into(),
            asset_path: String::new(),
            asset_name: String::new(),
            sha256: String::new(),
            size: 1,
            deferred: true,
        }
    }

    #[test]
    fn reclaims_installed_packages_extracted_files_and_backups_only() {
        let f = Fixture::new();
        for version in ["20261017090000", "20261018090000"] {
            for name in [
                "package.shiyin-update",
                "files/app/web/a.js",
                "backup/app/web/a.js",
                "envelope.json",
                "ready",
            ] {
                f.put(&format!("data/update/hot/{version}/{name}"));
            }
        }
        let protected = [
            f.put("data/update/hot/applied.json"),
            f.put("data/update/hot/unknown/file"),
            f.put("data/update/hot/20261019090000/files/new.js"),
            f.put("data/update/catchup.json"),
            f.put("data/update/updater.log"),
            f.put("data/update/sessions/update_test/installer.log"),
            f.put("data/projects/user.json"),
            f.put("data/models/model.bin"),
            f.put("app/web/a.js"),
        ];
        let report = f.clean(None, None);
        assert!(report.errors.is_empty(), "{:?}", report.errors);
        assert_eq!(report.files, 10);
        assert_eq!(report.bytes, 10 * b"cache-or-user-data".len() as u64);
        assert!(!f.0.join("data/update/hot/20261018090000").exists());
        for file in protected {
            assert!(file.exists(), "{}", file.display());
        }
        assert_eq!(f.clean(None, None).files, 0);
    }

    #[test]
    fn retains_active_uncommitted_and_future_pending_updates() {
        let f = Fixture::new();
        let active = f.put("data/update/hot/20261018090000/backup/old.js");
        let interrupted = f.put("data/update/hot/20261017090000/journal.json");
        let backup = f.put("data/update/hot/20261017090000/backup/old.js");
        let future = f.put("data/update/hot/20261019090000/package.shiyin-update");
        let pending = pending("hot", "20261019090000");
        assert_eq!(f.clean(Some("20261018090000"), Some(&pending)).files, 0);
        for file in [&active, &interrupted, &backup, &future] {
            assert!(file.exists());
        }
        fs::remove_file(interrupted).unwrap();
        assert_eq!(f.clean(None, Some(&pending)).files, 2);
        assert!(future.exists());
    }

    #[test]
    fn explicit_pending_versions_are_protected_even_at_installed_boundary() {
        let f = Fixture::new();
        let hot = f.put("data/update/hot/20261018090000/package.shiyin-update");
        let full = f.put("data/update/downloads/SHIYIN-AI-Setup-2.0.7.exe");
        assert_eq!(
            f.clean(None, Some(&pending("hot", "20261018090000"))).files,
            1
        );
        assert!(hot.exists() && !full.exists());
        f.put("data/update/downloads/SHIYIN-AI-Setup-2.0.7.exe");
        assert_eq!(f.clean(None, Some(&pending("full", "2.0.7"))).files, 1);
        assert!(!hot.exists() && full.exists());
    }

    #[test]
    fn removes_installed_full_installers_and_parts_with_numeric_versions() {
        let f = Fixture::new();
        for name in [
            "SHIYIN-AI-Setup-2.0.6.exe",
            "SHIYIN-AI-Setup-2.0.7.exe",
            "SHIYIN-AI-Setup-2.0.7.part",
        ] {
            f.put(&format!("data/update/downloads/{name}"));
        }
        let protected = [
            f.put("data/update/downloads/SHIYIN-AI-Setup-2.0.10.exe"),
            f.put("data/update/downloads/SHIYIN-AI-Setup-2.0.8.part"),
            f.put("data/update/downloads/SHIYIN-AI-Setup-invalid.exe"),
            f.put("data/update/downloads/user.exe"),
            f.put("data/update/downloads/SHIYIN-AI-Setup-999999999999999999999.0.1.exe"),
        ];
        let report = f.clean(None, None);
        assert_eq!(report.files, 3);
        for file in protected {
            assert!(file.exists());
        }
    }

    #[test]
    fn absent_or_invalid_installed_versions_do_not_reclaim_packages() {
        let f = Fixture::new();
        let hot = f.put("data/update/hot/20261017090000/package.shiyin-update");
        let full = f.put("data/update/downloads/SHIYIN-AI-Setup-2.0.7.exe");
        assert_eq!(clean(&f.0.join("data"), "", "invalid", None, None).files, 0);
        assert!(hot.exists() && full.exists());
    }

    #[test]
    fn locked_file_is_retried_without_blocking_other_cleanup() {
        use std::os::windows::fs::OpenOptionsExt;
        let f = Fixture::new();
        let file = f.put("data/update/hot/20261017090000/package.shiyin-update");
        let unlocked = f.put("data/update/downloads/SHIYIN-AI-Setup-2.0.7.exe");
        let lock = OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(&file)
            .unwrap();
        let report = f.clean(None, None);
        assert!(!report.errors.is_empty());
        assert!(file.exists());
        assert!(!unlocked.exists());
        drop(lock);
        assert_eq!(f.clean(None, None).files, 1);
        assert!(!file.exists());
    }

    #[test]
    fn junctions_at_cache_roots_and_inside_versions_never_reach_user_files() {
        for linked_path in [
            "data",
            "data/update",
            "data/update/hot",
            "data/update/downloads",
            "data/update/hot/20261017090000/backup",
        ] {
            let f = Fixture::new();
            let user = f.put("outside/user.bin");
            let full = f.put("outside/SHIYIN-AI-Setup-2.0.6.exe");
            let hot = f.put("outside/20261017090000/package.shiyin-update");
            let junction = f.0.join(linked_path);
            fs::create_dir_all(junction.parent().unwrap()).unwrap();
            let output = command_without_console("cmd.exe")
                .args(["/D", "/C", "mklink", "/J"])
                .arg(junction.to_string_lossy().replace('/', "\\"))
                .arg(f.0.join("outside").to_string_lossy().replace('/', "\\"))
                .output()
                .unwrap();
            assert!(output.status.success(), "{:?}", output);
            let report = f.clean(None, None);
            assert_eq!(report.files, 0, "{linked_path}");
            for file in [&user, &full, &hot] {
                assert_eq!(fs::read(file).unwrap(), b"cache-or-user-data");
            }
            fs::remove_dir(junction).unwrap();
        }
    }

    #[test]
    fn aged_helpers_are_reclaimed_but_fresh_and_unknown_files_remain() {
        use std::time::SystemTime;
        let f = Fixture::new();
        let old = f.put(&format!(
            "data/update/helper/SHIYIN-AI-updater-{}.exe",
            Uuid::new_v4()
        ));
        File::options()
            .write(true)
            .open(&old)
            .unwrap()
            .set_times(
                fs::FileTimes::new().set_modified(SystemTime::now() - Duration::from_secs(86401)),
            )
            .unwrap();
        let fresh = f.put(&format!(
            "data/update/helper/SHIYIN-AI-updater-{}.exe",
            Uuid::new_v4()
        ));
        let unknown = f.put("data/update/helper/user.exe");
        assert_eq!(f.clean(None, None).files, 1);
        assert!(!old.exists());
        assert!(fresh.exists() && unknown.exists());
    }
    #[test]
    fn successful_state_with_stale_pending_is_cleaned_and_catchup_state_is_kept() {
        let f = Fixture::new();
        let version = "20991231235959";
        let package = f.put(&format!("data/update/hot/{version}/package.shiyin-update"));
        let applied = f.put("data/update/hot/applied.json");
        fs::write(
            &applied,
            serde_json::to_vec(&serde_json::json!({"version": version})).unwrap(),
        )
        .unwrap();
        let catchup = f.put("data/update/catchup.json");
        let data = f.0.join("data");
        save_pending(&data, &pending("hot", version)).unwrap();
        cleanup_update_cache(&data, "2.0.7", Some(version));
        assert!(package.exists());
        cleanup_update_cache(&data, "2.0.7", None);
        assert!(!package.exists());
        assert!(applied.exists() && catchup.exists());
        assert!(fs::read_to_string(data.join("update/updater.log"))
            .unwrap()
            .contains("更新缓存自动清理"));
    }

    #[test]
    fn unreadable_pending_record_keeps_cache_for_recovery() {
        let f = Fixture::new();
        let package = f.put("data/update/hot/20000101000000/package.shiyin-update");
        f.put("data/update/pending.json");
        cleanup_update_cache(&f.0.join("data"), "2.0.7", None);
        assert!(package.exists());
        assert!(fs::read_to_string(f.0.join("data/update/updater.log"))
            .unwrap()
            .contains("待安装记录无法读取"));
    }

    #[test]
    fn cleanup_preserves_backup_until_interrupted_transaction_has_rolled_back() {
        let f = Fixture::new();
        let current = f.put("app/web/a.js");
        fs::write(&current, b"partial-new-version").unwrap();
        let backup = f.put("data/update/hot/20261017090000/backup/app/web/a.js");
        let journal = f.put("data/update/hot/20261017090000/journal.json");
        fs::write(
            &journal,
            serde_json::to_vec(&serde_json::json!([
                {"path": "app/web/a.js", "existed": true}
            ]))
            .unwrap(),
        )
        .unwrap();
        assert_eq!(f.clean(None, None).files, 0);
        assert!(backup.exists());
        hot::recover(&f.0, &f.0.join("data")).unwrap();
        assert_eq!(fs::read(current).unwrap(), b"cache-or-user-data");
        assert!(!journal.exists());
    }
}
