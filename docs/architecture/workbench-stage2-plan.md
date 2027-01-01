# 第二阶段实现计划 · 一处协作

2026-12-31 起草，2027-01-01 修订 · 对应[四阶段第二版](./workbench-four-stages-v2.md)第二阶段，目标版本 **0.32**。依赖第一阶段（额度状态、`unconfirmed`、后端投递登记 `todo_deliveries`、`TaskRunnerService`、快照版本号）已落地。

## 代码现状（拆分依据）

| 问题 | 代码位置 | 现在的行为 |
| --- | --- | --- |
| 任务执行编排曾堆在主组件里 | [app.ts](../../apps/desktop-ui/src/app/app.ts#L3153-L3337)、[mcp-desktop.service.ts](../../apps/desktop-ui/src/app/core/services/mcp-desktop.service.ts#L380-L406) | 一期 T0 已抽成 `TaskRunnerService`，但仍保持「同一时刻只启动一个任务」；子任务派发需要放开按任务互斥 |
| 桌面端快照没传 `screen` 参数且丢弃代次 | [terminal-gateway.service.ts](../../apps/desktop-ui/src/app/core/services/terminal-gateway.service.ts#L389-L424) | `readScrollback` 在桌面模式省略了 `request`，导致 `readScreenPreview` 拉回整段历史而非当前一屏，且丢掉了后端已经返回的 `runtimeRevision` 和 `sequence` |
| 终端输出订阅是一对一的 | [terminal-gateway.service.ts](../../apps/desktop-ui/src/app/core/services/terminal-gateway.service.ts#L249-L275) | `connections` 是 `Map<terminalId, TerminalConnection>`。如果跨区抽屉直接调 `connect()`，会顶掉原工作区里正在运行的终端面板，并触发 `resize` |
| 任务模型没有父子字段 | [todo.models.ts](../../apps/desktop-ui/src/app/core/models/todo.models.ts#L36-L80)、[commands/todo.rs](../../src-tauri/src/commands/todo.rs#L32-L87) | 任务按工作区存为 JSON 快照（version 1，上限 16 MB），目前全是平级任务；跨工作区关联还没有引用结构 |
| 验收判断已有纯函数基础 | [task-acceptance.ts](../../apps/desktop-ui/src/app/project/task-acceptance.ts) | `approvedTask()` 已能判断任务是否已通过且未过期重跑，可直接复用来汇总必需子任务的通过状态 |

## 工作包

依赖关系：`D3 → D4`，`D1 → D2`。跨区只读（D1–D2）与子任务派发（D3–D4）可以并行开发、分批发布。

```mermaid
flowchart LR
  D3["D3 一层父子任务模型与汇总"] --> D4["D4 拆分派发与单独重试界面"]
  D1["D1 桌面屏幕快照与只读观察通道"] --> D2["D2 跨工作区只读抽屉"]
  D2 --> R2["R2 验证与发布"]
  D4 --> R2
```

| 包 | 规模 | 建议发布 |
| --- | --- | --- |
| D1 桌面屏幕快照与只读观察通道 | S | 0.32.0-beta.1 |
| D2 跨工作区只读抽屉 | M | 0.32.0-beta.1 |
| D3 一层父子任务模型与汇总 | M | 0.32.0-beta.2 |
| D4 拆分派发与单独重试界面 | M | 0.32.0-beta.2 |
| R2 验证与发布 | — | beta.1、beta.2 → 0.32.0 |

---

### 前置：任务执行服务已在一期完成

原 D0 已作为[第一阶段 T0](./workbench-stage1-plan.md#t0--抽离-taskrunnerservice行为不变)提前完成。一期搬迁时保持旧行为；本阶段在 D4 中补两点：

- 放开按任务 ID 的互斥，允许不同子任务同时启动；同一任务仍由 `claim_todo_delivery` 兜底只发一次。
- MCP 的 `task_execute` 拒绝重发 `unconfirmed` 任务，需由用户在界面上核对。
- Server 独立主机队列（[server-queue.ts](../../apps/desktop-ui/src/app/remote/server-queue.ts)）保持独立，只承担非交互检查。

**测试**：`task-runner.service.spec.ts` 增加「两项不同任务并发执行不互相阻塞」；`mcp-desktop.service.spec.ts` 增加「`unconfirmed` 任务被 `task_execute` 拒绝」。

---

### D1 · 桌面屏幕快照与只读观察通道

**改动**

- [terminal-gateway.service.ts](../../apps/desktop-ui/src/app/core/services/terminal-gateway.service.ts)：
  - `readScrollback()` 在桌面端同样支持显式传递 `request`（后端 [commands/terminal.rs](../../src-tauri/src/commands/terminal.rs#L377) 的 `read_terminal_scrollback` 已经接收 `Option<ScrollbackRequest>`，无需改 Rust 协议）。
  - 新增 `readScreenSnapshot(terminalId)`，传入 `{ kind: 'screen', includeScrollback: false }`，返回 `{ data, runtimeRevision, sequence, grid }`，不再丢弃代次和序号。原 `readScreenPreview()` 保持兼容，内部复用它。
  - 新增独立的只读观察通道 `observeReadOnly(terminalId, expectedRevision, handlers)`：
    - 维护独立的 `readOnlyViewers: Map<string, Set<ReadOnlyViewer>>`，**不碰主 `connections` 表**，绝不顶掉原工作区的活动终端，也不发送任何 `write_terminal` 或 `resize_terminal`。
    - 在现有单一全局输出监听 `ensureOutputListener()` 中按 `terminalId` 扇出到 `readOnlyViewers`；只投递 `sequence > viewer.lastSequence` 且 `runtimeRevision === expectedRevision` 的块。
    - 收到不同 `runtimeRevision` 或终端退出事件时，回调 `onInvalidated(reason: 'restarted' | 'exited')`，自动退订，绝不静默切换到新进程。
- [src-tauri/src/pty/mod.rs](../../src-tauri/src/pty/mod.rs)：核对 `read_scrollback_with(..., Some(ScrollbackRequest::Screen { include_scrollback: false }))` 在桌面无 `RemoteScreenView` 协商时也能返回当前网格渲染的 ANSI 画面与正确的 `runtime_revision`；若桌面本地 PTY 未启用虚拟屏幕同步，补齐按当前尺寸渲染的单元测试。

**测试**

- Rust（`pty/mod.rs`）：`ScrollbackRequest::Screen` 返回当前屏和当前 `runtime_revision`，不改变 PTY 尺寸，也不写入 stdin。
- 前端（`terminal-gateway.service.spec.ts`）：
  - 主终端已 `connect()` 时，挂载 `observeReadOnly()` 不会断开主终端，关闭观察者也不影响主终端。
  - 模拟输出序号乱序或重复：重复序号被丢弃。
  - 模拟进程重建（`runtimeRevision` 变化）或退出：触发 `onInvalidated`，旧画面不再接收新进程的输出。

---

### D2 · 跨工作区只读抽屉

**改动**

- 新建 `apps/desktop-ui/src/app/work-center/cross-workspace-peek.ts`（及其模板/样式），持有只读引用：

  ```ts
  export interface CrossWorkspacePeekRef {
    workspaceId: string;
    workspaceName: string;
    terminalId: string;
    terminalName: string;
    workingDirectory: string;
    runtimeRevision: number;
    capturedAt: number;
    state: 'snapshot' | 'following' | 'invalidated' | 'error';
    invalidReason?: 'restarted' | 'exited';
  }
  ```

- 渲染方式：使用隔离的只读 xterm 实例（`disableStdin: true`、不挂 `FitAddon` 到 PTY `resize`、屏蔽键盘/粘贴/鼠标回报/焦点回报和 DA/CPR 终端应答），按 `grid.cols` 自适应横向滚动或缩排；或者复用 [terminal-screen-snapshot.ts](../../apps/desktop-ui/src/app/terminal/terminal-screen-snapshot.ts) 的纯 DOM 渲染（无任何终端转义回传风险，更轻，且支持直接选中复制）。**推荐优先纯 DOM 快照渲染（复用 `terminal-screen-snapshot.ts`），跟随输出时按帧重绘当前屏**，彻底杜绝转义指令回写。
- 顶栏常驻：来源项目名、终端名、目录、`只读` 徽章、采集时间，以及三个按钮：「刷新」「跟随输出（开关）」「去原终端」。
- 入口接入：
  - [work-center.html](../../apps/desktop-ui/src/app/work-center/work-center.html) / [work-center.ts](../../apps/desktop-ui/src/app/work-center/work-center.ts)：仅在终端行旁边增加独立的「在这里看」按钮（任务行只在已绑定终端时展示）；点击主区域仍执行原有跳转。
  - 宽屏在当前工作区右侧展开抽屉（不修改当前工作区的 `terminals` 列表、分屏、文件树、Git 状态和输入法草稿）；窄屏（≤ `PHONE_LAYOUT_MAX_WIDTH`）使用全屏层，Esc 或返回键还原原焦点。
  - 抽屉隐藏或关闭时立即退订 `observeReadOnly`，不停止目标进程。
- **不提供输入能力。** 首版限定同机桌面工作区；远程只读链接不叠加跨区入口。
- 7 种语言文案。

**测试**（`cross-workspace-peek.spec.ts`、`work-center.spec.ts`）

- 在工作区 A 点工作区 B 终端的「在这里看」：A 的活动工作区、分屏、未提交草稿不变；`write_terminal` 和 `resize_terminal` 调用次数为 0。
- 切到「跟随输出」后隐藏抽屉：退订观察通道；重新展开后重新拉取快照。
- B 的终端重建后，抽屉显示「原终端已重建，画面已失效」并提供「重新查看」和「去原终端」，不自动切到新进程。
- 连续点两个不同终端的「在这里看」，先发出的慢请求晚到时不会覆盖后选中的画面。

---

### D3 · 一层父子任务模型与汇总

**改动**

- [todo.models.ts](../../apps/desktop-ui/src/app/core/models/todo.models.ts) 扩展 `TodoTask`（全部可选字段，保持快照 version 1 向后兼容）：

  ```ts
  export interface TodoChildRef {
    workspaceId: string;
    taskId: string;
  }
  // TodoTask 新增：
  parentRef?: TodoChildRef;          // 子任务指向父任务；存在时自身不可再拆分子任务（强制一层）
  childRefs?: TodoChildRef[];        // 父任务保存的有序子任务引用
  required?: boolean;                // 默认 true；false 表示选做项
  ```

- 子任务实体保存在**目标工作区**的快照中；父任务只保存 `childRefs`。新建纯函数 `summarizeParentTask(parent, resolveTask)`：
  - 统计 `requiredTotal`、`requiredApproved`（复用 `approvedTask()`）、`failedCount`、`unconfirmedCount`、`runningCount`、`missingCount`（目标工作区被删或未加载）。
  - 判定父任务可否进入人工验收：全部必需子任务均 `approvedTask() === true` 且无缺失。
  - 选做项失败只记入 `optionalWarnings`，不阻塞必需项汇总，但必需项不能通过取消勾选直接跳过（若编辑取消某项 `required`，留有明确操作确认）。
- [todo.service.ts](../../apps/desktop-ui/src/app/core/services/todo.service.ts)：
  - 新增 `createChildTasks(parentId, drafts[])`：原子创建所有子任务并写回父任务的 `childRefs`，持久化涉及的工作区快照（均先落盘再启动）。
  - 新增 `findTaskAcrossWorkspaces(ref)` 与 `activeTasksInDirectory(workingDirectory)`（检测同目录是否已有运行中任务）。
  - 保护约束：禁止为已有 `parentRef` 的任务添加子任务；禁止把父任务直接标为 `verified`（当必需子任务未全通过时）；取消父任务默认只停止尚未启动的子项，运行中的子项列出来由用户逐个停。
- [work-center.ts 模型](../../apps/desktop-ui/src/app/core/models/work-center.ts)：全局待办数只计叶子问题（失败 / 待核对 / 待审批的子任务），不把父任务和子任务重复记两次；当全部必需子任务通过、父任务等待用户联合验收时，父任务单独计一次 `REVIEW`。
- [commands/todo.rs](../../src-tauri/src/commands/todo.rs)：确认快照校验对新增可选字段放行（目前校验只检查基础必填字段和 16 MB 大小限制），补一条带 `parentRef` / `childRefs` 的 Rust 序列化往返测试。

**测试**（`todo.service.spec.ts`、`work-center.spec.ts`、Rust `commands/todo.rs`）

- 仅允许一层父子：试图在子任务下再拆分时被拒绝。
- 旧快照缺少 `parentRef` / `childRefs` / `required` 时归一化正常，视为独立任务。
- 必需 1/2 通过 + 1 失败 → 父任务不可验收；重试失败项并验收通过后，父任务进入可验收，已通过子任务的 `validations` 原封不动。
- 目标工作区删除后，父任务展示「来源工作区已移除（保留最小记录）」，不报错崩溃，也不允许往同名新目录继续派发。
- 工作中心未读与待办计数：子任务失败不造成父子双重计数。

---

### D4 · 拆分派发与单独重试界面

**改动**

- 新建 `apps/desktop-ui/src/app/todo/task-split-dialog.ts`：
  - 入口：任务详情 →「拆分并派发」（仅独立任务或已有父任务追加子项时可见）。
  - 每行填写：目标工作区（默认当前工作区）、Agent 与模型/账号、提示正文、验收条件、是否必需（默认勾选）。
  - 同目录冲突提示：调用 `activeTasksInDirectory()`，若目标目录已有运行中任务，在对应行显示黄色提示「该目录已有任务在运行」，由用户决定是否继续，不做隐式排队。
  - **确认前预览**：第二屏（或展开确认区）列出每一行实际将发送的完整提示、完整目录路径、Agent/账号、审批级别与一期额度状态；额度为 `exhausted` 的行高亮警告并允许修改接收方后再确认。
  - **逐项启动**：先调用 `createChildTasks` 落盘全部稳定 ID，再逐行调用 `TaskRunnerService.executeTask(child.id)`（每项自带独立 `operationId` 与 `claim_todo_delivery`）。部分失败时原位标出成功、失败和 `unconfirmed` 行，**禁止整组重发**。
- [todo-board.ts](../../apps/desktop-ui/src/app/todo/todo-board.ts) 及任务详情面板：
  - 父任务卡片显示进度条与摘要（如「必需 1/2 通过 · 1 失败」）。
  - 展开父任务列出每个子任务：目标工作区、Agent、状态、验收记录摘要，以及对应行操作：「在这里看」（复用 D2 只读抽屉）、「去原终端」、失败时的「只重试这一项」（仅对原子任务 `attempts + 1` 执行，不动其他子项）。
  - 全部必需项通过后，父任务显示「汇总验收」区，并排展示各子任务的验收记录，由用户点击「确认通过」完成人工验收（绝不自动合并、推送或发布）。
- 7 种语言文案。

**测试**（`task-split-dialog.spec.ts`、`todo-board.spec.ts`）

- 拆分 2 个跨工作区子任务：确认前不创建任务、不写终端；确认后 2 个工作区快照都落盘，逐项带独立 `operationId` 启动。
- 模拟第 2 项启动失败：第 1 项保持运行/成功，界面只对第 2 项提供重试，没有「全部重发」。
- 同目录已有运行中任务时显示提醒，用户取消不派发、确认后放行。
- 网页子任务失败后点「只重试这一项」：接口子任务的 `attempts` 和 `validations` 保持不变。

---

### R2 · 验证与发布

1. 串行跑完 Rust 桌面版、Headless 单测，再跑前端全量 Vitest 和生产构建。
2. 浏览器与真实本机终端验收：
   - 留在工作区 A，打开工作区 B 终端的只读抽屉：验证 A 的分屏与中文输入法草稿不被打断，B 的终端行列数不变、不收到按键。
   - 在工作区 B 关掉并重建同名终端：A 的抽屉标为「已失效」，不串台。
   - 真实拆出跨两个项目的 Claude + Codex 两个子任务：让其中一项失败并单独重试，验证另一项证据完好；派发中途强杀应用，重开后每个子任务最多启动一次，不确定的标 `unconfirmed`。
3. 0.32.0-beta.1 先交付 D1–D2（跨区只读），beta.2 交付 D3–D4（父子派发），均通过后按需转 0.32.0 正式版。

## 风险与兼容

| 风险 | 处理 |
| --- | --- |
| 放开 `TaskRunnerService` 并发执行破坏现有任务边界（周期任务、停止后继续、MCP 执行） | `TaskRunnerService` 已在一期 T0 独立合并；本阶段仅按任务 ID 放开互斥并补并发与 MCP 拒绝 `unconfirmed` 回归测试 |
| 跨区抽屉里渲染 ANSI 导致 xterm 发送终端应答（DA/CPR）回写 PTY | 首选 `terminal-screen-snapshot.ts` 纯 DOM 渲染；即使使用 xterm 也不连接任何 `onData` 到 `gateway.write` |
| 父任务和子任务分属不同工作区快照，保存中途崩溃造成孤儿引用 | 通过 `save_todo_boards` 在同一个 SQLite 事务校验所有版本并提交父子快照，任一冲突整批回滚；读不到子任务时在父任务里降级为「目标不可用」而非崩溃 |
| 旧客户端读到含 `parentRef` / `childRefs` 的快照 | 新增字段全为可选，旧版忽略未知属性，子任务仍可作为普通任务查看 |

**明确推迟（不在 0.32）**：跨区输入接管、「前项通过后开始」依赖编排、主机并发上限、多主机 / Fleet 派发、父任务跨仓库 Git 版本自动核验。
