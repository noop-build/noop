#![cfg_attr(target_family = "wasm", no_main)]

use std::rc::Rc;

use gpui::{App, Application, Bounds, WindowBounds, WindowOptions, point, prelude::*, px, size};
use gpui_component::Root;
use noop_client::host::Host;
use noop_ui::NoopApp;

gpui::actions!(noop_native, [Quit]);

/// The macOS app menu: Quit (⌘Q) and the standard Edit items, as Electron's default menu has.
/// Quitting, like closing the window, exits 0 and Desktop shows its classic window again.
#[cfg(not(target_family = "wasm"))]
fn install_app_menu(cx: &mut App) {
    use gpui::{Menu, MenuItem, OsAction};
    use gpui_component::input::{Copy, Cut, Paste, Redo, SelectAll, Undo};
    cx.on_action(|_: &Quit, cx| cx.quit());
    cx.bind_keys([gpui::KeyBinding::new("cmd-q", Quit, None)]);
    cx.set_menus([
        Menu::new(noop_ui::APP_TITLE).items([MenuItem::action("Quit", Quit)]),
        Menu::new("Edit").items([
            MenuItem::os_action("Undo", Undo, OsAction::Undo),
            MenuItem::os_action("Redo", Redo, OsAction::Redo),
            MenuItem::separator(),
            MenuItem::os_action("Cut", Cut, OsAction::Cut),
            MenuItem::os_action("Copy", Copy, OsAction::Copy),
            MenuItem::os_action("Paste", Paste, OsAction::Paste),
            MenuItem::os_action("Select All", SelectAll, OsAction::SelectAll),
        ]),
    ]);
    // One window: closing it ends the process (exit 0), so Desktop is never left without a window.
    cx.on_window_closed(|cx, _| cx.quit()).detach();
}

fn run(app: Application, host: Rc<dyn Host>, launch_thread: Option<String>) {
    app.run(move |cx: &mut App| {
        noop_ui::init(cx);
        #[cfg(not(target_family = "wasm"))]
        install_app_menu(cx);
        // The platform created its canvas before launching; size it to the viewport.
        #[cfg(target_family = "wasm")]
        noop_ui::js_host::fit_canvas_to_viewport();
        let bounds = Bounds::centered(None, size(px(1200.), px(900.)), cx);
        cx.open_window(
            WindowOptions {
                window_bounds: Some(WindowBounds::Windowed(bounds)),
                // Desktop's `titleBarStyle: 'hiddenInset'`: no title strip, the traffic lights over
                // the sidebar's top (`sidebar-titlebar-drag`).
                titlebar: Some(gpui::TitlebarOptions {
                    title: Some(noop_ui::APP_TITLE.into()),
                    appears_transparent: true,
                    traffic_light_position: Some(point(px(16.), px(12.))),
                }),
                ..Default::default()
            },
            move |window, cx| {
                let view = cx.new(|cx| {
                    let mut app = NoopApp::new(host, window, cx);
                    app.launch_thread = launch_thread;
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

/// `noop_native [--socket PATH] [--desktop-socket PATH] [--thread ID]`. Without `--socket`, the daemon of `$NOOP_HOME`
/// (default `~/.noop`). The daemon must already be running (`noop app-server start`).
#[cfg(not(target_family = "wasm"))]
fn main() -> anyhow::Result<()> {
    let mut args = std::env::args().skip(1);
    let (mut socket, mut desktop_socket, mut thread) = (None, None, None);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--socket" => socket = args.next().map(std::path::PathBuf::from),
            // Electron main's bridge (`native-ui-bridge.ts`), passed by Desktop's launcher.
            "--desktop-socket" => desktop_socket = args.next().map(std::path::PathBuf::from),
            // The classic UI's selected chat, opened first.
            "--thread" => thread = args.next(),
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
    run(gpui_platform::application().with_assets(noop_ui::assets::AppAssets), Rc::new(host), thread);
    Ok(())
}

/// Browser entry: `mount(host)` with a `NoopNativeHost` (web/noop-native-host.d.ts).
/// The app draws on a full-page canvas appended to `<body>`.
#[cfg(target_family = "wasm")]
#[wasm_bindgen::prelude::wasm_bindgen]
pub fn mount(host: noop_ui::js_host::NoopNativeHost) {
    noop_ui::js_host::mount(host, |app, host| run(app, host, None));
}
