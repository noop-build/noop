#![cfg_attr(target_family = "wasm", no_main)]

use std::rc::Rc;

use gpui::{App, Application, Bounds, WindowBounds, WindowOptions, point, prelude::*, px, size};
use gpui_component::Root;
use noop_client::host::Host;
use noop_app::NoopApp;

gpui::actions!(noop_native, [Quit, Hide, HideOthers, ShowAll, Minimize, Zoom, ToggleFullScreen]);

/// The macOS menus Electron's default menu has (Desktop sets none), without what only a web
/// view does (Reload, Developer Tools, page zoom). Quitting, like closing the window, exits 0 and
/// Desktop shows its classic window again.
#[cfg(not(target_family = "wasm"))]
fn install_app_menu(cx: &mut App) {
    use gpui::{Menu, MenuItem, OsAction};
    use gpui_component::input::{Copy, Cut, Paste, Redo, SelectAll, Undo};
    fn with_window(cx: &mut App, f: impl FnOnce(&mut gpui::Window)) {
        if let Some(window) = cx.active_window() {
            let _ = window.update(cx, |_, window, _| f(window));
        }
    }
    cx.on_action(|_: &Quit, cx| cx.quit());
    cx.on_action(|_: &Hide, cx| cx.hide());
    cx.on_action(|_: &HideOthers, cx| cx.hide_other_apps());
    cx.on_action(|_: &ShowAll, cx| cx.unhide_other_apps());
    cx.on_action(|_: &Minimize, cx| with_window(cx, |w| w.minimize_window()));
    cx.on_action(|_: &Zoom, cx| with_window(cx, |w| w.zoom_window()));
    cx.on_action(|_: &ToggleFullScreen, cx| with_window(cx, |w| w.toggle_fullscreen()));
    cx.bind_keys([
        gpui::KeyBinding::new("cmd-q", Quit, None),
        gpui::KeyBinding::new("cmd-h", Hide, None),
        gpui::KeyBinding::new("alt-cmd-h", HideOthers, None),
        gpui::KeyBinding::new("cmd-m", Minimize, None),
        gpui::KeyBinding::new("ctrl-cmd-f", ToggleFullScreen, None),
    ]);
    cx.set_menus([
        Menu::new(noop_app::APP_NAME).items([
            MenuItem::action(format!("Hide {}", noop_app::APP_NAME), Hide),
            MenuItem::action("Hide Others", HideOthers),
            MenuItem::action("Show All", ShowAll),
            MenuItem::separator(),
            MenuItem::action(format!("Quit {}", noop_app::APP_NAME), Quit),
        ]),
        Menu::new("Edit").items([
            MenuItem::os_action("Undo", Undo, OsAction::Undo),
            MenuItem::os_action("Redo", Redo, OsAction::Redo),
            MenuItem::separator(),
            MenuItem::os_action("Cut", Cut, OsAction::Cut),
            MenuItem::os_action("Copy", Copy, OsAction::Copy),
            MenuItem::os_action("Paste", Paste, OsAction::Paste),
            MenuItem::os_action("Select All", SelectAll, OsAction::SelectAll),
        ]),
        Menu::new("View").items([MenuItem::action("Toggle Full Screen", ToggleFullScreen)]),
        Menu::new("Window").items([MenuItem::action("Minimize", Minimize), MenuItem::action("Zoom", Zoom)]),
    ]);
    // One window: closing it ends the process (exit 0), so Desktop is never left without a window.
    cx.on_window_closed(|cx, _| cx.quit()).detach();
}

/// What the classic UI showed when the user switched (`classicUiState` in Desktop's main.ts);
/// each given value wins over the one stored in `native-ui.json`.
#[derive(Default)]
struct Launch {
    thread: Option<String>,
    group: Option<String>,
    left_sidebar_width: Option<f64>,
    right_sidebar_width: Option<f64>,
    right_sidebar_tab: Option<noop_app::right_sidebar_view::Tab>,
    right_sidebar_open: Option<bool>,
}

fn run(app: Application, host: Rc<dyn Host>, launch: Launch) {
    app.run(move |cx: &mut App| {
        noop_app::init(cx);
        #[cfg(not(target_family = "wasm"))]
        install_app_menu(cx);
        // The platform created its canvas before launching; size it to the viewport.
        #[cfg(target_family = "wasm")]
        noop_app::js_host::fit_canvas_to_viewport();
        // Desktop's `BrowserWindow`: 1200 x 820, at least 980 x 680.
        let bounds = Bounds::centered(None, size(px(1200.), px(820.)), cx);
        cx.open_window(
            WindowOptions {
                window_bounds: Some(WindowBounds::Windowed(bounds)),
                window_min_size: Some(size(px(980.), px(680.))),
                // Desktop's `titleBarStyle: 'hiddenInset'`: no title strip, the traffic lights over
                // the sidebar's top (`sidebar-titlebar-drag`).
                titlebar: Some(gpui::TitlebarOptions {
                    title: Some(noop_app::APP_TITLE.into()),
                    appears_transparent: true,
                    traffic_light_position: Some(point(px(16.), px(12.))),
                }),
                ..Default::default()
            },
            move |window, cx| {
                let view = cx.new(|cx| {
                    let mut app = NoopApp::new(host, window, cx);
                    app.launch_thread = launch.thread;
                    app.launch_group = launch.group;
                    if let Some(width) = launch.left_sidebar_width {
                        app.commit_left_width(width, cx);
                    }
                    if let Some(width) = launch.right_sidebar_width {
                        app.commit_right_width(width, cx);
                    }
                    if let Some(tab) = launch.right_sidebar_tab {
                        app.select_right_tab(tab, cx);
                    }
                    if let Some(open) = launch.right_sidebar_open {
                        app.set_right_open(open, cx);
                    }
                    app.start(cx);
                    app
                });
                cx.new(|cx| Root::new(view, window, cx))
            },
        )
        .detach_and_log_err(cx);
        cx.activate(true);
    });
}

/// `noop_native [--socket PATH] [--desktop-socket PATH] [--thread ID] [--group ID] [--left-sidebar-width PX]
/// [--right-sidebar-width PX] [--right-sidebar-tab canvas|browser] [--right-sidebar-open true|false]`. Without `--socket`, the daemon of `$NOOP_HOME`
/// (default `~/.noop`). The daemon must already be running (`noop app-server start`).
#[cfg(not(target_family = "wasm"))]
fn main() -> anyhow::Result<()> {
    let mut args = std::env::args().skip(1);
    let (mut socket, mut desktop_socket, mut launch) = (None, None, Launch::default());
    let number = |value: Option<String>| value.and_then(|v| v.parse::<f64>().ok()).filter(|v| v.is_finite());
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--socket" => socket = args.next().map(std::path::PathBuf::from),
            // Electron main's bridge (`native-ui-bridge.ts`), passed by Desktop's launcher.
            "--desktop-socket" => desktop_socket = args.next().map(std::path::PathBuf::from),
            // The classic UI's selected chat or group and its sidebar layout.
            "--thread" => launch.thread = args.next(),
            "--group" => launch.group = args.next(),
            "--left-sidebar-width" => launch.left_sidebar_width = number(args.next()),
            "--right-sidebar-width" => launch.right_sidebar_width = number(args.next()),
            "--right-sidebar-tab" => {
                use noop_app::right_sidebar_view::Tab;
                launch.right_sidebar_tab = Some(if args.next().as_deref() == Some("browser") { Tab::Browser } else { Tab::Canvas });
            }
            "--right-sidebar-open" => launch.right_sidebar_open = Some(args.next().as_deref() == Some("true")),
            _ => anyhow::bail!("unknown argument {arg}"),
        }
    }
    let socket = match socket {
        Some(path) => path,
        None => {
            let home = std::env::var_os("NOOP_HOME").filter(|v| !v.is_empty()).map(std::path::PathBuf::from);
            noop_client::socket_path_for_noop_home(home.as_deref())?
        }
    };
    // Desktop keeps its theme in this Noop home (`~/.noop` by default).
    let noop_home = std::env::var_os("NOOP_HOME")
        .filter(|v| !v.is_empty())
        .map(std::path::PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| std::path::PathBuf::from(h).join(".noop")));
    let mut host = noop_client::host::DaemonHost::connect(&socket)?;
    if let Some(home) = noop_home {
        host = host.with_noop_home(&home);
    }
    if let Some(path) = desktop_socket {
        host = host.with_desktop_socket(&path)?;
    }
    run(gpui_platform::application().with_assets(noop_app::assets::AppAssets), Rc::new(host), launch);
    Ok(())
}

/// Browser entry: `mount(host)` with a `NoopNativeHost` (web/noop-native-host.d.ts).
/// The app draws on a full-page canvas appended to `<body>`.
#[cfg(target_family = "wasm")]
#[wasm_bindgen::prelude::wasm_bindgen]
pub fn mount(host: noop_app::js_host::NoopNativeHost) {
    noop_app::js_host::mount(host, |app, host| run(app, host, Launch::default()));
}
