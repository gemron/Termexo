use russh::{
    client,
    keys::{
        known_hosts,
        ssh_key::{HashAlg, PublicKey},
    },
    ChannelMsg,
};
use std::{
    net::Ipv4Addr,
    sync::{Arc, OnceLock},
    time::Duration,
};
use tokio::time::timeout;

#[derive(Clone)]
pub(super) struct Key {
    pub fingerprint: String,
    pub known: bool,
}

pub(super) struct Check {
    ip: Ipv4Addr,
    port: u16,
    observed: Arc<OnceLock<Result<Key, &'static str>>>,
}

impl client::Handler for Check {
    type Error = russh::Error;
    async fn check_server_key(&mut self, key: &PublicKey) -> Result<bool, Self::Error> {
        let result = known_hosts::check_known_hosts(&self.ip.to_string(), self.port, key)
            .map(|known| Key {
                fingerprint: key.fingerprint(HashAlg::Sha256).to_string(),
                known,
            })
            .map_err(|_| "changed");
        // Hold this exact transport without authentication until the user approves its key.
        let first = self.observed.get_or_init(|| result.clone());
        Ok(matches!((first, result), (Ok(a), Ok(b)) if a.fingerprint == b.fingerprint))
    }
}

pub(super) type Client = client::Handle<Check>;

pub(super) async fn connect(ip: Ipv4Addr, port: u16) -> Result<(Client, Key), &'static str> {
    if !ip.is_private() || port == 0 {
        return Err("address");
    }
    let config = client::Config {
        inactivity_timeout: Some(Duration::from_secs(360)),
        ..Default::default()
    };
    let observed = Arc::new(OnceLock::new());
    let handler = Check {
        ip,
        port,
        observed: observed.clone(),
    };
    let result = timeout(
        Duration::from_secs(10),
        client::connect(Arc::new(config), (ip, port), handler),
    )
    .await
    .map_err(|_| "connect")?;
    match observed.get() {
        Some(Ok(key)) => Ok((result.map_err(|_| "connect")?, key.clone())),
        Some(Err(code)) => Err(code),
        None => Err("connect"),
    }
}

pub(super) async fn authenticate(
    client: &mut Client,
    password: String,
) -> Result<(), &'static str> {
    if password.is_empty() || password.len() > 4096 {
        return Err("auth");
    }
    let result = timeout(
        Duration::from_secs(15),
        client.authenticate_password("root", password),
    )
    .await
    .map_err(|_| "connect")?
    .map_err(|_| "connect")?;
    if result.success() {
        Ok(())
    } else {
        Err("auth")
    }
}

pub(super) fn field<'a>(output: &'a str, name: &str) -> Option<&'a str> {
    output
        .lines()
        .filter_map(|line| line.split_once('='))
        .find(|(key, _)| *key == name)
        .map(|(_, v)| v)
}

fn finish(output: String, status: Option<u32>) -> Result<String, &'static str> {
    if status == Some(0) && field(&output, "ERROR").is_none() {
        return Ok(output);
    }
    if output.lines().any(|l| l == "ROLLED_BACK") {
        return Err("restored");
    }
    // Never propagate shell diagnostics, credentials or arbitrary remote strings to the webview.
    const ERRORS: &[&str] = &[
        "address",
        "platform",
        "layout",
        "tools",
        "directory",
        "stopped",
        "stale",
        "busy",
        "space",
        "locked",
        "hash",
        "account",
        "backup",
        "start",
        "stop",
        "cert",
        "version",
        "token",
        "rollback",
    ];
    Err(output
        .lines()
        .rev()
        .find_map(|l| l.strip_prefix("ERROR="))
        .and_then(|code| ERRORS.iter().copied().find(|e| *e == code))
        .unwrap_or("script"))
}

pub(super) async fn run(
    client: &Client,
    script: String,
    mut payload: Option<&[u8]>,
) -> Result<String, &'static str> {
    let mut channel = client.channel_open_session().await.map_err(|_| "connect")?;
    // Dropbear limits the length of the exec request. Parse the full function before
    // running it, then wait for RECEIVE before writing the binary to the same stdin.
    let body = format!(
        "termexo_setup() {{\n{}\n}}\ntermexo_setup\n",
        script.replace("\r\n", "\n")
    );
    channel
        .exec(true, "/bin/sh -s")
        .await
        .map_err(|_| "script")?;
    channel.data(body.as_bytes()).await.map_err(|_| "connect")?;
    if payload.is_none() {
        channel.eof().await.map_err(|_| "connect")?
    }
    let mut output = Vec::new();
    let mut status = None;
    while let Some(msg) = channel.wait().await {
        match msg {
            ChannelMsg::Data { data } => {
                if output.len() + data.len() > 16384 {
                    return Err("script");
                }
                output.extend_from_slice(&data);
                // Do not send binary stdin until all preconditions have passed.
                if output.ends_with(b"\nRECEIVE\n") {
                    if let Some(binary) = payload.take() {
                        channel.data(binary).await.map_err(|_| "connect")?;
                        channel.eof().await.map_err(|_| "connect")?;
                    }
                }
            }
            ChannelMsg::ExitStatus { exit_status } => status = Some(exit_status),
            ChannelMsg::Failure => return Err("script"),
            _ => {}
        }
    }
    finish(String::from_utf8(output).map_err(|_| "script")?, status)
}

#[cfg(test)]
mod tests {
    use super::*;
    use russh::{keys::ssh_key::private::Ed25519Keypair, server, Channel, ChannelId};

    // A real SSH transport over an in-memory pipe. The peer only checks framing and
    // packet contents. It cannot execute anything or touch the network.
    #[derive(Default)]
    struct Peer {
        script: Vec<u8>,
        received: usize,
    }

    const COUNT: usize = 4 * 1024 * 1024 + 37;

    impl server::Handler for Peer {
        type Error = russh::Error;
        async fn auth_password(
            &mut self,
            user: &str,
            password: &str,
        ) -> Result<server::Auth, Self::Error> {
            assert_eq!((user, password), ("root", "fixture"));
            Ok(server::Auth::Accept)
        }
        async fn channel_open_session(
            &mut self,
            _: Channel<server::Msg>,
            _: &mut server::Session,
        ) -> Result<bool, Self::Error> {
            self.script.clear();
            self.received = 0;
            Ok(true)
        }
        async fn exec_request(
            &mut self,
            id: ChannelId,
            cmd: &[u8],
            session: &mut server::Session,
        ) -> Result<(), Self::Error> {
            assert_eq!(cmd, b"/bin/sh -s");
            session.channel_success(id)
        }
        async fn data(
            &mut self,
            id: ChannelId,
            bytes: &[u8],
            session: &mut server::Session,
        ) -> Result<(), Self::Error> {
            if !self.script.ends_with(b"\ntermexo_setup\n") {
                self.script.extend_from_slice(bytes);
                if self.script.ends_with(b"\ntermexo_setup\n") && self.script.contains(&b'#') {
                    session.data(id, b"ARCH=aarch64\nREC".to_vec())?;
                    session.data(id, b"EIVE\n".to_vec())?;
                }
            } else {
                assert!(bytes.iter().all(|b| *b == 0xa5));
                self.received += bytes.len();
            }
            Ok(())
        }
        async fn channel_eof(
            &mut self,
            id: ChannelId,
            session: &mut server::Session,
        ) -> Result<(), Self::Error> {
            assert!(self.script.ends_with(b"\ntermexo_setup\n"));
            assert_eq!(
                self.received,
                if self.script.contains(&b'#') {
                    COUNT
                } else {
                    0
                }
            );
            session.data(id, b"OK=1\n".to_vec())?;
            session.exit_status_request(id, 0)?;
            session.eof(id)?;
            session.close(id)
        }
    }

    #[tokio::test]
    async fn login_once_and_stream_across_multiple_ssh_windows() {
        assert!(matches!(
            connect(Ipv4Addr::LOCALHOST, 22).await,
            Err("address")
        ));
        let (left, right) = tokio::io::duplex(65536);
        let key = russh::keys::PrivateKey::from(Ed25519Keypair::from_seed(&[3; 32]));
        let expected = key.public_key().fingerprint(HashAlg::Sha256).to_string();
        let config = server::Config {
            keys: vec![key],
            auth_rejection_time: Duration::ZERO,
            ..Default::default()
        };
        let server = tokio::spawn(async move {
            server::run_stream(Arc::new(config), right, Peer::default())
                .await
                .unwrap()
                .await
        });
        let observed = Arc::new(OnceLock::new());
        let handler = Check {
            ip: Ipv4Addr::new(192, 0, 2, 23),
            port: 65255,
            observed: observed.clone(),
        };
        let mut client = client::connect_stream(Arc::new(client::Config::default()), left, handler)
            .await
            .unwrap();
        assert_eq!(
            observed.get().unwrap().as_ref().unwrap().fingerprint,
            expected
        );
        authenticate(&mut client, "fixture".into()).await.unwrap();
        let hello = run(&client, "true".into(), None).await.unwrap();
        assert_eq!(hello, "OK=1\n");
        let payload = vec![0xa5; COUNT];
        let response = timeout(
            Duration::from_secs(30),
            run(&client, "#".repeat(12000), Some(&payload)),
        )
        .await
        .unwrap()
        .unwrap();
        assert_eq!(field(&response, "OK"), Some("1"));
        server.abort();
    }

    #[test]
    fn only_report_known_errors_and_confirmed_restores() {
        assert_eq!(
            finish("ERROR=password\nTOKEN=secret".into(), Some(1)),
            Err("script")
        );
        assert_eq!(finish("ERROR=busy".into(), Some(1)), Err("busy"));
        assert_eq!(
            finish("ERROR=start\nROLLED_BACK".into(), Some(1)),
            Err("restored")
        );
        assert_eq!(
            finish("ERROR=start\nERROR=rollback".into(), Some(1)),
            Err("rollback")
        );
        assert_eq!(finish("TOKEN=secret".into(), None), Err("script"));
    }
}
