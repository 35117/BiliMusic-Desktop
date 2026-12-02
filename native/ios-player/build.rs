fn main() {
    tauri_plugin::Builder::new(&[
        "export_local_backup_to_directory", "pick_local_backup_from_directory", "lyrics",
        "play",
        "control",
        "snapshot",
        "queue",
        "register_listener",
        "remove_listener",
    ])
    .ios_path("ios")
    .build();
}
