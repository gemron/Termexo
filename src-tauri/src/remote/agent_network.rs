//! A separate sealed connection for a desktop's temporary Agent proxy.
//! The window id binds lifetimes, not permissions. Both sockets authenticate independently.
mod host;
#[cfg(feature = "desktop")]
pub(crate) mod proxy;
#[cfg(all(test, feature = "desktop"))]
mod tests;
mod wire;

pub(crate) use host::Registry;
pub(crate) use wire::Link;

use serde::{Deserialize, Serialize};
use std::time::Duration;
use tokio::io::DuplexStream;
use tokio_util::compat::{Compat, TokioAsyncReadCompatExt};

pub(crate) const CLIENT: &str = "termexo-agent-network-v1";
const MAX_STREAMS: usize = 32;
const HANDSHAKE: Duration = Duration::from_secs(12);
const COMMAND: &str = "share_agent_network";

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Offer {
    window: String,
    password: String,
}

#[derive(Serialize, Deserialize, PartialEq, Debug)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum Reply {
    Started,
    Busy,
    WindowClosed,
    Failed,
}

fn valid_id(value: &str) -> bool {
    value.len() == 24
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn multiplexer(io: DuplexStream, mode: yamux::Mode) -> yamux::Connection<Compat<DuplexStream>> {
    let mut config = yamux::Config::default();
    config.set_max_num_streams(MAX_STREAMS);
    config.set_max_connection_receive_window(Some(16 * 1024 * 1024));
    yamux::Connection::new(io.compat(), config, mode)
}
