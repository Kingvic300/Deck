mod automation;
mod backup;
mod cleanup;
mod commands;
mod database;
mod datetime;
mod developer;
mod downloads;
mod environment;
mod error;
mod exec;
mod files;
mod filesystem;
mod firmware;
mod fstab;
mod hardware;
mod hosts;
mod logs;
mod media_server;
mod monitoring;
mod network;
mod netuse;
mod packages;
mod personalization;
mod player_volume;
mod power;
mod printers;
mod processes;
mod pulse;
mod screen;
mod security;
mod services;
mod setup;
mod shares;
mod sockets;
mod sound;
mod storage;
mod sysfs;
mod terminal;
mod tray;
mod updates;
mod users;
mod utilities;
mod watch;

use tauri::Manager;

use database::Db;
use monitoring::Monitor;

const DEFAULT_INTERVAL_MS: u64 = 2000;

fn show_main(app: &tauri::AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

pub fn run() {
    tauri::Builder::default()
        // A second launch focuses the running window instead of starting another copy.
        // A second launch focuses the running window instead of starting another copy; a file
        // passed to it ("Open with Deck", `deck file`) opens in the viewer.
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| match downloads::file_arg(&args, &cwd) {
            Some(path) => downloads::open_in_viewer(app, &path),
            None => show_main(app),
        }))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            let db = Db::open(&dir.join("deck.db"))?;
            let interval = db.setting("monitorIntervalMs")?.and_then(|v| v.as_u64()).unwrap_or(DEFAULT_INTERVAL_MS);
            let background = db.setting("backgroundMonitoring")?.and_then(|v| v.as_bool()).unwrap_or(false);
            app.manage(db);

            let monitor = Monitor::new(interval, background);
            monitor.spawn(app.handle().clone());
            watch::spawn(app.handle().clone());
            if let Err(e) = tray::setup(app.handle()) {
                log::warn!("tray icon unavailable: {e}");
            }
            app.manage(monitor);
            app.manage(updates::Pending::default());
            app.manage(std::sync::Arc::new(processes::ProcessTable::new()));
            app.manage(std::sync::Arc::new(terminal::Terminals::default()));
            app.manage(std::sync::Arc::new(logs::Follower::default()));
            app.manage(files::jobs::Jobs::default());
            app.manage(files::undo::Undo::default());
            app.manage(files::nearby::Sharing::default());
            files::rules::spawn(app.handle().clone());
            files::nearby::resume(app.handle().clone());
            automation::seed_defaults(&app.state::<Db>());
            automation::spawn(app.handle().clone());
            app.manage(std::sync::Arc::new(utilities::Recorder::default()));
            utilities::spawn_clipboard_watcher(app.handle().clone());

            // Deck draws its own navigation; no native menu bar.
            app.remove_menu()?;

            let cwd = std::env::current_dir().map(|d| d.to_string_lossy().into_owned()).unwrap_or_else(|_| "/".into());
            let args: Vec<String> = std::env::args().collect();
            app.manage(downloads::PendingOpen(std::sync::Mutex::new(downloads::file_arg(&args, &cwd))));
            downloads::spawn(app.handle().clone());
            app.manage(media_server::MediaServer::start()?);
            player_volume::spawn_watcher(app.handle().clone());
            // A login start with --background runs without a window until Deck is opened.
            if downloads::started_in_background() {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.hide();
                }
            }
            Ok(())
        })
        // With "keep running in the background" on, closing the window hides it; Deck keeps
        // watching Downloads and a launch from the menu brings it back.
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" && downloads::run_in_background(window.app_handle()) {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            downloads::background_set,
            downloads::pending_open,
            downloads::download_folder,
            downloads::app_quit,
            media_server::media_url,
            player_volume::player_volume,
            updates::update_check,
            updates::update_download,
            updates::update_install,
            commands::get_environment,
            commands::metrics_latest,
            commands::metrics_history,
            commands::settings_get,
            commands::settings_set,
            commands::operations_recent,
            commands::fs_places,
            commands::fs_list,
            commands::fs_properties,
            commands::fs_create_folder,
            commands::fs_create_file,
            commands::fs_rename,
            commands::fs_transfer,
            commands::fs_trash,
            commands::fs_open,
            commands::fs_checksum,
            commands::fs_preview,
            commands::fs_archive,
            commands::fs_extract,
            commands::fs_search,
            commands::fs_dir_size,
            commands::fs_cancel_scans,
            commands::fs_thumbnail,
            commands::fs_save_thumbnail,
            commands::fs_inspect,
            commands::fs_data_url,
            commands::save_text,
            files::jobs::files_jobs,
            files::jobs::files_job_control,
            files::jobs::files_job_answer,
            files::jobs::files_transfer,
            files::jobs::files_duplicate,
            files::jobs::files_delete,
            files::undo::files_undo,
            files::undo::files_undo_state,
            files::archives::files_archive_list,
            files::archives::files_archive_extract,
            files::archives::files_archive_create,
            files::archives::files_archive_edit,
            files::archives::files_archive_peek,
            files::convert::files_convert_targets,
            files::convert::files_convert,
            files::tags::files_tags,
            files::tags::files_tag,
            files::tags::files_tagged,
            files::git::files_git,
            files::rules::files_rules,
            files::rules::files_rule_save,
            files::rules::files_rule_delete,
            files::rules::files_rule_preview,
            files::rules::files_rule_run,
            files::nearby::nearby_state,
            files::nearby::nearby_enable,
            files::nearby::nearby_do,
            files::misc::files_clip_set,
            files::misc::files_clip_get,
            files::misc::files_clip_paste,
            files::misc::files_link,
            files::misc::files_group,
            files::misc::files_picture_info,
            files::misc::files_compare,
            files::misc::files_diff,
            processes::proc_list,
            processes::proc_details,
            processes::proc_signal,
            processes::proc_renice,
            processes::sockets_list,
            storage::storage_drives,
            storage::storage_smart,
            storage::storage_udisks,
            storage::storage_busy,
            storage::storage_format,
            storage::storage_benchmark,
            storage::storage_analyze,
            storage::storage_large_files,
            storage::storage_duplicates,
            storage::storage_empty_folders,
            storage::storage_cancel,
            storage::storage_progress,
            storage::storage_remove_empty,
            cleanup::cleanup_scan,
            cleanup::cleanup_clean,
            packages::pkg_apps,
            packages::pkg_launch,
            packages::pkg_icons,
            packages::pkg_installed,
            packages::pkg_search,
            packages::pkg_details,
            packages::pkg_install,
            packages::pkg_remove,
            packages::pkg_orphans,
            packages::pkg_autoremove,
            packages::pkg_history,
            packages::pkg_repositories,
            packages::updates_list,
            packages::updates_refresh,
            packages::updates_install,
            services::svc_list,
            services::svc_action,
            services::svc_details,
            services::svc_timers,
            services::svc_boot,
            services::startup_list,
            services::startup_set,
            services::startup_add,
            services::startup_remove,
            hardware::hw_collect,
            hardware::hw_memory_modules,
            power::power_info,
            power::power_set_profile,
            power::power_sleep,
            power::power_set_screen,
            power::power_battery_history,
            network::net_overview,
            network::net_connection,
            network::net_wifi,
            network::net_wifi_connect,
            network::net_wifi_saved,
            network::net_wifi_profile,
            network::net_wifi_forget,
            network::net_wifi_share,
            network::net_hotspot,
            sound::sound_status,
            sound::sound_level,
            sound::sound_set_level,
            firmware::fw_status,
            firmware::fw_refresh,
            firmware::fw_update,
            datetime::dt_status,
            datetime::dt_set,
            datetime::dt_language,
            datetime::dt_layouts,
            users::users_list,
            users::users_password,
            users::users_admin,
            users::users_add,
            users::users_autologin,
            printers::print_status,
            printers::print_start,
            printers::print_discover,
            printers::print_add,
            printers::print_action,
            screen::screen_brightness,
            screen::screen_set_brightness,
            screen::night_status,
            screen::night_sync,
            screen::night_preview,
            shares::shares_list,
            shares::shares_connect,
            shares::shares_disconnect,
            shares::image_mount,
            shares::image_eject,
            shares::fs_batch_rename,
            netuse::net_data_use,
            netuse::net_data_use_reset,
            network::net_router_battery,
            hosts::hosts_status,
            hosts::hosts_set,
            hosts::dns_set,
            fstab::fstab_status,
            fstab::fstab_add,
            fstab::fstab_remove,
            setup::settings_export,
            setup::settings_import,
            tray::quick_open,
            tray::quick_open_deck,
            sound::sound_use,
            sound::sound_set,
            sound::sound_move_app,
            network::net_ping,
            network::net_traceroute,
            network::net_dns,
            network::net_connectivity,
            network::net_public_ip,
            network::net_speed_test,
            network::bt_status,
            network::bt_action,
            security::sec_firewall,
            security::sec_ufw_status,
            security::sec_ufw_action,
            security::sec_audit,
            security::sec_authorized_keys,
            security::sec_auth_log,
            security::sec_flatpak_permissions,
            security::privacy_history,
            security::privacy_clear,
            security::privacy_devices,
            security::privacy_clear_deck_history,
            developer::dev_toolchains,
            developer::dev_venvs,
            developer::dev_env,
            developer::dev_set_env,
            developer::dev_servers,
            developer::dev_repos,
            developer::dev_repo_details,
            developer::dev_git_config,
            developer::dev_ssh,
            developer::dev_ssh_generate,
            developer::dev_docker,
            developer::dev_docker_action,
            developer::dev_docker_logs,
            developer::dev_databases,
            terminal::pty_shells,
            terminal::pty_open,
            terminal::pty_write,
            terminal::pty_resize,
            terminal::pty_close,
            terminal::pty_cwd,
            logs::logs_query,
            logs::logs_boots,
            logs::logs_files,
            logs::logs_tail,
            logs::logs_follow,
            logs::logs_stop,
            logs::health_check,
            logs::health_repair,
            backup::backup_overview,
            backup::backup_save_job,
            backup::backup_delete_job,
            backup::backup_run,
            backup::timeshift_snapshots,
            backup::timeshift_action,
            automation::auto_list,
            automation::auto_save,
            automation::auto_delete,
            automation::auto_run_now,
            automation::notifications_list,
            automation::notifications_mark_read,
            automation::notifications_clear,
            automation::notifications_test,
            personalization::pers_settings,
            personalization::pers_set,
            personalization::pers_wallpapers,
            personalization::pers_wallpaper_preview,
            personalization::pers_set_wallpaper,
            personalization::pers_displays,
            personalization::pers_set_display,
            personalization::pers_set_scale,
            personalization::pers_shortcuts,
            personalization::pers_set_shortcut,
            personalization::pers_launch,
            utilities::clip_list,
            utilities::clip_copy,
            utilities::clip_pin,
            utilities::clip_delete,
            utilities::clip_set_excluded,
            utilities::capture_tools,
            utilities::shot_take,
            utilities::shot_list,
            utilities::record_start,
            utilities::record_stop,
            utilities::record_status,
            utilities::qr_make,
            utilities::notes_list,
            utilities::notes_save,
            utilities::notes_delete,
            utilities::focus_status,
            utilities::focus_toggle,
            utilities::workspaces_list,
            utilities::workspace_switch,
            utilities::recent_list,
            utilities::notify_now,
            commands::trash_list,
            commands::trash_restore,
            commands::trash_delete,
            commands::trash_empty,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Deck");
}

/// Reads every system source against the real machine. Run with:
/// `cargo test live_smoke -- --ignored --nocapture`
#[cfg(test)]
mod live {
    #[test]
    #[ignore]
    fn live_smoke() {
        let t = std::time::Instant::now();
        macro_rules! show {
            ($name:expr, $e:expr) => {{
                let s = std::time::Instant::now();
                match $e {
                    Ok(v) => println!("{:<22} ok   {:>6} items  {:>5} ms", $name, v, s.elapsed().as_millis()),
                    Err(e) => println!("{:<22} ERR  {e}", $name),
                }
            }};
        }
        show!("apt installed", crate::packages::apt_installed().map(|v| v.len()));
        show!("flatpak", crate::packages::flatpak_installed().map(|v| v.len()));
        show!("snap", crate::packages::snap_installed().map(|v| v.len()));
        show!("desktop apps", Ok::<_, String>(crate::packages::desktop_apps().len()));
        show!("apt history", Ok::<_, String>(crate::packages::history().len()));
        show!("repositories", Ok::<_, String>(crate::packages::repositories().len()));
        show!("orphans", crate::packages::orphans().map(|v| v.len()));
        show!("updates", crate::packages::updates().map(|v| v.len()));
        show!("services", crate::services::list(false).map(|v| v.len()));
        show!("user services", crate::services::list(true).map(|v| v.len()));
        show!("timers", crate::services::timers(false).map(|v| v.len()));
        show!("boot blame", crate::services::boot().map(|b| b.blame.len()));
        show!("autostart", Ok::<_, String>(crate::services::autostart().len()));
        show!("cron", Ok::<_, String>(crate::services::cron_jobs().len()));
        let hw = crate::hardware::collect();
        show!("hw pci/usb/displays", Ok::<_, String>(hw.pci.len() * 10000 + hw.usb.len() * 100 + hw.displays.len()));
        show!("power profiles", Ok::<_, String>(crate::power::info().profiles.map(|p| p.len()).unwrap_or(0)));
        show!("drives", crate::storage::drives().map(|v| v.len()));
        show!("cleanup", Ok::<_, String>(crate::cleanup::categories().len()));
        show!("sockets", Ok::<_, String>(crate::sockets::all().len()));
        show!("net overview", crate::network::overview().map(|o| o.interfaces.len()));
        show!("bluetooth", crate::network::bluetooth().map(|b| b.devices.len()));
        let a = crate::security::audit();
        show!("audit findings", Ok::<_, String>(a.len()));
        for x in &a { println!("   [{}] {} ({} evidence)", x.severity, x.title, x.evidence.len()); }
        show!("toolchains", Ok::<_, String>(crate::developer::toolchains().iter().filter(|t| t.version.is_some()).count()));
        show!("venvs", Ok::<_, String>(crate::developer::venvs().len()));
        show!("servers", Ok::<_, String>(crate::developer::local_servers().len()));
        show!("repos", Ok::<_, String>(crate::developer::repos(false).len()));
        show!("ssh keys", Ok::<_, String>(crate::developer::ssh_keys().len()));
        let d = crate::developer::docker();
        show!("docker containers", if d.available { Ok(d.containers.len()) } else { Err(d.error.unwrap_or_default()) });
        show!("databases", Ok::<_, String>(crate::developer::databases().iter().filter(|x| x.listening || x.unit.is_some()).count()));
        show!("sqlite files", Ok::<_, String>(crate::developer::sqlite_files().len()));
        show!("journal", crate::logs::query(&crate::logs::LogQuery { source: "all".into(), limit: Some(200), ..Default::default() }).map(|v| v.len()));
        show!("journal errors", crate::logs::query(&crate::logs::LogQuery { source: "all".into(), priority: Some(3), boot: Some(0), limit: Some(500), ..Default::default() }).map(|v| v.len()));
        show!("boots", Ok::<_, String>(crate::logs::boots().len()));
        show!("log files", Ok::<_, String>(crate::logs::log_files().len()));
        for x in crate::logs::health(&[]) { println!("   health(empty): {}", x.title); }
        let ps = crate::personalization::settings();
        show!("desktop settings", Ok::<_, String>(ps.len()));
        for x in &ps { println!("   {} = {} ({} options)", x.id, x.value, x.options.len()); }
        let d = crate::personalization::displays();
        show!("displays", Ok::<_, String>(d.outputs.iter().filter(|o| o.connected).count()));
        show!("wallpapers", Ok::<_, String>(crate::personalization::wallpapers().available.len()));
        show!("shortcuts", Ok::<_, String>(crate::personalization::shortcuts().len()));
        show!("workspaces", crate::utilities::workspaces().map(|w| { for x in &w { println!("   ws {} {} {} windows", x.index, x.name, x.windows.len()); } w.len() }));
        show!("history files", Ok::<_, String>(crate::security::history_files().len()));
        show!("devices in use", Ok::<_, String>(crate::security::devices_in_use().len()));
        println!("total {} ms", t.elapsed().as_millis());
        println!("{:?}", crate::power::info());
        println!("{:?}", crate::services::boot().map(|b| (b.summary, b.blame.into_iter().take(3).collect::<Vec<_>>())));
    }
}
