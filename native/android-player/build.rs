fn main() {
    tauri_plugin::Builder::new(&[
        "export_local_backup_to_directory", "pick_local_backup_from_directory", "lyrics",
        "play",
        "queue",
        "control",
        "snapshot",
        "register_listener",
        "remove_listener",
    ])
    .android_path("android")
    .build();
}
