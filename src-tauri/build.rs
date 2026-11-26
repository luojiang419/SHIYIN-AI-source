fn main() {
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "startup_status",
            "retry_backend",
            "get_update_settings",
            "save_update_settings",
            "check_for_update",
            "download_update",
            "defer_downloaded_update",
            "apply_downloaded_update",
            "run_update_session",
            "reveal_canvas_export",
        ]),
    ))
    .expect("failed to generate desktop update command permissions");
}
