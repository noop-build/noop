//! Links and remote images. Desktop has no HTTP stack of its own: the transcript's `http(s)`
//! images (which the TS UI loads with `<img>`) are fetched with the system `curl`, as GPUI's
//! image loader asks its app `HttpClient` for them. In the browser GPUI uses `fetch`.

use std::rc::Rc;

use gpui::App;

/// Where opened links go instead of the browser (the snapshot binary sets it).
pub struct UrlSink(pub Rc<std::cell::RefCell<Vec<String>>>);
impl gpui::Global for UrlSink {}

/// Opens a link the way the TS UI's `<a target="_blank" rel="noopener noreferrer">` does.
pub fn open_url(url: &str, cx: &mut App) {
    if let Some(sink) = cx.try_global::<UrlSink>() {
        sink.0.borrow_mut().push(url.to_string());
        return;
    }
    // GPUI's web `open_url` opens the tab without `noopener`.
    #[cfg(target_family = "wasm")]
    if let Some(window) = web_sys::window() {
        let _ = window.open_with_url_and_target_and_features(url, "_blank", "noopener,noreferrer");
        return;
    }
    cx.open_url(url);
}

/// Shows a folder in Finder ("Reveal in Finder"); the snapshot binary records `reveal:<path>`.
pub fn reveal_path(path: &str, cx: &mut App) {
    if let Some(sink) = cx.try_global::<UrlSink>() {
        sink.0.borrow_mut().push(format!("reveal:{path}"));
        return;
    }
    cx.reveal_path(std::path::Path::new(path));
}

/// The desktop app's HTTP client for images (the browser's is set in `js_host::mount`).
#[cfg(not(target_family = "wasm"))]
pub fn install_http_client(cx: &mut App) {
    cx.set_http_client(std::sync::Arc::new(curl::CurlHttpClient));
}

/// `file:///a%20b.png` → `/a b.png` (`decodeURIComponent(new URL(src).pathname)`).
pub fn file_url_path(src: &str) -> Option<String> {
    let rest = src.strip_prefix("file://")?;
    let path = &rest[rest.find('/')?..];
    let bytes = path.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).unwrap_or("");
            if let Ok(byte) = u8::from_str_radix(hex, 16) {
                out.push(byte);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8(out).ok()
}

#[cfg(not(target_family = "wasm"))]
mod curl {
    use std::{future::Future, pin::Pin};

    use gpui::http_client::{AsyncBody, HttpClient, Request, Response, Url, http::HeaderValue};

    /// GETs with `/usr/bin/curl` (redirects followed, http and https only, 30 s), on a thread.
    pub struct CurlHttpClient;

    impl HttpClient for CurlHttpClient {
        fn user_agent(&self) -> Option<&HeaderValue> {
            None
        }

        fn proxy(&self) -> Option<&Url> {
            None
        }

        fn send(
            &self,
            req: Request<AsyncBody>,
        ) -> Pin<Box<dyn Future<Output = anyhow::Result<Response<AsyncBody>>> + Send + 'static>> {
            let uri = req.uri().to_string();
            let (tx, rx) = async_channel::bounded(1);
            std::thread::spawn(move || {
                let output = std::process::Command::new("curl")
                    .args(["--silent", "--location", "--proto", "=http,https", "--max-time", "30"])
                    .args(["--max-filesize", "33554432", "--write-out", "\n%{http_code}", "--", &uri])
                    .output();
                let _ = tx.send_blocking(output);
            });
            Box::pin(async move {
                let output = rx.recv().await??;
                anyhow::ensure!(output.status.success(), "curl failed ({})", output.status);
                let mut body = output.stdout;
                let split = body.iter().rposition(|b| *b == b'\n').unwrap_or(0);
                let status: u16 = std::str::from_utf8(&body[split..]).unwrap_or("").trim().parse().unwrap_or(0);
                body.truncate(split);
                Ok(Response::builder().status(status).body(AsyncBody::from(body))?)
            })
        }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn file_urls_decode_like_url_pathname() {
        assert_eq!(super::file_url_path("file:///tmp/screen%20shot.png").as_deref(), Some("/tmp/screen shot.png"));
        assert_eq!(super::file_url_path("file:///tmp/a.png").as_deref(), Some("/tmp/a.png"));
        assert_eq!(super::file_url_path("http://x/a.png"), None);
    }
}
