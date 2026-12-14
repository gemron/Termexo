//! Desktop-to-host native CLI delivery. A dedicated sealed connection owns each
//! transfer. The receiver removes partial data when cancellation drops the socket.
use data_encoding::BASE64URL_NOPAD;
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{io::Read, path::PathBuf, sync::Arc, time::Duration};
use tauri::Emitter;
use tokio::time::timeout;
use tokio_tungstenite::tungstenite::Message;
use tokio_util::sync::CancellationToken;

use super::{packages, probe, store::NormalizedHostUrl, RemoteHostManager};
use crate::agent_transfer::{Agent, Target, CHUNK_BYTES, COMMAND};
use crate::remote::session_crypto::SealedFrame;

pub(super) type Progress = dyn Fn(&str, u64, u64) + Send + Sync;
const PROGRESS_EVENT: &str = "remote-agent-progress";
const UPGRADE: &str = "远端尚不支持安装包传输，请先更新远端 Termexo。";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentTarget {
    pub target: Target,
    pub installed: Vec<Agent>,
    pub available_bytes: Option<u64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallRequest {
    host_id: String,
    url: String,
    agent: Agent,
    target: Target,
    file: Option<PathBuf>,
    confirmed: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProgressEvent<'a> {
    host_id: &'a str,
    agent: Agent,
    phase: &'a str,
    bytes: u64,
    total: u64,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Receipt {
    pub agent: Agent,
    pub version: String,
    pub path: String,
    pub sha256: String,
}

struct Client {
    session: probe::Authenticated,
    id: i64,
}

impl Client {
    async fn connect(target: &NormalizedHostUrl, token: &str) -> Result<Self, String> {
        if !target.secure {
            return Err("安装包传输需要 HTTPS 主机或 HTTPS 中继。".into());
        }
        let session = timeout(Duration::from_secs(12), probe::authenticate(target, token))
            .await
            .map_err(|_| "远程主机连接超时。")?
            .map_err(|(_, message)| message)?;
        if session.read_only || session.sealer.is_none() || session.opener.is_none() {
            return Err("需要可控制的远程主机令牌和加密会话。".into());
        }
        Ok(Self { session, id: 0 })
    }

    async fn call(&mut self, args: Value) -> Result<Value, String> {
        let seconds = if args["action"] == "finish" { 180 } else { 45 };
        timeout(Duration::from_secs(seconds), self.exchange(args))
            .await
            .map_err(|_| "远程安装请求超时，请检查网络和远程安装状态。".to_string())?
    }

    async fn exchange(&mut self, args: Value) -> Result<Value, String> {
        self.id += 1;
        let msg = json!({"type":"invoke","id":self.id,"command":COMMAND,"args":args});
        let sealed = self
            .session
            .sealer
            .as_mut()
            .ok_or("缺少加密会话。")?
            .seal(&serde_json::to_vec(&msg).map_err(|e| e.to_string())?)
            .map_err(|e| e.reason())?;
        let wire = json!({"type":"sealed","n":sealed.n,"c":sealed.c}).to_string();
        self.session
            .socket
            .send(Message::Text(wire.into()))
            .await
            .map_err(|_| "发送安装包失败，请重新连接。")?;
        while let Some(incoming) = self.session.socket.next().await {
            let text = match incoming {
                Ok(Message::Text(text)) => text,
                Ok(Message::Ping(_) | Message::Pong(_)) => continue,
                _ => break,
            };
            let frame: Value = serde_json::from_str(&text).map_err(|_| "远程响应无效。")?;
            if frame["type"] != "sealed" {
                return Err("远程响应未加密。".into());
            }
            let envelope: SealedFrame =
                serde_json::from_value(frame).map_err(|_| "远程加密响应无效。")?;
            // Every frame consumes a sequence number, including terminal events.
            let plain = self
                .session
                .opener
                .as_mut()
                .ok_or("缺少加密会话。")?
                .open(&envelope)
                .map_err(|e| e.reason())?;
            let mut reply: Value = serde_json::from_slice(&plain).map_err(|_| "远程响应无效。")?;
            if reply["type"] != "result" || reply["id"] != self.id {
                continue;
            }
            if reply["ok"] == true {
                return Ok(reply["value"].take());
            }
            let error = reply["error"].as_str().unwrap_or("远程安装失败。");
            return Err(if error.contains("不支持远程调用") {
                UPGRADE.into()
            } else {
                error.chars().take(500).collect()
            });
        }
        Err("传输连接已断开，请检查远程主机状态。".into())
    }

    async fn describe(&mut self) -> Result<AgentTarget, String> {
        let value = self.call(json!({"action":"describe"})).await?;
        let description: AgentTarget = serde_json::from_value(value).map_err(|_| UPGRADE)?;
        description.target.package_platform(Agent::Codex)?;
        Ok(description)
    }

    async fn upload(
        &mut self,
        agent: Agent,
        mut input: packages::PackageFile,
        progress: &Progress,
    ) -> Result<(), String> {
        let size = input.size;
        self.call(json!({"action":"begin","agent":agent,"size":size,"sha256":input.sha256}))
            .await?;
        let mut offset = 0;
        let mut buffer = vec![0; CHUNK_BYTES];
        progress("transfer", 0, size);
        while offset < size {
            let count = buffer.len().min((size - offset) as usize);
            input
                .file
                .read_exact(&mut buffer[..count])
                .map_err(|_| "本机安装包读取失败。")?;
            let result=self.call(json!({"action":"chunk","offset":offset,"data":BASE64URL_NOPAD.encode(&buffer[..count])})).await?;
            offset += count as u64;
            if result.as_u64() != Some(offset) {
                return Err("远端确认的传输长度与本机不符。".into());
            }
            progress("transfer", offset, size);
        }
        Ok(())
    }
}

async fn deliver(
    target: &NormalizedHostUrl,
    token: &str,
    request: &InstallRequest,
    progress: &Progress,
    cancel: &CancellationToken,
) -> Result<Receipt, String> {
    let prepare = async {
        progress("connect", 0, 0);
        let mut check = Client::connect(target, token).await?;
        let actual = check.describe().await?;
        if actual.target != request.target {
            return Err("远端平台已变化，请重新选择安装包。".to_owned());
        }
        drop(check);
        let mut input = if let Some(path) = request.file.clone() {
            progress("verify", 0, 0);
            let requested = request.target.clone();
            let agent = request.agent;
            tokio::task::spawn_blocking(move || packages::local(&path, agent, &requested))
                .await
                .map_err(|e| e.to_string())??
        } else {
            progress("download", 0, 0);
            packages::download(request.agent, &request.target, progress).await?
        };
        let digest = input.sha256.clone();
        let mut client = Client::connect(target, token).await?;
        let current = client.describe().await?;
        if current.target != request.target {
            return Err("远端平台已变化，已停止传输。".to_owned());
        }
        input.check_space(current.available_bytes)?;
        client.upload(request.agent, input, progress).await?;
        Ok::<_, String>((client, digest))
    };
    let (mut client, digest) = tokio::select! {
        biased;
        _=cancel.cancelled()=>return Err("已取消传输。".into()),
        result=prepare=>result?,
    };
    // Once the receiver starts the atomic switch, report its actual outcome.
    progress("install", 0, 0);
    let result = client.call(json!({"action":"finish"})).await?;
    let receipt: Receipt = serde_json::from_value(result).map_err(|_| "远程安装结果无效。")?;
    if receipt.sha256 != digest || receipt.agent != request.agent {
        return Err("远端安装结果与本机发送的包不匹配。".into());
    }
    Ok(receipt)
}

impl RemoteHostManager {
    pub async fn agent_target(&self, host_id: &str) -> Result<AgentTarget, String> {
        let (host, token) = self.host_credentials(host_id).await?;
        Client::connect(&host.target()?, &token)
            .await?
            .describe()
            .await
    }

    pub async fn install_agent(&self, request: InstallRequest) -> Result<Receipt, String> {
        if !request.confirmed {
            return Err("安装前需要明确确认。".into());
        }
        let (host, token) = self.host_credentials(&request.host_id).await?;
        let target = host.target()?;
        let cancel = CancellationToken::new();
        {
            // Match the exact host shown when the user confirmed. Hold the host
            // lock until reservation so an address or certificate edit cannot race us.
            let state = self.state.lock().await;
            if request.url != host.url
                || !state.hosts.iter().any(|h| {
                    h.id == host.id
                        && h.url == host.url
                        && h.certificate_fingerprint == host.certificate_fingerprint
                        && !h.read_only
                })
            {
                return Err("主机地址、证书或权限已变更，请重新核对。".into());
            }
            let mut transfers = self.transfers.lock().await;
            if transfers.contains_key(&host.id) {
                return Err("该主机已有一个传输任务。".into());
            }
            transfers.insert(host.id.clone(), cancel.clone());
        }
        let app = self.app.clone();
        let id = host.id.clone();
        let agent = request.agent;
        let progress: Arc<Progress> = Arc::new(move |phase, bytes, total| {
            let _ = app.emit_to(
                "main",
                PROGRESS_EVENT,
                ProgressEvent {
                    host_id: &id,
                    agent,
                    phase,
                    bytes,
                    total,
                },
            );
        });
        let result = deliver(&target, &token, &request, progress.as_ref(), &cancel).await;
        self.transfers.lock().await.remove(&host.id);
        result
    }

    pub async fn cancel_install(&self, host_id: &str) {
        if let Some(cancel) = self.transfers.lock().await.get(host_id) {
            cancel.cancel();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Exercise the packaged server, including discovery, strict pinning, a
    /// read-only credential and an optional real installation in a test profile.
    /// Point only at a loopback listener with the dedicated test credentials.
    #[tokio::test]
    #[ignore = "needs a disposable packaged server and explicit test credentials"]
    async fn packaged_host_transfer() {
        let port: u16 = std::env::var("TERMEXO_TEST_PORT").unwrap().parse().unwrap();
        let path = std::env::var("TERMEXO_TEST_RELAY_DEVICE")
            .map(|id| format!("d/{id}/"))
            .unwrap_or_default();
        let mut target =
            super::super::store::normalize_host_url(&format!("https://127.0.0.1:{port}/{path}"))
                .unwrap();
        let outcome = probe::check_health(&target).await;
        assert_eq!(
            outcome.health,
            probe::RemoteHostHealth::UntrustedCertificate
        );
        let pin = std::env::var("TERMEXO_TEST_FINGERPRINT").unwrap();
        assert_eq!(outcome.presented_fingerprint.as_deref(), Some(pin.as_str()));
        target.fingerprint = Some("0".repeat(64));
        assert_eq!(
            probe::check_health(&target).await.health,
            probe::RemoteHostHealth::UntrustedCertificate
        );
        assert!(probe::connect_socket(&target).await.is_err());
        target.fingerprint = Some(pin);
        assert_eq!(
            probe::check_health(&target).await.health,
            probe::RemoteHostHealth::Online
        );
        let fixture = PathBuf::from(std::env::var_os("TERMEXO_TEST_PROFILE").unwrap());
        let viewer = std::fs::read_to_string(fixture.join("viewer.test")).unwrap();
        let control = std::fs::read_to_string(fixture.join("control.test")).unwrap();
        let bridge = super::super::loopback::WindowBridge::serve(
            target.clone(),
            Box::new(|_, _, _| {
                use axum::response::IntoResponse;
                ().into_response()
            }),
        )
        .await
        .unwrap();
        let mut local = super::super::store::normalize_host_url(
            &url::Url::parse(&bridge.url)
                .unwrap()
                .origin()
                .ascii_serialization(),
        )
        .unwrap();
        local.url = bridge.url.clone();
        let mut via_window = tokio::time::timeout(
            Duration::from_secs(10),
            probe::authenticate(&local, control.trim()),
        )
        .await
        .unwrap()
        .unwrap();
        assert!(via_window.sealer.is_some() && !via_window.read_only);
        let _ = via_window.socket.close(None).await;
        drop(bridge);
        assert!(Client::connect(&target, viewer.trim()).await.is_err());
        let mut client = Client::connect(&target, control.trim()).await.unwrap();
        let info = client.describe().await.unwrap();
        println!(
            "Connected to {:?}, managed agents {:?}",
            info.target, info.installed
        );
        client
            .call(json!({"action":"begin","agent":"codex","size":8,"sha256":"0".repeat(64)}))
            .await
            .unwrap();
        assert!(client
            .call(json!({"action":"chunk","offset":2,"data":"AA"}))
            .await
            .is_err());
        client.call(json!({"action":"abort"})).await.unwrap();
        let Some(agent) = std::env::var_os("TERMEXO_TEST_AGENT") else {
            return;
        };
        let agent = match agent.to_str().unwrap() {
            "codex" => Agent::Codex,
            "claude" => Agent::Claude,
            _ => panic!("unknown fixture"),
        };
        let file = std::env::var_os("TERMEXO_TEST_FILE").map(PathBuf::from);
        let request = InstallRequest {
            host_id: "fixture".into(),
            url: target.url.clone(),
            agent,
            target: info.target,
            file,
            confirmed: true,
        };
        let progress: Arc<Progress> = Arc::new(|phase, bytes, total| {
            if bytes == 0 || bytes == total || (bytes / CHUNK_BYTES as u64) % 64 == 0 {
                println!("{phase}: {bytes} / {total}");
            }
        });
        let receipt = deliver(
            &target,
            control.trim(),
            &request,
            progress.as_ref(),
            &CancellationToken::new(),
        )
        .await
        .unwrap();
        println!("Installed {} at {}", receipt.version, receipt.path);
        assert!(
            client
                .describe()
                .await
                .map(|description| description.installed.contains(&agent))
                .unwrap_or(false)
                || Client::connect(&target, control.trim())
                    .await
                    .unwrap()
                    .describe()
                    .await
                    .unwrap()
                    .installed
                    .contains(&agent)
        );
    }
}
