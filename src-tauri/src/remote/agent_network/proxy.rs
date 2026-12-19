//! The local desktop is the only end allowed to dial destinations. It never
//! listens for incoming connections or gives the server its upstream address.
use super::{multiplexer, Link, MAX_STREAMS};
use axum::body::Body;
use axum::http::{header, HeaderMap, Method, Request, Response, StatusCode, Uri};
use data_encoding::BASE64;
use hyper::{
    body::Incoming, client::conn::http1 as client, server::conn::http1 as server,
    service::service_fn,
};
use hyper_util::rt::{TokioIo, TokioTimer};
use std::convert::Infallible;
use std::future::poll_fn;
use std::net::{IpAddr, SocketAddr};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use termexo_relay_protocol::secret::tokens_match;
use tokio::io::{copy_bidirectional, duplex, AsyncRead, AsyncWrite, AsyncWriteExt, DuplexStream};
use tokio::net::{lookup_host, TcpStream};
use tokio::task::JoinSet;
use tokio::time::timeout;
use tokio_util::compat::FuturesAsyncReadCompatExt;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const HEADER_TIMEOUT: Duration = Duration::from_secs(20);

pub(crate) struct Proxy {
    upstream: Option<SocketAddr>,
    authorization: String,
    synthetic_dns: tokio::sync::OnceCell<bool>,
}

impl Proxy {
    pub(crate) fn new(upstream: Option<SocketAddr>, password: &str) -> Self {
        let basic = BASE64.encode(format!("termexo:{password}").as_bytes());
        Self {
            upstream,
            authorization: format!("Basic {basic}"),
            synthetic_dns: Default::default(),
        }
    }

    pub(crate) async fn run<S, M, E>(self, link: Link<S>)
    where
        S: futures_util::Stream<Item = Result<M, E>> + futures_util::Sink<M> + Unpin,
        M: super::wire::Packet,
    {
        let (wire, mux) = duplex(128 * 1024);
        tokio::select! {
            _ = link.pump(wire) => {},
            _ = Arc::new(self).accept(mux) => {},
        }
    }

    async fn accept(self: Arc<Self>, io: DuplexStream) {
        let mut mux = multiplexer(io, yamux::Mode::Server);
        let mut connections = JoinSet::new();
        loop {
            tokio::select! {
                _ = connections.join_next(), if !connections.is_empty() => {},
                incoming = poll_fn(|cx| mux.poll_next_inbound(cx)) => {
                    let Some(Ok(stream)) = incoming else { return };
                    if connections.len() < MAX_STREAMS {
                        let proxy = self.clone();
                        connections.spawn(async move {
                            let _ = proxy.serve(stream.compat()).await;
                        });
                    }
                }
            }
        }
    }

    /// Exactly one HTTP request per stream. Hyper returns the buffered bytes
    /// after CONNECT, so an early TLS ClientHello isn't discarded.
    async fn serve(&self, io: impl AsyncRead + AsyncWrite + Unpin) -> Result<(), ()> {
        let tunnel = Mutex::new(None);
        let tasks = Mutex::new(JoinSet::new());
        let service = service_fn(|request| async {
            let response = self
                .handle(request, &tunnel, &tasks)
                .await
                .unwrap_or_else(error_response);
            Ok::<_, Infallible>(response)
        });
        let parts = server::Builder::new()
            .keep_alive(false)
            .timer(TokioTimer::new())
            .header_read_timeout(HEADER_TIMEOUT)
            .max_buf_size(32 * 1024)
            .serve_connection(TokioIo::new(io), service)
            .without_shutdown()
            .await
            .map_err(|_| ())?;
        let socket = tunnel.lock().unwrap().take();
        if let Some((mut target, early)) = socket {
            let mut agent = parts.io.into_inner();
            target.write_all(&parts.read_buf).await.map_err(|_| ())?;
            agent.write_all(&early).await.map_err(|_| ())?;
            copy_bidirectional(&mut agent, &mut target)
                .await
                .map_err(|_| ())?;
        }
        Ok(())
    }

    async fn handle(
        &self,
        mut req: Request<Incoming>,
        tunnel: &Mutex<Option<(TcpStream, bytes::Bytes)>>,
        tasks: &Mutex<JoinSet<()>>,
    ) -> Result<Response<Body>, StatusCode> {
        let auth = req
            .headers()
            .get(header::PROXY_AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .unwrap_or_default();
        if !tokens_match(&self.authorization, auth) {
            return Err(StatusCode::PROXY_AUTHENTICATION_REQUIRED);
        }
        let connect = req.method() == Method::CONNECT;
        let target = Target::parse(req.uri(), connect).ok_or(StatusCode::FORBIDDEN)?;
        let tcp = timeout(CONNECT_TIMEOUT, self.dial(&target))
            .await
            .map_err(|_| StatusCode::GATEWAY_TIMEOUT)?
            .map_err(|_| StatusCode::BAD_GATEWAY)?;
        if connect {
            let socket = if self.upstream.is_some() {
                timeout(CONNECT_TIMEOUT, upstream_connect(tcp, &target.authority))
                    .await
                    .map_err(|_| StatusCode::GATEWAY_TIMEOUT)?
                    .map_err(|_| StatusCode::BAD_GATEWAY)?
            } else {
                (tcp, bytes::Bytes::new())
            };
            *tunnel.lock().unwrap() = Some(socket);
            return Ok(Response::new(Body::empty()));
        }

        // Ordinary HTTP must not become a raw tunnel to the desktop's proxy.
        // Rewrite Host from the verified absolute URI and never pass on credentials.
        strip_hop_headers(req.headers_mut());
        req.headers_mut().insert(
            header::HOST,
            target
                .authority
                .parse()
                .map_err(|_| StatusCode::BAD_REQUEST)?,
        );
        if self.upstream.is_none() {
            *req.uri_mut() = req
                .uri()
                .path_and_query()
                .map_or("/", |v| v.as_str())
                .parse()
                .map_err(|_| StatusCode::BAD_REQUEST)?;
        }
        let (mut sender, connection) = client::handshake(TokioIo::new(tcp))
            .await
            .map_err(|_| StatusCode::BAD_GATEWAY)?;
        tasks.lock().unwrap().spawn(async move {
            let _ = connection.await;
        });
        let mut response = timeout(Duration::from_secs(120), sender.send_request(req))
            .await
            .map_err(|_| StatusCode::GATEWAY_TIMEOUT)?
            .map_err(|_| StatusCode::BAD_GATEWAY)?;
        strip_hop_headers(response.headers_mut());
        Ok(response.map(Body::new))
    }

    async fn dial(&self, target: &Target) -> std::io::Result<TcpStream> {
        if let Some(upstream) = self.upstream {
            // DNS for named targets belongs to the explicitly selected local HTTP proxy.
            return TcpStream::connect(upstream).await;
        }
        // Pin the result of this lookup. Never resolve the name a second time after validation.
        let mut addresses = lookup_host((target.host.as_str(), target.port))
            .await?
            .take(16)
            .collect::<Vec<_>>();
        // Some local VPNs synthesize addresses for *every* external name. Accept these
        // only via DNS, when an independent public control name also maps to that range.
        // Never allow a literal benchmark address or broaden this to private/LAN ranges.
        let synthetic = addresses.iter().any(synthetic_ip)
            && target.host.parse::<IpAddr>().is_err()
            && *self
                .synthetic_dns
                .get_or_init(|| async {
                    lookup_host(("www.termexo.com.", 443))
                        .await
                        .is_ok_and(|mut ips| ips.any(|a| synthetic_ip(&a)))
                })
                .await;
        addresses.retain(|a| public_ip(a.ip()) || (synthetic && synthetic_ip(a)));
        TcpStream::connect(addresses.as_slice()).await
    }
}

fn error_response(status: StatusCode) -> Response<Body> {
    let mut response = Response::new(Body::empty());
    *response.status_mut() = status;
    if status == StatusCode::PROXY_AUTHENTICATION_REQUIRED {
        response.headers_mut().insert(
            header::PROXY_AUTHENTICATE,
            header::HeaderValue::from_static("Basic realm=\"Termexo\""),
        );
    }
    response
}

fn strip_hop_headers(headers: &mut HeaderMap) {
    let names: Vec<_> = headers
        .get_all(header::CONNECTION)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|s| s.split(','))
        .map(|s| s.trim().to_owned())
        .collect();
    for name in names {
        headers.remove(name);
    }
    for name in [
        "connection",
        "proxy-connection",
        "proxy-authorization",
        "proxy-authenticate",
        "keep-alive",
        "te",
        "trailer",
        "transfer-encoding",
        "upgrade",
    ] {
        headers.remove(name);
    }
}

async fn upstream_connect(
    tcp: TcpStream,
    authority: &str,
) -> Result<(TcpStream, bytes::Bytes), ()> {
    let request = Request::builder()
        .method(Method::CONNECT)
        .uri(authority)
        .header(header::HOST, authority)
        .body(Body::empty())
        .map_err(|_| ())?;
    let (mut sender, conn) = client::handshake(TokioIo::new(tcp)).await.map_err(|_| ())?;
    let send = async {
        let response = sender.send_request(request).await.map_err(|_| ())?;
        response.status().is_success().then_some(()).ok_or(())
    };
    let (_, parts) = tokio::try_join!(send, async {
        conn.without_shutdown().await.map_err(|_| ())
    })?;
    Ok((parts.io.into_inner(), parts.read_buf))
}

struct Target {
    host: String,
    port: u16,
    authority: String,
}

impl Target {
    fn parse(uri: &Uri, connect: bool) -> Option<Self> {
        let authority = uri.authority()?;
        if authority.as_str().contains('@') {
            return None;
        }
        let port = if connect {
            // Node's fetch may use CONNECT even for plain HTTP.
            if uri.scheme().is_some() || uri.path_and_query().is_some() {
                return None;
            }
            uri.port_u16().filter(|port| matches!(port, 80 | 443))?
        } else {
            if uri.scheme_str() != Some("http") || uri.port_u16().unwrap_or(80) != 80 {
                return None;
            }
            80
        };
        let raw = authority.host();
        if authority.as_str() != format!("{raw}:{port}") && (connect || authority.as_str() != raw) {
            return None;
        }
        let host = raw
            .strip_prefix('[')
            .and_then(|v| v.strip_suffix(']'))
            .unwrap_or(raw)
            .to_ascii_lowercase();
        if let Ok(ip) = host.parse::<IpAddr>() {
            if !public_ip(ip) {
                return None;
            }
        } else if !valid_domain(&host) {
            return None;
        }
        Some(Self {
            host,
            port,
            authority: authority.to_string(),
        })
    }
}

fn valid_domain(name: &str) -> bool {
    let Some((_, last)) = name.rsplit_once('.') else {
        return false;
    };
    if name.len() > 253
        || !last.as_bytes().first().is_some_and(u8::is_ascii_alphabetic)
        || matches!(
            last,
            "localhost" | "local" | "internal" | "lan" | "home" | "arpa" | "onion"
        )
    {
        return false;
    }
    name.split('.').all(|label| {
        !label.is_empty()
            && label.len() <= 63
            && !label.starts_with('-')
            && !label.ends_with('-')
            && label
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-')
    })
}

fn synthetic_ip(addr: &SocketAddr) -> bool {
    matches!(addr.ip(), IpAddr::V4(ip) if matches!(ip.octets(), [198, 18 | 19, ..]))
}

fn public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => {
            let [a, b, c, _] = ip.octets();
            !ip.is_private()
                && !ip.is_documentation()
                && !ip.is_link_local()
                && !matches!(a, 0 | 127 | 224..=255)
                && !(a == 100 && (64..=127).contains(&b))
                && !(a == 198 && matches!(b, 18 | 19))
                && !(a == 192 && matches!((b, c), (0, 0) | (88, 99)))
        }
        IpAddr::V6(ip) => {
            let [a, b, ..] = ip.segments();
            (0x2000..=0x3fff).contains(&a)
                && !matches!(
                    (a, b),
                    (0x2001, 0..=0x1ff | 0xdb8) | (0x2002, _) | (0x3fff, 0..=0xfff)
                )
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restricts_destinations_before_dialing_even_with_an_upstream() {
        for value in [
            "127.0.0.1:443",
            "127.1:443",
            "0x7f000001:443",
            "2130706433:443",
            "10.1.2.3:443",
            "100.64.1.10:443",
            "192.168.1.1:443",
            "169.254.169.254:443",
            "198.18.0.1:443",
            "172.17.0.1:443",
            "[::1]:443",
            "[::ffff:127.0.0.1]:443",
            "[fe80::1]:443",
            "[fd00::1]:443",
            "localhost:443",
            "printer.local:443",
            "example.com@127.0.0.1:443",
            "example.com:22",
            "example.com:8443",
            "http://example.com:443/test",
            "api.example.com:443/path",
        ] {
            assert!(
                value
                    .parse::<Uri>()
                    .ok()
                    .and_then(|uri| Target::parse(&uri, true))
                    .is_none(),
                "{value}"
            );
        }
        for value in [
            "api.example.com:443",
            "example.com:80",
            "1.1.1.1:443",
            "[2606:4700:4700::1111]:443",
        ] {
            assert!(
                Target::parse(&value.parse().unwrap(), true).is_some(),
                "{value}"
            );
        }
        for value in [
            "/path",
            "https://example.com/",
            "http://localhost/",
            "http://example.com:8080/",
        ] {
            assert!(
                Target::parse(&value.parse().unwrap(), false).is_none(),
                "{value}"
            );
        }
        assert!(Target::parse(&"http://example.com/path".parse().unwrap(), false).is_some());
    }
}
