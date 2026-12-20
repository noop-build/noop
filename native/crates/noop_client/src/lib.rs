//! A small client for the `noop app-server` daemon: JSON-RPC 2.0 over a
//! message transport (the daemon's unix socket, JSONL: [`UnixSocketTransport`]),
//! and the [`host::Host`] abstraction the UI runs on.

pub mod host;
pub mod protocol;
pub mod recap;
pub mod summary;
#[cfg(unix)]
mod unix;

use std::{
    collections::HashMap,
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicU64, Ordering},
    },
};

use anyhow::{Context as _, Result, anyhow};
use serde_json::{Value, json};

use protocol::Thread;
#[cfg(unix)]
pub use unix::{UnixSocketTransport, socket_path_for_noop_home};

/// Writes JSON-RPC messages to the daemon. The transport hands every message
/// it receives to the [`Incoming`] sink it was created with, and `None` once
/// the connection is gone.
pub trait Transport: Send + Sync {
    fn send(&self, message: &Value) -> Result<()>;
}

pub type Incoming = Box<dyn Fn(Option<Value>) + Send + Sync>;

/// A notification from the daemon (`events/watch-batch`, `thread/started`, ...).
#[derive(Clone, Debug)]
pub struct Notification {
    pub method: String,
    pub params: Value,
}

type Reply = async_channel::Sender<Result<Value>>;

struct Shared {
    transport: OnceLock<Box<dyn Transport>>,
    next_id: AtomicU64,
    pending: Mutex<HashMap<u64, Reply>>,
    notifications: async_channel::Sender<Notification>,
}

impl Shared {
    fn receive(&self, message: Option<Value>) {
        let Some(message) = message else {
            for (_, reply) in self.pending.lock().unwrap().drain() {
                let _ = reply.try_send(Err(anyhow!("App Server connection closed.")));
            }
            self.notifications.close();
            return;
        };
        if let Some(method) = message.get("method").and_then(Value::as_str) {
            if let Some(id) = message.get("id") {
                // The daemon only asks Desktop main (Vault); this client takes no requests.
                if let Some(transport) = self.transport.get() {
                    let _ = transport.send(&json!({
                        "jsonrpc": "2.0", "id": id,
                        "error": { "code": "invalid_request", "message": "Clients take no requests." }
                    }));
                }
                return;
            }
            let params = message.get("params").cloned().unwrap_or(Value::Null);
            let _ = self.notifications.try_send(Notification { method: method.to_string(), params });
            return;
        }
        let Some(id) = message.get("id").and_then(Value::as_u64) else { return };
        let Some(reply) = self.pending.lock().unwrap().remove(&id) else { return };
        let result = match message.get("error") {
            Some(error) => Err(anyhow!(
                "{}",
                error.get("message").and_then(Value::as_str).unwrap_or("JSON-RPC error")
            )),
            None => Ok(message.get("result").cloned().unwrap_or(Value::Null)),
        };
        let _ = reply.try_send(result);
    }
}

/// A JSON-RPC peer of the daemon. Cheap to clone; all clones share one connection.
#[derive(Clone)]
pub struct Client {
    shared: Arc<Shared>,
}

impl Client {
    /// Builds a client on the transport `connect` returns; notifications arrive on the receiver.
    pub fn new<T: Transport + 'static>(
        connect: impl FnOnce(Incoming) -> Result<T>,
    ) -> Result<(Self, async_channel::Receiver<Notification>)> {
        let (tx, rx) = async_channel::unbounded();
        let shared = Arc::new(Shared {
            transport: OnceLock::new(),
            next_id: AtomicU64::new(1),
            pending: Mutex::new(HashMap::new()),
            notifications: tx,
        });
        let sink = shared.clone();
        let transport = connect(Box::new(move |message| sink.receive(message)))?;
        let _ = shared.transport.set(Box::new(transport));
        Ok((Self { shared }, rx))
    }

    #[cfg(unix)]
    pub fn connect_unix(
        path: &std::path::Path,
    ) -> Result<(Self, async_channel::Receiver<Notification>)> {
        Self::new(|incoming| UnixSocketTransport::connect(path, incoming))
    }

    fn transport(&self) -> &dyn Transport {
        self.shared.transport.get().expect("transport is set in Client::new").as_ref()
    }

    /// Sends a request now; the receiver yields its reply.
    fn begin(&self, method: &str, params: Value) -> Result<async_channel::Receiver<Result<Value>>> {
        let id = self.shared.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = async_channel::bounded(1);
        self.shared.pending.lock().unwrap().insert(id, tx);
        let sent = self
            .transport()
            .send(&json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }));
        if let Err(error) = sent {
            self.shared.pending.lock().unwrap().remove(&id);
            return Err(error);
        }
        Ok(rx)
    }

    async fn finish(method: &str, rx: async_channel::Receiver<Result<Value>>) -> Result<Value> {
        rx.recv()
            .await
            .map_err(|_| anyhow!("App Server connection closed."))?
            .with_context(|| format!("{method} failed"))
    }

    pub async fn request(&self, method: &str, params: Value) -> Result<Value> {
        Self::finish(method, self.begin(method, params)?).await
    }

    pub fn notify(&self, method: &str, params: Value) -> Result<()> {
        self.transport().send(&json!({ "jsonrpc": "2.0", "method": method, "params": params }))
    }

    /// Agent Protocol handshake: `initialize`, then the `initialized` notification.
    pub async fn initialize(&self) -> Result<()> {
        self.request(
            "initialize",
            json!({
                "protocolVersion": "1",
                "clientInfo": { "name": "noop-native", "title": "Noop (native, experimental)", "version": "0.1.0" }
            }),
        )
        .await?;
        self.notify("initialized", json!({}))
    }

    /// `thread/list`: the ids of every thread.
    pub async fn list_thread_ids(&self) -> Result<Vec<String>> {
        let result = self.request("thread/list", json!({})).await?;
        Ok(result["threads"]
            .as_array()
            .map(|threads| {
                threads
                    .iter()
                    .filter_map(|t| t["threadId"].as_str().map(str::to_string))
                    .collect()
            })
            .unwrap_or_default())
    }

    /// `thread/read` for every id, at most `in_flight` at a time. The App Server
    /// serves requests one at a time behind a queue shared by every client, so
    /// the TS UI keeps 8 in flight rather than sending them all (useUnifiedAgentChat).
    pub async fn read_threads(&self, ids: &[String], in_flight: usize) -> Result<Vec<Thread>> {
        let mut pending = std::collections::VecDeque::new();
        let mut next = ids.iter();
        let mut threads = Vec::with_capacity(ids.len());
        loop {
            while pending.len() < in_flight {
                let Some(id) = next.next() else { break };
                pending.push_back(self.begin("thread/read", json!({ "threadId": id }))?);
            }
            let Some(rx) = pending.pop_front() else { break };
            let mut result = Self::finish("thread/read", rx).await?;
            threads.push(serde_json::from_value(result["thread"].take())?);
        }
        Ok(threads)
    }

    /// Sends a request and does not wait for its reply.
    pub fn send_request(&self, method: &str, params: Value) -> Result<()> {
        self.begin(method, params).map(drop)
    }
}
