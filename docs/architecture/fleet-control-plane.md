# Termexo Fleet 统一控制面设计：账号、模型与 Agent CLI 环境协同

> **本文横跨两个仓库**：桌面端执行节点位于本仓库（`Termexo`），控制面服务端与指挥台位于配套仓库（`Termexo-Fleet`）。本文定义的 HTTP / WebSocket 线协议与 JSON 数据模型与实现语言解耦，可作为两边并行开发的唯一契约。

## 目标

让 **Termexo Fleet** 从“跨机任务路由器”升级为多台 Termexo 机器的**统一控制面（Control Plane）**，解决多机使用中的三大重复配置与状态割裂问题：

1. **统一管理模型池**：在 Fleet 集中维护模型供应商、API Key、模型目录与额度规则；各台 Termexo 接入后即刻可用，默认通过 Fleet 模型网关代理访问，API Key 不离开控制面。
2. **统一管理账号池**：在一处完成 Claude / Codex / OpenCode / Pi / Grok 账号登录，其余接入 Fleet 的 Termexo 自动同步托管账号状态，支持 Windows / macOS / Linux 跨系统互通，并协调 OAuth Token 刷新，避免多机互相踢下线。
3. **自动安装 Agent CLI 执行环境**：新机器安装 Termexo 并填入 Fleet 接入码后，自动对齐代理/镜像源、探测本机环境，并静默安装或修复 Fleet 期望清单中的 Agent CLI（`claude`、`codex`、`opencode`、`pi`、`grok`、`antigravity`），实时回传安装日志与就绪状态。

### 明确非目标（Non-Goals）

- **不纳入本地大模型推理引擎**（如 Ollama / vLLM / llama.cpp）的自动安装与权重拉取；本文的“执行环境”仅指 Termexo 内置支持的 6 种 Agent CLI。
- **不替代现有 AI MCP 通道**：现有 `termexo-desktop` MCP（见 [mcp-server.md](../mcp-server.md)）继续服务终端内的 AI Agent；凭据同步与自动安装属于高权限控制面能力，**严禁暴露给普通 AI Agent**。
- **不接管或覆盖用户本机系统账号**：Fleet 同步的账号一律落在 Termexo 托管目录，永不覆写 `is_system = true`（如 `~/.claude`、`~/.codex`）的个人环境。
- **不执行 Fleet 下发的任意 Shell 命令或自定义下载 URL**：CLI 自动安装严格限定在 `src-tauri/src/cli.rs` 静态定义的官方白名单内。

---

## 术语

| 术语 | 含义 |
| --- | --- |
| **控制面（Fleet）** | `Termexo-Fleet` 实例，负责节点管理、环境模板、模型池/网关、账号保险库与任务调度 |
| **执行节点（Node）** | 运行在某台开发机或服务器上的桌面端 Termexo 实例，主动出站连向 Fleet |
| **接入码（Enrollment Code）** | Fleet 签发的一次性短码（默认 15 分钟有效），新节点用它兑换长期节点凭据 |
| **节点凭据（Node Credential）** | Fleet 签发并存入节点 `CredentialStore` 的凭据，格式 `tfn1.<nodeId>.<secret>` |
| **期望状态（Desired State）** | Fleet 为节点下发的目标配置快照：网络代理、必装 CLI 列表、模型列表、托管账号清单 |
| **对账（Reconcile）** | 节点将本机现状与 `Desired State` 比对并自动收敛（先网络、再 CLI、后模型与账号）的过程 |
| **模型网关（Model Gateway）** | Fleet 暴露的 Anthropic / OpenAI 兼容反向代理，代表节点向真实模型供应商转发请求并注入 API Key |
| **账号保险库（Account Vault）** | Fleet 集中加密保存多平台托管账号最小凭据载荷与版本号（`revision`）的存储层 |

---

## 总体架构

```text
┌────────────────────────────── Termexo Fleet（控制面）──────────────────────────────┐
│                                                                                    │
│  [Node Registry]        [Model Registry & Gateway]       [Account Vault]           │
│  • 接入码与节点凭据      • 集中存放厂商 API Key           • 加密存储最小凭据载荷     │
│  • 节点清单与安装看板    • /gateway/v1/{id}/anthropic/*   • revision 乐观锁与广播    │
│  • Desired State 模板    • /gateway/v1/{id}/openai/*      • OAuth 刷新租约协调       │
│                          • 跨机计量、限流检测与容灾切换                              │
│                                                                                    │
│  HTTP + WS 入口: /api/fleet/v1/nodes/enroll  |  /nodes/connect  |  /gateway/v1/*   │
└────────────────────────▲───────────────────────────────────▲───────────────────────┘
                         │ 节点主动出站 TLS/WS（无需公网IP）   │
                         │                                   │
┌────────────────────────┴──────────────────┐  ┌─────────────┴───────────────────────┐
│ 机器 A · Termexo (src-tauri/src/fleet/)   │  │ 机器 B · Termexo (src-tauri/src/fleet/)│
│  • FleetClient: 出站长连接 / 心跳 / 重连   │  │  • 全新机器只需装 Termexo + 填接入码 │
│  • RuntimeReconciler: 复用 cli.rs 装 CLI  │  │  • 自动对齐代理 → 自动装 6 种 CLI    │
│  • GatewayBridge: 127.0.0.1 转发模型请求   │  │  • 自动接入 Fleet 模型网关           │
│  • AccountSync: 凭据归一化 + 监听回传      │  │  • 自动拉取托管账号凭据 → Ready      │
└───────────────────────────────────────────┘  └─────────────────────────────────────┘
```

### 五条核心设计原则

1. **双通道隔离**：Fleet 控制面走独立出站长连接与节点凭据，与面向终端 AI 的 `termexo-desktop` MCP 完全隔离，避免 Prompt Injection 越权窃取凭据或安装软件。
2. **节点主动出站**：沿用 `src-tauri/src/remote/relay/client.rs` 的出站连接思路，节点在公司内网或家用 NAT 后无需映射端口即可接入 Fleet；同时支持局域网直连（TLS + 证书指纹钉扎）与公网部署。
3. **API Key 默认不出控制面**：模型请求经「节点本地 loopback 桥 → Fleet 模型网关 → 厂商 API」流式转发，严格遵守 Termexo Secrets Boundary；同时保留显式可选的“允许离线直连同步”开关。
4. **先网络、后环境、再凭据**：对账流水线严格按顺序执行，确保代理与 npm 镜像先生效，再触发 CLI 下载安装，最后写入模型与账号配置。
5. **最小凭据包 + 跨平台归一化**：账号同步绝不搬运会话日志与大数据库，仅同步各 CLI 的最小认证载荷，并在 macOS 上自动与 Keychain 互转，实现三端（Windows / macOS / Linux）无缝漫游。

---

## 身份、配对与节点权限

### 1. 接入流程（Enrollment）

1. 管理员/用户在 Fleet 控制台点击「添加节点」，生成一次性接入码（含 Fleet 地址、可选 TLS 证书 SHA-256 指纹与短码，可复制为单行配置串或二维码）。
2. 在目标机器 Termexo「设置 → Fleet 协同」中粘贴接入串并确认授权范围。
3. Termexo 发起 `POST /api/fleet/v1/nodes/enroll`：

```json
{
  "code": "FL-9K2M-4P7Q",
  "nodeName": "办公室 Win11",
  "platform": "windows",
  "arch": "x86_64",
  "termexoVersion": "0.19.0"
}
```

4. Fleet 校验接入码（未过期、未使用、来源 IP 失败锁定），返回：

```json
{
  "nodeId": "nd_01j9x4k8m2p7q5r3t1v6w8z0",
  "credential": "tfn1.nd_01j9x4k8m2p7q5r3t1v6w8z0.<32B-base64url>",
  "fleetId": "flt_01j9x00000000000000000000",
  "fleetName": "我的工作站集群"
}
```

5. Termexo 将 `credential` 写入系统钥匙串 `CredentialStore`（目标名 `FLEET_CREDENTIAL_TARGET = "fleet-node-credential"`），SQLite `app_settings`（key = `fleet_node`）仅存地址、证书指纹、`nodeId`、权限开关，**永不存明文密钥**。

### 2. 节点本地权限开关（最小权限与知情控制）

每台 Termexo 节点保留本地显式开关，默认状态与含义如下（节点会在 `node.hello` 中上报当前开关，Fleet 仅下发已获准的能力）：

| 权限字段 | 默认值 | 说明 |
| --- | --- | --- |
| `syncNetwork` | `true` | 允许 Fleet 下发受管代理与 npm 镜像源（`source = "fleet"`） |
| `reconcileClis` | `true` | 允许 Fleet 自动安装、升级或修复白名单内的 6 种 Agent CLI |
| `syncModels` | `true` | 允许 Fleet 同步脱敏模型列表并启用本地模型网关桥 |
| `syncAccounts` | `true` | 允许 Fleet 同步托管账号目录的加密凭据 |
| `allowDirectApiKeys` | `false` | 是否允许接收 Fleet 显式标记为“离线直连”的云端 API Key |

节点随时可点击「退出 Fleet」：立即关闭连接、删除 `fleet-node-credential`，并提示用户一键清理所有 `source = "fleet"` 的网络配置、模型条目及 `fleet_*` 托管账号目录（含 macOS Keychain 项）。

---

## 控制面长连接协议（Node Control Channel）

- **端点**：`GET /api/fleet/v1/nodes/connect`（WebSocket 升级）
- **鉴权头**：`Authorization: Bearer tfn1.<nodeId>.<secret>`
- **传输加密**：强制 TLS（`wss://`）；支持自签名证书通过 `certificateFingerprint`（SHA-256）钉扎，复用 `src-tauri/src/remote/relay/endpoint.rs` 的校验逻辑；仅 `127.0.0.1` 联调允许明文 `ws://`。
- **帧格式**：UTF-8 JSON 文本帧，所有帧均包含 `type` 字段；协议版本在握手帧中协商（当前 `protocol: 1`）。

### 帧类型总览

| 方向 | `type` | 说明 |
| --- | --- | --- |
| N → F | `node.hello` | 连接后首帧：协议版本、节点元数据、本地权限开关、当前环境清单快照 |
| F → N | `fleet.welcome` | 握手确认：心跳间隔、服务端能力、保险库模式与当前 `desiredStateGeneration` |
| 双向 | `ping` / `pong` | 每 20 秒保活；60 秒无帧断开并指数退避重连（复用 `termexo-relay-protocol` 退避器） |
| N → F | `node.inventory` | 节点定时或在变更后上报 OS、Node/npm 状态、6 种 CLI 安装状态、托管账号 revision |
| F → N | `fleet.desired_state` | 下发完整期望状态（网络、CLI 列表、模型列表、账号索引） |
| N → F | `node.reconcile.progress` | 上报对账阶段进度与 CLI 安装实时日志块（`stdout` / `stderr` / `status`） |
| N → F | `node.reconcile.result` | 上报本次对账最终结果（逐项成功/跳过/失败/缺失前置依赖） |
| F → N | `fleet.reconcile.cancel` | 取消当前进行中的 CLI 安装任务（直接调用 `cancel_cli_operation` 终止子进程树） |
| F → N | `fleet.account.push` | 推送某个托管账号的新版本加密凭据包 |
| N → F | `node.account.pull` | 节点启动终端前或断线重连后按 `fleetAccountId` 拉取最新加密凭据 |
| N → F | `node.account.refreshed` | 节点检测到托管账号登录或 OAuth Token 刷新后，带 `baseRevision` 回传新凭据 |
| F → N | `fleet.account.ack` | 确认 `node.account.refreshed` 已接受（返回新 `revision`）或冲突（附带服务端最新版本） |
| F → N | `fleet.node.revoke` | 节点已被吊销；节点停止重连、清除凭据并在 UI 展示吊销原因 |

### 关键帧载荷示例

**1. `node.hello`（节点 → Fleet）**

```json
{
  "type": "node.hello",
  "protocol": 1,
  "nodeId": "nd_01j9x4k8m2p7q5r3t1v6w8z0",
  "nodeName": "办公室 Win11",
  "termexoVersion": "0.19.0",
  "platform": "windows",
  "arch": "x86_64",
  "permissions": {
    "syncNetwork": true,
    "reconcileClis": true,
    "syncModels": true,
    "syncAccounts": true,
    "allowDirectApiKeys": false
  },
  "inventory": {
    "npmAvailable": true,
    "npmVersion": "10.9.2",
    "clis": [
      { "agentType": "claude", "installed": true, "healthy": true, "version": "2.1.224", "installer": "script" },
      { "agentType": "codex", "installed": false, "healthy": false, "version": null, "installer": null }
    ],
    "accounts": [
      { "fleetAccountId": "acc_claude_main", "agentType": "claude", "revision": 12, "authenticated": true }
    ]
  }
}
```

**2. `fleet.desired_state`（Fleet → 节点）**

```json
{
  "type": "fleet.desired_state",
  "generation": 42,
  "network": {
    "id": "net_corp_proxy",
    "name": "公司统一代理",
    "enabled": true,
    "httpProxy": "http://10.0.0.2:7890",
    "httpsProxy": "http://10.0.0.2:7890",
    "noProxy": "localhost,127.0.0.1,10.0.0.0/8",
    "npmRegistry": "https://registry.npmmirror.com",
    "npmStrictSsl": true
  },
  "clis": [
    { "agentType": "claude", "ensure": "present", "installer": "script", "repairIfUnhealthy": true },
    { "agentType": "codex", "ensure": "latest", "installer": "script", "repairIfUnhealthy": true },
    { "agentType": "opencode", "ensure": "present", "installer": "npm", "targetVersion": "latest", "repairIfUnhealthy": true },
    { "agentType": "antigravity", "ensure": "present", "installer": "script", "repairIfUnhealthy": true }
  ],
  "models": [
    {
      "fleetProfileId": "mp_deepseek_v4",
      "name": "DeepSeek V4 (Fleet)",
      "provider": "DeepSeek",
      "mode": "gateway",
      "isDefault": true,
      "claudeEnabled": true,
      "claudeModel": "deepseek-v4-pro",
      "codexEnabled": true,
      "codexModel": "deepseek-v4",
      "planAlertThreshold": 80,
      "claudeContext1m": false,
      "claudeEffort": "high",
      "codexReasoningEffort": "high",
      "revision": 5
    }
  ],
  "accounts": [
    {
      "fleetAccountId": "acc_claude_main",
      "name": "主账号 Claude Max",
      "agentType": "claude",
      "loginMethod": "browser",
      "isDefault": true,
      "revision": 13,
      "expiresAt": 1796280000
    }
  ]
}
```

---

## 子系统一：Agent CLI 自动安装与环境对账（Runtime Reconciler）

### 1. 严格四阶段串行流水线

每当节点收到新的 `generation`（或手动触发「立即同步」），`RuntimeReconciler` 按严格顺序执行：

```text
Stage 1: NetworkProfile 对账
   ↓ （确保代理与 npm 镜像先落盘并生效）
Stage 2: 本机 Inventory 探测（detect 全部 6 个 Agent + npm 可用性）
   ↓
Stage 3: Agent CLI 逐项对账（复用 src-tauri/src/cli.rs 的 preview / execute）
   ↓ （实时将 stdout/stderr 分块通过 node.reconcile.progress 推回 Fleet）
Stage 4: 模型目录更新 + 托管账号 revision 对齐 → 上报 node.reconcile.result
```

### 2. 六种 Agent CLI 的跨平台安装策略

直接复用 [src-tauri/src/cli.rs](file:///D:/devlop/Termexo/src-tauri/src/cli.rs#L2174-L2274) 中的静态 `CliDefinition`：

| `agentType` | 默认推荐 `installer` | 备选 `installer` | 前置依赖 | 版本锁定能力 |
| --- | --- | --- | --- | --- |
| `claude` | `script`（官方脚本） | `npm`（`@anthropic-ai/claude-code`） | `script` 无需 Node；`npm` 需 Node/npm | `npm` 支持锁定；`script` 仅 `latest` |
| `codex` | `script`（官方脚本） | `npm`（`@openai/codex`） | `script` 无需 Node；`npm` 需 Node/npm | `npm` 支持锁定；`script` 仅 `latest` |
| `antigravity` | `script`（直连断点续传 + SHA-512） | 无 | 无需 Node | 官方发布清单最新版本 |
| `opencode` | `npm`（`@opencode/cli`） | 无 | 需本机已有 Node/npm | 支持 `latest` 或指定版本 |
| `pi` | `npm`（`@earendil-works/pi-coding-agent`） | 无 | 需本机已有 Node/npm | 支持 `latest` 或指定版本 |
| `grok` | `npm`（`@xai-official/grok`） | 无 | 需本机已有 Node/npm | 支持 `latest` 或指定版本 |

### 3. 决策与幂等规则

- **`ensure = "present"`**：已安装且 `healthy == true` → 跳过（`skipped`）；未安装或 `repairIfUnhealthy && !healthy` → 安装/修复。
- **`ensure = "latest"`**：先调用 `preview_cli_operation`，若 `plan.up_to_date == true` 且 `healthy == true` → 跳过；否则执行升级。
- **`ensure = "pinned"`**：仅对 `installer = "npm"` 生效；比对 `current_version` 与 `targetVersion`，不一致则安装指定版本；若指定为 `script` 则直接报错提示不支持锁版本。
- **缺失前置依赖处理**：需要 `npm` 但本机未检测到 `npm` 时，**不在后台静默安装系统级 Node.js**，而是立即将该项标记为 `failed`（`errorCode: "missing_prerequisite"`, `prerequisite: "nodejs"`），并在 Fleet 面板与节点设置页给出明确修复指引，同时继续处理无需 Node 的其他 CLI（如 `claude`、`codex`、`antigravity`）。
- **互斥与取消**：`RuntimeReconciler` 与桌面端「设置 → 安装和更新 Agent」共享同一把 CLI 操作互斥锁；用户在本机点击停止，或 Fleet 下发 `fleet.reconcile.cancel`，均调用现有进程树终止逻辑干净取消。

---

## 子系统二：统一模型池与模型网关（Model Registry & Gateway）

### 1. Fleet 侧模型网关 HTTP 契约

- **Anthropic 协议转发**：`ANY /api/fleet/v1/gateway/{fleetProfileId}/anthropic/{*path}`
- **OpenAI / Responses 协议转发**：`ANY /api/fleet/v1/gateway/{fleetProfileId}/openai/{*path}`
- **请求头**：
  - `Authorization: Bearer tfn1.<nodeId>.<secret>`（节点鉴权）
  - `X-Termexo-Node-Id: <nodeId>`
  - `X-Termexo-Agent: claude | codex | opencode | pi | grok`
  - `X-Termexo-Task-Id: <optional-task-id>`（用于 Fleet 账本与任务成本归因）
- **转发行为**：
  1. 校验节点凭据及节点是否有权访问 `{fleetProfileId}`；
  2. 剥离节点凭据头与 `X-Termexo-*` 内部头；
  3. 从 Fleet 密钥库读取真实供应商 API Key，按协议注入 `x-api-key` / `Authorization: Bearer`；
  4. 按 Fleet 侧配置的真实 `claudeBaseUrl` / `codexBaseUrl` 与上游代理转发，**零缓冲透传 SSE 流式响应**；
  5. 从响应头/流尾 `usage` 提取 Token 消耗写入 Fleet 账本；遇到 429 / 5xx 时按 Fleet 路由策略触发容灾切槽。

### 2. Termexo 侧本地 Loopback 转发桥（`gateway_bridge.rs`）

为了避免让 6 种 Agent CLI 直接处理 Fleet 自签名证书、节点凭据头或网关路径差异，Termexo 在启用 Fleet 模型时启动一个仅绑定回环地址的轻量代理：

1. 绑定 `127.0.0.1:0`（随机空闲端口），只接受本机连接；
2. 在 [src-tauri/src/commands/agent.rs](file:///D:/devlop/Termexo/src-tauri/src/commands/agent.rs) 的 `prepare_*_launch` 中，如果选中的 `ModelProfile` 为 `source == "fleet"` 且 `fleet_gateway_mode == "proxy"`：
   - 在内存注册表里为该 `terminalId` 生成一个随机 32 字节一次性路径凭证 `bridgeToken`（终端退出时自动注销）；
   - 给 Claude 注入 `ANTHROPIC_BASE_URL=http://127.0.0.1:<port>/g/<bridgeToken>/anthropic` 与占位 `ANTHROPIC_AUTH_TOKEN=termexo-fleet-bridge`；
   - 给 Codex 注入 `base_url='''http://127.0.0.1:<port>/g/<bridgeToken>/openai'''` 与占位 `OPENAI_API_KEY=termexo-fleet-bridge`；
   - OpenCode / Pi / Grok 同理指向对应协议路径。
3. 桥接器收到本机 CLI 请求后，验证 `bridgeToken` → 映射到对应的 `fleetProfileId` → 使用共享 `reqwest` 连接池（带 Fleet TLS 指纹钉扎与节点凭据）流式转发到 Fleet 网关。

> **为什么这么做？**
> 1. 节点凭据 `tfn1.*` 永远不会进入任何子进程环境变量或 `ps` / Hook 日志；
> 2. 即使某个终端被注入恶意代码读取环境变量，拿到的也只是绑定该单个终端的临时 `bridgeToken`，无法越权访问其他模型或控制面接口；
> 3. 完美兼容各 CLI 对 HTTP 端点和 TLS 证书的挑剔行为。

### 3. 可选：离线直连同步（`mode = "direct"`）

当某台笔记本经常在脱离 Fleet 网络的环境下工作时，管理员可在 Fleet 单个 `ModelProfile` 上开启「允许离线直连」，且节点本地勾选 `allowDirectApiKeys = true`：
- Fleet 通过加密信封下发真实 `claudeBaseUrl` / `codexBaseUrl` 与 API Key；
- 节点解密后直接写入本机 `CredentialStore`（目标名 `fleet-model-<fleetProfileId>`），离线时直连厂商 API。

---

## 子系统三：统一账号池与防 OAuth 互踢（Account Vault & Sync）

### 1. 最小凭据载荷标准（`AccountCredentialPayload`）

绝不打包整个配置目录（避免携带数百 MB 的 `opencode.db`、对话历史和机器指纹）。所有平台统一归一化为如下 JSON 结构：

```json
{
  "schemaVersion": 1,
  "agentType": "claude",
  "capturedAt": 1796240000,
  "expiresAt": 1796280000,
  "files": {
    ".credentials.json": "<utf8-json-string>"
  },
  "claudeIdentity": {
    "oauthAccount": { "...": "..." },
    "hasCompletedOnboarding": true
  }
}
```

各 Agent 的提取与落盘规则（基于 [src-tauri/src/account.rs](file:///D:/devlop/Termexo/src-tauri/src/account.rs)）：

| `agentType` | 节点本地托管目录 | 提取来源（Export） | 落盘目标（Apply） |
| --- | --- | --- | --- |
| `codex` | `accounts/codex/fleet_<id>` | `auth.json` | 原子写入 `auth.json`（权限 `0600`）并确保 `config.toml` 含 `cli_auth_credentials_store = "file"` |
| `claude` | `accounts/claude/fleet_<id>` | **Win/Linux**：读 `.credentials.json`<br>**macOS**：优先读 Keychain `Claude Code-credentials-<sha256_8hex(dir)>`，回退 `.credentials.json`<br>**通用**：从 `.claude.json` 仅摘取 `oauthAccount` 与 `hasCompletedOnboarding` | **Win/Linux**：原子写入 `.credentials.json`<br>**macOS**：写入目标路径哈希对应的 Keychain 项（`security add-generic-password -U`），并删除过期明文残留<br>**通用**：合并回写 `.claude.json` 的 `oauthAccount` 与 `hasCompletedOnboarding`，保留本机其他字段 |
| `opencode` | `accounts/opencode/fleet_<id>` | `opencode/auth.json` | 原子写入 `opencode/auth.json`（权限 `0600`） |
| `pi` | `accounts/pi/fleet_<id>` | `auth.json` | 原子写入 `auth.json`（权限 `0600`） |
| `grok` | `accounts/grok/fleet_<id>` | `auth.json` | 原子写入 `auth.json`（权限 `0600`） |

### 2. 加密保险库模式（Vault Encryption）

凭据载荷在传输和落库时统一封装为 AES-256-GCM 密文信封（`aad = "<fleetAccountId>|<agentType>|<revision>"`），支持两种部署模式：

- **模式 1：受管保险库（推荐，默认用于自托管 Fleet）**
  - Fleet 使用自身主密钥（存系统钥匙串或环境变量）加密落库，并在节点连接后通过 TLS 通道按需下发；
  - **优点**：Fleet 可读取 `expiresAt` 并在服务端或指定主节点上执行 **OAuth 主动预刷新**，防互踢体验最好。
- **模式 2：零知识端到端加密（E2EE Vault，可选）**
  - 用户在所有节点输入同一把 Vault 口令（Argon2id 派生 32 字节对称密钥存各自 `CredentialStore`），Fleet 服务端仅存密文与 `revision` 元数据，无法解密 OAuth Token；
  - **权衡**：Fleet 服务端无法替节点预刷新，需完全依赖“节点监听回传 + 刷新租约”机制。

### 3. 防止 OAuth `refresh_token` 轮换互踢的三层机制

Claude / ChatGPT OAuth 的 `refresh_token` 普遍采用单次轮换（使用后旧 Token 作废）。为避免 A、B 两台电脑互相踢下线，采用三层协同：

1. **变更监听 + 乐观锁回传（Write-Back）**：
   - 节点使用文件监听（`notify`，带 500ms debounce）监听所有 `fleet_*` 托管账号目录的凭据文件，同时在**登录终端退出**与**Agent 终端退出**时做一次兜底检查（覆盖 macOS Keychain 场景）；
   - 检测到凭据哈希变化后，携带 `baseRevision` 发送 `node.account.refreshed`；
   - Fleet 检查 `baseRevision == currentRevision`：
     - 一致 → 递增 `revision`、更新 Vault、向其他在线节点广播 `fleet.account.push`；
     - 落后 → 比较双方 `expiresAt`，保留更新的凭据并向落后节点下发最新快照。
2. **启动前对账 + 刷新租约（Pre-Launch Pull & Lease）**：
   - 当某台 Termexo 准备启动使用 `fleet_*` 账号的终端时，先检查：
     - 若本地 `revision` 落后于最近收到的期望版本，或距 `expiresAt` 不足 5 分钟且 Fleet 在线 → 先发 `node.account.pull`（最多等待 3 秒超时降级本地），确保拿到最新 Token 再启动 PTY。
   - Fleet 为每个 `fleetAccountId` 维护一把短期 **刷新租约（30 秒）**：同一时刻只允许一个节点（或 Fleet 自身）触发该账号的预刷新，避免两台机器同时拿着旧 `refresh_token` 并发请求授权服务器。
3. **Fleet 调度器错峰分配**：
   - 当 Fleet 账号池中有多个可用账号时，任务路由器优先将同时运行的跨机任务分散到不同 `fleetAccountId`，同时降低限流与并发刷新概率。

---

## Termexo 仓库改动规划

### 1. 后端模块布局（`src-tauri/`）

```text
src-tauri/src/fleet/
  mod.rs              FleetManager 托管状态、生命周期、权限校验、一键解绑清理
  settings.rs         FleetNodeSettings（持久化到 app_settings["fleet_node"]）
  protocol.rs         控制面 JSON 帧定义（node.hello / desired_state / reconcile / account）
  client.rs           出站 WS 客户端、TLS 指纹钉扎、心跳、指数退避重连
  reconciler.rs       四阶段环境对账器（复用 cli.rs 与 network 模块）
  gateway_bridge.rs   本地 127.0.0.1 随机端口模型转发桥（支持 SSE 流式透传）
  account_sync.rs     5 类 Agent 最小凭据打包/还原、macOS Keychain 归一化、notify 监听
src-tauri/src/commands/fleet.rs
  get_fleet_status / enroll_fleet / update_fleet_permissions /
  trigger_fleet_reconcile / leave_fleet
src-tauri/migrations/0014_fleet_managed_resources.sql
```

### 2. 幂等数据库迁移（`0014_fleet_managed_resources.sql`）

沿用 Termexo 无版本表、启动全量执行的幂等迁移约定（通过 Rust 侧 guarded `ALTER TABLE` 添加列，确保重复启动安全）：

- `network_profiles`：增加 `source TEXT NOT NULL DEFAULT 'local'`、`fleet_id TEXT`、`fleet_revision INTEGER NOT NULL DEFAULT 0`
- `model_profiles`：增加 `source TEXT NOT NULL DEFAULT 'local'`、`fleet_id TEXT`、`fleet_gateway_mode TEXT NOT NULL DEFAULT 'proxy'`、`fleet_revision INTEGER NOT NULL DEFAULT 0`
- `account_profiles`：增加 `source TEXT NOT NULL DEFAULT 'local'`、`fleet_id TEXT`、`fleet_revision INTEGER NOT NULL DEFAULT 0`、`expires_at INTEGER`

### 3. 前端改动（`apps/desktop-ui/`）

- **设置 → Fleet 协同**：接入码输入/状态展示、在线/重连/错误指示、5 项本地权限开关、一键立即对账、实时展示对账日志、退出并清理托管资源。
- **受管资源标识**：在模型列表、账号列表与代理列表中，对 `source === 'fleet'` 的条目展示 `Fleet` 徽章并设为只读（提示「由 Fleet 统一管理」），防止本机编辑与下发状态冲突。
- **双运行时兼容**：遵循 [CLAUDE.md](file:///D:/devlop/Termexo/CLAUDE.md) 约定，所有新增 `invoke()` 在浏览器预览模式下提供 stub fallback。

---

## 安全边界清单（Security Invariants）

1. **控制面与 AI MCP 严隔离**：`fleet/*` 能力绝不注册到 `src-tauri/src/mcp/tools.json`，也不暴露给远程浏览器只读令牌。
2. **白名单安装器**：`RuntimeReconciler` 仅接受 `agentType ∈ {claude, codex, opencode, pi, grok, antigravity}` 与合法 `installer ∈ {script, npm}`，安装脚本 URL 与 npm 包名永远以节点本地 `cli.rs` 硬编码为准，不信任网络下发。
3. **系统账号红线**：账号同步只允许读写 `<app_data>/accounts/<agent>/fleet_<id>/`，路径校验复用 [account.rs](file:///D:/devlop/Termexo/src-tauri/src/account.rs#L118-L125) 的规范化前缀检查。
4. **密钥零回传与零日志**：节点凭据、模型 API Key、账号 OAuth 载荷绝不序列化到前端状态快照、Hook 载荷、诊断导出或 `tracing` 日志；Unix 下凭据文件强制 `0600` 权限，Windows 继承用户私有目录 ACL。
5. **失败锁定与即时吊销**：`/api/fleet/v1/nodes/enroll` 与 `/connect` 复用按来源 IP 失败锁定（10 分钟 5 次锁 10 分钟）；Fleet 吊销节点后立即断开其控制连接并拒绝该节点的网关转发请求。
6. **最小暴露半径**：模型网关桥接令牌绑定单个 `terminalId` 并在 PTY 退出后销毁，不向任何 Agent 子进程注入 `tfn1.*` 节点凭据。

---

## 分阶段交付与验收

| 阶段 | 交付范围（Termexo + Termexo-Fleet） | 核心验收标准 |
| --- | --- | --- |
| **Phase 1：节点接入 + 自动装 CLI 环境** | 接入码注册、出站 WS 长连接、本地权限开关、四阶段 `RuntimeReconciler`（代理 → 探测 → 自动装 6 种 CLI → 进度流回报） | 一台全新 Windows / macOS / Linux 机器装好 Termexo、填入接入码后，自动配好代理并完成缺失的 Claude / Codex / Antigravity 安装，Fleet 看板实时可见日志与 `Ready` 状态；支持远程/本地随时中止 |
| **Phase 2：统一模型池 + 模型网关** | Fleet 模型网关（Anthropic/OpenAI 兼容 + SSE 流式转发 + 账本计量）、Termexo `gateway_bridge.rs` 与 `source = "fleet"` 模型集成 | 在 Fleet 配置一次 DeepSeek / MiniMax / OpenAI / Anthropic Profile，两台机器均无需填 API Key 即可启动 Claude Code 与 Codex CLI 正常流式对话；Fleet 吊销节点后 B 机立即无法继续调用 |
| **Phase 3：统一账号池 + 防 OAuth 互踢** | Fleet Account Vault、5 类 Agent 最小凭据打包/还原（含 macOS Keychain 归一化）、`notify` 刷新回传与乐观锁广播、启动前对齐与刷新租约 | A 机完成 Claude / Codex 账号登录后，B 机（含 Win ↔ macOS 跨系统）3 秒内显示已登录并可直接启动会话；模拟一端刷新 OAuth Token 后另一端自动收到新 `revision` 且不断登 |
| **Phase 4：体验增强（可选）** | 可选同步 `CLAUDE_PORTABLE_ENTRIES` / `CODEX_PORTABLE_ENTRIES`（`settings.json`、`CLAUDE.md`、`skills`）、离线直连模型开关、零知识 E2EE Vault 模式 | 跨机同步个人规则与 skills；A 机/Fleet 离线时已授权的直连模型仍可工作 |

---

## 验证清单

- **协议一致性测试**：覆盖 `node.hello`、`fleet.desired_state`、`node.reconcile.progress`、`node.account.refreshed` 的序列化与非法字段拒绝。
- **安装对账单测**：模拟缺失 `npm`、已安装跳过、不健康自动修复、并发互斥与取消终止子进程树。
- **网关桥接集成测试**：本地启 mock 上游 SSE 服务，验证 `gateway_bridge.rs` 流式透传、剥离内部头、终端退出后 `bridgeToken` 立即返回 `401`。
- **账号跨平台单测**：验证 5 种 Agent 最小凭据打包/还原、原子写文件、`.claude.json` 局部合并（不破坏其他字段）、macOS Keychain service 名称哈希匹配，以及 `baseRevision` 冲突合并逻辑。
