#[cfg(feature = "desktop")]
use super::Reply;
use super::{Offer, COMMAND, HANDSHAKE};
use crate::remote::session_crypto::{FrameOpener, FrameSealer, SealedFrame};
use futures_util::{Sink, SinkExt, Stream, StreamExt};
use serde::{Deserialize, Serialize};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt, DuplexStream};
use tokio::time::timeout;

const BLOCK: usize = 32 * 1024;
const HEARTBEAT: Duration = Duration::from_secs(10);
const IDLE: Duration = Duration::from_secs(35);

#[derive(Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
enum Envelope {
    Sealed(SealedFrame),
}

pub(crate) trait Packet: Sized {
    fn from_wire(text: String) -> Self;
    fn payload(&self) -> Result<Option<&[u8]>, ()>;
}

macro_rules! packet {
    ($ty:ty) => {
        impl Packet for $ty {
            fn from_wire(text: String) -> Self {
                Self::Text(text.into())
            }

            fn payload(&self) -> Result<Option<&[u8]>, ()> {
                match self {
                    Self::Text(text) if text.len() <= BLOCK * 2 => Ok(Some(text.as_bytes())),
                    Self::Ping(_) | Self::Pong(_) => Ok(None),
                    _ => Err(()),
                }
            }
        }
    };
}

packet!(axum::extract::ws::Message);
#[cfg(feature = "desktop")]
packet!(tokio_tungstenite::tungstenite::Message);

pub(crate) struct Link<S> {
    socket: S,
    opener: FrameOpener,
    sealer: FrameSealer,
}

impl<S, M, E> Link<S>
where
    S: Stream<Item = Result<M, E>> + Sink<M> + Unpin,
    M: Packet,
{
    pub(crate) fn new(socket: S, opener: FrameOpener, sealer: FrameSealer) -> Self {
        Self {
            socket,
            opener,
            sealer,
        }
    }

    // A separate, sealed request is required before the server changes any launch settings.
    // The public clientId in the handshake only selects the protocol.
    #[cfg(feature = "desktop")]
    pub(crate) async fn offer(&mut self, window: &str, password: &str) -> Result<Reply, ()> {
        let frame = serde_json::json!({
            "type": "invoke", "id": 1, "command": COMMAND,
            "args": { "window": window, "password": password }
        });
        self.send(&frame).await?;
        let bytes = timeout(HANDSHAKE, receive(&mut self.socket, &mut self.opener))
            .await
            .map_err(|_| ())??;
        serde_json::from_slice(&bytes).map_err(|_| ())
    }

    pub(super) async fn receive_offer(&mut self) -> Result<Offer, ()> {
        let bytes = timeout(HANDSHAKE, receive(&mut self.socket, &mut self.opener))
            .await
            .map_err(|_| ())??;
        let mut msg: serde_json::Value = serde_json::from_slice(&bytes).map_err(|_| ())?;
        if msg["type"] != "invoke" || msg["command"] != COMMAND {
            return Err(());
        }
        let offer: Offer = serde_json::from_value(msg["args"].take()).map_err(|_| ())?;
        if !super::valid_id(&offer.window) || !super::valid_id(&offer.password) {
            return Err(());
        }
        Ok(offer)
    }

    pub(super) async fn send(&mut self, message: &impl Serialize) -> Result<(), ()> {
        let bytes = serde_json::to_vec(message).map_err(|_| ())?;
        let frame = encode(&mut self.sealer, &bytes)?;
        timeout(HANDSHAKE, self.socket.send(frame))
            .await
            .map_err(|_| ())?
            .map_err(|_| ())
    }

    /// After acknowledgement the encrypted payloads contain only yamux bytes. Empty
    /// authenticated records prove liveness even when no Agent has opened a connection.
    pub(super) async fn pump(self, io: DuplexStream) {
        let (mut sink, mut stream) = self.socket.split();
        let (mut reader, mut writer) = tokio::io::split(io);
        let mut opener = self.opener;
        let mut sealer = self.sealer;
        let read = async {
            while let Ok(Ok(block)) = timeout(IDLE, receive(&mut stream, &mut opener)).await {
                if !matches!(timeout(IDLE, writer.write_all(&block)).await, Ok(Ok(()))) {
                    break;
                }
            }
        };
        let write = async {
            let mut buf = vec![0; BLOCK];
            loop {
                let n = match timeout(HEARTBEAT, reader.read(&mut buf)).await {
                    Ok(Ok(0)) | Ok(Err(_)) => break,
                    Ok(Ok(n)) => n,
                    Err(_) => 0,
                };
                let Ok(frame) = encode(&mut sealer, &buf[..n]) else {
                    break;
                };
                if !matches!(timeout(IDLE, sink.send(frame)).await, Ok(Ok(()))) {
                    break;
                }
            }
        };
        tokio::select! { _ = read => {}, _ = write => {} }
    }
}

fn encode<M: Packet>(sealer: &mut FrameSealer, bytes: &[u8]) -> Result<M, ()> {
    let frame = Envelope::Sealed(sealer.seal(bytes).map_err(|_| ())?);
    Ok(M::from_wire(serde_json::to_string(&frame).map_err(|_| ())?))
}

async fn receive<M: Packet, E>(
    stream: &mut (impl Stream<Item = Result<M, E>> + Unpin),
    opener: &mut FrameOpener,
) -> Result<Vec<u8>, ()> {
    while let Some(Ok(frame)) = stream.next().await {
        if let Some(bytes) = frame.payload()? {
            let Envelope::Sealed(sealed) = serde_json::from_slice(bytes).map_err(|_| ())?;
            let bytes = opener.open(&sealed).map_err(|_| ())?;
            return (bytes.len() <= BLOCK).then_some(bytes).ok_or(());
        }
    }
    Err(())
}
