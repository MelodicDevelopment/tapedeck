mod auth;
mod dns;
mod library;
mod media;
mod playlist_export;
mod sync;
mod youtube;

use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    webview::WebviewWindowBuilder,
    Emitter, Manager, WebviewUrl,
};

#[cfg(not(debug_assertions))]
const DESKTOP_ORIGIN_PORT: u16 = 14_321;

/// Pulls a video id out of a youtube.com/youtu.be watch URL — the shape the
/// embedded player's own "More videos" overlay and end-screen suggestions
/// link to when clicked. Anything else (channel pages, playlists, other
/// domains entirely) returns `None` so the caller falls back to opening the
/// user's real browser instead.
fn youtube_video_id(url: &tauri::Url) -> Option<String> {
    // Exact match after stripping known prefixes, not `ends_with` — a naive
    // suffix check would also treat e.g. "notyoutube.com" as YouTube.
    let host = url
        .host_str()?
        .trim_start_matches("www.")
        .trim_start_matches("m.");
    if host == "youtu.be" {
        return url
            .path_segments()?
            .next()
            .filter(|id| !id.is_empty())
            .map(str::to_owned);
    }
    if host == "youtube.com" {
        if url.path() == "/watch" {
            return url
                .query_pairs()
                .find(|(key, _)| key == "v")
                .map(|(_, value)| value.into_owned());
        }
        if let Some(id) = url.path().strip_prefix("/shorts/") {
            return (!id.is_empty()).then(|| id.to_owned());
        }
    }
    None
}

/// Opens a web URL in the user's default browser. Only http(s) is allowed so
/// the frontend can't be tricked into launching arbitrary local schemes.
#[tauri::command]
fn open_external(url: String) -> Result<(), String> {
    let parsed = tauri::Url::parse(&url).map_err(|error| error.to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("Only web links can be opened externally.".to_owned());
    }
    open::that_detached(parsed.as_str()).map_err(|error| error.to_string())
}

/// A webview configuration that lets page content (the embedded YouTube
/// player) take an element fullscreen. `None` off the main thread or on a
/// macOS too old to have the setting (pre-12.3), where the webview is built
/// with its defaults instead.
#[cfg(target_os = "macos")]
fn fullscreen_configuration() -> Option<objc2::rc::Retained<objc2_web_kit::WKWebViewConfiguration>>
{
    use objc2::runtime::NSObjectProtocol;

    let main_thread = objc2::MainThreadMarker::new()?;
    // Safety: plain WebKit object construction and a property setter, on the
    // main thread, guarded by a selector check for older systems.
    unsafe {
        let configuration = objc2_web_kit::WKWebViewConfiguration::new(main_thread);
        let preferences = configuration.preferences();
        if !preferences.respondsToSelector(objc2::sel!(setElementFullscreenEnabled:)) {
            return None;
        }
        preferences.setElementFullscreenEnabled(true);
        Some(configuration)
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_single_instance::init(
            |app, _arguments, _working_directory| {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.unminimize();
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            },
        ));

    #[cfg(not(debug_assertions))]
    let builder = builder.plugin(tauri_plugin_localhost::Builder::new(DESKTOP_ORIGIN_PORT).build());

    builder
        .manage(auth::AppState::new())
        .manage(media::MediaState::new())
        .invoke_handler(tauri::generate_handler![
            auth::google_auth_status,
            auth::sign_in_with_google,
            auth::sign_out_google,
            auth::grant_youtube_access,
            playlist_export::create_youtube_playlist,
            youtube::resolve_youtube_source,
            youtube::resolve_video,
            youtube::search_youtube,
            youtube::youtube_mix,
            media::media_set_metadata,
            media::media_set_playback,
            library::load_library,
            library::save_library,
            library::export_library,
            sync::drive_download_library,
            sync::drive_upload_library,
            sync::drive_touch_device,
            open_external,
        ])
        .setup(|app| {
            #[cfg(debug_assertions)]
            let url = WebviewUrl::External(
                "http://127.0.0.1:5173/?desktop=1"
                    .parse()
                    .expect("valid Tapedeck development URL"),
            );

            #[cfg(not(debug_assertions))]
            let url = WebviewUrl::External(
                format!("http://localhost:{DESKTOP_ORIGIN_PORT}/?desktop=1")
                    .parse()
                    .expect("valid Tapedeck desktop URL"),
            );

            let app_handle = app.handle().clone();
            let window_builder = WebviewWindowBuilder::new(app, "main", url)
                .title("Tapedeck")
                .inner_size(1280.0, 800.0)
                .min_inner_size(720.0, 640.0)
                .center()
                // macOS's native title bar is already minimal and matches
                // the app's own chrome; Windows' default title bar looks
                // dated next to Tapedeck's dark UI, so replace it there with
                // a custom in-page title bar (see TitleBar.tsx) drawn to
                // match.
                .decorations(!cfg!(target_os = "windows"))
                // Tapedeck usually sits in the background while it plays, so
                // the click that brings it forward is often aimed at a
                // transport button. macOS swallows that first click by
                // default (it only focuses the window); let it through.
                .accept_first_mouse(true)
                // The embedded YouTube player (and Tapedeck's own "watch on
                // YouTube" links) open external pages via `window.open`
                // (target=_blank). Any youtube.com/youtu.be video URL is
                // handed to the frontend, which knows what's on screen and
                // decides: a related-video click inside the player (its
                // "More videos" overlay, end screens) plays inline, while the
                // player's "Watch on YouTube" logo/title and Tapedeck's own
                // links open the user's real browser via `open_external`.
                // Any other destination (channel pages, fully external
                // sites) opens in the browser directly.
                .on_new_window(move |url, _features| {
                    if youtube_video_id(&url).is_some() {
                        let _ = app_handle.emit("tapedeck://youtube-link", url.to_string());
                    } else {
                        let _ = open::that_detached(url.as_str());
                    }
                    tauri::webview::NewWindowResponse::Deny
                });

            // WKWebView ships with the Fullscreen API switched off, which
            // leaves the YouTube player's fullscreen button dead. WebView2
            // and WebKitGTK allow it out of the box.
            #[cfg(target_os = "macos")]
            let window_builder = match fullscreen_configuration() {
                Some(configuration) => window_builder.with_webview_configuration(configuration),
                None => window_builder,
            };

            let window = window_builder.build()?;

            media::init(app.handle(), &window)?;

            // Closing the window hides it so playback continues in the
            // background (standard macOS music-app behavior). On macOS the
            // dock icon brings it back and Cmd+Q still quits for real; on
            // Windows/Linux there's no dock, so the tray icon below is the
            // only way to reopen or fully quit once the window is hidden.
            let close_target = window.clone();
            window.on_window_event(move |event| {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = close_target.hide();
                }
            });

            let show_item = MenuItem::with_id(app, "show", "Show Tapedeck", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "Quit Tapedeck", true, None::<&str>)?;
            let tray_menu = Menu::with_items(app, &[&show_item, &quit_item])?;

            // macOS menu bar icons are conventionally a small monochrome
            // "template" glyph that the system tints/inverts for light/dark
            // mode and highlight state; a full-color icon there looks like a
            // foreign object next to every other menu bar item. Windows and
            // Linux trays are conventionally full color, so they keep using
            // the app's regular bundle icon.
            #[cfg(target_os = "macos")]
            let tray_icon = tauri::image::Image::from_bytes(include_bytes!(
                "../icons/tray-icon-mac-template.png"
            ))?;
            #[cfg(not(target_os = "macos"))]
            let tray_icon = app
                .default_window_icon()
                .expect("bundle icon configured in tauri.conf.json")
                .clone();

            TrayIconBuilder::new()
                .icon(tray_icon)
                .icon_as_template(true)
                .tooltip("Tapedeck")
                .menu(&tray_menu)
                // macOS convention: any click on a menu bar item opens its
                // menu. Windows/Linux convention: left click restores the
                // app (handled below), right click opens the menu.
                .show_menu_on_left_click(cfg!(target_os = "macos"))
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "show" => {
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = window.unminimize();
                            let _ = window.show();
                            let _ = window.set_focus();
                        }
                    }
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        let app = tray.app_handle();
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = window.unminimize();
                            let _ = window.show();
                            let _ = window.set_focus();
                        }
                    }
                })
                .build(app)?;

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while running Tapedeck")
        .run(|app, event| {
            // Clicking the dock icon re-shows the hidden window.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = event {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.unminimize();
                    let _ = window.set_focus();
                }
            }
            let _ = (&app, &event);
        });
}

#[cfg(test)]
mod tests {
    use super::youtube_video_id;

    fn id(url: &str) -> Option<String> {
        youtube_video_id(&url.parse().unwrap())
    }

    #[test]
    fn extracts_the_id_from_a_watch_url() {
        assert_eq!(
            id("https://www.youtube.com/watch?v=dQw4w9WgXcQ"),
            Some("dQw4w9WgXcQ".to_owned())
        );
    }

    #[test]
    fn extracts_the_id_from_a_watch_url_with_extra_query_params() {
        assert_eq!(
            id("https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL123&index=4"),
            Some("dQw4w9WgXcQ".to_owned()),
        );
    }

    #[test]
    fn extracts_the_id_from_a_bare_youtube_com_host_without_www() {
        assert_eq!(
            id("https://youtube.com/watch?v=dQw4w9WgXcQ"),
            Some("dQw4w9WgXcQ".to_owned())
        );
    }

    #[test]
    fn extracts_the_id_from_a_youtu_be_short_link() {
        assert_eq!(
            id("https://youtu.be/dQw4w9WgXcQ"),
            Some("dQw4w9WgXcQ".to_owned())
        );
    }

    #[test]
    fn extracts_the_id_from_a_youtu_be_short_link_with_query_params() {
        assert_eq!(
            id("https://youtu.be/dQw4w9WgXcQ?t=30"),
            Some("dQw4w9WgXcQ".to_owned())
        );
    }

    #[test]
    fn extracts_the_id_from_a_shorts_url() {
        assert_eq!(
            id("https://www.youtube.com/shorts/dQw4w9WgXcQ"),
            Some("dQw4w9WgXcQ".to_owned())
        );
    }

    #[test]
    fn ignores_a_channel_url() {
        assert_eq!(id("https://www.youtube.com/@lofihiphopmusic"), None);
    }

    #[test]
    fn ignores_a_watch_url_missing_the_v_param() {
        assert_eq!(id("https://www.youtube.com/watch?list=PL123"), None);
    }

    #[test]
    fn ignores_an_empty_youtu_be_path() {
        assert_eq!(id("https://youtu.be/"), None);
    }

    #[test]
    fn ignores_a_fully_external_domain() {
        assert_eq!(id("https://example.com/watch?v=dQw4w9WgXcQ"), None);
    }

    #[test]
    fn ignores_a_lookalike_domain() {
        assert_eq!(id("https://notyoutube.com/watch?v=dQw4w9WgXcQ"), None);
        assert_eq!(id("https://evilyoutube.com/watch?v=dQw4w9WgXcQ"), None);
    }

    #[test]
    fn extracts_the_id_from_the_mobile_subdomain() {
        assert_eq!(
            id("https://m.youtube.com/watch?v=dQw4w9WgXcQ"),
            Some("dQw4w9WgXcQ".to_owned())
        );
    }
}
