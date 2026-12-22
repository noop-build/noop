//! Links and remote images. Desktop has no HTTP stack of its own: the transcript's `http(s)`
//! images (which the TS UI loads with `<img>`) are fetched with the system `curl`, as GPUI's
//! image loader asks its app `HttpClient` for them. In the browser GPUI uses `fetch`.

pub use noop_ui::links::{UrlSink, file_url_path, open_url, reveal_path};

/// The desktop app's HTTP client for images (the browser's is set in `js_host::mount`).
#[cfg(not(target_family = "wasm"))]
pub fn install_http_client(cx: &mut gpui::App) {
    cx.set_http_client(std::sync::Arc::new(curl::CurlHttpClient));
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
