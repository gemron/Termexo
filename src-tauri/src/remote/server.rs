use std::collections::{HashMap, HashSet};
use std::io::Write;
use std::net::{IpAddr, SocketAddr};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use crate::runtime::AppHandle;
use axum::extract::ws::{CloseFrame, Message, Utf8Bytes, WebSocket, WebSocketUpgrade};
use axum::extract::{ConnectInfo, FromRequestParts, State};
use axum::http::request::Parts;
use axum::http::{header, HeaderMap, HeaderValue, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use bytes::Bytes;
use data_encoding::BASE64URL_NOPAD;
use flate2::write::GzEncoder;
use flate2::Compression;
use futures_util::future::BoxFuture;
use futures_util::stream::{SplitSink, SplitStream, StreamExt};
use futures_util::SinkExt;
use serde::{Deserialize, Serialize};
use serde_json::Value;
#[cfg(feature = "desktop")]
use tauri::Manager;
use termexo_relay_protocol::tunnel::{
    HEADER_FORWARDED_FOR, HEADER_FORWARDED_HOST, HEADER_FORWARDED_PROTO, HEADER_TERMEXO_BASE,
};
use tokio::sync::{broadcast, mpsc, watch};
use tokio::time::{timeout, Instant};

use crate::remote::bridge::{self, RemoteEventHub};
use crate::remote::session_crypto::{
    decode_nonce, Direction, FrameOpener, FrameSealer, HandshakeNonce, SealedFrame, SessionSecrets,
    PROTOCOL_VERSION,
};
use crate::remote::token::{AuthRejection, RemoteAuth};

pub const HEALTH_PATH: &str = "/api/health";
pub const WEBSOCKET_PATH: &str = "/ws";

const INDEX_ASSET: &str = "index.html";
const HTML_MIME_PREFIX: &str = "text/html";
const HTML_EXTENSIONS: [&str; 2] = ["html", "htm"];
const MIN_GZIP_BYTES: usize = 1024;
const MAX_GZIP_CACHE_ENTRIES: usize = 128;
const IMMUTABLE_CACHE_CONTROL: &str = "public, max-age=31536000, immutable";

/// What `<base href>` is when the workbench is served from the root, which is every LAN request.
const DEFAULT_BASE_HREF: &str = "/";
/// Start of the tag the bundler emits; its exact spelling (`/>` or `>`) is not relied upon.
const BASE_TAG_OPENING: &str = "<base";
/// A relay's base is `/d/<deviceId>/`, so anything remotely this long is not one.
const MAX_BASE_LENGTH: usize = 128;

const SECURE_FORWARDED_PROTO: &str = "https";

/// A client that never authenticates must not hold a slot open.
const AUTH_TIMEOUT: Duration = Duration::from_secs(5);
/// The client pings every 20 s, so three missed pings end the connection.
const IDLE_TIMEOUT: Duration = Duration::from_secs(60);
/// Enough for a burst of terminal output without letting a stalled socket buffer without bound.
const OUTBOUND_CAPACITY: usize = 256;
/// Enough headroom for rapid wheel or paste bursts without stalling the socket's event loop.
const INPUT_QUEUE_CAPACITY: usize = 256;

/// WebSocket close codes. 1001 is the standard "going away"; the 44xx values are application
/// specific and the frontend maps them onto its own reconnect behaviour.
const CLOSE_GOING_AWAY: u16 = 1001;
/// A frame that broke the session envelope: not a client error to retry, an attack to end.
const CLOSE_PROTOCOL_ERROR: u16 = 1002;
const CLOSE_UNAUTHORIZED: u16 = 4401;
const CLOSE_AUTH_TIMEOUT: u16 = 4408;

const UNKNOWN_PEER_MESSAGE: &str = "无法确定请求来源地址。";
const HANDSHAKE_EXPECTED_MESSAGE: &str = "第一帧必须是鉴权帧。";
const MALFORMED_HANDSHAKE_MESSAGE: &str = "握手参数格式不正确。";
/// Refuses the v1 handshake where the page could have sealed the session, so a man in the middle
/// cannot force the downgrade and read the token out of the `auth` frame.
const SEALED_REQUIRED_MESSAGE: &str = "此连接要求加密握手，请改用 HTTPS 打开远程工作台。";
const UNSEALED_FRAME_MESSAGE: &str = "加密会话上收到了未封装的帧。";
const UNEXPECTED_SEAL_MESSAGE: &str = "未完成加密握手就发送了封装帧。";
const NESTED_SEAL_MESSAGE: &str = "封装帧内不允许再嵌套封装帧。";

/// Tells every open WebSocket task what the service wants it to do next.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConnectionCommand {
    Run,
    /// The service is shutting down.
    Stop,
    /// The token was rotated, so every client has to present the new one.
    Reauthenticate,
}

impl ConnectionCommand {
    fn close_frame(self) -> Option<CloseFrame> {
        match self {
            Self::Run => None,
            Self::Stop => Some(CloseFrame {
                code: CLOSE_GOING_AWAY,
                reason: Utf8Bytes::from_static("远程访问服务已停止。"),
            }),
            Self::Reauthenticate => Some(CloseFrame {
                code: CLOSE_UNAUTHORIZED,
                reason: Utf8Bytes::from_static("访问令牌已更换，请重新连接。"),
            }),
        }
    }
}

/// Everything a request handler needs; cloned into every connection task behind an `Arc`.
pub struct ServerContext {
    pub app: AppHandle,
    pub hub: Arc<RemoteEventHub>,
    pub auth: Arc<RemoteAuth>,
    pub commands: watch::Receiver<ConnectionCommand>,
    /// TLS on the LAN listener or HTTPS on the configured relay endpoint.
    pub secure: bool,
    /// LAN listener only: the port a request's `Host` has to name.
    pub port: u16,
    pub version: String,
    /// Whether this router serves the relay tunnel rather than the LAN listener.
    ///
    /// Both routers share every handler; the three places that differ — origin validation, the
    /// source address and the shell document — branch on this rather than on the presence of a
    /// forwarding header, because a header can be forged on the local network and a listener
    /// cannot.
    pub via_relay: bool,
}

pub fn router(context: Arc<ServerContext>) -> Router {
    Router::new()
        .route(HEALTH_PATH, get(health))
        .route(WEBSOCKET_PATH, get(websocket))
        .fallback(static_asset)
        // `no-cache` means "revalidate", not "do not store": paired with the `ETag` below it lets a
        // browser answer a reload with a conditional request, so an unchanged bundle crosses the
        // tunnel once per version instead of once per refresh.
        .layer(axum::middleware::map_response(attach_no_cache))
        .with_state(context)
}

async fn attach_no_cache(mut response: Response) -> Response {
    response
        .headers_mut()
        .entry(header::CACHE_CONTROL)
        .or_insert(HeaderValue::from_static("no-cache"));
    response
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct HealthResponse {
    version: String,
    headless: bool,
}

/// Unauthenticated on purpose: it only reports the version, and a client needs it to tell a
/// reachable Termexo apart from an unrelated service squatting on the port.
async fn health(State(context): State<Arc<ServerContext>>) -> Json<HealthResponse> {
    Json(HealthResponse {
        version: context.version.clone(),
        headless: cfg!(not(feature = "desktop")),
    })
}

/// How the shell document has to be rendered for one request.
///
/// The LAN listener always serves the workbench from the root over the scheme it terminates
/// itself; behind a relay both facts come from the entry relay's forwarding headers.
#[derive(Debug, PartialEq, Eq)]
struct DocumentContext {
    base: String,
    secure: bool,
    headless: bool,
}

impl DocumentContext {
    fn resolve(context: &ServerContext, headers: &HeaderMap) -> Self {
        if !context.via_relay {
            return Self {
                base: DEFAULT_BASE_HREF.to_string(),
                secure: context.secure,
                headless: cfg!(not(feature = "desktop")),
            };
        }
        Self {
            base: sanitized_base(header_str(headers, HEADER_TERMEXO_BASE)),
            headless: cfg!(not(feature = "desktop")),
            secure: header_str(headers, HEADER_FORWARDED_PROTO) == Some(SECURE_FORWARDED_PROTO),
        }
    }
}

fn header_str<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers.get(name).and_then(|value| value.to_str().ok())
}

/// Keeps a base path that could break out of the `href` attribute, or that is not an absolute
/// directory, from ever reaching the document; such a header means a broken relay, not a new form.
fn sanitized_base(raw: Option<&str>) -> String {
    let accepted = raw.filter(|value| {
        value.starts_with('/')
            && value.ends_with('/')
            // A protocol-relative base points the whole bundle at another host.
            && !value.starts_with("//")
            && !value.contains("..")
            && value.len() <= MAX_BASE_LENGTH
            && value.bytes().all(is_base_byte)
    });
    accepted.unwrap_or(DEFAULT_BASE_HREF).to_string()
}

const fn is_base_byte(byte: u8) -> bool {
    matches!(byte, b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' | b'/' | b'-' | b'_' | b'.' | b'~')
}

async fn static_asset(
    State(context): State<Arc<ServerContext>>,
    headers: HeaderMap,
    uri: Uri,
) -> Response {
    serve_asset(&context, &headers, uri.path())
}

fn serve_asset(context: &ServerContext, headers: &HeaderMap, request_path: &str) -> Response {
    let page = DocumentContext::resolve(context, headers);
    workbench_asset(&context.app, &context.version, headers, request_path, page)
}

/// A pinned desktop window uses our own workbench and an isolated loopback origin.
/// Never load remote scripts into a local WebView origin.
#[cfg(feature = "desktop")]
pub(crate) fn desktop_asset(
    app: &AppHandle,
    headers: &HeaderMap,
    path: &str,
    base: &str,
    headless: bool,
) -> Response {
    workbench_asset(app, &crate::runtime::version(app), headers, path, DocumentContext {
        base: sanitized_base(Some(base)),
        secure: true,
        headless,
    })
}

fn workbench_asset(app: &AppHandle, version: &str, headers: &HeaderMap, request_path: &str, page: DocumentContext) -> Response {
    let requested = request_path.trim_start_matches('/');
    // A path without a file extension is a client-side route, so it gets the shell document.
    let target = match asset_extension(requested) {
        Some(_) => requested.to_string(),
        None => INDEX_ASSET.to_string(),
    };

    let Some(asset) = crate::runtime::asset(app, &target) else {
        // A resolvable shell document proves the bundle is there, so the miss is this file alone.
        let shell_available =
            target == INDEX_ASSET || crate::runtime::asset(app, INDEX_ASSET).is_some();
        return missing_asset_response(shell_available);
    };
    if is_production_html_fallback(&target, &asset.mime_type) {
        return (StatusCode::NOT_FOUND, "资源不存在。").into_response();
    }

    let etag = asset_etag(version, &target, &page.base);
    let compressible = is_compressible_mime(&asset.mime_type);
    let immutable = is_immutable_hashed_asset(&target, crate::runtime::is_dev());
    if matches_if_none_match(headers, &etag) {
        let mut response = (StatusCode::NOT_MODIFIED, [(header::ETAG, etag)]).into_response();
        apply_asset_cache_headers(response.headers_mut(), compressible, immutable);
        return response;
    }

    let wants_gzip = compressible && accepts_gzip(headers);
    let mut response = if target == INDEX_ASSET {
        let document = render_shell_document(
            &String::from_utf8_lossy(&asset.bytes),
            version,
            &page,
        );
        if wants_gzip && document.len() >= MIN_GZIP_BYTES {
            if let Some(compressed) = gzip_bytes(document.as_bytes()) {
                let mut res = (
                    [
                        (header::CONTENT_TYPE, asset.mime_type.clone()),
                        (header::ETAG, etag),
                    ],
                    compressed,
                )
                    .into_response();
                res.headers_mut()
                    .insert(header::CONTENT_ENCODING, HeaderValue::from_static("gzip"));
                res
            } else {
                (
                    [
                        (header::CONTENT_TYPE, asset.mime_type.clone()),
                        (header::ETAG, etag),
                    ],
                    document,
                )
                    .into_response()
            }
        } else {
            (
                [
                    (header::CONTENT_TYPE, asset.mime_type.clone()),
                    (header::ETAG, etag),
                ],
                document,
            )
                .into_response()
        }
    } else if wants_gzip && asset.bytes.len() >= MIN_GZIP_BYTES {
        let compressed = if crate::runtime::is_dev() {
            gzip_bytes(&asset.bytes).map(Bytes::from)
        } else {
            cached_gzip_asset(version, &target, &asset.bytes)
        };
        if let Some(compressed) = compressed {
            let mut res = (
                [
                    (header::CONTENT_TYPE, asset.mime_type.clone()),
                    (header::ETAG, etag),
                ],
                compressed,
            )
                .into_response();
            res.headers_mut()
                .insert(header::CONTENT_ENCODING, HeaderValue::from_static("gzip"));
            res
        } else {
            (
                [
                    (header::CONTENT_TYPE, asset.mime_type.clone()),
                    (header::ETAG, etag),
                ],
                asset.bytes,
            )
                .into_response()
        }
    } else {
        (
            [
                (header::CONTENT_TYPE, asset.mime_type.clone()),
                (header::ETAG, etag),
            ],
            asset.bytes,
        )
            .into_response()
    };
    apply_asset_cache_headers(response.headers_mut(), compressible, immutable);
    response
}

fn apply_asset_cache_headers(headers: &mut HeaderMap, compressible: bool, immutable: bool) {
    if compressible {
        headers.insert(header::VARY, HeaderValue::from_static("Accept-Encoding"));
    }
    if immutable {
        headers.insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static(IMMUTABLE_CACHE_CONTROL),
        );
    }
}

fn accepts_gzip(headers: &HeaderMap) -> bool {
    headers
        .get_all(header::ACCEPT_ENCODING)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .any(|directive| {
            let mut parts = directive.split(';').map(str::trim);
            let Some(encoding) = parts.next() else {
                return false;
            };
            if !encoding.eq_ignore_ascii_case("gzip") {
                return false;
            }
            for param in parts {
                if let Some((key, raw_q)) = param.split_once('=') {
                    if key.trim().eq_ignore_ascii_case("q") {
                        return raw_q.trim().parse::<f32>().map(|q| q > 0.0).unwrap_or(false);
                    }
                }
            }
            true
        })
}

fn is_compressible_mime(mime: &str) -> bool {
    let media_type = mime.split(';').next().unwrap_or("").trim();
    media_type.len() >= 5 && media_type[..5].eq_ignore_ascii_case("text/")
        || media_type.eq_ignore_ascii_case("application/javascript")
        || media_type.eq_ignore_ascii_case("application/json")
        || media_type.eq_ignore_ascii_case("application/manifest+json")
        || media_type.eq_ignore_ascii_case("image/svg+xml")
        || media_type.eq_ignore_ascii_case("application/wasm")
}

/// Angular's production build emits content-hashed root bundles (`main-XXXX.js`, `chunk-XXXX.js`,
/// `styles-XXXX.css`, `polyfills-XXXX.js`). Letting browsers cache them immutably avoids 15-25
/// conditional 304 round trips through the relay on every reload, while `index.html` and unhashed
/// files continue to revalidate via `no-cache` + `ETag`.
fn is_immutable_hashed_asset(target: &str, is_dev: bool) -> bool {
    if is_dev || target == INDEX_ASSET || target.contains('/') {
        return false;
    }
    let Some((stem, extension)) = target.rsplit_once('.') else {
        return false;
    };
    if !extension.eq_ignore_ascii_case("js") && !extension.eq_ignore_ascii_case("css") {
        return false;
    }
    ["chunk-", "main-", "styles-", "polyfills-"]
        .iter()
        .find_map(|prefix| stem.strip_prefix(prefix))
        .is_some_and(|hash| {
            hash.len() >= 8
                && hash
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
        })
}

fn gzip_bytes(raw: &[u8]) -> Option<Vec<u8>> {
    let mut encoder = GzEncoder::new(Vec::new(), Compression::fast());
    encoder.write_all(raw).ok()?;
    let encoded = encoder.finish().ok()?;
    (encoded.len() < raw.len()).then_some(encoded)
}

fn cached_gzip_asset(version: &str, target: &str, raw: &[u8]) -> Option<Bytes> {
    static CACHE: OnceLock<Mutex<(String, HashMap<String, Option<Bytes>>)>> = OnceLock::new();
    let cache = CACHE.get_or_init(|| Mutex::new((String::new(), HashMap::new())));
    {
        let guard = cache.lock().unwrap_or_else(|e| e.into_inner());
        if guard.0 == version {
            if let Some(hit) = guard.1.get(target) {
                return hit.clone();
            }
        }
    }
    let encoded = gzip_bytes(raw).map(Bytes::from);
    let mut guard = cache.lock().unwrap_or_else(|e| e.into_inner());
    if guard.0 != version {
        guard.0.clear();
        guard.0.push_str(version);
        guard.1.clear();
    }
    if guard.1.len() < MAX_GZIP_CACHE_ENTRIES {
        guard.1.insert(target.to_owned(), encoded.clone());
    }
    encoded
}

/// The validator a conditional request is answered against.
///
/// It is weak because the shell document is rendered per request — the same version under the same
/// base is the same page, not the same bytes — and it carries the base because the very same asset
/// path is a different document behind a relay than it is on the LAN.
fn asset_etag(version: &str, target: &str, base: &str) -> String {
    format!("W/\"{version}:{base}:{target}\"")
}

fn matches_if_none_match(headers: &HeaderMap, etag: &str) -> bool {
    header_str(headers, header::IF_NONE_MATCH.as_str())
        .is_some_and(|value| value.split(',').any(|candidate| candidate.trim() == etag))
}

/// In dev the resolver reads `frontendDist` straight from disk and has no SPA fallback, so a miss
/// can mean either that the Angular bundle was never built or that this one file is absent. Only
/// the first is worth a 503 telling the user to build; a single missing file is an ordinary 404.
fn missing_asset_response(shell_available: bool) -> Response {
    match missing_asset_status(crate::runtime::is_dev(), shell_available) {
        StatusCode::SERVICE_UNAVAILABLE => (
            StatusCode::SERVICE_UNAVAILABLE,
            "尚未构建前端产物，请先运行 npm run build。",
        )
            .into_response(),
        status => (status, "资源不存在。").into_response(),
    }
}

fn missing_asset_status(is_dev: bool, shell_available: bool) -> StatusCode {
    if is_dev && !shell_available {
        return StatusCode::SERVICE_UNAVAILABLE;
    }
    StatusCode::NOT_FOUND
}

fn asset_extension(path: &str) -> Option<&str> {
    let file = path.rsplit('/').next()?;
    let (_, extension) = file.rsplit_once('.')?;
    (!extension.is_empty()).then_some(extension)
}

/// Detects the production resolver answering a missing file with `index.html`.
///
/// `AppManager::get_asset` falls back to the shell document for any unknown path and sniffs the
/// result as `text/html`. Serving that for `main-ABC123.js` would hand the browser HTML where it
/// expects a script, so a real 404 is both more honest and easier to debug.
fn is_production_html_fallback(target: &str, mime_type: &str) -> bool {
    if target == INDEX_ASSET || !mime_type.starts_with(HTML_MIME_PREFIX) {
        return false;
    }
    !asset_extension(target)
        .map(|extension| HTML_EXTENSIONS.contains(&extension.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

/// Renders `index.html` for one request: the descriptor the bundle reads, and — behind a relay —
/// the base path the browser resolves every asset and the WebSocket address against.
fn render_shell_document(document: &str, version: &str, page: &DocumentContext) -> String {
    let injected = inject_runtime_meta(document, &runtime_meta(version, page.secure, page.headless));
    rewrite_base_href(&injected, &page.base)
}

/// The descriptor that tells the Angular bundle it is running remotely.
fn runtime_meta(version: &str, secure: bool, headless: bool) -> String {
    let descriptor = serde_json::json!({
        "version": version,
        "secure": secure,
        "headless": headless,
    })
    .to_string();
    // The attribute is single-quoted so the JSON's own double quotes survive untouched.
    format!(
        "<meta name=\"termexo-remote\" content='{}'>",
        descriptor.replace('\'', "&#39;")
    )
}

fn inject_runtime_meta(document: &str, meta: &str) -> String {
    match document.find("</head>") {
        Some(index) => {
            let mut injected = String::with_capacity(document.len() + meta.len());
            injected.push_str(&document[..index]);
            injected.push_str(meta);
            injected.push_str(&document[index..]);
            injected
        }
        // No head to inject into: the meta still has to be parsed before the bundle runs.
        None => format!("{meta}{document}"),
    }
}

/// Points the document at the path the relay serves this device under.
///
/// The whole tag is replaced rather than the attribute, because the bundler decides whether it
/// writes `<base href="/">` or `<base href="/" />` and either spelling has to be retargeted.
fn rewrite_base_href(document: &str, base: &str) -> String {
    if base == DEFAULT_BASE_HREF {
        return document.to_string();
    }
    let Some(start) = document.find(BASE_TAG_OPENING) else {
        tracing::warn!("前端产物缺少 <base> 标签，经中继打开的页面将解析错资源地址");
        return document.to_string();
    };
    let Some(offset) = document[start..].find('>') else {
        return document.to_string();
    };
    let mut rewritten = String::with_capacity(document.len() + base.len());
    rewritten.push_str(&document[..start]);
    rewritten.push_str("<base href=\"");
    rewritten.push_str(base);
    rewritten.push_str("\">");
    rewritten.push_str(&document[start + offset + 1..]);
    rewritten
}

/// The address of the browser on the other end, whichever route the request came in on.
///
/// The failure lockout counts against it, so behind a relay it has to be the browser's own address:
/// counting the relay's egress address instead would lock every remote viewer out at once.
struct ClientPeer(IpAddr);

impl FromRequestParts<Arc<ServerContext>> for ClientPeer {
    type Rejection = (StatusCode, &'static str);

    async fn from_request_parts(
        parts: &mut Parts,
        context: &Arc<ServerContext>,
    ) -> Result<Self, Self::Rejection> {
        let address = if context.via_relay {
            forwarded_peer(&parts.headers)
        } else {
            parts
                .extensions
                .get::<ConnectInfo<SocketAddr>>()
                .map(|ConnectInfo(peer)| peer.ip())
        };
        address
            .map(Self)
            .ok_or((StatusCode::FORBIDDEN, UNKNOWN_PEER_MESSAGE))
    }
}

/// The first entry of `X-Forwarded-For`, which the entry relay sets to the browser's own address.
fn forwarded_peer(headers: &HeaderMap) -> Option<IpAddr> {
    header_str(headers, HEADER_FORWARDED_FOR)?
        .split(',')
        .next()?
        .trim()
        .parse()
        .ok()
}

async fn websocket(
    State(context): State<Arc<ServerContext>>,
    ClientPeer(peer): ClientPeer,
    headers: HeaderMap,
    upgrade: WebSocketUpgrade,
) -> Response {
    if let Err(message) = validate_request_origin(&headers, &context) {
        return (StatusCode::FORBIDDEN, message).into_response();
    }
    let sealed_required = requires_sealed_session(
        context.via_relay,
        DocumentContext::resolve(&context, &headers).secure,
    );
    upgrade.on_upgrade(move |socket| handle_connection(socket, context, peer, sealed_required))
}

/// Whether this connection has to complete the sealed v2 handshake.
///
/// Everything a relay carries crosses a machine the user may not own, and every page served over
/// https has WebCrypto, so both refuse the v1 frame: tolerating it would let a man in the middle
/// force the downgrade and read the token out of the handshake. That leaves one case where v1
/// survives — a plain-http page on the local network — and there the browser withholds
/// `crypto.subtle` entirely while the hop never had any confidentiality to lose.
fn requires_sealed_session(via_relay: bool, page_is_secure: bool) -> bool {
    via_relay || page_is_secure
}

fn validate_request_origin(
    headers: &HeaderMap,
    context: &ServerContext,
) -> Result<(), &'static str> {
    if context.via_relay {
        return validate_tunnel_origin(headers);
    }
    validate_lan_origin(headers, context.secure, context.port)
}

/// Rejects an upgrade whose `Host` or `Origin` is not this very service.
///
/// Without it any page the user visits could open a WebSocket to `https://127.0.0.1:7420` and,
/// with a leaked token, drive the workbench. The forwarding headers are deliberately not read
/// here: on the local network anyone can send them, and the listener already proves the route.
fn validate_lan_origin(headers: &HeaderMap, secure: bool, port: u16) -> Result<(), &'static str> {
    let host = header_str(headers, header::HOST.as_str()).ok_or("缺少 Host 头。")?;
    if host_port(host, secure) != Some(port) {
        return Err("Host 与服务端口不一致。");
    }
    if let Some(origin) = header_str(headers, header::ORIGIN.as_str()) {
        let scheme = if secure { "https" } else { "http" };
        if origin != format!("{scheme}://{host}") {
            return Err("Origin 与服务地址不一致。");
        }
    }
    Ok(())
}

/// Behind a relay the `Host` is the tunnel's synthetic authority, so the address the browser
/// actually typed is the one the entry relay forwards. Every page reaching this router came out of
/// a browser, so a missing `Origin` is a malformed request rather than a tolerable client.
fn validate_tunnel_origin(headers: &HeaderMap) -> Result<(), &'static str> {
    let proto = header_str(headers, HEADER_FORWARDED_PROTO).ok_or("缺少转发协议头。")?;
    let host = header_str(headers, HEADER_FORWARDED_HOST).ok_or("缺少转发主机头。")?;
    let origin = header_str(headers, header::ORIGIN.as_str()).ok_or("缺少 Origin 头。")?;
    if origin != format!("{proto}://{host}") {
        return Err("Origin 与中继地址不一致。");
    }
    Ok(())
}

fn host_port(host: &str, secure: bool) -> Option<u16> {
    // An IPv6 host is bracketed, so only the part after the closing bracket can carry a port.
    let authority = match host.strip_prefix('[').and(host.find(']')) {
        Some(end) => &host[end + 1..],
        None => host,
    };
    match authority.rsplit_once(':') {
        Some((_, port)) => port.parse().ok(),
        None => Some(if secure { 443 } else { 80 }),
    }
}

/// The handshake frame, in either of the two shapes a client may send it.
///
/// A v1 client carries the token itself; a v2 client carries its half of the nonce and a proof
/// that it holds the token, and the token never crosses the wire at all.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AuthFrame {
    /// Opt in with an empty set before any output can queue. Terminal ids follow after ready,
    /// inside the sealed channel for relayed sessions.
    #[serde(default)]
    terminal_subscriptions: bool,
    #[serde(default)]
    mail_id: Option<String>,
    /// Absent on a v1 frame, which is exactly how the two are told apart.
    #[serde(default = "legacy_protocol")]
    protocol: u8,
    /// Identifies the viewer so its terminal viewports can be released when it disconnects.
    #[serde(default)]
    client_id: String,
    /// v1 only: the access token in the clear.
    #[serde(default)]
    token: String,
    /// v2 only: the client's half of the handshake nonce, base64url.
    #[serde(default)]
    nonce_c: String,
    /// v2 only: HMAC over both nonces under the key derived from the token, base64url.
    #[serde(default)]
    proof: String,
}

const fn legacy_protocol() -> u8 {
    1
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "kebab-case")]
enum ClientFrame {
    Auth(AuthFrame),
    /// Every frame of a sealed session; the read loop unwraps it before acting on what is inside.
    Sealed(SealedFrame),
    TerminalSubscriptions {
        #[serde(rename = "terminalIds")]
        terminal_ids: HashSet<String>,
    },
    Invoke {
        id: i64,
        command: String,
        #[serde(default)]
        args: Option<Value>,
    },
    Ping,
    Pong,
}

#[derive(Debug, Serialize)]
#[serde(tag = "type", rename_all = "kebab-case")]
enum ServerFrame {
    /// The first frame on every connection: the server's half of the handshake nonce, the highest
    /// protocol it speaks, and whether this link will take the older handshake at all.
    Challenge {
        protocol: u8,
        #[serde(rename = "nonceS")]
        nonce_s: String,
        /// Said up front so a page that cannot seal withholds the token instead of sending it.
        ///
        /// The older handshake carries the access token in the clear. Refusing it after the frame
        /// has arrived keeps the session closed but not the token secret — it has already crossed
        /// the network, through the relay, by the time the refusal is written. A client told in
        /// advance never puts it on the wire.
        #[serde(rename = "sealedRequired")]
        sealed_required: bool,
    },
    /// Every frame of a sealed session travels inside this one.
    Sealed(SealedFrame),
    Ready {
        #[serde(skip_serializing_if = "Option::is_none")]
        mail: Option<super::mail_links::Ready>,
        #[serde(rename = "serverVersion")]
        server_version: String,
        #[serde(rename = "readOnly")]
        read_only: bool,
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        headless: bool,
        #[serde(
            rename = "terminalSubscriptions",
            skip_serializing_if = "std::ops::Not::not"
        )]
        terminal_subscriptions: bool,
    },
    AuthFailed {
        reason: String,
    },
    Result {
        id: i64,
        ok: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        value: Option<Value>,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<Value>,
    },
    /// The connection fell behind and lost events; the client has to replay from scratch.
    Resync,
    Pong,
}

impl ServerFrame {
    fn into_message(self) -> Message {
        match serde_json::to_string(&self) {
            Ok(encoded) => Message::text(encoded),
            Err(error) => {
                tracing::warn!(%error, "无法序列化远程帧");
                Message::text("{\"type\":\"resync\"}")
            }
        }
    }
}

type SocketSink = SplitSink<WebSocket, Message>;
type SocketStream = SplitStream<WebSocket>;

/// Drops a disconnected viewer's terminal viewports, whatever ended the connection.
struct ViewportGuard {
    app: AppHandle,
    client_id: String,
}

impl Drop for ViewportGuard {
    fn drop(&mut self) {
        if self.client_id.is_empty() {
            return;
        }
        self.app
            .state::<crate::pty::PtyManager>()
            .remove_viewer(&self.client_id, &self.app);
    }
}

/// Kept alive by the connection and by in-flight writes. Mark a lost
/// acknowledgement uncertain only after the last queued write has finished.
/// Tracking successful claims (rather than client-supplied IDs) prevents an
/// unrelated socket closing from changing another sender's task.
struct DeliveryGuard {
    context: Arc<ServerContext>,
    claimed: std::sync::Mutex<HashSet<String>>,
}

impl Drop for DeliveryGuard {
    fn drop(&mut self) {
        let claimed = self.claimed.get_mut().unwrap_or_else(|e| e.into_inner());
        if claimed.is_empty() {
            return;
        }
        let app = &self.context.app;
        let database = app.state::<crate::database::WorkspaceDatabase>();
        let mut changed = false;
        for operation in claimed.drain() {
            match database.interrupt_todo_delivery(&operation) {
                Ok(updated) => changed |= updated,
                Err(error) => tracing::warn!(%error,"无法标记已断开的任务投递"),
            }
        }
        if changed {
            bridge::broadcast_event(
                app,
                &self.context.hub,
                bridge::EVENT_TODO_DELIVERY_INTERRUPTED,
                &(),
            );
        }
    }
}

enum ViewerEvents {
    Filtered(bridge::RemoteEventSubscription),
    Unfiltered {
        receiver: broadcast::Receiver<Arc<bridge::RemoteEvent>>,
        subscriptions: Option<HashSet<String>>,
    },
}

impl ViewerEvents {
    async fn recv(&mut self) -> Result<Arc<bridge::RemoteEvent>, broadcast::error::RecvError> {
        match self {
            Self::Filtered(sub) => sub.recv().await,
            Self::Unfiltered { receiver, .. } => receiver.recv().await,
        }
    }

    fn subscriptions(&self) -> Option<&HashSet<String>> {
        match self {
            Self::Filtered(sub) => Some(sub.subscriptions()),
            Self::Unfiltered { subscriptions, .. } => subscriptions.as_ref(),
        }
    }

    fn set_subscriptions(&mut self, terminal_ids: HashSet<String>) {
        match self {
            Self::Filtered(sub) => sub.set_subscriptions(terminal_ids),
            Self::Unfiltered { subscriptions, .. } => *subscriptions = Some(terminal_ids),
        }
    }
}

/// What one handshake produced: who the viewer is, and — on a v2 session — the envelope layer
/// every later frame passes through.
struct Session {
    mail: Option<super::mail_links::Session>,
    terminal_subscriptions: bool,
    client_id: String,
    read_only: bool,
    sealer: Option<FrameSealer>,
    opener: Option<FrameOpener>,
}

async fn handle_connection(
    socket: WebSocket,
    context: Arc<ServerContext>,
    peer: IpAddr,
    sealed_required: bool,
) {
    let (mut sink, mut stream) = socket.split();
    let Ok(session) = authenticate(&mut sink, &mut stream, &context, peer, sealed_required).await
    else {
        return;
    };
    let Session {
        mail,
        terminal_subscriptions,
        client_id,
        read_only,
        mut sealer,
        mut opener,
    } = session;

    if let Some(link) = mail {
        if let (Some(opener), Some(sealer)) = (opener, sealer) {
            mail_connection(&context, peer, link, sink, stream, opener, sealer).await;
        }
        return;
    }

    let can_share = cfg!(not(feature = "desktop")) && context.secure && !read_only && opener.is_some();
    if client_id == super::agent_network::CLIENT {
        if can_share {
            if let (Some(opener), Some(sealer), Ok(socket)) = (opener, sealer, sink.reunite(stream)) {
                let mut commands = context.commands.clone();
                let link = super::agent_network::Link::new(socket, opener, sealer);
                tokio::select! {
                    _ = commands.changed() => {},
                    _ = context.hub.agent_network.serve(link) => {},
                }
            }
        }
        return;
    }
    let network_window = can_share.then(|| context.hub.agent_network.register(&client_id));
    let mut sharing = context.hub.agent_network.subscribe();
    if *sharing.borrow() {
        sharing.mark_changed();
    }
    // Counted only once authenticated, so a probe cannot inflate the client count shown in the
    // settings panel.
    let _client = context.hub.register_client();
    // Releases this viewer's terminal viewports however the connection ends, so the terminals it
    // was holding at its own width can grow back for whoever is still watching.
    let _viewports = ViewportGuard {
        app: context.app.clone(),
        client_id: if read_only { String::new() } else { client_id.clone() },
    };
    let (outbound, mut outbound_rx) = mpsc::channel::<Message>(OUTBOUND_CAPACITY);
    // Command results arrive from spawned tasks, so exactly one task owns the sink — which is also
    // what keeps the seal counters in step with the order the frames actually leave.
    let writer = crate::runtime::async_runtime::spawn(async move {
        while let Some(message) = outbound_rx.recv().await {
            let message = match sealer.as_mut() {
                Some(sealer) => seal_message(message, sealer),
                None => message,
            };
            if sink.send(message).await.is_err() {
                break;
            }
        }
        let _ = sink.close().await;
    });

    let inputs = terminal_input_queue();
    let deliveries = Arc::new(DeliveryGuard {
        context: context.clone(),
        claimed: Default::default(),
    });
    // A transfer is scoped to this authenticated connection. No desktop IPC
    // command exposes the receiver, and another client cannot append to its file.
    let mut transfer = crate::agent_transfer::Transfer::default();
    let agent_root = context
        .app
        .state::<crate::storage::DataDirectories>()
        .active
        .join("agents");
    // Older workbenches expect all output. An opted-in viewer starts with no visible panes and
    // registers with the hub so unsubscribed host terminals never serialize or lag its channel.
    let mut events = if terminal_subscriptions {
        ViewerEvents::Filtered(context.hub.subscribe_filtered())
    } else {
        ViewerEvents::Unfiltered {
            receiver: context.hub.subscribe(),
            subscriptions: None,
        }
    };
    let mut commands = context.commands.clone();
    let mut idle_deadline = Instant::now() + IDLE_TIMEOUT;

    loop {
        tokio::select! {
            _ = tokio::time::sleep_until(idle_deadline) => {
                send_close(&outbound, CLOSE_GOING_AWAY, "连接空闲超时。").await;
                break;
            }
            changed = commands.changed() => {
                if changed.is_err() {
                    break;
                }
                let command = *commands.borrow_and_update();
                if let Some(frame) = command.close_frame() {
                    let _ = outbound.send(Message::Close(Some(frame))).await;
                    break;
                }
            }
            changed = sharing.changed() => {
                if changed.is_err() { break; }
                let active = *sharing.borrow_and_update();
                let frame = serde_json::json!({"type":"event","name":"agent-network-changed","payload":active});
                if outbound.send(Message::text(frame.to_string())).await.is_err() { break; }
            }
            event = events.recv() => match event {
                Ok(frame) => {
                    let Some(encoded) = frame.for_viewer(events.subscriptions()) else { continue };
                    if outbound.send(Message::text(encoded)).await.is_err() {
                        break;
                    }
                }
                // The client consumed events more slowly than the PTYs produced them, so the
                // gap is announced instead of silently delivering a torn stream.
                Err(broadcast::error::RecvError::Lagged(skipped)) => {
                    tracing::warn!(%peer, skipped, "远程客户端事件积压，已请求重新同步");
                    if outbound.send(ServerFrame::Resync.into_message()).await.is_err() {
                        break;
                    }
                }
                Err(broadcast::error::RecvError::Closed) => break,
            },
            incoming = stream.next() => {
                let Some(Ok(message)) = incoming else { break };
                idle_deadline = Instant::now() + IDLE_TIMEOUT;
                match decode_incoming(message, opener.as_mut(), peer) {
                    Incoming::Skip => {}
                    Incoming::Closed => break,
                    Incoming::Violation(reason) => {
                        // Only the reason is logged: the frame's contents never are.
                        tracing::warn!(%peer, reason, "远程连接违反协议，已断开");
                        send_close(&outbound, CLOSE_PROTOCOL_ERROR, reason).await;
                        break;
                    }
                    Incoming::Frame(ClientFrame::Invoke { id, command, .. })
                        if command == "email_notifications" && (opener.is_none() || !context.secure) => {
                        let frame = ServerFrame::Result {
                            id, ok: false, value: None,
                            error: Some(Value::String("secure_connection_required".into())),
                        };
                        if outbound.send(frame.into_message()).await.is_err() { break; }
                    }
                    Incoming::Frame(ClientFrame::Invoke { id, command, args }) if command == crate::agent_transfer::COMMAND => {
                        let root = agent_root.clone();
                        let sealed = opener.is_some();
                        let handled = tokio::task::spawn_blocking(move || {
                            let result = transfer.handle(&root, sealed, read_only, args.unwrap_or(Value::Null));
                            (transfer, result)
                        }).await;
                        let Ok((returned, result)) = handled else { break };
                        transfer = returned;
                        // Only a successful finish returns an agent. Keep file paths and
                        // digests private to the requesting connection.
                        if let Ok(receipt) = &result {
                            if let Some(agent) = receipt.get("agent").and_then(Value::as_str) {
                                bridge::broadcast_event(&context.app, &context.hub, bridge::EVENT_AGENT_INSTALLED, &agent);
                            }
                        }
                        idle_deadline = Instant::now() + IDLE_TIMEOUT;
                        let frame = match result {
                            Ok(value) => ServerFrame::Result {id,ok:true,value:Some(value),error:None},
                            Err(message) => ServerFrame::Result {id,ok:false,value:None,error:Some(Value::String(message))},
                        };
                        if outbound.send(frame.into_message()).await.is_err() { break; }
                    }
                    Incoming::Frame(frame) => {
                        if !handle_client_frame(frame, &deliveries, &outbound, &inputs, peer, read_only, &mut events).await {
                            break;
                        }
                    }
                }
            }
        }
    }

    drop(network_window);
    drop(inputs);
    drop(deliveries);
    drop(outbound);
    let _ = writer.await;
}

/// A short-lived link has a separate, sequential command loop. It never
/// subscribes to the application event stream or enters the normal dispatcher.
async fn mail_connection(
    context: &ServerContext,
    peer: IpAddr,
    mut session: super::mail_links::Session,
    mut sink: SocketSink,
    mut stream: SocketStream,
    mut opener: FrameOpener,
    mut sealer: FrameSealer,
) {
    let _client = context.hub.register_client();
    let mut commands = context.commands.clone();
    let mut tick = tokio::time::interval(Duration::from_secs(1));
    let mut idle = Instant::now() + IDLE_TIMEOUT;
    while session.valid() {
        let frame = tokio::select! {
            _ = tick.tick() => continue,
            _ = tokio::time::sleep_until(idle) => break,
            changed = commands.changed() => {
                if changed.is_err() || commands.borrow_and_update().close_frame().is_some() { break; }
                continue;
            }
            incoming = stream.next() => {
                let Some(Ok(message)) = incoming else {break};
                idle = Instant::now()+IDLE_TIMEOUT;
                match decode_incoming(message, Some(&mut opener),peer) {
                    Incoming::Frame(ClientFrame::Ping) => ServerFrame::Pong,
                    Incoming::Frame(ClientFrame::Invoke{id,command,args}) => {
                        let result = tokio::task::spawn_blocking(move||{
                            let result=session.invoke(&command,args.unwrap_or(Value::Null));
                            (session,result)
                        }).await;
                        let Ok((returned, result))=result else {break;};
                        session=returned;
                        if !session.valid(){break;}
                        match result {
                            Ok(value)=>ServerFrame::Result{id,ok:true,value:Some(value),error:None},
                            Err(e)=>ServerFrame::Result{id,ok:false,value:None,error:Some(Value::String(e.into()))},
                        }
                    }
                    Incoming::Frame(ClientFrame::Pong) | Incoming::Skip => continue,
                    _ => break,
                }
            }
        };
        if !matches!(
            timeout(
                AUTH_TIMEOUT,
                sink.send(seal_message(frame.into_message(), &mut sealer))
            )
            .await,
            Ok(Ok(()))
        ) {
            break;
        }
    }
    let _ = timeout(AUTH_TIMEOUT, sink.close()).await;
}

/// What one incoming message means to the read loop.
enum Incoming {
    /// A frame to act on.
    Frame(ClientFrame),
    /// Nothing to do; the connection carries on.
    Skip,
    /// The peer closed the connection.
    Closed,
    /// The frame broke the protocol, so the session ends. The reason reaches the peer and the log.
    Violation(&'static str),
}

/// Unwraps one incoming message, opening the session envelope when the handshake negotiated one.
fn decode_incoming(message: Message, opener: Option<&mut FrameOpener>, peer: IpAddr) -> Incoming {
    let text = match message {
        Message::Text(text) => text,
        Message::Close(_) => return Incoming::Closed,
        // Ping/Pong are answered by the WebSocket layer and binary frames carry no protocol.
        _ => return Incoming::Skip,
    };
    let Some(frame) = parse_client_frame(text.as_bytes(), peer) else {
        return Incoming::Skip;
    };
    match (frame, opener) {
        (ClientFrame::Sealed(sealed), Some(opener)) => open_sealed(sealed, opener, peer),
        // A sealed session accepts nothing else: a plaintext frame on it is either tampering or a
        // client that lost its keys, and neither is worth carrying on with.
        (_, Some(_)) => Incoming::Violation(UNSEALED_FRAME_MESSAGE),
        (ClientFrame::Sealed(_), None) => Incoming::Violation(UNEXPECTED_SEAL_MESSAGE),
        (frame, None) => Incoming::Frame(frame),
    }
}

fn open_sealed(sealed: SealedFrame, opener: &mut FrameOpener, peer: IpAddr) -> Incoming {
    let plaintext = match opener.open(&sealed) {
        Ok(plaintext) => plaintext,
        // A frame that does not open is a replay or a forgery; only the reason is ever logged.
        Err(error) => return Incoming::Violation(error.reason()),
    };
    match parse_client_frame(&plaintext, peer) {
        // A sealed frame that does not parse came from a peer holding the key, so it is version
        // skew rather than an attack and is skipped like any other unreadable frame.
        None => Incoming::Skip,
        Some(ClientFrame::Sealed(_)) => Incoming::Violation(NESTED_SEAL_MESSAGE),
        Some(frame) => Incoming::Frame(frame),
    }
}

fn parse_client_frame(payload: &[u8], peer: IpAddr) -> Option<ClientFrame> {
    match serde_json::from_slice::<ClientFrame>(payload) {
        Ok(frame) => Some(frame),
        Err(error) => {
            tracing::warn!(%peer, %error, "远程客户端发送了无法解析的帧");
            None
        }
    }
}

/// Seals one outbound frame.
///
/// A close frame passes through untouched: its code belongs to the WebSocket layer and the browser
/// has to be able to read it even when the session key is gone.
fn seal_message(message: Message, sealer: &mut FrameSealer) -> Message {
    let Message::Text(text) = &message else {
        return message;
    };
    match sealer.seal(text.as_bytes()) {
        Ok(sealed) => ServerFrame::Sealed(sealed).into_message(),
        Err(error) => {
            tracing::warn!(reason = error.reason(), "无法封装远程帧");
            Message::Close(Some(CloseFrame {
                code: CLOSE_PROTOCOL_ERROR,
                reason: Utf8Bytes::from_static("无法加密返回帧。"),
            }))
        }
    }
}

// A browser sends individual keystrokes without waiting for a round trip. A separate
// bounded FIFO per connection keeps Enter behind the characters it submits, even
// when the PTY is slow. Receiving output, pings and unrelated commands stays concurrent.
type InputQueue = mpsc::Sender<BoxFuture<'static, ()>>;

fn terminal_input_queue() -> InputQueue {
    let (sender, mut receiver) = mpsc::channel::<BoxFuture<'static, ()>>(INPUT_QUEUE_CAPACITY);
    crate::runtime::async_runtime::spawn(async move {
        while let Some(write) = receiver.recv().await {
            write.await;
        }
    });
    sender
}

/// Returns `false` when the connection should end.
async fn handle_client_frame(
    frame: ClientFrame,
    deliveries: &Arc<DeliveryGuard>,
    outbound: &mpsc::Sender<Message>,
    inputs: &InputQueue,
    peer: IpAddr,
    read_only: bool,
    events: &mut ViewerEvents,
) -> bool {
    match frame {
        // Apply inline, before the following screen read can be dispatched.
        ClientFrame::TerminalSubscriptions { terminal_ids } => {
            events.set_subscriptions(terminal_ids);
            true
        }
        ClientFrame::Ping => outbound
            .send(ServerFrame::Pong.into_message())
            .await
            .is_ok(),
        // Already authenticated; a repeated handshake is a no-op rather than a reason to drop.
        // An envelope never reaches here — `decode_incoming` unwrapped it.
        ClientFrame::Auth(_) | ClientFrame::Pong | ClientFrame::Sealed(_) => true,
        ClientFrame::Invoke { id, command, args } => {
            let ordered = matches!(command.as_str(), "write_terminal" | "paste_terminal_image");
            let task = run_invoke(
                deliveries.clone(),
                outbound.clone(),
                peer,
                id,
                command,
                args,
                read_only,
            );
            if ordered {
                inputs.send(Box::pin(task)).await.is_ok()
            } else {
                crate::runtime::async_runtime::spawn(task);
                true
            }
        }
    }
}

async fn run_invoke(
    deliveries: Arc<DeliveryGuard>,
    outbound: mpsc::Sender<Message>,
    peer: IpAddr,
    id: i64,
    command: String,
    args: Option<Value>,
    read_only: bool,
) {
    let started = std::time::Instant::now();
    let args = args.unwrap_or_else(|| Value::Object(Default::default()));
    let claim = match command.as_str() {
        "claim_todo_delivery" => args.pointer("/delivery/operationId"),
        "settle_todo_delivery" => args.get("operationId"),
        _ => None,
    }
    .and_then(Value::as_str)
    .map(str::to_owned);
    let outcome = bridge::dispatch(&deliveries.context.app, command.clone(), args, read_only).await;
    if let (Some(operation), Ok(result)) = (claim, &outcome) {
        let mut claimed = deliveries.claimed.lock().unwrap_or_else(|e| e.into_inner());
        if command == "claim_todo_delivery" && result["kind"] == "claimed" {
            claimed.insert(operation);
        } else if command == "settle_todo_delivery" && result == true {
            claimed.remove(&operation);
        }
    }
    drop(deliveries);
    tracing::debug!(
        %peer,
        %command,
        elapsed_ms = started.elapsed().as_millis() as u64,
        ok = outcome.is_ok(),
        "远程命令已处理"
    );
    let frame = match outcome {
        Ok(value) => ServerFrame::Result {
            id,
            ok: true,
            value: Some(value),
            error: None,
        },
        Err(error) => ServerFrame::Result {
            id,
            ok: false,
            value: None,
            error: Some(error),
        },
    };
    let _ = outbound.send(frame.into_message()).await;
}

/// Runs the handshake: the server speaks first with its nonce, the client answers with a proof.
///
/// The server opening the exchange is what lets the session key cover both sides' randomness, and
/// it is why the token no longer has to travel in the first frame.
async fn authenticate(
    sink: &mut SocketSink,
    stream: &mut SocketStream,
    context: &Arc<ServerContext>,
    peer: IpAddr,
    sealed_required: bool,
) -> Result<Session, ()> {
    let challenge = match HandshakeNonce::generate() {
        Ok(nonce) => nonce,
        Err(error) => {
            tracing::warn!(%peer, %error, "无法生成握手随机数");
            close_sink(sink, CLOSE_PROTOCOL_ERROR, "无法开始加密握手。").await;
            return Err(());
        }
    };
    let offer = ServerFrame::Challenge {
        protocol: PROTOCOL_VERSION,
        nonce_s: challenge.encoded.clone(),
        sealed_required,
    };
    sink.send(offer.into_message()).await.map_err(|_| ())?;

    let first = timeout(AUTH_TIMEOUT, stream.next()).await;
    let Ok(Some(Ok(Message::Text(text)))) = first else {
        close_sink(sink, CLOSE_AUTH_TIMEOUT, "未在规定时间内完成鉴权。").await;
        return Err(());
    };
    let Ok(ClientFrame::Auth(auth)) = serde_json::from_str::<ClientFrame>(text.as_str()) else {
        reject(sink, HANDSHAKE_EXPECTED_MESSAGE).await;
        return Err(());
    };

    match choose_handshake(auth.protocol, sealed_required) {
        HandshakeChoice::Sealed => seal_session(sink, context, peer, &challenge, auth).await,
        HandshakeChoice::RefuseDowngrade => {
            tracing::warn!(%peer, "远程客户端在要求加密的连接上使用了旧握手");
            reject(sink, SEALED_REQUIRED_MESSAGE).await;
            Err(())
        }
        HandshakeChoice::Plain => {
            if auth.mail_id.is_some() {
                reject(sink, SEALED_REQUIRED_MESSAGE).await;
                return Err(());
            }
            let (_, read_only) = accept_or_reject(
                sink,
                peer,
                context.auth.authorize_access_with(peer, |expected| {
                    crate::remote::token::tokens_match(expected, &auth.token).then_some(())
                }),
            )
            .await?;
            send_ready(sink, context, None, read_only, None).await?;
            Ok(Session {
                mail: None,
                terminal_subscriptions: auth.terminal_subscriptions,
                client_id: auth.client_id,
                read_only,
                sealer: None,
                opener: None,
            })
        }
    }
}

/// What the server does with one `auth` frame.
#[derive(Debug, PartialEq, Eq)]
enum HandshakeChoice {
    /// Verify the proof and seal the rest of the session.
    Sealed,
    /// Accept the token in the clear, which only the plain-http LAN route still allows.
    Plain,
    /// Refuse: this route may not fall back to the older handshake.
    RefuseDowngrade,
}

fn choose_handshake(protocol: u8, sealed_required: bool) -> HandshakeChoice {
    if protocol >= PROTOCOL_VERSION {
        return HandshakeChoice::Sealed;
    }
    if sealed_required {
        return HandshakeChoice::RefuseDowngrade;
    }
    HandshakeChoice::Plain
}

/// Completes the v2 handshake: verifies the proof and installs the two directional frame keys.
async fn seal_session(
    sink: &mut SocketSink,
    context: &Arc<ServerContext>,
    peer: IpAddr,
    challenge: &HandshakeNonce,
    auth: AuthFrame,
) -> Result<Session, ()> {
    let (Some(client_nonce), Ok(proof)) = (
        decode_nonce(&auth.nonce_c),
        BASE64URL_NOPAD.decode(auth.proof.as_bytes()),
    ) else {
        reject(sink, MALFORMED_HANDSHAKE_MESSAGE).await;
        return Err(());
    };

    let proof_for = |token: &str| {
        let secrets = SessionSecrets::derive(token, &challenge.bytes, &client_nonce);
        secrets
            .proof_matches(&challenge.bytes, &client_nonce, &proof)
            .then_some(secrets)
    };
    let (secrets, read_only, mail, ready) = if let Some(id) = auth.mail_id.as_deref() {
        let accepted = context
            .secure
            .then(|| context.auth.mail.authenticate(id, proof_for))
            .flatten();
        let Some((secrets, session, ready)) = accepted else {
            reject(sink, "link_expired").await;
            return Err(());
        };
        (secrets, false, Some(session), Some(ready))
    } else {
        let outcome = context.auth.authorize_access_with(peer, proof_for);
        let (secrets, read_only) = accept_or_reject(sink, peer, outcome).await?;
        (secrets, read_only, None, None)
    };

    let mut sealer = secrets.sealer(Direction::ServerToClient);
    let opener = secrets.opener(Direction::ClientToServer);
    // The ready frame is the first sealed one, so opening it is how the client learns the keys
    // really do match.
    send_ready(sink, context, Some(&mut sealer), read_only, ready).await?;
    Ok(Session {
        mail,
        terminal_subscriptions: auth.terminal_subscriptions,
        client_id: auth.client_id,
        read_only,
        sealer: Some(sealer),
        opener: Some(opener),
    })
}

/// Turns a rejection into the refusal frame and the 4401 close, whichever handshake produced it.
async fn accept_or_reject<T>(
    sink: &mut SocketSink,
    peer: IpAddr,
    outcome: Result<T, AuthRejection>,
) -> Result<T, ()> {
    match outcome {
        Ok(accepted) => Ok(accepted),
        Err(rejection) => {
            // The token itself is never logged, only that this address failed.
            tracing::warn!(%peer, reason = rejection.reason(), "远程鉴权失败");
            reject(sink, rejection.reason()).await;
            Err(())
        }
    }
}

async fn send_ready(
    sink: &mut SocketSink,
    context: &Arc<ServerContext>,
    sealer: Option<&mut FrameSealer>,
    read_only: bool,
    mail: Option<super::mail_links::Ready>,
) -> Result<(), ()> {
    let ready = ServerFrame::Ready {
        terminal_subscriptions: mail.is_none(),
        mail,
        server_version: context.version.clone(),
        read_only,
        headless: cfg!(not(feature = "desktop")),
    }
    .into_message();
    let ready = match sealer {
        Some(sealer) => seal_message(ready, sealer),
        None => ready,
    };
    sink.send(ready).await.map_err(|_| ())
}

async fn reject(sink: &mut SocketSink, reason: &str) {
    let frame = ServerFrame::AuthFailed {
        reason: reason.to_string(),
    };
    let _ = sink.send(frame.into_message()).await;
    close_sink(sink, CLOSE_UNAUTHORIZED, reason).await;
}

async fn close_sink(sink: &mut SocketSink, code: u16, reason: &str) {
    let _ = sink
        .send(Message::Close(Some(CloseFrame {
            code,
            reason: Utf8Bytes::from(reason.to_string()),
        })))
        .await;
    let _ = sink.close().await;
}

async fn send_close(outbound: &mpsc::Sender<Message>, code: u16, reason: &str) {
    let _ = outbound
        .send(Message::Close(Some(CloseFrame {
            code,
            reason: Utf8Bytes::from(reason.to_string()),
        })))
        .await;
}

#[cfg(all(test, not(feature = "desktop")))]
mod terminal_socket_tests;

#[cfg(test)]
mod tests {
    use super::*;

    const RELAY_BASE: &str = "/d/abcdefghijklmnopqrstuvwxyz/";
    const SHELL_DOCUMENT: &str = "<html><head><base href=\"/\" /><title>a</title></head><body>";

    /// Any address will do; the frame checks never branch on it, they only log it.
    fn peer() -> IpAddr {
        "203.0.113.7".parse().expect("a valid address")
    }

    fn headers_of(entries: &[(&str, &str)]) -> HeaderMap {
        let mut headers = HeaderMap::new();
        for (name, value) in entries {
            headers.insert(
                axum::http::HeaderName::from_bytes(name.as_bytes()).expect("valid header name"),
                HeaderValue::from_str(value).expect("valid header"),
            );
        }
        headers
    }

    /// The forwarding headers a relay sets on every request it proxies.
    fn forwarded_headers() -> HeaderMap {
        headers_of(&[
            (HEADER_FORWARDED_FOR, "203.0.113.7"),
            (HEADER_FORWARDED_PROTO, "https"),
            (HEADER_FORWARDED_HOST, "relay.example.com"),
            (HEADER_TERMEXO_BASE, RELAY_BASE),
        ])
    }

    #[test]
    fn only_the_last_path_segment_decides_whether_a_path_has_an_extension() {
        assert_eq!(asset_extension("main-ABC.js"), Some("js"));
        assert_eq!(asset_extension("assets/logo.svg"), Some("svg"));
        assert_eq!(asset_extension("workspaces/id.with.dots/panel"), None);
        assert_eq!(asset_extension(""), None);
        assert_eq!(asset_extension("noext"), None);
    }

    #[test]
    fn a_missing_script_answered_with_the_shell_document_is_a_404() {
        assert!(is_production_html_fallback("main-ABC.js", "text/html"));
        assert!(is_production_html_fallback(
            "assets/data.json",
            "text/html; charset=utf-8"
        ));
    }

    /// Only an unbuilt bundle earns the "run npm run build" answer. Reporting it for every miss
    /// would tell a developer whose bundle is fine to rebuild it over one absent file.
    #[test]
    fn only_a_missing_bundle_reports_that_the_frontend_is_unbuilt() {
        assert_eq!(
            missing_asset_status(true, false),
            StatusCode::SERVICE_UNAVAILABLE
        );
        assert_eq!(missing_asset_status(true, true), StatusCode::NOT_FOUND);
        // Production embeds the bundle, so a miss there is always just a missing file.
        assert_eq!(missing_asset_status(false, false), StatusCode::NOT_FOUND);
        assert_eq!(missing_asset_status(false, true), StatusCode::NOT_FOUND);
    }

    #[test]
    fn real_assets_and_the_shell_document_itself_are_served() {
        assert!(!is_production_html_fallback("index.html", "text/html"));
        assert!(!is_production_html_fallback("offline.html", "text/html"));
        assert!(!is_production_html_fallback(
            "main-ABC.js",
            "text/javascript"
        ));
    }

    #[test]
    fn the_runtime_descriptor_goes_in_before_the_head_closes() {
        let injected = inject_runtime_meta("<html><head><title>a</title></head><body>", "<meta>");

        assert_eq!(injected, "<html><head><title>a</title><meta></head><body>");
    }

    #[test]
    fn a_document_without_a_head_still_receives_the_descriptor_first() {
        assert_eq!(inject_runtime_meta("<body>", "<meta>"), "<meta><body>");
    }

    #[test]
    fn the_runtime_descriptor_carries_the_version_and_the_security_flag() {
        let meta = runtime_meta("0.7.0", true, false);

        assert!(meta.starts_with("<meta name=\"termexo-remote\" content='"));
        assert!(meta.contains("\"version\":\"0.7.0\""));
        assert!(meta.contains("\"secure\":true"));
        assert!(meta.ends_with("'>"));
    }

    #[test]
    fn single_quotes_in_the_descriptor_cannot_close_the_attribute() {
        let meta = runtime_meta("0.7.0'\"><script>", true, false);

        assert!(
            !meta[meta.find("content='").unwrap() + "content='".len()..meta.len() - 2]
                .contains('\'')
        );
    }

    #[test]
    fn a_host_without_a_port_falls_back_to_the_scheme_default() {
        assert_eq!(host_port("192.168.1.20", true), Some(443));
        assert_eq!(host_port("192.168.1.20", false), Some(80));
        assert_eq!(host_port("192.168.1.20:7420", true), Some(7420));
        assert_eq!(host_port("[::1]", true), Some(443));
        assert_eq!(host_port("[::1]:7420", true), Some(7420));
    }

    #[test]
    fn upgrades_from_this_service_are_accepted() {
        let headers = headers_of(&[
            (header::HOST.as_str(), "192.168.1.20:7420"),
            (header::ORIGIN.as_str(), "https://192.168.1.20:7420"),
        ]);

        assert!(validate_lan_origin(&headers, true, 7420).is_ok());
    }

    #[test]
    fn upgrades_from_another_page_or_another_port_are_refused() {
        let foreign_origin = headers_of(&[
            (header::HOST.as_str(), "192.168.1.20:7420"),
            (header::ORIGIN.as_str(), "https://evil.example"),
        ]);
        assert!(validate_lan_origin(&foreign_origin, true, 7420).is_err());

        let wrong_scheme = headers_of(&[
            (header::HOST.as_str(), "192.168.1.20:7420"),
            (header::ORIGIN.as_str(), "http://192.168.1.20:7420"),
        ]);
        assert!(validate_lan_origin(&wrong_scheme, true, 7420).is_err());

        let wrong_port = headers_of(&[(header::HOST.as_str(), "192.168.1.20:9999")]);
        assert!(validate_lan_origin(&wrong_port, true, 7420).is_err());

        assert!(validate_lan_origin(&HeaderMap::new(), true, 7420).is_err());
    }

    /// The forwarding headers describe the entry relay, and only the tunnel route may believe
    /// them: on the local network anyone can send them, so reading them there would let a page
    /// on another origin talk its way past the check.
    #[test]
    fn the_lan_route_ignores_forged_forwarding_headers() {
        let mut headers = forwarded_headers();
        headers.insert(header::HOST, HeaderValue::from_static("192.168.1.20:7420"));
        headers.insert(
            header::ORIGIN,
            HeaderValue::from_static("https://relay.example.com"),
        );

        // The `Origin` matches the forwarded host, and the LAN route still refuses it.
        assert!(validate_lan_origin(&headers, true, 7420).is_err());
        assert!(validate_tunnel_origin(&headers).is_ok());
    }

    #[test]
    fn the_tunnel_route_compares_the_origin_with_the_forwarded_address() {
        let mut headers = forwarded_headers();
        headers.insert(
            header::ORIGIN,
            HeaderValue::from_static("https://relay.example.com"),
        );
        assert!(validate_tunnel_origin(&headers).is_ok());

        headers.insert(
            header::ORIGIN,
            HeaderValue::from_static("https://evil.example"),
        );
        assert!(validate_tunnel_origin(&headers).is_err());
    }

    /// A request without the relay's own headers did not come through the relay.
    #[test]
    fn the_tunnel_route_refuses_a_request_without_the_forwarding_headers() {
        let origin_only = headers_of(&[(header::ORIGIN.as_str(), "https://relay.example.com")]);
        assert!(validate_tunnel_origin(&origin_only).is_err());

        assert!(validate_tunnel_origin(&forwarded_headers()).is_err());
    }

    #[test]
    fn the_browser_address_comes_from_the_first_forwarded_entry() {
        let chained = headers_of(&[(HEADER_FORWARDED_FOR, "203.0.113.7, 10.0.0.1")]);

        assert_eq!(
            forwarded_peer(&chained),
            Some("203.0.113.7".parse::<IpAddr>().expect("a valid address"))
        );
        assert_eq!(forwarded_peer(&HeaderMap::new()), None);
        assert_eq!(
            forwarded_peer(&headers_of(&[(HEADER_FORWARDED_FOR, "not-an-address")])),
            None
        );
    }

    #[test]
    fn the_relay_base_replaces_the_base_tag_whatever_its_spelling() {
        let rewritten = rewrite_base_href(SHELL_DOCUMENT, RELAY_BASE);

        assert!(rewritten.contains(&format!("<base href=\"{RELAY_BASE}\">")));
        assert!(!rewritten.contains("href=\"/\""));
        assert!(rewritten.contains("<title>a</title>"));
        assert_eq!(
            rewrite_base_href("<html><head><base href=\"/\"></head>", RELAY_BASE),
            format!("<html><head><base href=\"{RELAY_BASE}\"></head>")
        );
    }

    #[test]
    fn a_document_served_from_the_root_keeps_its_base_tag() {
        assert_eq!(
            rewrite_base_href(SHELL_DOCUMENT, DEFAULT_BASE_HREF),
            SHELL_DOCUMENT
        );
    }

    /// A base that could close the attribute would inject markup into the shell document.
    #[test]
    fn only_an_absolute_directory_path_is_accepted_as_a_base() {
        assert_eq!(sanitized_base(Some(RELAY_BASE)), RELAY_BASE);
        assert_eq!(sanitized_base(None), DEFAULT_BASE_HREF);
        for forged in [
            "/d/x/\"><script>alert(1)</script>",
            "d/x/",
            "/d/x",
            "//evil.example/",
            "/d/../../etc/",
            "/d/ x/",
        ] {
            assert_eq!(
                sanitized_base(Some(forged)),
                DEFAULT_BASE_HREF,
                "{forged} should not reach the document"
            );
        }
    }

    #[test]
    fn a_base_longer_than_any_device_path_is_refused() {
        let long = format!("/{}/", "a".repeat(MAX_BASE_LENGTH));

        assert_eq!(sanitized_base(Some(&long)), DEFAULT_BASE_HREF);
    }

    #[test]
    fn the_shell_document_is_rendered_for_the_route_it_is_served_on() {
        let page = DocumentContext {
            base: RELAY_BASE.to_string(),
            secure: true,
            headless: true,
        };

        let rendered = render_shell_document(SHELL_DOCUMENT, "0.9.0", &page);

        assert!(rendered.contains(&format!("<base href=\"{RELAY_BASE}\">")));
        assert!(rendered.contains("\"secure\":true"));
        assert!(rendered.contains("termexo-remote"));
        assert!(rendered.contains("\"headless\":true"));
    }

    /// The same path is a different document behind a relay, so the tag has to say so; otherwise
    /// a browser that opened the device on the LAN would reuse that copy through the tunnel.
    #[test]
    fn the_validator_covers_the_version_the_path_and_the_base() {
        let lan = asset_etag("0.9.0", INDEX_ASSET, DEFAULT_BASE_HREF);
        let tunnel = asset_etag("0.9.0", INDEX_ASSET, RELAY_BASE);

        assert!(lan.starts_with("W/\""));
        assert_ne!(lan, tunnel);
        assert_ne!(lan, asset_etag("0.9.1", INDEX_ASSET, DEFAULT_BASE_HREF));
        assert_ne!(lan, asset_etag("0.9.0", "main-ABC.js", DEFAULT_BASE_HREF));
    }

    #[test]
    fn a_conditional_request_matches_the_tag_it_was_given() {
        let etag = asset_etag("0.9.0", INDEX_ASSET, DEFAULT_BASE_HREF);

        assert!(matches_if_none_match(
            &headers_of(&[(header::IF_NONE_MATCH.as_str(), &etag)]),
            &etag
        ));
        // Browsers send every tag they hold for the resource, separated by commas.
        assert!(matches_if_none_match(
            &headers_of(&[(
                header::IF_NONE_MATCH.as_str(),
                &format!("W/\"stale\", {etag}")
            )]),
            &etag
        ));
        assert!(!matches_if_none_match(
            &headers_of(&[(header::IF_NONE_MATCH.as_str(), "W/\"0.8.0:/:index.html\"")]),
            &etag
        ));
        assert!(!matches_if_none_match(&HeaderMap::new(), &etag));
    }

    #[cfg(not(feature = "desktop"))]
    #[tokio::test]
    async fn terminal_input_keeps_wire_order_even_when_a_previous_write_is_slow() {
        let queue = terminal_input_queue();
        let (tx, mut rx) = mpsc::channel(4);
        let (resume, blocked) = tokio::sync::oneshot::channel();
        queue
            .send(Box::pin(async move {
                blocked.await.unwrap();
            }))
            .await
            .unwrap();
        for ch in ['a', 'b', 'c', '\r'] {
            let tx = tx.clone();
            queue
                .send(Box::pin(async move {
                    tx.send(ch).await.unwrap();
                }))
                .await
                .unwrap();
        }
        tokio::task::yield_now().await;
        assert!(rx.try_recv().is_err());
        resume.send(()).unwrap();
        drop(queue);
        drop(tx);
        let mut received = String::new();
        while let Some(ch) = rx.recv().await {
            received.push(ch);
        }
        assert_eq!(received, "abc\r");
    }

    #[test]
    fn client_frames_use_the_documented_wire_shape() {
        let auth = serde_json::from_str::<ClientFrame>(
            "{\"type\":\"auth\",\"token\":\"t\",\"clientId\":\"c\"}",
        )
        .expect("an auth frame should parse");
        // The client id identifies the viewer whose terminal viewports end with the connection.
        // A frame without `protocol` is the older handshake, which carried the token itself.
        assert!(
            matches!(auth, ClientFrame::Auth(frame) if frame.protocol == 1 && frame.token == "t" && frame.client_id == "c" && !frame.terminal_subscriptions)
        );

        let sealed_auth = serde_json::from_str::<ClientFrame>(
            "{\"type\":\"auth\",\"protocol\":2,\"clientId\":\"c\",\"nonceC\":\"n\",\"proof\":\"p\",\"terminalSubscriptions\":true}",
        )
        .expect("a sealed auth frame should parse");
        assert!(matches!(
            sealed_auth,
            ClientFrame::Auth(frame)
                if frame.protocol == 2 && frame.nonce_c == "n" && frame.proof == "p"
                    && frame.token.is_empty() && frame.terminal_subscriptions
        ));
        assert!(matches!(
            serde_json::from_str::<ClientFrame>(r#"{"type":"terminal-subscriptions","terminalIds":["a","b","a"]}"#),
            Ok(ClientFrame::TerminalSubscriptions { terminal_ids }) if terminal_ids.len() == 2 && terminal_ids.contains("a")
        ));

        let sealed =
            serde_json::from_str::<ClientFrame>("{\"type\":\"sealed\",\"n\":7,\"c\":\"x\"}")
                .expect("a sealed frame should parse");
        assert!(matches!(sealed, ClientFrame::Sealed(frame) if frame.n == 7 && frame.c == "x"));

        let invoke = serde_json::from_str::<ClientFrame>(
            "{\"type\":\"invoke\",\"id\":7,\"command\":\"list_workspaces\"}",
        )
        .expect("an invoke frame should parse");
        assert!(matches!(
            invoke,
            ClientFrame::Invoke { id: 7, ref command, args: None } if command == "list_workspaces"
        ));

        assert!(matches!(
            serde_json::from_str::<ClientFrame>("{\"type\":\"ping\"}"),
            Ok(ClientFrame::Ping)
        ));
    }

    #[test]
    fn server_frames_use_the_documented_wire_shape() {
        let ready = serde_json::to_string(&ServerFrame::Ready {
            mail: None,
            terminal_subscriptions: true,
            server_version: "0.7.0".into(),
            read_only: false,
            headless: false,
        })
        .expect("the frame should serialize");
        assert_eq!(
            ready,
            "{\"type\":\"ready\",\"serverVersion\":\"0.7.0\",\"readOnly\":false,\"terminalSubscriptions\":true}"
        );

        let failed = serde_json::to_string(&ServerFrame::AuthFailed {
            reason: "no".into(),
        })
        .expect("the frame should serialize");
        assert_eq!(failed, "{\"type\":\"auth-failed\",\"reason\":\"no\"}");

        let ok = serde_json::to_string(&ServerFrame::Result {
            id: 1,
            ok: true,
            value: Some(Value::Null),
            error: None,
        })
        .expect("the frame should serialize");
        assert_eq!(
            ok,
            "{\"type\":\"result\",\"id\":1,\"ok\":true,\"value\":null}"
        );

        assert_eq!(
            serde_json::to_string(&ServerFrame::Resync).expect("the frame should serialize"),
            "{\"type\":\"resync\"}"
        );

        let challenge = serde_json::to_string(&ServerFrame::Challenge {
            protocol: PROTOCOL_VERSION,
            nonce_s: "n".into(),
            sealed_required: true,
        })
        .expect("the frame should serialize");
        assert_eq!(
            challenge,
            "{\"type\":\"challenge\",\"protocol\":2,\"nonceS\":\"n\",\"sealedRequired\":true}"
        );

        let sealed = serde_json::to_string(&ServerFrame::Sealed(SealedFrame {
            n: 3,
            c: "x".into(),
        }))
        .expect("the frame should serialize");
        assert_eq!(sealed, "{\"type\":\"sealed\",\"n\":3,\"c\":\"x\"}");
    }

    /// Only the plain-http LAN page keeps the older handshake, and only because the browser gives
    /// it no WebCrypto at all on that link.
    #[test]
    fn only_a_plain_http_lan_page_may_still_use_the_older_handshake() {
        assert!(requires_sealed_session(true, true));
        assert!(
            requires_sealed_session(true, false),
            "a relay hop is someone else's machine whatever it terminated in front of itself"
        );
        assert!(requires_sealed_session(false, true));
        assert!(!requires_sealed_session(false, false));
    }

    #[test]
    fn a_downgrade_is_refused_exactly_where_the_page_could_have_sealed_the_session() {
        assert_eq!(
            choose_handshake(PROTOCOL_VERSION, true),
            HandshakeChoice::Sealed
        );
        assert_eq!(
            choose_handshake(PROTOCOL_VERSION, false),
            HandshakeChoice::Sealed
        );
        assert_eq!(choose_handshake(1, true), HandshakeChoice::RefuseDowngrade);
        assert_eq!(choose_handshake(1, false), HandshakeChoice::Plain);
    }

    /// The refusal alone cannot keep the token secret: by the time it is written the older
    /// handshake has already carried the token across the network. So the requirement travels in
    /// the challenge, ahead of anything the client sends.
    #[test]
    fn the_challenge_says_whether_the_older_handshake_will_be_refused() {
        for required in [true, false] {
            let frame = ServerFrame::Challenge {
                protocol: PROTOCOL_VERSION,
                nonce_s: "nonce".into(),
                sealed_required: required,
            };
            let encoded = serde_json::to_value(&frame).expect("the challenge should serialize");

            assert_eq!(encoded["type"], "challenge");
            assert_eq!(encoded["sealedRequired"], required);
        }
    }

    fn session_secrets() -> SessionSecrets {
        SessionSecrets::derive("secret", &[1_u8; 32], &[2_u8; 32])
    }

    fn sealed_text(sealer: &mut FrameSealer, plaintext: &str) -> Message {
        let frame = sealer.seal(plaintext.as_bytes()).expect("sealing succeeds");
        Message::text(
            serde_json::to_string(&ServerFrame::Sealed(frame)).expect("the frame serializes"),
        )
    }

    #[test]
    fn a_sealed_session_accepts_the_frames_inside_the_envelope() {
        let secrets = session_secrets();
        let mut client = secrets.sealer(Direction::ClientToServer);
        let mut opener = secrets.opener(Direction::ClientToServer);
        let message = sealed_text(&mut client, "{\"type\":\"ping\"}");

        assert!(matches!(
            decode_incoming(message, Some(&mut opener), peer()),
            Incoming::Frame(ClientFrame::Ping)
        ));
    }

    #[test]
    fn a_sealed_session_refuses_a_plaintext_frame_and_a_replayed_one() {
        let secrets = session_secrets();
        let mut client = secrets.sealer(Direction::ClientToServer);
        let mut opener = secrets.opener(Direction::ClientToServer);
        let first = sealed_text(&mut client, "{\"type\":\"ping\"}");
        let _ = decode_incoming(first.clone(), Some(&mut opener), peer());

        assert!(matches!(
            decode_incoming(first, Some(&mut opener), peer()),
            Incoming::Violation(_)
        ));
        assert!(matches!(
            decode_incoming(
                Message::text("{\"type\":\"ping\"}"),
                Some(&mut opener),
                peer()
            ),
            Incoming::Violation(UNSEALED_FRAME_MESSAGE)
        ));
    }

    /// An envelope that never opened cannot be nested, so the check only has to cover a peer that
    /// holds the key and wraps twice.
    #[test]
    fn an_envelope_is_refused_before_the_handshake_and_inside_another_envelope() {
        let secrets = session_secrets();
        let mut client = secrets.sealer(Direction::ClientToServer);
        let mut opener = secrets.opener(Direction::ClientToServer);
        let nested = sealed_text(&mut client, "{\"type\":\"sealed\",\"n\":0,\"c\":\"x\"}");

        assert!(matches!(
            decode_incoming(
                Message::text("{\"type\":\"sealed\",\"n\":0,\"c\":\"x\"}"),
                None,
                peer()
            ),
            Incoming::Violation(UNEXPECTED_SEAL_MESSAGE)
        ));
        assert!(matches!(
            decode_incoming(nested, Some(&mut opener), peer()),
            Incoming::Violation(NESTED_SEAL_MESSAGE)
        ));
    }

    #[test]
    fn an_outbound_frame_is_sealed_while_a_close_frame_stays_readable() {
        let secrets = session_secrets();
        let mut sealer = secrets.sealer(Direction::ServerToClient);
        let mut opener = secrets.opener(Direction::ServerToClient);

        let sealed = seal_message(ServerFrame::Resync.into_message(), &mut sealer);
        let Message::Text(text) = &sealed else {
            panic!("a text frame should stay a text frame");
        };
        let envelope = serde_json::from_str::<ClientFrame>(text.as_str())
            .expect("the envelope should parse as a sealed frame");
        let ClientFrame::Sealed(envelope) = envelope else {
            panic!("the outbound frame should be sealed");
        };
        assert_eq!(
            opener.open(&envelope).expect("the client should open it"),
            b"{\"type\":\"resync\"}"
        );

        let close = Message::Close(Some(CloseFrame {
            code: CLOSE_GOING_AWAY,
            reason: Utf8Bytes::from_static("stop"),
        }));
        assert!(matches!(
            seal_message(close, &mut sealer),
            Message::Close(Some(frame)) if frame.code == CLOSE_GOING_AWAY
        ));
    }

    #[test]
    fn gzip_negotiation_and_asset_caching_rules_match_remote_bundle_shapes() {
        assert!(accepts_gzip(&headers_of(&[(
            header::ACCEPT_ENCODING.as_str(),
            "gzip, deflate, br"
        )])));
        assert!(accepts_gzip(&headers_of(&[(
            header::ACCEPT_ENCODING.as_str(),
            "br, GZIP;q=0.8"
        )])));
        assert!(!accepts_gzip(&headers_of(&[(
            header::ACCEPT_ENCODING.as_str(),
            "gzip;q=0, br"
        )])));
        assert!(!accepts_gzip(&HeaderMap::new()));

        assert!(is_compressible_mime("text/javascript; charset=utf-8"));
        assert!(is_compressible_mime("application/javascript"));
        assert!(is_compressible_mime("text/css"));
        assert!(is_compressible_mime("image/svg+xml"));
        assert!(!is_compressible_mime("image/png"));
        assert!(!is_compressible_mime("font/woff2"));

        assert!(is_immutable_hashed_asset("main-EOMO6CLC.js", false));
        assert!(is_immutable_hashed_asset("styles-MMSNJKWZ.css", false));
        assert!(is_immutable_hashed_asset("chunk-C-HnX-1c.js", false));
        assert!(is_immutable_hashed_asset("chunk-B2aCD6_E.js", false));
        assert!(!is_immutable_hashed_asset("main-EOMO6CLC.js", true));
        assert!(!is_immutable_hashed_asset("index.html", false));
        assert!(!is_immutable_hashed_asset("termexo-mark.svg", false));
        assert!(!is_immutable_hashed_asset("assets/chunk-12345678.js", false));

        let raw = "const termexo = 'remote workbench bundle';\n".repeat(120);
        let compressed = gzip_bytes(raw.as_bytes()).expect("repetitive js should compress");
        assert!(compressed.len() < raw.len() / 5);
        let mut decoder = flate2::read::GzDecoder::new(compressed.as_slice());
        let mut restored = String::new();
        std::io::Read::read_to_string(&mut decoder, &mut restored).unwrap();
        assert_eq!(restored, raw);
    }

    #[test]
    fn stopping_and_rotating_close_with_distinguishable_codes() {
        assert!(ConnectionCommand::Run.close_frame().is_none());
        assert_eq!(
            ConnectionCommand::Stop
                .close_frame()
                .expect("stopping should close")
                .code,
            CLOSE_GOING_AWAY
        );
        assert_eq!(
            ConnectionCommand::Reauthenticate
                .close_frame()
                .expect("rotating should close")
                .code,
            CLOSE_UNAUTHORIZED
        );
    }
}
