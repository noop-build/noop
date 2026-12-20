//! Desktop transport: the daemon's unix socket, one JSON-RPC message per line.

use std::{
    io::{BufRead, BufReader, Write},
    os::unix::net::UnixStream,
    path::{Path, PathBuf},
    sync::Mutex,
};

use anyhow::{Context as _, Result};
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::{Incoming, Transport};

pub struct UnixSocketTransport {
    writer: Mutex<UnixStream>,
}

impl UnixSocketTransport {
    /// Connects and starts a reader thread that hands each line to `incoming`.
    pub fn connect(path: &Path, incoming: Incoming) -> Result<Self> {
        let stream = UnixStream::connect(path)
            .with_context(|| format!("no noop app-server is listening on {}", path.display()))?;
        let reader = stream.try_clone()?;
        std::thread::Builder::new().name("noop-client-reader".into()).spawn(move || {
            for line in BufReader::new(reader).lines() {
                let Ok(line) = line else { break };
                if line.trim().is_empty() {
                    continue;
                }
                match serde_json::from_str::<Value>(&line) {
                    Ok(message) => incoming(Some(message)),
                    Err(error) => eprintln!("noop_client: dropping a line that is not JSON: {error}"),
                }
            }
            incoming(None);
        })?;
        Ok(Self { writer: Mutex::new(stream) })
    }
}

impl Transport for UnixSocketTransport {
    fn send(&self, message: &Value) -> Result<()> {
        let mut line = serde_json::to_vec(message)?;
        line.push(b'\n');
        self.writer.lock().unwrap().write_all(&line)?;
        Ok(())
    }
}

/// The daemon socket for a NOOP_HOME, as `packages/desktop/src/core/noop-home.ts`
/// names it: `~/.noop/run/app-server-<first 16 hex of sha256(resolved NOOP_HOME)>.sock`.
/// `noop_home` None means the default `~/.noop`.
pub fn socket_path_for_noop_home(noop_home: Option<&Path>) -> Result<PathBuf> {
    let home = PathBuf::from(std::env::var_os("HOME").context("HOME is not set")?);
    let root = match noop_home {
        Some(path) => std::path::absolute(path)?,
        None => home.join(".noop"),
    };
    let digest = Sha256::digest(root.to_string_lossy().as_bytes());
    let hash: String = digest.iter().take(8).map(|b| format!("{b:02x}")).collect();
    Ok(home.join(".noop").join("run").join(format!("app-server-{hash}.sock")))
}
