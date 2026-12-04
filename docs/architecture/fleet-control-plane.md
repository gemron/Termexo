# Termexo Fleet 统一控制面设计：账号、模型与 Agent CLI 环境协同

> **本文横跨两个仓库。** 执行节点（桌面端 Termexo）在本仓库，控制面（Termexo Fleet）在配套仓库
> `Termexo-Fleet`。两边都是 Rust + Tauri，线协议以共用 crate `crates/termexo-fleet-protocol/` 为唯一
> 契约（见「协议契约」），本文是它的设计说明。修订记录见文末。

## 目标

让 Termexo Fleet 在“跨机任务路由”之外，成为多台 Termexo 的**统一控制面**：

1. **自动安装 Agent CLI 执行环境**：新机器装好 Termexo、填入接入串后，自动对齐代理与镜像源，并按
   Fleet 的期望清单安装或修复 Agent CLI（`claude`、`codex`、`opencode`、`pi`、`grok`、`kimi`、
   `antigravity`），把进度与日志回传 Fleet。
2. **统一管理模型**：Claude Code 与 Codex 使用的模型 Profile 在 Fleet 集中维护，节点默认经 Fleet
   模型网关访问，厂商 API Key 不落到节点。
3. **统一管理账号**：在一台机器上登录 Claude / Codex / OpenCode / Pi / Grok / Kimi 账号后，其他节点
   可直接使用同一账号；同一账号的并发使用由 Fleet 用独占租约协调，避免 OAuth 刷新互踢。

### 非目标

- **不安装本地推理引擎**（Ollama / vLLM / llama.cpp 等）及模型权重。
- **不支持无图形界面的节点**：节点就是桌面端 Termexo，只有在 Termexo 运行时才能对账、同步与转发。
- **不替代 AI 用的 MCP**：`termexo-desktop` MCP（见 [mcp-server.md](../mcp-server.md)）继续服务终端里的
  Agent；凭据同步与自动安装属于控制面能力，不以任何形式暴露为 MCP 工具。
- **不碰本机系统账号**：Fleet 账号只落在 Termexo 托管目录，不读写 `is_system = true` 的
  `~/.claude`、`~/.codex` 等。
- **不执行 Fleet 下发的命令或下载地址**：安装器只认 [cli.rs](../../src-tauri/src/cli.rs) 中静态定义的
  白名单。
- **不在 Fleet 侧实现厂商 OAuth 刷新**：Token 只由 CLI 自己刷新，Fleet 只做存储、分发与并发协调。
- **本版不让模型网关覆盖 OpenCode / Pi / Grok / Kimi / Antigravity**：这些 Agent 目前不读取
  `ModelProfile`（`select_profile` 只在 `prepare_claude_launch` 与 `prepare_codex_launch` 中调用，见
  [agent.rs](../../src-tauri/src/commands/agent.rs)），继续使用各自的本地配置。

---

## 术语

| 术语 | 含义 |
| --- | --- |
| 控制面（Fleet） | 一个 Termexo Fleet 实例：节点管理、环境模板、模型池与网关、账号保险库、任务调度 |
| 节点（Node） | 一台运行桌面端 Termexo 的机器，主动连向 Fleet |
| 接入串（Enrollment String） | Fleet 签发的一次性接入信息：控制面地址、证书指纹与短码（默认 15 分钟有效） |
| 节点凭据（Node Credential） | `tfn1.<nodeId>.<secret>`，节点存入 `CredentialStore`，Fleet 只存哈希 |
| 期望状态（Desired State） | Fleet 为节点下发的目标快照：网络、CLI 清单、模型列表、账号索引，带递增 `generation` |
| 对账（Reconcile） | 节点把本机现状收敛到期望状态的过程 |
| 模型网关（Model Gateway） | Fleet 提供的 Anthropic / OpenAI 兼容反向代理，代节点注入厂商 API Key |
| 账号保险库（Account Vault） | Fleet 保存账号最小凭据载荷（加密）与 `revision` 的存储 |
| 账号租约（Account Lease） | 某节点独占使用某个 OAuth 账号的时限凭证，同一时刻至多一个持有者 |

---

## 部署形态与连接拓扑

### Fleet 的两种部署形态

Termexo Fleet 目前是桌面应用。控制面能力要求一个**持续在线、节点可达**的端点，因此分两种形态：

| | 形态 A：Fleet 桌面版内置控制面 | 形态 B：Fleet 无界面服务（`termexo-fleet serve`） |
| --- | --- | --- |
| 运行位置 | 装 Fleet 的那台电脑 | NAS、家用服务器、云主机（Windows / macOS / Linux） |
| 可达范围 | 同一局域网或 Tailscale / WireGuard 内 | 局域网、VPN，或有公网地址的主机 |
| TLS | 自签名证书，指纹写进接入串 | 自签名 + 指纹，或正式证书 |
| 管理界面 | Fleet 桌面窗口 | 同一份控制台以网页形式提供，需管理员登录（Fleet 仓库实现） |
| 适合 | 个人在家里或办公室的几台机器 | 需要 7×24 模型网关或跨网络使用 |

两种形态提供完全相同的控制面端点，节点无需区分。形态 B 是 Fleet 工作区里新增的一个二进制，复用同
一套核心 crate。

**“节点主动出站”的准确含义**：节点不需要开端口，但 Fleet 必须能被节点访问到。Fleet 自身也在 NAT
后面时，需要 Tailscale 等 VPN 或改用形态 B。经 `termexo-relay` 中转控制通道需要扩展中继协议，列入
「后续可选项」，本版不做。

### Fleet 不可达时节点的行为

| 能力 | 降级方式 |
| --- | --- |
| CLI 对账 | 暂停；已安装的 CLI 不受影响 |
| 网关模式模型 | 在模型选择器中标为“Fleet 离线”，启动时直接报错「Fleet 控制面当前不可达，无法使用该模型。」 |
| 直连模式模型 | 不受影响（见「离线直连」） |
| 账号 | 本地已有凭据照常使用；租约按「离线持有」规则处理（见子系统三） |

### 与现有 MCP 连接的关系

Fleet 现在通过 `fleet-connector` 主动连入各节点的 Streamable HTTP MCP 编排任务，要求节点开启 MCP
局域网访问并把 MCP 令牌交给 Fleet。新控制通道方向相反。两者分工如下：

- **Phase 1**：两条通道并存，各管各的。控制通道只负责对账；任务编排仍走现有入站 MCP。节点在
  `node.hello` 中上报自己的 MCP 状态（是否启用、端口、是否允许局域网），Fleet 据此把控制通道上的
  节点与已登记的 MCP 节点按 `nodeId` 关联，不在控制通道上传 MCP 令牌。
- **Phase 2**：新增可选的 **MCP over 控制通道**。节点打开 `orchestrateTasks` 权限后，Fleet 把 MCP
  JSON-RPC 请求装进 `fleet.mcp.request` 帧，节点转发给本机 `127.0.0.1` 上的 MCP 服务（使用本机令牌），
  结果用 `node.mcp.response` 带回。这样节点无需开启 MCP 局域网访问，NAT 后的节点也能被编排。MCP
  工具的可用范围仍由节点本机的 MCP 权限（终端 / 任务 / 设置）决定。
- 现有入站 MCP 连接器保持可用，作为未升级节点的兼容路径。

---

## 身份、接入与节点权限

### 接入流程

1. 在 Fleet 中点击「添加节点」，得到接入串（单行文本或二维码），内容为控制面地址、证书 SHA-256
   指纹与一次性短码。
2. 在节点 Termexo「设置 → Fleet 协同」中粘贴接入串，确认权限范围（见下表）与即将执行的首次对账
   计划，点击「加入」。
3. 节点调用 `POST /api/fleet/v1/nodes/enroll`：

```json
{
  "code": "FL-9K2M-4P7Q",
  "nodeName": "办公室 Win11",
  "platform": "windows",
  "arch": "x86_64",
  "termexoVersion": "0.20.0"
}
```

4. Fleet 校验短码（未过期、未使用；按来源 IP 失败锁定），返回：

```json
{
  "nodeId": "nd_01j9x4k8m2p7q5r3t1v6w8z0",
  "credential": "tfn1.nd_01j9x4k8m2p7q5r3t1v6w8z0.<32B-base64url>",
  "fleetId": "flt_01j9x00000000000000000000",
  "fleetName": "我的工作站集群"
}
```

5. 节点把 `credential` 写入 `CredentialStore`（target `fleet-node-credential`）；`app_settings` 的
   `fleet_node` 键只存地址、证书指纹、`nodeId` 与权限开关。

接入请求只走 TLS，并始终校验接入串中的证书指纹；明文 `ws://` / `http://` 仅允许 Fleet 地址为
`127.0.0.1` 的本机联调。

### 节点本地权限

权限只在节点本机设置，节点在 `node.hello` 中上报，Fleet 只下发已授权的部分。

| 权限 | 默认 | 说明 |
| --- | --- | --- |
| `syncNetwork` | 开 | 接受 Fleet 下发的代理与 npm 镜像源 |
| `reconcileClis` | 开 | 允许 Fleet 安装缺失的 CLI、修复不健康的 CLI |
| `upgradeClis` | 关 | 允许 Fleet 升级已安装且健康的 CLI（升级会改变已有环境，单独授权） |
| `syncModels` | 开 | 接受 Fleet 模型列表，启用本地网关桥 |
| `syncAccounts` | 开 | 接受 Fleet 托管账号并参与账号租约 |
| `allowDirectApiKeys` | 关 | 接受 Fleet 标为“离线直连”的厂商 API Key |
| `orchestrateTasks` | 关 | 允许 Fleet 经控制通道调用本机 MCP（Phase 2） |

`reconcileClis` 与 `upgradeClis` 就是用户对自动安装的**事先确认**：现有 `execute_cli_operation` 要求每次
操作都带 `confirmed: true`（见 [commands/cli.rs](../../src-tauri/src/commands/cli.rs)），Fleet 发起的操作
以这两项授权代替逐次确认，并且不经过 Tauri 命令入口，而是在后端内部调用同一套安装逻辑。

**退出 Fleet**：关闭连接、删除 `fleet-node-credential`，并提示用户清理全部 Fleet 资源：
`source = 'fleet'` 的网络与模型 Profile、`fleet-model-*` 与 `fleet-proxy-*` 凭据、`fleet_*` 托管账号
目录（含 macOS Keychain 项）。有终端仍在使用某个 Fleet 账号时，该账号在终端退出后再清理。

---

## 协议契约

### 共用 crate

新增 `crates/termexo-fleet-protocol/`，做法与 `crates/termexo-relay-protocol/` 相同：

- `src-tauri` 按路径依赖，`Termexo-Fleet` 按 git 依赖；不依赖 tauri、keyring 或任何平台 API。
- 内容包括：全部帧的 serde 类型、节点凭据格式、接入串编解码、上限常量，以及 `tests/fixtures/*.json`
  一致性样例。两个仓库的 CI 都跑同一组样例。
- 改动规则同中继协议：要么向后兼容，要么两边同时发版。`protocol` 整数版本在握手中协商。

### 控制通道

- 端点：`GET /api/fleet/v1/nodes/connect`，WebSocket 升级。
- 鉴权：`Authorization: Bearer tfn1.<nodeId>.<secret>`；失败按来源 IP 锁定（10 分钟 5 次，锁 10 分钟），
  逻辑复用 `termexo-relay-protocol` 的失败锁定表。
- TLS 与证书指纹钉扎复用 [endpoint.rs](../../src-tauri/src/remote/relay/endpoint.rs) 的校验；重连退避
  复用 `termexo-relay-protocol` 的退避器。
- 帧为 UTF-8 JSON 文本，都有 `type` 字段；**需要回应的帧都带 `id`**（节点或 Fleet 生成的 UUID），回应
  帧用 `replyTo` 对应。

#### 上限

| 项 | 上限 |
| --- | --- |
| 单帧大小 | 1 MiB，超出即关闭连接（1009） |
| 安装日志块 | 单块 ≤ 16 KiB；节点合并输出，每秒最多 10 块；超出部分在本地日志保留，帧中只标记 `truncated` |
| 握手超时 | 连接后 10 秒内未完成 `node.hello` / `fleet.welcome` 即断开 |
| 心跳 | 双方每 20 秒 `ping`，60 秒无任何帧即断开重连 |

### 帧一览

| 方向 | `type` | 需回应 | 说明 |
| --- | --- | --- | --- |
| N → F | `node.hello` | 是 | 首帧：协议版本、节点信息、权限、MCP 状态、环境清单、本地已应用的 `generation` |
| F → N | `fleet.welcome` | — | 回应 `hello`：心跳参数、保险库模式、当前 `generation` |
| 双向 | `ping` / `pong` | — | 保活 |
| N → F | `node.inventory` | — | 环境清单变化时上报（CLI 状态、npm 状态、账号 `revision`、正在使用的账号） |
| F → N | `fleet.desired_state` | 是 | 完整期望状态快照 |
| N → F | `node.desired_state.applied` | — | 回应上一帧：已应用的 `generation` 与逐项结果摘要 |
| N → F | `node.reconcile.progress` | — | 对账阶段与安装日志块 |
| N → F | `node.reconcile.result` | — | 一次对账的逐项结果 |
| F → N | `fleet.cli.upgrade` | 是 | 一次性升级指令，带 `requestId`，节点按 `requestId` 去重 |
| F → N | `fleet.reconcile.cancel` | 是 | 取消当前安装 |
| F → N | `fleet.secret` | 是 | 加密下发的机密（代理密码、直连 API Key） |
| N → F | `node.account.pull` | 是 | 拉取某账号的最新凭据 |
| F → N | `fleet.account.payload` | — | 回应 `pull`，或主动推送新版本 |
| N → F | `node.account.upload` | 是 | 上传本机产生的新凭据，带 `baseRevision` |
| F → N | `fleet.account.ack` | — | 回应 `upload`：接受（新 `revision`）或冲突（附当前版本） |
| N → F | `node.lease.acquire` / `node.lease.renew` / `node.lease.release` | 是 | 账号租约 |
| F → N | `fleet.lease.result` | — | 租约结果：`granted` / `held`（持有者、到期时间） / `released` |
| F → N | `fleet.mcp.request` | 是 | Phase 2：MCP JSON-RPC 请求 |
| N → F | `node.mcp.response` | — | Phase 2：MCP 结果 |
| F → N | `fleet.node.revoke` | — | 节点被吊销；节点停止重连、删除凭据并显示原因 |

### 期望状态示例

```json
{
  "type": "fleet.desired_state",
  "id": "c3d1a4e2-5b7f-4a9e-8f21-6d0c9b7e1a35",
  "generation": 42,
  "network": {
    "fleetProfileId": "net_corp_proxy",
    "name": "公司统一代理",
    "precedence": "fallback",
    "httpProxy": "http://10.0.0.2:7890",
    "httpsProxy": "http://10.0.0.2:7890",
    "noProxy": "localhost,127.0.0.1,10.0.0.0/8",
    "npmRegistry": "https://registry.npmmirror.com",
    "npmStrictSsl": true,
    "proxyUsername": "build",
    "proxyPasswordSecretId": "sec_net_corp_proxy_pw",
    "npmCaPem": null,
    "revision": 3
  },
  "clis": [
    { "agentType": "claude", "ensure": "present", "installer": "script" },
    { "agentType": "codex", "ensure": "present", "installer": "script" },
    { "agentType": "opencode", "ensure": "pinned", "installer": "npm", "targetVersion": "1.4.2" },
    { "agentType": "antigravity", "ensure": "present", "installer": "script" }
  ],
  "models": [
    {
      "fleetProfileId": "mp_deepseek_v4",
      "name": "DeepSeek V4",
      "provider": "DeepSeek",
      "mode": "gateway",
      "upstreamKey": "a41f9c2e07d3b815",
      "isDefault": false,
      "claudeEnabled": true,
      "claudeModel": "deepseek-v4-pro",
      "codexEnabled": true,
      "codexModel": "deepseek-v4",
      "claudeContext1m": false,
      "claudeEffort": "high",
      "codexReasoningEffort": "high",
      "planAlertThreshold": 80,
      "revision": 5
    }
  ],
  "accounts": [
    {
      "fleetAccountId": "acc_claude_main",
      "name": "主账号 Claude Max",
      "agentType": "claude",
      "loginMethod": "browser",
      "concurrency": "exclusive",
      "isDefault": false,
      "revision": 13
    }
  ]
}
```

期望状态是**完整快照**：本地有、快照里没有的 Fleet 资源即视为已删除（处理方式见各子系统）。节点重连
后若 `fleet.welcome.generation` 与本地已应用的不同，Fleet 重发快照。

---

## 子系统一：Agent CLI 自动安装（Runtime Reconciler）

### 流水线

每次收到新 `generation`、收到 `fleet.cli.upgrade`，或用户点击「立即同步」时，按顺序执行：

```text
1. 网络：应用 Fleet 网络 Profile（含代理密码、CA 证书）
2. 探测：检测全部 Agent 的安装状态、npm 是否可用、npm 全局目录是否可写
3. CLI：逐项对账，日志经 node.reconcile.progress 回传
4. 模型与账号：写入模型列表、对齐账号 revision → node.desired_state.applied
```

### 白名单与安装方式

安装器、脚本地址与 npm 包名一律取自 [cli.rs](../../src-tauri/src/cli.rs) 的 `definition()`：

| `agentType` | 脚本安装 | npm 包 | 不装 Node 能否安装 | 能否锁定版本 |
| --- | --- | --- | --- | --- |
| `claude` | 官方脚本 | `@anthropic-ai/claude-code` | 能（脚本） | 仅 npm |
| `codex` | 官方脚本 | `@openai/codex` | 能（脚本） | 仅 npm |
| `kimi` | 官方脚本 | `@moonshot-ai/kimi-code` | 能（脚本） | 仅 npm |
| `antigravity` | 官方发布清单直连下载 + SHA-512 | — | 能 | 否 |
| `opencode` | — | `@opencode/cli` | 否 | 是 |
| `pi` | — | `@earendil-works/pi-coding-agent` | 否 | 是 |
| `grok` | — | `@xai-official/grok` | 否 | 是 |

新增 Agent 时，白名单随 `cli.rs` 的定义自动扩展，协议 crate 中的 `agentType` 枚举同步更新。

### 对账规则

| `ensure` | 适用安装器 | 行为 |
| --- | --- | --- |
| `present` | 全部 | 未安装 → 安装；已安装但不健康 → 修复；已安装且健康 → 跳过 |
| `pinned` | 仅 `npm` | 当前版本 ≠ `targetVersion` 且 `upgradeClis` 已授权 → 安装指定版本；未授权 → 报告 `upgrade_not_permitted` |
| `latest` | 仅 `npm` | 预览得到 `up_to_date == true` → 跳过；否则同 `pinned` |

- **脚本安装不支持 `latest`**：脚本安装的预览结果固定为 `resolvedVersion: null`、`upToDate: false`（见
  `cli.rs` 中脚本预览的构造），按 `latest` 对账会在每次同步时重装。协议 crate 在反序列化时拒绝
  `installer = script` + `ensure ∈ {latest, pinned}`。需要升级脚本安装的 CLI 时，Fleet 发送一次性的
  `fleet.cli.upgrade`（带 `requestId`），节点执行一次并记住该 `requestId`，重复收到不再执行。
- **有终端在用就推迟升级**：本机存在该 Agent 的运行中终端时，升级与修复推迟到终端全部退出，结果
  报告为 `deferred_in_use`。这样可避免 Windows 上可执行文件被占用导致失败，也不会替换正在运行的会话
  所依赖的文件。缺失安装不受影响。
- **前置条件不满足时只报告**：
  - 需要 npm 但未检测到：报告 `missing_prerequisite: nodejs`，不在后台安装 Node.js。
  - npm 全局目录不可写（macOS / Linux 使用系统 Node 时常见）：报告 `missing_prerequisite:
    npm_prefix_writable`，并给出修复指引（改用用户级 Node 或设置 npm prefix），不使用 sudo。
  - 其余不依赖该条件的 CLI 继续处理。
- **与本机手动安装共用一把锁**：继续使用 `CliOperationManager` 的单任务锁。Fleet 正在安装时，本机的
  安装面板显示「Fleet 正在安装 X」并提供「停止」，而不是返回通用的“已有任务正在运行”错误。
- **输出事件标注来源**：`EVENT_CLI_OPERATION_OUTPUT` 事件增加 `origin: "local" | "fleet"`，安装面板据此
  区分显示，远程浏览器同样收到该字段。
- **取消**：本机点停止或收到 `fleet.reconcile.cancel`，都走现有的取消标志与进程树终止逻辑。

### 网络 Profile

| 字段 | 处理 |
| --- | --- |
| 作用范围 | 固定为 `global`；工作区 ID 只在本机有效，不支持下发工作区级配置 |
| `precedence: "fallback"`（默认） | 本机已有启用的全局默认代理时，Fleet 配置不设为默认，只在本机没有时生效 |
| `precedence: "override"` | Fleet 配置设为全局默认；需节点同意（首次应用时提示，之后记住） |
| 代理密码 | 不放在期望状态里，经 `fleet.secret` 加密下发，存入 `CredentialStore`（target `fleet-proxy-<fleetProfileId>`） |
| CA 证书 | 下发 PEM 内容 `npmCaPem`，节点写入 `<app_data>/fleet/ca/<fleetProfileId>.pem` 后填入 `npmCaPath` |
| 删除 | 从快照中消失即删除本地对应 Profile 及其凭据；若它是当前默认，恢复为之前的默认 |

---

## 子系统二：统一模型（Claude Code 与 Codex）

### 网关端点（Fleet 侧）

- `ANY /api/fleet/v1/gateway/{fleetProfileId}/anthropic/{*path}`
- `ANY /api/fleet/v1/gateway/{fleetProfileId}/openai/{*path}`
- `GET /api/fleet/v1/models/{fleetProfileId}/allowance`：代节点查询供应商余量，返回与本地
  `quota.rs` 相同的结构
- `GET /api/fleet/v1/models/{fleetProfileId}/catalog`：代节点查询供应商 `/v1/models`

请求头：`Authorization: Bearer tfn1.*`（节点鉴权）、`X-Termexo-Agent: claude | codex`、可选
`X-Termexo-Task-Id`（账本归因）。

转发步骤：校验节点凭据和它对 `{fleetProfileId}` 的访问权 → 去掉节点凭据与 `X-Termexo-*` 头，以及 CLI
带来的占位 `Authorization` / `x-api-key` → 注入厂商 API Key → 按 Fleet 侧配置的真实地址与代理转发，
响应流不缓冲直接回传 → 从 `usage` 记账；429 / 5xx 按 Fleet 路由策略处理。

### 本地网关桥（`gateway_bridge.rs`）

Claude Code 和 Codex 不直接连 Fleet。Termexo 在本机 `127.0.0.1` 的随机端口上起一个转发桥：

1. `prepare_claude_launch` / `prepare_codex_launch` 选中 `source = 'fleet'`、`mode = 'gateway'` 的 Profile
   时，为该 `terminalId` 生成 32 字节随机 `bridgeToken`，并注入：
   - Claude：`ANTHROPIC_BASE_URL=http://127.0.0.1:<port>/g/<bridgeToken>/anthropic`，
     `ANTHROPIC_AUTH_TOKEN=termexo-fleet-bridge`（占位）；
   - Codex：provider 的 `base_url` 指向 `http://127.0.0.1:<port>/g/<bridgeToken>/openai`，
     `OPENAI_API_KEY=termexo-fleet-bridge`（占位），`env_key` 与 `wire_api` 沿用现有
     `codex_provider_configs` 的生成方式。
2. 令牌生命周期：
   - 在 `prepare_*_launch` 时登记；
   - `create_terminal` 用同一 `terminalId` 取走启动环境时绑定，60 秒内未绑定即作废；
   - PTY 退出时注销，之后对该令牌的请求返回 401。
3. 桥只接受 `Host` 为 `127.0.0.1:<port>` 或 `localhost:<port>` 的请求，防止 DNS rebinding；按令牌查到
   `fleetProfileId` 后，用共享连接池（钉扎 Fleet 证书、带节点凭据）转发。
4. 支持任意长度的流式响应（SSE / chunked）与 HTTP Upgrade 透传，不缓冲请求体。Codex 实际使用的传输
   方式在 Phase 0 验证（S2）。

节点凭据不进任何子进程环境、命令行或 hook 载荷；一个终端泄露的 `bridgeToken` 只能在该终端存活期间
访问它所绑定的那个模型。

### 与现有功能的衔接

| 现有功能 | 网关模式下的处理 |
| --- | --- |
| 余量与额度提醒（`quota.rs` 依赖 `credential_target`） | Fleet Profile 改走 `/allowance` 端点；Fleet 不可达时显示“暂不可用” |
| 从 API 拉取模型列表 | 改走 `/catalog` 端点；Fleet Profile 的编辑本就在 Fleet 侧，本机只读展示 |
| 切换模型时判断能否原生续聊（`app.ts` 的 `sameModelBackend` 比较 baseUrl） | Fleet Profile 在本机没有真实 baseUrl，改为比较 `upstreamKey`：`upstreamKey` 由 Fleet 计算，为协议与规范化后上游地址的 SHA-256 前 16 位十六进制，不含任何机密；本地 Profile 与 Fleet Profile 之间一律视为不同后端 |
| `isDefault` | Fleet 不覆盖本机默认模型；节点本机没有默认模型时，才采用 Fleet 标为默认的那一个 |

### 离线直连（`mode = "direct"`）

Fleet 侧对单个 Profile 开启「允许离线直连」，且节点授权 `allowDirectApiKeys` 后：真实地址写入本地
Profile，API Key 经 `fleet.secret` 下发并存入 `CredentialStore`（target `fleet-model-<fleetProfileId>`），
启动时直连厂商，不经网关。此时余量查询也走本地逻辑。

### 删除

Profile 从快照中消失：没有终端在用就立即删除本地条目与凭据；有终端在用则标记为“已下线”，终端退出
后删除，期间不可用于新启动。

---

## 子系统三：统一账号（Account Vault 与租约）

### 前提与验证项

Claude Code 与 Codex 在进程内部自行刷新 OAuth Token，且 refresh_token 通常一次一换。Termexo 和 Fleet
都无法介入 CLI 何时刷新；同一账号在两台机器上同时运行时，一方刷新后另一方进程内存中的旧 Token 会
失效。因此本设计**默认不允许同一 OAuth 账号在两台机器上同时运行**，而不是试图在事后合并。

Phase 0 的验证项 S1 需要确认（结果写回本文）：

1. 两个 CLI 刷新 Token 的时机与写回位置；
2. 收到 401 或刷新前，是否会重新读取凭据文件（若会，可考虑放宽为共享并发）；
3. Kimi 的凭据文件（目前 `refresh_kimi_status` 依次检查 `auth.json` 与 `credentials.json`）是否含
   可轮换的 refresh_token；
4. macOS 上 Claude Code 读取 Keychain 时使用的 service 与 account 属性。

### 并发模式

每个 Fleet 账号带 `concurrency`：

| 模式 | 适用 | 规则 |
| --- | --- | --- |
| `exclusive`（默认） | 含可轮换 refresh_token 的账号：Claude、Codex（ChatGPT 登录），以及 S1 确认的其他 OAuth 账号 | 必须持有租约才能启动使用该账号的终端 |
| `shared` | 凭据为静态 API Key、不会轮换的账号（如 S1 确认后的部分 OpenCode / Pi / Grok / Kimi 账号） | 不需要租约，可多机同时使用 |

### 独占租约

- **获取**：启动使用 `exclusive` 账号的终端前，节点发送 `node.lease.acquire`。
  - `granted`：先按需 `node.account.pull` 拉到最新凭据，再启动 PTY。
  - `held`：拒绝启动，提示「账号「主账号 Claude Max」正在「办公室 Win11」上使用，可在该机器退出相关
    终端后重试，或选择其他账号。」
- **续期**：持有期间每 30 秒续期，租约 TTL 为 120 秒；本机最后一个使用该账号的终端退出后立即释放。
- **离线持有**：持有者与 Fleet 断开后，租约在 TTL 到期后失效，其他节点才可获取。断线期间持有者的
  终端继续运行；重连后若租约已被他人获取，持有者在界面提示冲突，不强行中断终端。
- **Fleet 不可达时启动**：节点无法获取租约。若本地凭据就是上次自己持有时的版本，允许用户确认后
  “离线使用”，并在界面标明存在冲突风险；否则拒绝。
- **调度**：Fleet 任务路由在选择账号槽位时把租约状态作为硬约束，同一 `exclusive` 账号同一时刻只分配
  给一个节点。

### 凭据载荷

只同步认证所需的最小内容，不复制会话、缓存或数据库：

```json
{
  "schemaVersion": 1,
  "agentType": "claude",
  "capturedAtMs": 1796240000000,
  "expiresAtMs": 1796280000000,
  "files": { ".credentials.json": "<utf8 json>" },
  "claudeIdentity": { "oauthAccount": { "...": "..." }, "hasCompletedOnboarding": true }
}
```

时间统一为 Unix 毫秒：Claude 取自 `.credentials.json` 的 `claudeAiOauth.expiresAt`（本身即毫秒）；
Codex 取自 `auth.json` 中 access token 的 JWT `exp`（秒，乘以 1000）；无法确定时为 `null`。

| Agent | 托管目录 | 读取 | 写入 |
| --- | --- | --- | --- |
| `codex` | `accounts/codex/fleet_<id>` | `auth.json` | 原子写 `auth.json`；确保 `config.toml` 含 `cli_auth_credentials_store = "file"` |
| `claude` | `accounts/claude/fleet_<id>` | Windows / Linux：`.credentials.json`；macOS：该目录对应的 Keychain 项（不存在时回退文件）；`.claude.json` 只取 `oauthAccount` 与 `hasCompletedOnboarding` | Windows / Linux：原子写 `.credentials.json`；macOS：写入目标目录对应的 Keychain 项（属性以 S1 结果为准）并删除明文残留；`.claude.json` 只合并这两个字段，其余保留 |
| `opencode` | `accounts/opencode/fleet_<id>` | `opencode/auth.json` | 原子写同一路径 |
| `pi` | `accounts/pi/fleet_<id>` | `auth.json` | 原子写同一路径 |
| `grok` | `accounts/grok/fleet_<id>` | `auth.json` | 原子写同一路径 |
| `kimi` | `accounts/kimi/fleet_<id>` | `auth.json` 或 `credentials.json`（以 S1 为准） | 原子写同一文件 |

Unix 上凭据文件权限为 `0600`；Windows 依赖用户目录的默认 ACL。

**需要同步修改的现有约定**：[account.rs](../../src-tauri/src/account.rs) 开头注释规定 `.claude.json`
永不复制，因为它含 `userID`、`oauthAccount`、`machineID`。该约定针对的是“账号之间复制可移植配置”，
仍然成立；Fleet 同步是**同一账号在不同机器上的副本**，只合并 `oauthAccount` 与
`hasCompletedOnboarding`，`userID` 与 `machineID` 仍不复制。实现时把这一区分写进该注释。

### 写回与冲突

- **谁写回**：只有租约持有者（或 `shared` 账号的任一使用者）产生新凭据。节点在终端退出时比对凭据
  哈希，并用 `notify` 监听托管目录（防抖 500 ms），有变化即发送 `node.account.upload`（带
  `baseRevision`）。macOS Keychain 无法监听，只在终端退出时比对。
- **去回声**：节点记录最近一次应用或上传的内容哈希，监听到的变化与之相同时不上传。
- **冲突**：`baseRevision` 落后时 Fleet 返回冲突与当前版本；节点保留 `expiresAtMs` 更晚的一份，必要时
  再次上传。独占租约下这种情况只在“离线使用”后出现。
- **何时应用推送**：节点只在本机没有终端使用该账号时应用新凭据，避免与 CLI 的写入相互覆盖。

### 保险库加密

载荷落库与传输都封装为 AES-256-GCM 信封，AAD 为 `<fleetAccountId>|<agentType>|<revision>`。

| 模式 | 密钥 | Fleet 能否解密 | 建议 |
| --- | --- | --- | --- |
| 受管 | Fleet 主密钥（Fleet 所在机器的系统钥匙串，或服务模式下的密钥文件） | 能 | 形态 A 的默认 |
| 端到端 | 各节点输入同一保险库口令，Argon2id 派生密钥存入各自 `CredentialStore` | 不能 | 形态 B 部署在第三方主机时推荐 |

Fleet 不刷新 Token，两种模式的功能完全相同，区别只在于 Fleet 所在主机是否被信任。

### 删除

账号从快照中消失：本机没有终端在用时调用现有的 `forget_managed_account` 清理目录与 Keychain；有终端
在用则标为“已下线”，终端退出后清理，期间不可用于新启动。

---

## 本仓库改动

### 后端

```text
crates/termexo-fleet-protocol/        新增：帧类型、凭据与接入串格式、上限、一致性样例
src-tauri/src/fleet/
  mod.rs              FleetManager：生命周期、权限、退出与清理
  settings.rs         FleetNodeSettings（app_settings["fleet_node"]）
  client.rs           控制通道客户端：TLS 钉扎、心跳、重连、请求-回应关联
  reconciler.rs       四阶段对账（调用 cli.rs 与网络模块的内部函数）
  gateway_bridge.rs   本地网关桥
  account_sync.rs     凭据打包与还原、Keychain 处理、notify 监听、租约
  mcp_tunnel.rs       Phase 2：MCP over 控制通道
src-tauri/src/commands/fleet.rs
  get_fleet_status / enroll_fleet / update_fleet_permissions / trigger_fleet_reconcile / leave_fleet
src-tauri/migrations/0014_fleet_managed_resources.sql
```

需要改动的现有代码：

- `commands/cli.rs`、`cli.rs`：抽出不经 `confirmed` 检查的内部执行入口供对账器调用；输出事件加
  `origin`；锁被 Fleet 占用时返回可识别的状态。
- `commands/agent.rs`：`prepare_claude_launch` / `prepare_codex_launch` 识别 Fleet Profile 并接入网关桥；
  启动前检查账号租约。
- `commands/quota.rs`：Fleet Profile 走 `/allowance`。
- `account.rs`：`fleet_` 前缀目录的路径校验；更新 `.claude.json` 相关注释。

### 后端强制的只读规则

Fleet 资源的“只读”必须在后端保证，因为以下三条路径都能修改 Profile：

- 桌面界面的 `save_*` / `delete_*` 命令；
- 远程访问白名单中的同名命令（[bridge.rs](../../src-tauri/src/remote/bridge.rs) 中的 `REMOTE_COMMANDS`）；
- MCP 的 `model_profile_update` 与 `network_profile_update`（可修改 baseUrl 与代理）。

规则：`save_model_profile`、`delete_model_profile`、`save_network_profile`、`delete_network_profile`、
`import_network_profiles`、`save_account_profile`、`delete_account_profile` 遇到 `source = 'fleet'` 的目标
一律返回「该配置由 Fleet 统一管理，不能在本机修改。」；导入时不允许生成 `source = 'fleet'` 的条目。
只有 `fleet` 模块内部的写入函数可以修改这些行。若不这样做，直连模式下修改 `claudeBaseUrl` 就会把
Fleet 下发的 API Key 发到任意地址。

`fleet` 的 Tauri 命令不加入 `REMOTE_COMMANDS`（远程访问对未列入白名单的命令默认拒绝），也不加入 MCP
工具表。

### 数据库迁移

`0014_fleet_managed_resources.sql` 需要在 `database/mod.rs` 中用 `include_str!` 登记（迁移文件不会被自动
扫描）。其中的 `ADD COLUMN` 走现有的“容忍 duplicate column”执行路径，保证中途中断后下次启动能补齐：

- `network_profiles`：`source TEXT NOT NULL DEFAULT 'local'`、`fleet_id TEXT`、
  `fleet_revision INTEGER NOT NULL DEFAULT 0`
- `model_profiles`：`source`、`fleet_id`、`fleet_revision`，以及 `fleet_mode TEXT`（`gateway` / `direct`）、
  `upstream_key TEXT`
- `account_profiles`：`source`、`fleet_id`、`fleet_revision`、`fleet_concurrency TEXT`、
  `expires_at_ms INTEGER`、`retired INTEGER NOT NULL DEFAULT 0`

### 前端

- **设置 → Fleet 协同**：粘贴接入串、连接状态、权限开关、首次对账计划确认、立即同步、对账日志、退出
  并清理。
- Fleet 资源在模型、账号、代理列表中显示「Fleet」标记，编辑与删除按钮禁用，并说明由 Fleet 管理。
- 模型选择器显示 Fleet 离线状态；账号被其他节点占用时显示占用者。
- 安装面板按 `origin` 区分 Fleet 发起的安装。
- 新增的 `invoke()` 都提供浏览器预览模式下的回退实现（见 [CLAUDE.md](../../CLAUDE.md)）。
- 新增界面文案为简体中文，并补齐其他语言的翻译表。

---

## 安全边界

1. 控制通道能力不注册为 MCP 工具，不加入远程访问白名单。
2. 安装器只接受白名单 `agentType` 与 `installer ∈ {script, npm}`；脚本地址与包名只取自本地
   `cli.rs`，不从网络接收。
3. 账号同步只读写 `<app_data>/accounts/<agent>/fleet_<id>/`，路径先规范化再做前缀检查，沿用
   `forget_managed_account` 的检查方式。
4. 节点凭据、厂商 API Key、代理密码、账号载荷不进入前端状态、快照、hook 载荷、诊断导出或日志；
   前端只看到 `hasCredential` 一类布尔值。
5. Fleet 资源只能由 `fleet` 模块写入，见「后端强制的只读规则」。
6. 接入与控制通道按来源 IP 失败锁定；吊销节点后 Fleet 立即断开其控制通道，并拒绝该节点的网关请求。
7. 网关桥令牌按终端隔离，60 秒未绑定或 PTY 退出即失效；桥校验 `Host` 头。
8. 首次接入时向用户展示即将安装的 CLI 与将要应用的代理；`override` 网络优先级需单独同意。

---

## 分阶段交付

| 阶段 | 范围 | 验收 |
| --- | --- | --- |
| Phase 0：契约与验证 | 协议 crate 与一致性样例；S1 CLI 刷新行为与 Keychain 属性；S2 Codex 经本地桥的传输方式；S3 Kimi 凭据结构 | 两个仓库的 CI 跑通样例；S1–S3 结论写回本文 |
| Phase 1：接入与自动安装 | 形态 A 控制面；接入、控制通道、权限；网络对账；CLI 对账（`present` / `pinned` / `latest`、`fleet.cli.upgrade`、推迟升级、前置条件报告、锁与 `origin`） | 新装的 Windows / macOS / Linux 节点加入后，自动应用代理并装好清单中的 CLI；有终端运行时升级被推迟；缺少 Node 时其余 CLI 照常安装；本机与 Fleet 都能中止安装 |
| Phase 2：统一模型 | 网关与 `/allowance`、`/catalog`；本地网关桥；`upstreamKey`；后端只读规则；形态 B 服务模式；可选 MCP over 控制通道 | 两台节点不填 API Key 即可用同一 Fleet Profile 启动 Claude Code 与 Codex 并正常流式对话；余量正常显示；吊销节点后其网关请求立即失败；经远程访问或 MCP 修改 Fleet Profile 被拒绝 |
| Phase 3：统一账号 | 保险库；载荷打包与还原（含 macOS Keychain）；独占租约；写回与冲突处理；删除流程 | A 机登录 Claude / Codex 后，B 机（含 Windows ↔ macOS）无需登录即可启动；A 机占用期间 B 机启动被拒并显示占用者；A 机退出终端后 B 机可启动且不需重新登录 |
| Phase 4：可选 | 同步可移植配置（`settings.json`、`CLAUDE.md`、`skills` 等）；直连模式；端到端保险库；根据 S1 结论放宽部分账号为 `shared` | 按各项单独验收 |

---

## 验证

- **协议**：一致性样例覆盖全部帧；拒绝未知 `type`、超限帧与非法组合（如 `script` + `latest`）。
- **对账**：缺少 npm、npm 目录不可写、已安装跳过、不健康修复、有终端运行时推迟、`requestId` 去重、
  与本机安装争锁、取消终止进程树。
- **网关桥**：用本地模拟的 SSE 上游验证流式透传、占位头被替换、`Host` 校验、终端退出后返回 401、
  60 秒未绑定作废。
- **只读规则**：分别经桌面命令、远程访问与 MCP 修改 Fleet Profile，均被拒绝。
- **账号**：各 Agent 载荷打包与还原；`.claude.json` 只合并两个字段；Keychain service 名称与目录哈希一致；
  去回声；租约获取、续期、释放、离线到期；冲突时保留更晚的凭据。
- **迁移**：中途中断后重启能补齐全部新列；旧数据的 `source` 默认为 `local`。

---

## 后续可选项

- 经 `termexo-relay` 中转控制通道，让 NAT 后的 Fleet 桌面版也能被跨网络访问（需扩展中继协议的路由）。
- 把 OpenCode / Pi / Grok / Kimi 纳入网关（需要它们先支持读取 `ModelProfile`）。
- 节点侧的维护窗口：只在指定时段执行 `fleet.cli.upgrade`。

---

## 修订记录

- **v2（2026-12-04）**：按实施评审修订。
  - 明确 Fleet 两种部署形态，以及 Fleet 不可达时的降级行为。
  - 写明与现有 MCP 连接的分工，Phase 2 增加 MCP over 控制通道。
  - 账号改为默认独占租约；删除 Fleet 侧 OAuth 预刷新；增加 Phase 0 验证项。
  - Fleet 资源只读改为在后端强制，覆盖远程访问与 MCP。
  - 模型网关收窄到 Claude Code 与 Codex，补上余量、模型列表、`upstreamKey` 与默认模型规则。
  - 脚本安装不再支持 `latest`；新增 `fleet.cli.upgrade`、推迟升级、npm 目录可写检查、锁与 `origin`。
  - 补上 Kimi Code；网络 Profile 增加优先级、代理密码与 CA 证书的下发方式。
  - 协议增加请求 ID、生效确认与上限，并抽出共用 crate。
  - 迁移需在 `database/mod.rs` 中登记；文中链接改为相对路径。
- **v1（2026-12-03）**：初稿。
