//! The browser [`Host`]: a thin wrapper around the JS object the page passes to
//! `mount`. Its interface is `web/noop-native-host.d.ts`. Values cross the
//! boundary as plain JS objects (structured, not JSON strings); this side
//! converts them with `JSON.stringify` / `JSON.parse`.

use anyhow::{Result, anyhow};
use gpui::App;
use noop_client::host::{
    Capabilities, EventBatch, Host, LocalFuture, SidebarData, ThreadWatch, WatchUpdate,
};
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use wasm_bindgen::{JsCast as _, prelude::*};
use wasm_bindgen_futures::JsFuture;

use crate::NoopApp;

#[wasm_bindgen]
extern "C" {
    /// `NoopNativeHost` in `noop-native-host.d.ts`.
    pub type NoopNativeHost;

    #[wasm_bindgen(method, catch)]
    fn request(this: &NoopNativeHost, method: &str, params: JsValue) -> Result<js_sys::Promise, JsValue>;

    #[wasm_bindgen(method, js_name = watchThread)]
    fn watch_thread(
        this: &NoopNativeHost,
        thread_id: &str,
        cursor: JsValue,
        on_batch: &js_sys::Function,
        on_end: &js_sys::Function,
    ) -> js_sys::Function;

    #[wasm_bindgen(method, catch, js_name = loadSidebar)]
    fn load_sidebar(this: &NoopNativeHost) -> Result<js_sys::Promise, JsValue>;

    #[wasm_bindgen(method, js_name = switchToClassic)]
    fn switch_to_classic(this: &NoopNativeHost);

    #[wasm_bindgen(method, getter)]
    fn capabilities(this: &NoopNativeHost) -> JsValue;
}

pub struct JsHost {
    js: NoopNativeHost,
}

impl JsHost {
    pub fn new(js: NoopNativeHost) -> Self {
        Self { js }
    }

    /// An optional member of the host object (undefined when absent).
    fn member(&self, name: &str) -> JsValue {
        js_sys::Reflect::get(self.js.as_ref(), &name.into()).unwrap_or(JsValue::UNDEFINED)
    }
}

fn js_error(error: JsValue) -> anyhow::Error {
    match error.dyn_ref::<js_sys::Error>() {
        Some(error) => anyhow!("{}", String::from(error.message())),
        None => anyhow!("{}", error.as_string().unwrap_or_else(|| format!("{error:?}"))),
    }
}

fn from_js<T: DeserializeOwned>(value: &JsValue) -> Result<T> {
    if value.is_undefined() {
        return Ok(serde_json::from_value(Value::Null)?);
    }
    let text = js_sys::JSON::stringify(value).map_err(js_error)?;
    Ok(serde_json::from_str(&String::from(text))?)
}

fn to_js(value: &Value) -> JsValue {
    js_sys::JSON::parse(&value.to_string()).expect("serde_json output is valid JSON")
}

async fn settle<T: DeserializeOwned>(promise: Result<js_sys::Promise, JsValue>) -> Result<T> {
    let value = JsFuture::from(promise.map_err(js_error)?).await.map_err(js_error)?;
    from_js(&value)
}

impl Host for JsHost {
    fn capabilities(&self) -> Capabilities {
        let mut caps: Capabilities = from_js(&self.js.capabilities()).unwrap_or_default();
        // Both are optional members: a flag without its member counts as off.
        caps.appearance &= self.member("appearance").is_object();
        caps.sidebar_events &= self.member("onSidebarChanged").is_function();
        caps.memory &= self.member("onMemoryEvent").is_function();
        // The editor needs the installed agents, which this contract does not carry.
        caps.bot_edit = false;
        // Desktop only: theme writes go to Desktop's profile file, and the classic settings
        // that need Electron main exist only in Desktop.
        caps.appearance_write = false;
        caps.classic_settings = false;
        // A browser page cannot show a folder in the file manager.
        caps.reveal_path = false;
        // Electron main's bridge exists only in Desktop.
        caps.set_desktop_bridge(false);
        caps
    }

    /// `appearance.theme`, read once at mount.
    fn appearance(&self) -> LocalFuture<Result<Option<String>>> {
        let theme = js_sys::Reflect::get(&self.member("appearance"), &"theme".into()).ok().and_then(|v| v.as_string());
        Box::pin(async move { Ok(theme) })
    }

    /// `onSidebarChanged(cb)`: each call of `cb` is one ping. The subscription lives as long as the page.
    fn sidebar_changes(&self) -> Option<async_channel::Receiver<String>> {
        let subscribe = self.member("onSidebarChanged").dyn_into::<js_sys::Function>().ok()?;
        let (tx, rx) = async_channel::bounded(64);
        let on_change = Closure::<dyn FnMut(JsValue)>::new(move |reason: JsValue| {
            let _ = tx.try_send(reason.as_string().unwrap_or_else(|| "changed".into()));
        });
        subscribe.call1(self.js.as_ref(), on_change.as_ref()).ok()?;
        on_change.forget();
        Some(rx)
    }

    fn memory_events(&self) -> Option<async_channel::Receiver<Value>> {
        let subscribe = self.member("onMemoryEvent").dyn_into::<js_sys::Function>().ok()?;
        let (tx, rx) = async_channel::unbounded();
        let on_event = Closure::<dyn FnMut(JsValue)>::new(move |event: JsValue| {
            if let Ok(event) = from_js::<Value>(&event) {
                let _ = tx.try_send(event);
            }
        });
        subscribe.call1(self.js.as_ref(), on_event.as_ref()).ok()?;
        on_event.forget();
        Some(rx)
    }

    fn request(&self, method: &str, params: Value) -> LocalFuture<Result<Value>> {
        let promise = self.js.request(method, to_js(&params));
        Box::pin(settle(promise))
    }

    fn watch_thread(&self, thread_id: &str, cursor: Option<&str>) -> LocalFuture<Result<ThreadWatch>> {
        let (tx, rx) = async_channel::unbounded();
        let batch_tx = tx.clone();
        let on_batch = Closure::<dyn FnMut(JsValue)>::new(move |batch: JsValue| match from_js::<EventBatch>(&batch) {
            Ok(batch) => {
                let _ = batch_tx.try_send(WatchUpdate::Batch(batch));
            }
            Err(error) => log::error!("noop_native: dropping an event batch it cannot decode: {error:#}"),
        });
        let on_end = Closure::<dyn FnMut(JsValue)>::new(move |reason: JsValue| {
            let reason = reason.as_string().unwrap_or_else(|| "ended".into());
            let _ = tx.try_send(WatchUpdate::Ended(reason));
            tx.close();
        });
        let cursor = cursor.map_or(JsValue::NULL, JsValue::from);
        let stop = self.js.watch_thread(
            thread_id,
            cursor,
            on_batch.as_ref().unchecked_ref(),
            on_end.as_ref().unchecked_ref(),
        );
        Box::pin(async move {
            Ok(ThreadWatch::new(rx, move || {
                let _ = stop.call0(&JsValue::NULL);
                // The host calls neither callback once stop() returned.
                drop((on_batch, on_end));
            }))
        })
    }

    fn load_sidebar(&self) -> LocalFuture<Result<SidebarData>> {
        Box::pin(settle(self.js.load_sidebar()))
    }

    fn switch_to_classic(&self) {
        self.js.switch_to_classic();
    }
}

fn ms_stats(ns: &[u64]) -> Value {
    if ns.is_empty() {
        return json!({ "count": 0 });
    }
    let mut v = ns.to_vec();
    v.sort_unstable();
    let ms = |n: u64| n as f64 / 1e6;
    json!({
        "count": v.len(),
        "meanMs": ms(v.iter().sum::<u64>() / v.len() as u64),
        "p95Ms": ms(v[((v.len() as f64 * 0.95) as usize).min(v.len() - 1)]),
        "maxMs": ms(*v.last().unwrap()),
    })
}

fn bounds_json(bounds: Option<gpui::Bounds<gpui::Pixels>>) -> Value {
    bounds.map_or(Value::Null, |b| {
        json!({
            "x": f32::from(b.origin.x), "y": f32::from(b.origin.y),
            "width": f32::from(b.size.width), "height": f32::from(b.size.height),
        })
    })
}

/// Writes the view's state to `window.__noopNativeStats` (read by the dev harness and tests).
pub fn publish_stats(app: &NoopApp, cx: &App) {
    let mut rows: std::collections::BTreeMap<&str, usize> = Default::default();
    let mut assistant = serde_json::Map::new();
    for item in app.items() {
        *rows.entry(item.kind.as_str()).or_default() += 1;
        if let Some(text) = item.agent_text() {
            assistant.insert(item.item_id.clone(), json!(text.len()));
        }
    }
    // The first command with output, and the turn (list row) that holds it.
    let first_command = app.turns.iter().enumerate().find_map(|(ix, turn)| {
        turn.items.iter().find(|i| i.command_output().is_some_and(|(t, _)| !t.trim().is_empty())).map(|i| (ix, i))
    });
    let (model_bytes, rendered_bytes) = app.assistant_text_bytes(cx);
    let mut sidebar_report = app.sidebar.report();
    sidebar_report["loadMs"] = json!(app.sidebar_load_ms);
    let stats = json!({
        "sidebar": sidebar_report,
        "selected": app.selected,
        "threadOpenMs": app.thread_open_ms,
        "watching": app.watching(),
        "rows": rows,
        "firstCommandRow": first_command.map(|(ix, item)| json!({
            "index": ix,
            "itemId": item.item_id,
            "bounds": bounds_json(app.row_bounds(ix)),
            "expanded": app.transcript_ui.tools.get(&item.item_id).copied().unwrap_or(false),
        })),
        "expandedCount": app.transcript_ui.tools.values().filter(|open| **open).count(),
        "assistantText": { "modelBytes": model_bytes, "renderedBytes": rendered_bytes, "byItem": assistant },
        "watch": {
            "batches": app.watch_stats.batches,
            "events": app.watch_stats.events,
            "eventTypes": app.watch_stats.event_types,
            "applyPerEvent": ms_stats(&app.watch_stats.apply_ns),
            "ended": app.watch_stats.ended,
        },
        "classicButton": bounds_json(app.classic_button_bounds()),
        "capabilities": { "memory": app.caps().memory, "schedules": app.caps().schedules, "reviewRun": app.caps().review_run },
        "statusLine": app.status_line(),
        "composer": {
            "text": app.composer_text(cx),
            "slash": app.slash_matches(cx).iter().map(|c| c.command.clone()).collect::<Vec<_>>(),
            "slashIndex": app.chat.slash_ix,
            "mode": format!("{:?}", app.chat.mode),
            "picker": app.chat.picker.map(|p| format!("{p:?}")),
            "queue": app.chat.queue.len(),
        },
    });
    let _ = js_sys::Reflect::set(&js_sys::global(), &"__noopNativeStats".into(), &to_js(&stats));
}

/// Pins the GPUI canvas to the viewport, whatever the host page's CSS.
///
/// `gpui_platform_web` appends its canvas to `<body>` with inline `width: 100%; height: 100%`.
/// A percentage height resolves only against a parent with a definite height. On a page
/// whose `<body>` has `min-height: 100vh` but no `height` (the web app's shell), it computes
/// to `auto`, and an auto-height canvas takes its height from its intrinsic aspect ratio,
/// i.e. its `width`/`height` attributes. The renderer starts the surface at a square size,
/// so the canvas came out as tall as it is wide (1920x1920 CSS px in a 1920x974 viewport),
/// and every later resize kept that ratio. A fixed-position canvas sizes against the
/// viewport instead; the platform's own ResizeObserver then follows browser resizes, so
/// there is nothing to do per resize here.
pub fn fit_canvas_to_viewport() {
    let Some(document) = web_sys::window().and_then(|w| w.document()) else { return };
    let Ok(Some(canvas)) = document.query_selector("body > canvas:last-of-type") else {
        log::error!("noop_native: no GPUI canvas under <body> to fit to the viewport");
        return;
    };
    let Ok(canvas) = canvas.dyn_into::<web_sys::HtmlElement>() else { return };
    let style = canvas.style();
    for (property, value) in
        [("position", "fixed"), ("left", "0"), ("top", "0"), ("width", "100%"), ("height", "100%")]
    {
        let _ = style.set_property(property, value);
    }
}

/// Opens the app on a full-page canvas (the GPUI web platform appends it to `<body>`).
pub fn mount(host: NoopNativeHost, run: impl FnOnce(gpui::Application, std::rc::Rc<dyn Host>)) {
    use gpui_platform_web::{CanvasFontFallback, WebBackendPreference, WebPlatform};
    gpui_platform::web_init();
    // CJK and emoji the bundled fonts lack come from the browser's system fonts (Canvas 2D).
    let platform =
        WebPlatform::new_with_backend_and_font_fallback(false, WebBackendPreference::Auto, CanvasFontFallback::EmojiAndCjk);
    // Transcript images over http(s) load through the browser's fetch.
    let http = std::sync::Arc::new(platform.fetch_http_client());
    run(
        gpui::Application::with_platform(std::rc::Rc::new(platform)).with_assets(crate::assets::AppAssets).with_http_client(http),
        std::rc::Rc::new(JsHost::new(host)),
    );
}
