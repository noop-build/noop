#![cfg_attr(target_family = "wasm", no_main)]

use std::rc::Rc;

use gpui::{App, Application, Bounds, WindowBounds, WindowOptions, prelude::*, px, size};
use gpui_component::Root;
use noop_client::host::Host;
use noop_ui::NoopApp;

fn run(app: Application, host: Rc<dyn Host>) {
    app.run(move |cx: &mut App| {
        noop_ui::init(cx);
        // The platform created its canvas before launching; size it to the viewport.
        #[cfg(target_family = "wasm")]
        noop_ui::js_host::fit_canvas_to_viewport();
        let bounds = Bounds::centered(None, size(px(1200.), px(900.)), cx);
        cx.open_window(
            WindowOptions {
                window_bounds: Some(WindowBounds::Windowed(bounds)),
                titlebar: Some(gpui::TitlebarOptions { title: Some(noop_ui::APP_TITLE.into()), ..Default::default() }),
                ..Default::default()
            },
            move |window, cx| {
                let view = cx.new(|cx| {
                    let mut app = NoopApp::new(host, window, cx);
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

/// `noop_native [--socket PATH] [--desktop-socket PATH]`. Without `--socket`, the daemon of `$NOOP_HOME`
/// (default `~/.noop`). The daemon must already be running (`noop app-server start`).
#[cfg(not(target_family = "wasm"))]
fn main() -> anyhow::Result<()> {
    let mut args = std::env::args().skip(1);
    let (mut socket, mut desktop_socket) = (None, None);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--socket" => socket = args.next().map(std::path::PathBuf::from),
            // Electron main's bridge (`native-ui-bridge.ts`), passed by Desktop's launcher.
            "--desktop-socket" => desktop_socket = args.next().map(std::path::PathBuf::from),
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
    run(gpui_platform::application().with_assets(noop_ui::assets::AppAssets), Rc::new(host));
    Ok(())
}

/// Browser entry: `mount(host)` with a `NoopNativeHost` (web/noop-native-host.d.ts).
/// The app draws on a full-page canvas appended to `<body>`.
#[cfg(target_family = "wasm")]
#[wasm_bindgen::prelude::wasm_bindgen]
pub fn mount(host: noop_ui::js_host::NoopNativeHost) {
    noop_ui::js_host::mount(host, run);
}
