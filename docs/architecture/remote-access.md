# Termexo 远程访问（Remote Access）设计

## 目标

在桌面端 Termexo 运行时，允许同一局域网 / VPN（Tailscale、WireGuard 等）内的任意浏览器
（手机、平板、另一台电脑）打开**完整的工作台界面**：工作空间、终端实时输入输出、Agent
状态、Git 视图、设置对话框，与桌面窗口看到的是同一份数据、同一批 PTY 进程。

不做的事（本版本明确不做）：多用户 / 权限分级、公网穿透、每个客户端独立的 PTY 尺寸、
Todo 面板同步（Todo 仍在各浏览器的 localStorage 里）。

## 总体架构

```
┌──────────────── termexo.exe (Tauri / Rust) ────────────────┐
│                                                            │
│  Tauri 命令表 (generate_handler!)  ◄──── 桌面 WebView IPC   │
│          ▲                                                 │
│          │ Webview::on_message(InvokeRequest)              │
│          │                                                 │
│  remote::bridge::dispatch ◄──── remote::server (axum)      │
│          │                          │  GET /            静态资源（嵌入的 Angular 产物）
│          │                          │  GET /ws          WebSocket：invoke + 事件推送
│          │                          │  GET /api/health  无鉴权，仅版本信息
│  PTY / 命令 helper ──────────► RemoteEventHub ──► 每个 WS 连接 │
└────────────────────────────────────────────────────────────┘
                       ▲ https://192.168.x.x:7420/#token=…
                       │
        手机 / 另一台电脑上的浏览器（同一份 Angular 应用，runtimeMode() === 'remote'）
```

核心思路：**不写第二套后端**。远程请求到达 Rust 后，构造 `tauri::webview::InvokeRequest`
并调用主窗口 `Webview::on_message`，走与桌面 WebView 完全相同的命令表、参数反序列化和
参数校验。应用命令在本地 origin 下不受 ACL 保护，远程调用必须先经过显式命令白名单。
后端事件由 PTY 直接发布或通过 `broadcast_event` helper 发给桌面和远程连接。前端只在最底层加
一个传输适配层，业务 service 不感知自己在桌面还是远程。

## 后端（src-tauri）

### 模块布局

```
src-tauri/src/remote/
  mod.rs        RemoteAccessManager（托管状态）：设置缓存、令牌、服务生命周期、状态快照
  settings.rs   RemoteAccessSettings + 校验 + 通过 app_settings 表持久化
  token.rs      RemoteAuth：令牌生成 / 常量时间比较 / 按来源 IP 的失败锁定
  server.rs     axum Router：静态资源、index.html 注入、/ws、/api/health
  bridge.rs     dispatch()：InvokeRequest → Webview::on_message → oneshot；RemoteEventHub
  tls.rs        自签名证书生成与持久化（<app_data>/remote/cert.pem, key.pem）
  qr.rs         把 URL 编码为 QR 模块矩阵并输出 SVG path 字符串
src-tauri/src/commands/remote.rs   Tauri 命令
src-tauri/migrations/0009_app_settings.sql
```

### 设置与持久化

```rust
#[serde(rename_all = "camelCase")]
pub struct RemoteAccessSettings {
    pub enabled: bool,        // 默认 false
    pub bind_address: String, // "0.0.0.0" | 某个本机 IPv4 | "127.0.0.1"，默认 "0.0.0.0"
    pub port: u16,            // 默认 7420，允许 1024..=65535
    pub tls: bool,            // 默认 true：自签名 HTTPS
}
```

- 保存在新表 `app_settings(key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)`，
  key = `remote_access`，value = JSON。迁移必须幂等（`CREATE TABLE IF NOT EXISTS`）。
- 访问令牌保存在 `CredentialStore`（keyring），target = `remote-access-token`；
  首次启用时生成 32 字节随机数的 base64url（无 padding）。**令牌是唯一允许回传给前端的凭据**
  （设置面板要展示 / 生成二维码），除此之外不得写入日志、hook 载荷、快照。
- 证书：`rcgen::generate_simple_self_signed`，SAN 含 `localhost`、主机名和生成时的全部本机 IPv4；
  PEM 写入 `<app_data>/remote/`，存在且可解析就复用。

### 为什么默认 HTTPS

浏览器只在安全上下文里提供 `crypto.randomUUID`、`navigator.clipboard`、Web Notification。
远程页面以 `http://192.168.x.x` 打开时这些 API 不存在，终端复制粘贴和新建终端都会失效。
自签名证书需要用户在手机上确认一次警告，换来完整功能；`tls: false` 保留给受控环境。

### 服务生命周期

- `RemoteAccessManager::new(app_handle, database, credentials)` 在 `setup` 里创建并 `manage`，
  托管共享的 `Arc<RemoteEventHub>`，供 PTY 与命令 helper 发布事件。
- 设置里 `enabled == true` 则启动时自动 `start()`。
- `start()`：先用 `std::net::TcpListener::bind` 抢占端口（端口占用立即报错并写入 `last_error`），
  设置 `set_nonblocking(true)` 后，再 `axum_server::from_tcp(listener)` / `from_tcp_rustls(listener, config)`，通过
  `tauri::async_runtime::spawn` 运行，`axum_server::Handle` 用于优雅停止。
- `update_settings()`：持久化后按需重启（禁用 → 停止；参数变化 → 停止再启动）。
- `regenerate_token()`：换令牌并断开所有已连接客户端（关闭码 4401）。
- 停止 / 换令牌通过 `tokio::sync::watch` 通知每个 WS 任务先发送 Close（1001 / 4401）；
  停止服务再调用 `graceful_shutdown(Some(2s))`，确保端口释放。
- TLS 提供者：仓库里 rustls 已启用 `aws_lc_rs`（reqwest 引入），服务启动前调用
  `rustls::crypto::aws_lc_rs::default_provider().install_default()`（忽略已安装错误）。

### HTTP 路由

| 路径 | 说明 |
| --- | --- |
| `GET /ws` | WebSocket 升级；协议见下 |
| `GET /api/health` | 无鉴权，仅返回 `{"version":"x.y.z"}` |
| `GET /*` | 静态资源：`app.asset_resolver().get(path)`；无扩展名路径回退到 `index.html`；有扩展名且缺失或得到 HTML 回退产物时返回 404（实际 `index.html` 除外）。dev 不做反代，dist 不存在返回 503，提示先运行 `npm run build` |

`index.html` 在 `</head>` 前注入：

```html
<meta name="termexo-remote" content='{"version":"0.7.0","secure":true}'>
```

所有响应 `Cache-Control: no-cache`。静态资源和 `/api/health` 不鉴权（应用代码本身是开源的），
**所有能触达后端的操作都只经过 `/ws`，并且必须先鉴权。**

### WebSocket 协议（JSON 文本帧）

握手由**服务端先说话**：连接建立后立即发出 `challenge`，客户端必须在 5 秒内回 `auth`，否则服务端
关闭连接（4408）。`ready` 之后的每一帧都封装在 `sealed` 里（见「会话加密（v2）」）。

| 方向 | 帧 |
| --- | --- |
| S→C | `{"type":"challenge","protocol":2,"nonceS":"<base64url, 32 B>"}` 连接后第一帧 |
| C→S | `{"type":"auth","protocol":2,"clientId":"<uuid>","nonceC":"<base64url, 32 B>","proof":"<base64url>"}`；明文 HTTP 的局域网页面回退为 v1 的 `{"type":"auth","token":"…","clientId":"<uuid>"}` |
| S→C | `{"type":"ready","serverVersion":"0.7.0"}` 成功；`{"type":"auth-failed","reason":"…"}` 后关闭（4401） |
| 双向 | `{"type":"sealed","n":<递增计数>,"c":"<base64url 密文+标签>"}` 封装下面任意一帧 |
| C→S | `{"type":"invoke","id":123,"command":"list_workspaces","args":{…}}`（`args` 可省略，等价 `{}`） |
| S→C | `{"type":"result","id":123,"ok":true,"value":<json>}` 或 `{"type":"result","id":123,"ok":false,"error":<json>}` |
| S→C | `{"type":"event","name":"terminal-output","payload":{…}}` |
| C→S | `{"type":"terminal-subscriptions","terminalIds":["a","b"]}` 用当前可见窗格的终端 ID 替换本连接的订阅集合 |
| S→C | `{"type":"resync"}` 该连接消费过慢导致事件被丢弃，客户端应同步可见终端 |
| C→S / S→C | `{"type":"ping"}` / `{"type":"pong"}` 客户端每 20 秒发一次；45 秒无任何帧则客户端重连 |

- `invoke` 的 `args` 键名与桌面端 `invoke()` 完全一致（camelCase），服务端原样放进
  `InvokeBody::Json`，由 Tauri 的命令宏做反序列化。
- 所有命令必须属于 `REMOTE_COMMANDS` 白名单；未归类命令和 `plugin:*` 一律拒绝，
  返回 `ok:false, error:"该命令不支持远程调用"`。
- 普通工作台的 `auth` 可带 `terminalSubscriptions: true`，让服务端从空集合开始。
  客户端只在 `ready` 也声明此能力时发送订阅帧。每次重连先恢复订阅，再读取屏幕。
  旧客户端默认接收全部输出，旧服务端可继续处理原有命令。邮件临时链接使用独立通道。
- 事件白名单见 `remote/bridge.rs` 的 `REMOTE_EVENTS`。PTY 在更新屏幕并分配序号后释放锁，
  再通过 `hub.publish_output` 发布。服务端按终端 ID 过滤每个连接的 `terminal-output`，
  之后才入发送队列和加密。退出、尺寸、工作区和 Agent 事件不受此筛选影响。
  预序列化帧经 `tokio::sync::broadcast`（容量 2048）广播，`Lagged` 时发送 `resync`。
- 升级连接前校验 `Origin` / `Host` 与服务自身地址、端口和协议一致；服务端 60 秒无帧关闭。
- 鉴权失败锁定：同一来源 IP 10 分钟内失败 5 次后，再锁定 10 分钟；v1 的令牌比较使用
  `subtle::ConstantTimeEq`，v2 的 `proof` 比较使用 HMAC 的 `verify_slice`，两者都是常量时间，并且
  都在 `RemoteAuth::authorize_with` 这一道门里计数。
- 状态里维护 `connected_clients` 计数。

#### 会话加密（v2）

握手把访问令牌变成一个证明和两把帧密钥，令牌本身不再出现在任何帧里：

- `authKey` / `c2sKey` / `s2cKey` = HKDF-SHA256(ikm = 令牌的 UTF-8 字节, salt = `nonceS ‖ nonceC`,
  info = `termexo-auth` / `termexo-c2s` / `termexo-s2c`, 32 字节)；
- `proof` = HMAC-SHA256(`authKey`, `nonceS ‖ nonceC`)；
- 封装帧的明文就是上表里原来的 JSON 帧原文，AES-256-GCM，AAD 为空，nonce = 4 字节 0 + 8 字节大端
  `n`；**按方向各用一把密钥**，所以双方的第 n 帧不会复用同一组 (key, nonce)；
- 接收方要求 `n` 严格递增；计数器倒退、解密失败、加密会话上出现未封装帧一律关闭连接（1002）。

适用范围：安全上下文（https，以及一切经中继的页面）**只接受 v2**，堵死「中间人强制降级后读到明文
令牌」；`tls: false` 的明文 HTTP 局域网直连保留 v1，因为浏览器在非安全上下文里不提供
`crypto.subtle`，而那条链路本来就没有机密性。完整规格与跨语言一致性测试见
`relay-service.md`「端到端加密」。

### invoke 分发（bridge.rs）

```rust
pub async fn dispatch(app: &AppHandle, command: String, args: Value) -> Result<Value, Value>
```

1. `app.get_webview_window("main")` → `AsRef<Webview>` 克隆出 `Webview`。
2. 构造 `InvokeRequest { cmd, callback: CallbackFn(0), error: CallbackFn(0), url: <本地常量 URL>, body: InvokeBody::Json(args), headers: HeaderMap::new(), invoke_key: app.invoke_key().to_string() }`。
   Windows 使用 `http://tauri.localhost/`，其他平台使用 `tauri://localhost/`；禁止调用
   `Webview::url()`，避免阻塞等待主线程。
3. 在 `tauri::async_runtime::spawn_blocking` 里调用 `webview.on_message(request, Box::new(responder))`，
   responder 把 `InvokeResponse` 送进 `tokio::sync::oneshot`：
   `Ok(InvokeResponseBody::Json(s))` → `serde_json::from_str`；`Ok(Raw(bytes))` → 数字数组；
   `Err(InvokeError(v))` → `Err(v)`。
4. 主 WebView 不存在（窗口已关）→ `Err("桌面窗口不可用")`。
5. oneshot `RecvError` 映射为中文错误，不 panic。

`REMOTE_COMMANDS` 是应用命令的远程安全边界。明确拒绝 `plugin:*`、`update_via_npm`、
`open_release_page`、`show_desktop_notification`、`write_handoff_document`、
`read_handoff_document`、`write_network_profile_export`、`import_network_profiles`、
`update_remote_access_settings`、`regenerate_remote_access_token`。
覆盖性测试从 `include_str!("../lib.rs")` 的 `generate_handler!` 提取命令，要求每项明确归类。

### 新增 / 修改的命令

| 命令 | 说明 |
| --- | --- |
| `get_remote_access_status() -> RemoteAccessStatus` | 设置 + 运行状态 + 地址列表 + 令牌 + 连接数 |
| `update_remote_access_settings(settings) -> RemoteAccessStatus` | 校验、持久化、按需重启 |
| `regenerate_remote_access_token() -> RemoteAccessStatus` | 换令牌并踢掉所有客户端 |
| `render_remote_access_qr(url: String) -> QrCodeImage` | `{ path: "M0 0h1v1H0z…", size: 33 }`，前端用 `<svg viewBox="0 0 size size"><path d>` 渲染，不经 innerHTML |
| `read_terminal_scrollback(terminal_id, request?) -> TerminalScrollback` | 返回 `data`、`sequence`、`runtimeRevision`，远程屏幕可附带 `stream`、`delta`、`historyRows`。终端不存在时返回空 data、sequence 0 |
| `create_terminal(request) -> TerminalStartResult` | 返回 `{ attached: bool }`；id 和 revision 均一致且运行中直接附着，跳过环境消费、环境重建、Git 基线；同 id 不同 revision 先关闭旧 PTY 再启动 |
| `save_workspace(workspace, origin_id: Option<String>)` | 保存后 `app.emit("workspace-changed", { workspace, originId })` |
| `delete_workspace(workspace_id, origin_id: Option<String>)` | 删除后 `app.emit("workspace-deleted", { workspaceId, originId })` |

```rust
#[serde(rename_all = "camelCase")]
pub struct RemoteAccessAddress { pub address: String, pub interface_name: String, pub loopback: bool }

#[serde(rename_all = "camelCase")]
pub struct RemoteAccessStatus {
    pub settings: RemoteAccessSettings,
    pub running: bool,
    pub error: Option<String>,          // 最近一次启动失败原因（中文）
    pub addresses: Vec<RemoteAccessAddress>, // 本机全部 IPv4（含 loopback，前端自行分组）
    pub token: String,                  // 空字符串表示尚未生成
    pub connected_clients: u32,
}
```

### PTY 回放缓冲

`PtyManager` 为每个终端维护当前屏幕、输入模式和最多 600 行历史。每块输出都有递增的
`sequence`。读取时会返回已包含的最后一个序号，客户端据此跳过重复的实时事件。

| `request` | 返回内容 |
| --- | --- |
| 省略 | 桌面端和旧客户端使用的完整 ANSI 回放 |
| `{"kind":"screen"}` | 当前可见网格、光标和输入模式，另附历史行数和可选的输出流标识；传入 `"includeScrollback": true` 可按需回填完整 ANSI 滚回历史并保持 `stream` 续传 |
| `{"kind":"resume","stream":"…","sequence":42}` | 序号 42 之后的连续输出，标记 `delta: true`。没有变化时数据为空，无法补齐时返回当前屏幕 |
| `{"kind":"history"}` | 按需读取历史和当前屏幕的纯文本快照。全屏程序使用备用缓冲区时返回空文本 |

首次读取远程屏幕后，按终端保留最近的完整输出块，最多 64 KiB 或 256 块，先达到的限制生效。
进程更换、网格变化、屏幕解析器重置或切换备用缓冲区都会使旧的 `stream` 失效。

## 前端（apps/desktop-ui）

### 运行模式

`core/services/tauri-runtime.ts`

```ts
export type RuntimeMode = 'desktop' | 'remote' | 'preview';
export function runtimeMode(): RuntimeMode;      // __TAURI_INTERNALS__ → desktop；meta[name=termexo-remote] → remote；否则 preview
export function isTauriRuntime(): boolean;       // 仅 desktop：原生窗口 / 对话框 / 通知插件可用
export function hasBackend(): boolean;           // desktop || remote：invoke 可用
export function remoteRuntimeInfo(): { version: string; secure: boolean } | null;
export function runtimeClientId(): string;       // 每次页面加载生成一次，作为 originId
```

`isTauriRuntime()` 的语义收窄为「有原生窗口」，凡是只需要后端命令的判断一律改用 `hasBackend()`。

### 传输适配层

`core/services/backend-bridge.ts` 导出与 Tauri 同形的 `invoke` / `listen`：

```ts
export function invoke<T>(command: string, args?: Record<string, unknown>): Promise<T>;
export interface BackendEvent<T> { event: string; payload: T }
export function listen<T>(event: string, handler: (event: BackendEvent<T>) => void): Promise<UnlistenFn>;
```

- desktop → `@tauri-apps/api/core` / `@tauri-apps/api/event`
- remote → `RemoteBridgeClient`（`core/services/remote-bridge-client.ts`）：WebSocket、请求 id 计数、
  事件订阅表、指数退避重连（1s→2s→…→15s）、`ping`。`invoke` 在持有令牌的连接 / 重连中排队；
  未授权或 `forget()` 时以 `未授权` 拒绝队列；连接断开时正在进行中的请求以 `连接已断开` 拒绝。
- preview → `invoke` 拒绝（`仅桌面应用可用`），`listen` 返回空的 unlisten。

所有 service 把 `import { invoke } from '@tauri-apps/api/core'` 换成从 `backend-bridge` 导入。

`core/services/remote-connection.service.ts`（Angular，给 UI 用）：

```ts
readonly mode: RuntimeMode;
readonly state: Signal<'idle' | 'connecting' | 'authenticating' | 'ready' | 'reconnecting' | 'unauthorized'>;
readonly error: Signal<string | null>;
readonly hasStoredToken: Signal<boolean>;
submitToken(token: string): void;   // 存入 localStorage['termexo.remote.token'] 并重连
forget(): void;                     // 清除令牌并断开
onReconnected(handler: () => void): () => void; // 重连成功后触发（首次连接不触发）
```

令牌来源优先级：URL fragment `#token=…` → URL query `?token=…` → localStorage。从 URL
取到后立即 `history.replaceState` 抹掉。

### 状态同步（两个客户端看同一份数据）

- `WorkspaceRepository.save/delete` 传 `originId: runtimeClientId()`；新增
  `watchChanges({ changed, deleted })` 订阅 `workspace-changed` / `workspace-deleted`，忽略
  `originId === runtimeClientId()` 的回声。
- `AppStateService.initialize()`：
  - desktop：保持现状（重启已恢复的终端、无数据时建默认工作空间、saveAll）。
  - remote：**附着**——直接使用数据库里的工作空间，不改 `runtimeRevision`、不改状态、
    无数据时保持为空、不 saveAll。
  - 两种模式都订阅变更：`applyExternalWorkspace(workspace)`（替换或追加后按 sortOrder 归一）、
    `removeExternalWorkspace(id)`（活动工作空间被删则切到相邻的）。
  - 外部变更应用绝不回写；remote `selectWorkspace` 不保存 `lastOpenedAt`。
  - remote 重连成功后整体 `reloadFromRepository()`。
- 终端状态（`TerminalSession.status`）随工作空间 JSON 一起传播，远程端因此能看到桌面端
  由 hook 事件推导出的状态。`sync_agent_events` 保存后广播非空 `agent-events` 批次；
  桌面和远程仅通过该事件应用新 hook 事件，命令返回值不再直接更新状态，避免一次性消费竞争。
- 工作空间使用整行 last-writer-wins；并发编辑同一工作空间时最后保存覆盖先前结果。

### 终端附着与回放

`TerminalGatewayService` 先建立事件监听，确认 PTY 版本与网格后订阅可见终端，再读取首屏。
响应必须匹配当前连接和 `runtimeRevision`。切回标签、重连或收到 `resync` 时优先请求增量，
直接追加到现有画面。仅在完整替换时重置终端模式。手动重试和列宽变化直接请求当前屏幕。

远程读取等待 5 秒后先放行实时输出。缓冲达到 512 Ki 字符或 1024 个事件时也会提前放行。
迟到的响应必须仍与当前画面衔接，不能覆盖已显示的新内容。三次读取的超时分别为 8、12、18 秒，
两次自动重试前分别等待 600、1800 毫秒。隐藏或销毁窗格会取消等待和重试。
手机锁屏或页面进入后台时暂停全部终端输出，页面重新可见时恢复订阅并补齐遗漏。
用户在普通缓冲区滚到顶部后继续上翻时，客户端按需通过 `{"kind":"screen","includeScrollback":true}` 在实时终端内回填完整 ANSI 历史（仅在旧宿主不支持时回退至纯文本快照）；底栏「历史」按钮仍可随时打开纯文本历史快照。读取历史期间实时终端继续接收输出。

已知限制：PTY 只有一个尺寸，最后一次 `resize_terminal` 生效；手机上打开终端会把桌面端的
同一终端改成手机的列数，回到桌面后重新 fit 即恢复。

### 非安全上下文兜底

- `core/models/identifiers.ts` 提供 `createId()`：`crypto.randomUUID?.() ?? 由 getRandomValues 拼出的 v4 UUID`；
  所有 `crypto.randomUUID()` 调用点改用它。
- 终端右键复制 / 粘贴：`navigator.clipboard?.…`，不可用时静默。
- 桌面通知：remote 模式改走浏览器 `Notification` API（需权限），不闪任务栏。
- 目录选择：remote 沿用现有的 `window.prompt` 兜底（与 preview 相同）。
- 版本号：remote 从 `remoteRuntimeInfo().version` 读取。

### UI

- 设置对话框新增「远程访问」标签页（`SettingsTab` 加 `'remote'`），内容是独立组件
  `dialogs/remote-access-panel.ts`，自行注入 `RemoteAccessService`：
  - 启用开关、绑定地址（所有网卡 / 各网卡 IPv4 / 仅本机）、端口、HTTPS 开关；
  - 运行状态与最近错误；访问地址列表（按当前选中的地址生成带令牌的 URL + 二维码）；
  - 令牌：显示 / 复制 / 重新生成（重新生成需要确认，会断开所有客户端）；
  - 安全提示：仅在可信网络使用、自签名证书需要在设备上确认一次、令牌等同密码。
- 远程模式专有组件（`remote/`）：
  - `RemoteAccessGateComponent`：未鉴权 / 连接中 / 重连中的全屏遮罩，可输入令牌；
  - `RemoteConnectionBadgeComponent`：顶栏里的连接状态徽标（仅 remote 模式渲染）。
- 顶栏窗口按钮在 remote 下自动隐藏（`WindowControlsService.available === false`）。

## 安全边界

- 只在用户显式启用后监听；默认绑定 `0.0.0.0` 但默认关闭。
- 令牌等同于本机 Termexo 的完整控制权（能在项目目录里启动 Agent），设置面板必须写明。
- 静态资源无鉴权，但所有命令必须经过鉴权后的 WebSocket 与显式白名单。
  本地 origin 的应用命令不由 Tauri ACL 保护，命令白名单是唯一的命令授权防线。
- 远程不能修改远程访问设置、执行原生文件导入导出或触发 npm 自更新。
- 令牌不进日志；`tracing` 只记录来源 IP、命令名和耗时。会话密钥、握手随机数和封装帧的内容同样
  不进日志，封装层出问题时只记录原因。

## 后续可选项

- Tailscale 证书 / 用户自备证书；
- 按连接客户端取最小尺寸（tmux 风格）避免尺寸互相覆盖；
- Todo 面板迁入 SQLite 以便同步；
- 面向手机的紧凑布局。
