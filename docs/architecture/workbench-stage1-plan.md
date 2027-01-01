# 第一阶段实现计划 · 状态可信

2026-12-31 起草，2027-01-01 修订 · 对应[四阶段第二版](./workbench-four-stages-v2.md)第一阶段。基线 v0.31.1-beta.2（0.31.0 正式版已发布），按方案 A 走 **0.31.x 补丁线**。

## 代码现状（拆分依据）

| 问题 | 代码位置 | 现在的行为 |
| --- | --- | --- |
| 额度失败冲掉旧值 | [commands/quota.rs](../../src-tauri/src/commands/quota.rs) `QuotaCache`、`execute()` | 失败结果（空条目 + 诊断文字）照样 `cache.store()`，覆盖上次成功值。超时、401、429、无接口只能靠中文字符串区分 |
| 前端把「无条目」当成没有读数 | [floating-widget.models.ts](../../apps/desktop-ui/src/app/core/models/floating-widget.models.ts#L371)、[inspector-panel.ts](../../apps/desktop-ui/src/app/inspector/inspector-panel.ts#L163) | 分不出「从没成功」和「刚才失败、之前有值」 |
| 发送中崩溃被当成「发送失败」 | [todo.service.ts](../../apps/desktop-ui/src/app/core/services/todo.service.ts#L866-L877) `taskWithInterruptedPrompt` | 重启后 `pending` 和 `sending` 都改成 `failed`，卡片显示「发送失败」，用户自然会重发。实际 `sending` 时可能已经写进终端 |
| 写入中途出错也算失败 | [app.ts](../../apps/desktop-ui/src/app/app.ts#L7306-L7324) `submitTodoPrompt` → `setExecutionError` | 分段写入（正文、粘贴、回车）中途抛错，状态记为 `failed`，不区分「一字未写」和「写了一半」 |
| 防重复只在单个窗口内 | `app.ts` 的 `busyTodoTaskId` | 主窗口和远程客户端各自持有任务快照，整份覆盖保存，两端同时点「执行」无法互相拦住 |
| 断线期间的写入会在重连后自动补发 | [remote-bridge-client.ts](../../apps/desktop-ui/src/app/core/services/remote-bridge-client.ts#L210) `invoke` → `queue`，重连后 `flushQueue()` | 手机断网时按下的回车、投递、快照保存都会在重连后悄悄发出；旧快照还可能整份覆盖桌面端的新改动 |
| 任务执行逻辑堆在主组件 | [app.ts](../../apps/desktop-ui/src/app/app.ts#L3153-L3337) | B 线要改 `submitTodoPrompt`，二期又要整体搬走；先搬再改，避免同一段代码改两次 |
| 工作中心看不到卡住原因 | [work-center.ts](../../apps/desktop-ui/src/app/work-center/work-center.ts)、[work-center.ts 模型](../../apps/desktop-ui/src/app/core/models/work-center.ts) | 行内只有状态，审批和额度要切到终端盾牌和右侧面板才能看到 |

## 工作包

依赖关系：`A1 → A2`，`T0 → B1 → B2 → B3`，`B2 → E1`，`C1 → C2`。A 线与 T0 可以并行，C2 依赖 A2 和 C1。

```mermaid
flowchart LR
  A1["A1 额度后端状态"] --> A2["A2 额度前端显示"]
  T0["T0 抽离 TaskRunnerService"] --> B1["B1 投递状态 unconfirmed"] --> B2["B2 后端投递登记"] --> B3["B3 核对与重发界面"]
  B2 --> E1["E1 断线不补发与快照版本号"]
  C1["C1 Agent 能力表"] --> C2["C2 卡住原因卡片"]
  A2 --> C2
  B3 --> R["R 验证与发布"]
  E1 --> R
  C2 --> R
```

| 包 | 规模 | 发布 |
| --- | --- | --- |
| A1 额度后端状态 | S | 0.31.1-beta.3 |
| A2 额度前端显示 | S | 0.31.1-beta.3 |
| T0 抽离 `TaskRunnerService` | M | 0.31.1-beta.3（行为不变） |
| B1 投递状态 `unconfirmed` | S | 0.31.1-beta.4 |
| B2 后端投递登记 | M | 0.31.1-beta.4 |
| B3 核对与重发界面 | S | 0.31.1-beta.4 |
| E1 断线不补发与快照版本号 | M | 0.31.1-beta.4 |
| C1 Agent 能力表 | S | 0.31.1-beta.5 |
| C2 卡住原因卡片 | M | 0.31.1-beta.5 |
| R 验证与发布 | — | beta.3、beta.4、beta.5 → 0.31.1 正式版 |

beta.3 先修额度误报并完成低风险重构，beta.4 集中解决重复投递（含断线补发），beta.5 补体验。三版都通过后转 0.31.1 正式版。

---

### A1 · 额度后端区分状态（Rust）

**改动**

- [quota.rs](../../src-tauri/src/quota.rs) `ProviderQuota` 新增字段，全部带 `#[serde(default)]`，旧客户端忽略即可：

  ```rust
  pub status: QuotaStatus,            // fresh | stale | exhausted | unknown
  pub failure: Option<QuotaFailure>,  // timeout | rate_limited | unauthenticated | unsupported | network | parse
  pub last_success_at: Option<i64>,
  ```

- `ProviderQuota::unavailable(...)` 增加 `failure` 参数。`resolve*` 里的「无接口」「未配置密钥」归为 `unsupported` / `unauthenticated`。`execute()` 中，`send()` 出错时按 `is_timeout()` 区分 `timeout` 和 `network`；HTTP 401/403 → `unauthenticated`，429 → `rate_limited`，JSON 解析失败 → `parse`。
- `exhausted` 只在解析器明确识别出耗尽时设置。首批覆盖 Grok 已有的 `latest_grok_free_usage_exhaustion_for`，以及 `remaining == 0` 且 `total > 0` 的条目。
- [commands/quota.rs](../../src-tauri/src/commands/quota.rs) `QuotaCache` 拆成两张表：`latest`（原逻辑，按 TTL 判断是否新鲜）和 `last_success`。`store()` 改成 `record()`：
  - 本次成功：两张表都写入，`status = fresh`。
  - 本次失败，且 `last_success` 里有值：返回旧条目，`status = stale`，保留本次 `failure` 和 `diagnostic`，填 `last_success_at`。
  - 本次失败，且从未成功：`status = unknown`。
- 新增 `QuotaCache::forget(id)`。修改或删除模型配置、修改或删除账号、切换账号凭据时调用，避免把旧账号的余量显示到新账号上。调用点在模型配置和账号相关命令里，实施时用 `codegraph explore "update_model_profile delete_account_profile"` 逐个确认。
- TTL 不变。`stale` 结果也按 TTL 缓存，避免对限流的接口反复重试。

**测试**（`commands/quota.rs` 内 `#[cfg(test)]`）

- 成功 → 失败：返回旧条目，`stale`，`failure` 正确。
- 从未成功 → 失败：`unknown`，条目为空。
- 失败 → 成功：恢复 `fresh`，`failure` 为空。
- `forget` 之后再失败：`unknown`，不带旧值。
- 状态码映射：401、403、429、500、超时、解析失败各一条。
- 序列化：旧版 JSON 缺少新字段时能正常反序列化（远程客户端连接旧主机的情况）。

### A2 · 额度前端显示（Angular）

**改动**

- [agent.models.ts](../../apps/desktop-ui/src/app/core/models/agent.models.ts#L221) `ProviderQuota` 增加三个可选字段。缺省按旧逻辑推断：有条目视为 `fresh`，没有条目视为 `unknown`。连接旧版 Server 时不会报错。
- 新建 `quota-status.ts`，提供一个纯函数 `quotaReading(quota)`，返回 `{ state, failureKey, checkedAt, lastSuccessAt }`。悬浮窗、右侧面板和 C2 卡片共用它。
- [inspector-panel.ts](../../apps/desktop-ui/src/app/inspector/inspector-panel.ts) 和 [floating-widget.models.ts](../../apps/desktop-ui/src/app/core/models/floating-widget.models.ts)：`stale` 时照常显示数值，但置灰并加「旧数据 · HH:mm 查询超时」；`unknown` 时显示「未知」和原因，不显示 0% 或空进度条；`exhausted` 用现有告警色。
- 剩余 10% 的提醒只对 `fresh` 读数触发，旧数据和未知值都不触发。
- [i18n.service.ts](../../apps/desktop-ui/src/app/core/i18n/i18n.service.ts) 新增 `quota.state.*` 和 `quota.failure.*`，7 种语言。

**测试**

- `quota-status.spec.ts`：四种状态、缺失字段时的推断、失败原因对应的翻译键。
- `inspector-panel.spec.ts`、`floating-widget.models.spec.ts`：`stale` 显示旧值和标签；`unknown` 不出现百分比；告警只对 `fresh` 触发。

---

### T0 · 抽离 `TaskRunnerService`（行为不变）

原属第二阶段 D0，提前到 B 线之前。方案细节见[第二阶段计划中的说明](./workbench-stage2-plan.md#前置任务执行服务已在一期完成)。

- 新建 `apps/desktop-ui/src/app/core/services/task-runner.service.ts`，把 `app.ts` 中的 `executeTodoTask`、`continueTodoTask`、`resumeTodoTask`、`amendTodoTask`、`interruptTodoTask`、`runTodoInExistingTerminal`、`launchTodoTerminal`、`armTodoPrompt`、`submitTodoPrompt` 搬过去。`app.ts` 只保留 Toast 和跳转。
- 互斥从单一 `busyTodoTaskId` 改为按任务 ID 的集合，但本批仍保持「同一时刻只启动一个」的旧行为，放开并发留给二期。
- [mcp-desktop.service.ts](../../apps/desktop-ui/src/app/core/services/mcp-desktop.service.ts) 改为直接调用新服务。

**测试**：新增 `task-runner.service.spec.ts` 覆盖新建终端执行、复用终端、停止后继续、运行中修改、重复点击；现有 `todo*`、`mcp-desktop*`、`app` 任务相关测试不改全通过。单独合并，不夹带新功能。

### B1 · 投递状态增加 `unconfirmed`

**改动**

- [todo.models.ts](../../apps/desktop-ui/src/app/core/models/todo.models.ts#L14)：`TodoPromptDeliveryState` 增加 `'unconfirmed'`。`TodoTask` 增加 `promptOperationId?: string`。
- [todo.service.ts](../../apps/desktop-ui/src/app/core/services/todo.service.ts) `taskWithInterruptedPrompt`：
  - `pending` → `failed`，错误为 `promptInterrupted`（还没开始写，可以安全重发，保持原行为）。
  - `sending` → `unconfirmed`，`executionState` 保持不变，错误为 `taskFlow.error.deliveryUnknown`。
- 新增 `markPromptUnconfirmed(taskId, terminalId, reason)`。`setExecutionError` 遇到 `unconfirmed` 时保留该状态，不降为 `failed`。
- `TaskRunnerService`（T0 搬过来的）内的 `writeTerminalSequence` 返回已完成的写入次数，出错时把次数附在错误对象上。`submitTodoPrompt` 据此判断：
  - 一次都没写入就出错 → 走原来的 `failed`。
  - 写入至少一次后出错，或已写完但 `markPromptDelivered` 失败（原 `deliveryUnconfirmed` 分支）→ `unconfirmed`。
- `handleTerminalStatus`：处于 `unconfirmed` 时，只有同时满足以下条件才升级为 `delivered`：状态变为 `THINKING` / `RUNNING` 或收到该任务的完成事件；事件时间晚于本次投递登记时间；终端 `runtimeRevision` 与登记时一致。复用终端里上一个任务留下的活动不算；其他状态不改变 `unconfirmed`。
- [todo-board.ts](../../apps/desktop-ui/src/app/todo/todo-board.ts#L666) `runRailState`：`unconfirmed` 归为 `waiting`（黄色），不归为 `failed`（红色）。
- [work-center.ts 模型](../../apps/desktop-ui/src/app/core/models/work-center.ts)：`unconfirmed` 的任务进入 `attention` 组，`WorkStatus` 新增 `'UNCONFIRMED'`。

**测试**（`todo.service.spec.ts`、`todo.database.spec.ts`、`work-center.spec.ts`）

- 重启归一化：`pending` → `failed`，`sending` → `unconfirmed`。
- 写入 0 次出错 → `failed`；写入 1 次后出错 → `unconfirmed`。
- `unconfirmed` 之后收到同代次、登记之后的 `THINKING` → `delivered`；登记之前的活动或进程代次变了 → 仍为 `unconfirmed`；收到 `IDLE` → 仍为 `unconfirmed`。
- `setExecutionError` 不会把 `unconfirmed` 改成 `failed`。
- 工作中心：`unconfirmed` 计入待处理数和未读数。

### B2 · 后端投递登记（跨窗口、跨客户端防重复）

任务快照是整份覆盖保存的，不能拿它做互斥。这里另建投递登记表，由 Rust 原子地登记操作和结算状态。

**改动**

- 新迁移 `src-tauri/migrations/0015_todo_deliveries.sql`（现有最后一个是 `0014_project_documents.sql`）：

  ```sql
  CREATE TABLE IF NOT EXISTS todo_deliveries (
    operation_id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    task_id      TEXT NOT NULL,
    terminal_id  TEXT NOT NULL,
    runtime_revision INTEGER NOT NULL,
    content_hash TEXT NOT NULL,
    state        TEXT NOT NULL,     -- claimed | delivered | unconfirmed | failed
    created_at   INTEGER NOT NULL,
    settled_at   INTEGER
  );
  CREATE INDEX IF NOT EXISTS todo_deliveries_task ON todo_deliveries(task_id, created_at);
  ```

- [database/mod.rs](../../src-tauri/src/database/mod.rs) 新增 `claim_todo_delivery`：在同一个事务里检查该 `task_id` 是否已有 `claimed` 或 `unconfirmed` 状态的记录。
  - 有，且是同一个 `operation_id` → 返回 `Duplicate(state)`。
  - 有，但 `operation_id` 不同 → 返回 `Busy(operation_id)`。
  - 没有 → 插入新记录，返回 `Claimed`。
- 新增 `settle_todo_delivery(operation_id, state)` 和 `list_open_todo_deliveries()`。只保留最近 30 天或每个任务最近 20 条，启动时清理。
- [commands/todo.rs](../../src-tauri/src/commands/todo.rs) 暴露上述三个命令，桌面版和 Headless 都要注册，远程桥接沿用现有转发方式。
- `TaskRunnerService.submitTodoPrompt` 的顺序：
  1. 生成 `operationId`，计算提示内容的哈希。
  2. 调用 `claim_todo_delivery`。返回 `Busy` 或 `Duplicate` 时不写终端，提示「另一处已在发送这条任务」，然后刷新快照。
  3. 调用 `markPromptSending`，并写入 `promptOperationId`。
  4. 写终端，再按 B1 的规则 `settle` 为 `delivered`、`unconfirmed` 或 `failed`。
- 启动归一化时读取 `list_open_todo_deliveries()`：记录为 `claimed`、但已不在任何窗口的内存里（应用崩溃留下的）→ 改为 `unconfirmed`，快照同步更新。
- 旧版 Server 没有这些命令时，捕获「命令不存在」的错误，退回只靠 `busyTodoTaskId` 的旧逻辑，并在开发日志里记一条。

**测试**

- Rust：同一 `task_id` 连续两次 `claim`，第二次返回 `Busy`；同一 `operation_id` 重复 `claim`，返回 `Duplicate`；`settle` 为 `delivered` 后，新的 `operation_id` 可以再次 `claim`。另用两个线程并发 `claim`，断言只有一个成功。
- 前端：模拟 `claim` 返回 `Busy` 时，`writeTerminalSequence` 一次都不调用；旧版后端缺少命令时退回旧逻辑；启动时遗留的 `claimed` 记录变成 `unconfirmed`。

### B3 · 核对与重发界面

**改动**

- [todo-board.ts](../../apps/desktop-ui/src/app/todo/todo-board.ts#L1396) `executionLabel`：`unconfirmed` 显示「提示可能已发出，尚未确认」。
- 任务卡片和任务详情在 `unconfirmed` 时只显示两个动作：
  - **去原终端核对**（主动作）：跳到 `terminalId`；如果终端已关闭，沿用现有的 `originalTerminalClosed` 流程和「恢复会话」，恢复后不自动发送。
  - **确认未发出，重新发送**：打开确认框，展示将要发送的全文。确认时调用 `save_todo_boards`，在同一事务中核对快照版本和 `confirmedOperationId`，将这条 `unconfirmed` 登记结算为 `failed` 并保存用户核对过的快照。只有成功的客户端使用新的 `operationId` 走 B2。
- `failed`（确定一字未写）保持现有的直接重试入口。
- 7 种语言的文案。

**测试**

- `todo-board.spec.ts`：`unconfirmed` 只显示上述两个动作，没有「重试」按钮。
- 点「确认未发出」需要二次确认，取消时不发送；确认后旧操作被结算为 `failed`，新操作成功登记。
- 端到端（`app` 层 spec）：发送过程中模拟强杀（快照停在 `sending`、登记表停在 `claimed`），重新加载后任务为 `unconfirmed`，终端写入次数为 0。

**跨窗口边界**。其他窗口仍持有的 `claimed` 只显示发送中，不能被手动释放。远程客户端掉线后，主机等该连接正在执行的请求结束，仅把该连接尚未结算的登记改为 `unconfirmed` 并广播刷新。进程中断重启时，启动恢复负责处理残留登记。任务快照和人工确认使用 `0016_todo_snapshot_revision.sql` 的版本号。

### E1 · 断线不补发与快照版本号

原属第四阶段 F2 的一部分，因为和重复投递是同一类问题，提前到本阶段。

**改动**

- [remote-bridge-client.ts](../../apps/desktop-ui/src/app/core/services/remote-bridge-client.ts) 新增 `NON_QUEUEABLE_COMMANDS`：`write_terminal`、`write_terminal_bulk`、`paste_terminal_image`、`resize_terminal`、`create_terminal`、`close_terminal`、`claim_todo_delivery`、`settle_todo_delivery`。连接未就绪时调用这些命令立即以 `DISCONNECTED_ERROR` 拒绝，不进 `queue`；断线瞬间队列里残留的这类请求也一并拒绝，不 `flushQueue()`。调用方保留本地草稿并提示「连接已断开，未发送」。
- 任务快照保存改为带版本号的乐观锁，不再无条件整份覆盖：
  - 迁移 `0016_todo_snapshot_revision.sql`：`todo_snapshots` 增加 `revision INTEGER NOT NULL DEFAULT 0`。
  - [commands/todo.rs](../../src-tauri/src/commands/todo.rs) `save_todo_snapshot` 增加可选参数 `expected_revision`。与库中不一致时返回 `Conflict { snapshot, revision }`，不写入；成功时 `revision + 1` 并随 `TodoSnapshotChangedEvent` 广播。未传 `expected_revision` 的旧客户端按旧逻辑写入（兼容）。
  - [todo.service.ts](../../apps/desktop-ui/src/app/core/services/todo.service.ts) 记住每个工作区的 `revision`。遇到 `Conflict`：载入服务端最新快照；把被拒的本地快照存入本地恢复区（沿用现有「无法读取的旧文档保留原始字节」的做法）；提示「另一端已修改任务，已载入最新版本，你的修改可在恢复区查看」。不做自动合并。
  - 快照保存仍允许断线排队：有版本号兜底，过期的保存只会触发 `Conflict`，不会覆盖新数据。

**测试**

- `remote-bridge-client.spec.ts`：断线时 `write_terminal`、`claim_todo_delivery` 立即失败，重连后 `socket.send` 中没有它们；普通读命令仍排队。
- Rust：`expected_revision` 一致时写入并递增；不一致时返回 `Conflict` 且库中内容不变；不传时保持旧行为。
- 前端：模拟手机离线修改、桌面同时修改，手机重连后的保存触发 `Conflict`，桌面改动完好，手机侧修改进入恢复区。

---

### C1 · Agent 能力表

**改动**

- 新建 `apps/desktop-ui/src/app/core/models/agent-capabilities.ts`：

  ```ts
  export interface AgentCapabilities {
    reportsPermissionMode: 'native' | 'screen' | 'none';
    reportsApprovalWait: boolean;   // 是否能可靠进入 WAITING_APPROVAL
    quotaSource: 'account' | 'profile' | 'cli' | 'none';
  }
  export const AGENT_CAPABILITIES: Record<AgentType, AgentCapabilities> = { ... };
  ```

  用 `Record<AgentType, …>` 保证新增 Agent 时编译不过、必须补全。初值按 beta.8 的实际实现填写：Claude 为 native（Hook）加 screen（Shift+Tab），Codex 和 Grok 为 native，其余为 none；额度来源和 `resolveTerminalQuotaIds` 保持一致。
- 只在 C2 卡片里使用这张表。现有分散的 `agentType === 'claude'` 判断本阶段不动，避免扩大回归范围。

**测试**：`agent-capabilities.spec.ts` 覆盖每个 `AgentType` 都有条目，并且 `quotaSource` 与 `resolveTerminalQuotaIds` 的返回结果一致（每种 Agent 各一个样例终端）。

### C2 · 工作中心卡住原因卡片

**改动**

- [work-center.ts](../../apps/desktop-ui/src/app/work-center/work-center.ts) 和 `work-center.html`：`attention` 组里的终端行和 `unconfirmed` 任务行可以展开，展开后显示一张最多三行的卡片。
  - **审批行**：来自 `AgentPermissionsService.approvalState()`。`source` 为 `reported` / `screen` 时显示「Agent 上报 X（N 分钟前）」；为 `launch` 时显示「仅启动设置：X」；为 `pending` 时显示「切换中」。上报的级别与启动设置不同时，追加「当前模式与启动设置不同」。能力表里 `reportsPermissionMode = 'none'` 的 Agent 只显示启动设置。
  - **额度行**：`resolveTerminalQuotaIds()` 加上 A2 的 `quotaReading()`，最多显示两条，优先显示 `exhausted`、`stale`、`unknown` 的来源。
  - **投递行**：只在任务为 `unconfirmed` 时显示。
  - **动作**：主动作永远是「去原终端」；额度不是 `fresh` 时附加「刷新额度」（调用 `refreshProviderQuotas(workspaceId, true)`）。不提供改审批级别或答复审批的按钮。
- 审批上报需要记录时间：`AgentPermissionsService` 的上报记录增加 `reportedAt`，在现有 `record()` 里写入。
- 窄屏下卡片改为单列，触控目标不小于 44px。键盘可以展开和收起，Esc 把焦点还给原来的行。
- 7 种语言。

**测试**（`work-center.spec.ts`）

- 三种审批来源各一条；Claude 上报与启动设置不一致时出现提示；OpenCode 只显示启动设置。
- 额度为 `stale` 时显示旧值和时间，并出现「刷新额度」；为 `fresh` 时不出现。
- `unconfirmed` 任务显示投递行。
- 卡片里没有任何会发送按键或修改审批的按钮（断言按钮集合）。
- 390px 宽度下的快照测试。

---

### R · 验证与发布

**每个工作包合并前**：对应的 spec 和 Rust 单测通过。

**beta.3、beta.4、beta.5 发布前**（按之前的经验串行执行，避免内存不足）：

1. Rust 桌面版全量单测，接着跑 Headless 全量单测。
2. 前端全量 Vitest，然后生产构建。
3. 浏览器预览（Computer Use 不可用时按仓库约定改用 Playwright 扩展）：
   - 用模拟后端制造 `stale`、`unknown`、`exhausted` 三种额度，检查 390px 和 1280px 下的显示。
   - 制造 `unconfirmed` 任务，走一遍「去原终端」和「确认未发出，重新发送」。
4. 本机真实 CLI：
   - 断网后刷新额度，界面显示旧数据和时间，不显示 0。
   - 用 Claude 执行任务，在发送过程中结束 Termexo 进程，重开后任务为 `unconfirmed`，Claude 终端里只出现一次提示。
   - 主窗口和远程客户端同时点「执行」，终端只收到一次。
   - 手机断网时在终端里输入并回车，恢复网络后终端没有收到这段输入，草稿还在。
   - Claude 按 Shift+Tab 后，工作中心卡片 5 秒内显示新模式。
5. 按 [docs/releases.md](../releases.md) 用 `npm run release:prepare` 发布测试版。

**转 0.31.1 正式版的条件**

- beta.3、beta.4、beta.5 都已发布，且至少一周内没有收到额度误报、重复投递或断线补发的新反馈。
- 第二版文档第一阶段的验收清单逐条打勾，结果写进[功能验证记录](../roadmap-validation.md)。
- 由你明确说「发正式版」后，再执行 `--stable`。

## 风险与兼容

| 风险 | 处理 |
| --- | --- |
| 新客户端连旧 Server：没有登记命令，也没有额度新字段 | B2 捕获「命令不存在」后退回旧逻辑；A2 缺字段时按旧规则推断 |
| 旧客户端读到 `unconfirmed` | 旧版 `executionLabel` 找不到对应文案时会退回显示 `executionState`，不会崩溃。降级后用户看到的是「运行中」或「失败」，可以接受 |
| `unconfirmed` 自动升级为 `delivered` 判断错误 | 只认 `THINKING` / `RUNNING` / 完成事件这三种明确信号，`IDLE` 和画面变化都不算 |
| 登记表越积越多 | 按时间和每个任务的条数在启动时清理 |
| `app.ts` 继续变大 | T0 先把任务执行搬到 `TaskRunnerService`，B 线只改新服务 |
| 快照版本冲突后用户以为改动丢了 | 被拒内容完整保留在恢复区，提示里给出入口 |
