use crate::remote::settings::{DEFAULT_PORT, MIN_PORT};
use crate::remote::RelayEnrollRequest;
use std::net::Ipv4Addr;
use std::path::PathBuf;
use termexo_relay_protocol::tunnel::EnrollRequest;

pub const HELP: &str = "\
Termexo server

  termexo-server serve [--bind IPv4] [--port PORT] [--relay-only] [--preview-port PORT]...
  termexo-server token [--read-only]
  termexo-server rotate-token
  termexo-server relay-enroll --url https://HOST [--name NAME] [--fingerprint SHA256] [--username USER]
  termexo-server relay-disconnect

All commands accept --data-dir DIR (default ~/.termexo-server) and --key-file FILE.
HTTPS defaults to 127.0.0.1:7420. Use --bind to listen on a trusted network.
Development previews are off by default. Repeat --preview-port to allow individual loopback HTTP services.
Run token locally to print a credential. The service never logs it.
Relay enrollment reads a registration code (or password with --username) from stdin.
Stop the service before rotating credentials or changing relay registration.";

#[derive(Debug)]
pub enum Action {
    Serve {
        bind: Ipv4Addr,
        port: u16,
        relay_only: bool,
        preview_ports: Vec<u16>,
    },
    Token {
        read_only: bool,
    },
    Rotate,
    Enroll {
        url: String,
        name: String,
        fingerprint: Option<String>,
        username: Option<String>,
    },
    Disconnect,
}

#[derive(Debug)]
pub struct Options {
    pub action: Action,
    pub root: PathBuf,
    pub key_file: PathBuf,
}

impl Options {
    pub fn parse(args: impl IntoIterator<Item = String>) -> Result<Self, String> {
        let mut args = args.into_iter();
        let command = args.next().unwrap_or_else(|| "serve".into());
        let mut values = std::collections::HashMap::new();
        let mut flags = std::collections::HashSet::new();
        let mut preview_ports = Vec::new();
        while let Some(key) = args.next() {
            match (command.as_str(), key.as_str()) {
                ("serve", "--preview-port") => {
                    let port = args.next().ok_or("missing --preview-port value")?;
                    preview_ports.push(port.parse::<u16>().map_err(|_| "invalid preview port")?);
                }
                ("serve", "--relay-only") | ("token", "--read-only") => {
                    if !flags.insert(key.clone()) {
                        return Err(format!("duplicate {key}"));
                    }
                }
                (_, "--data-dir" | "--key-file")
                | ("serve", "--bind" | "--port")
                | ("relay-enroll", "--name" | "--url" | "--fingerprint" | "--username") => {
                    let value = args
                        .next()
                        .filter(|s| !s.starts_with("--") && !s.trim().is_empty())
                        .ok_or_else(|| format!("missing value for {key}"))?;
                    if values.insert(key.clone(), value).is_some() {
                        return Err(format!("duplicate {key}"));
                    }
                }
                _ => return Err("unexpected option, see --help".into()),
            }
        }
        let action = match command.as_str() {
            "serve" => {
                let relay_only = flags.contains("--relay-only");
                if relay_only && (values.contains_key("--bind") || values.contains_key("--port")) {
                    return Err("--relay-only cannot be combined with --bind or --port".into());
                }
                let bind = values
                    .remove("--bind")
                    .map(|v| v.parse())
                    .transpose()
                    .map_err(|_| "expected an IPv4 address")?
                    .unwrap_or(Ipv4Addr::LOCALHOST);
                let port = values
                    .remove("--port")
                    .map(|v| v.parse())
                    .transpose()
                    .map_err(|_| "invalid port")?
                    .unwrap_or(DEFAULT_PORT);
                if port < MIN_PORT {
                    return Err(format!("port must be {MIN_PORT}..65535"));
                }
                Action::Serve {
                    bind,
                    port,
                    relay_only,
                    preview_ports: crate::remote::settings::normalize_preview_ports(
                        &preview_ports,
                        port,
                    )?,
                }
            }
            "token" => Action::Token {
                read_only: flags.contains("--read-only"),
            },
            "rotate-token" => Action::Rotate,
            "relay-disconnect" => Action::Disconnect,
            "relay-enroll" => Action::Enroll {
                url: values.remove("--url").ok_or("--url is required")?,
                name: values.remove("--name").unwrap_or_default(),
                fingerprint: values.remove("--fingerprint"),
                username: values.remove("--username"),
            },
            _ => return Err("unknown command, see --help".into()),
        };
        let root = match values.remove("--data-dir") {
            Some(path) => PathBuf::from(path),
            None => crate::platform::home_dir()
                .ok_or("set --data-dir")?
                .join(".termexo-server"),
        };
        let root = std::path::absolute(root).map_err(|e| e.to_string())?;
        let key_file = values
            .remove("--key-file")
            .map(PathBuf::from)
            .unwrap_or_else(|| root.join("master.key"));
        Ok(Self {
            action,
            root,
            key_file,
        })
    }
}

pub fn enrollment(
    url: String,
    name: String,
    fingerprint: Option<String>,
    username: Option<String>,
) -> Result<RelayEnrollRequest, String> {
    let settings = crate::remote::settings::RelaySettings {
        enabled: true,
        url,
        certificate_fingerprint: fingerprint,
    }
    .normalized()?;
    if !settings.url.starts_with("https://") {
        return Err("relay enrollment requires HTTPS".into());
    }
    use std::io::IsTerminal;
    if std::io::stdin().is_terminal() {
        return Err("pipe the enrollment code or password to stdin to avoid echoing it".into());
    }
    let mut secret = String::new();
    std::io::stdin()
        .read_line(&mut secret)
        .map_err(|e| e.to_string())?;
    let secret = secret.trim_end_matches(['\r', '\n']).to_owned();
    if secret.is_empty() {
        return Err("empty enrollment code or password".into());
    }
    let method = match username {
        Some(username) => EnrollRequest::Password {
            username,
            password: secret,
            name: name.clone(),
        },
        None => EnrollRequest::Code {
            code: secret,
            name: name.clone(),
        },
    };
    Ok(RelayEnrollRequest {
        url: settings.url,
        method,
        name,
        certificate_fingerprint: settings.certificate_fingerprint,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn defaults_to_loopback_and_rejects_ambiguous_or_insecure_options() {
        let parse = |s: &str| Options::parse(s.split_whitespace().map(str::to_owned));
        assert!(
            matches!(parse("serve").unwrap().action, Action::Serve { bind, port: DEFAULT_PORT, relay_only: false, preview_ports } if bind.is_loopback() && preview_ports.is_empty())
        );
        assert!(
            matches!(parse("serve --preview-port 5173 --preview-port 3000").unwrap().action,
            Action::Serve { preview_ports, .. } if preview_ports == [3000, 5173])
        );
        for bad in [
            "serve --preview-port",
            "serve --preview-port 7420",
            "serve --preview-port 80",
            "serve --preview-port 3000-4000",
            "serve --preview-port 65536",
            "token --preview-port 3000",
            "serve --port 80",
            "serve --bind example.com",
            "serve --relay-only --port 7420",
            "serve --bind 0.0.0.0 --bind 127.0.0.1",
            "serve --port",
            "serve --http",
            "relay-enroll --password secret",
            "relay-enroll",
            "token --bind 0.0.0.0",
            "typo",
        ] {
            assert!(parse(bad).is_err(), "{bad}");
        }
        assert!(enrollment("http://example.org".into(), String::new(), None, None).is_err());
    }
}
