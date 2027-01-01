# 第三阶段实现计划 · 经验跟人走

2026-12-31 起草，2027-01-01 修订 · 对应[四阶段第二版](./workbench-four-stages-v2.md)第三阶段，目标版本 **0.33**。已确认默认存储路径为 `~/TermexoMemory`（可在设置中修改），不改动任何 Agent 全局配置，也不暴露 MCP 读取接口。

## 代码现状（拆分依据）

| 现状 | 代码位置 | 影响 |
| --- | --- | --- |
| 已有项目记忆与脱敏/字数规则 | [project-records.service.ts](../../apps/desktop-ui/src/app/core/services/project-records.service.ts)、[project-memory.ts](../../apps/desktop-ui/src/app/project/project-memory.ts)、[project-panel.ts](../../apps/desktop-ui/src/app/project/project-panel.ts) | 现有同工作区项目记忆（决定、来源检索、`cleanExcerpt` 脱敏、6,000 字提示）保持原样；个人记忆库作为并列标签页接入，不破坏原功能 |
| 已有用户可迁移本地目录的模式 | [commands/storage.rs](../../src-tauri/src/commands/storage.rs)、[storage-panel.ts](../../apps/desktop-ui/src/app/dialogs/storage-panel.ts) | `~/TermexoMemory` 的路径配置、迁移（「移动现有文件」vs「改用新目录」）与错误回滚可直接沿用这套交互和权限边界 |
| 8 个 Agent 新建会话共用同一弹窗框架 | [launch-dialog-shell.ts](../../apps/desktop-ui/src/app/dialogs/launch-dialog-shell.ts) | 在启动前预览并勾选「带上个人记忆」可以做成共享区块，不必在 8 个弹窗里复制 8 份 |
| 任务执行与验收已有统一出口 | 第一阶段 T0 `TaskRunnerService`、[task-acceptance.ts](../../apps/desktop-ui/src/app/project/task-acceptance.ts)、[todo-board.ts](../../apps/desktop-ui/src/app/todo/todo-board.ts) | 支持启动参数的 Agent 优先通过本次启动参数传入记忆，不支持的拼在首个任务提示前；验收通过后在验收反馈区挂「记一条经验」按钮 |

## 工作包

依赖关系：`M1 → M2`，`M1 → M3`，`M2 → M4`。后端文件管理（M1）完成后，编辑器（M2）和启动/派发预览（M3）可并行开发。

```mermaid
flowchart LR
  M1["M1 个人记忆目录读写与配置（Rust）"] --> M2["M2 个人记忆管理与冲突处理界面"]
  M1 --> M3["M3 启动与派发前预览带上记忆"]
  M2 --> M4["M4 任务验收后记一条经验"]
  M3 --> R3["R3 验证与发布"]
  M4 --> R3
```

| 包 | 规模 | 建议发布 |
| --- | --- | --- |
| M1 个人记忆目录读写与配置（Rust） | M | 0.33.0-beta.1 |
| M2 个人记忆管理与冲突处理界面 | M | 0.33.0-beta.1 |
| M3 启动与派发前预览带上记忆 | M | 0.33.0-beta.2 |
| M4 任务验收后记一条经验 | S | 0.33.0-beta.2 |
| R3 验证与发布 | — | beta.1、beta.2 → 0.33.0 |

---

### M1 · 个人记忆目录读写与配置（Rust）

**目录结构**

```text
~/TermexoMemory/                  默认位置（用户主目录 + TermexoMemory），可在设置中修改
  ME.md                           个人原则与偏好
  projects/<projectId>.md         每个项目一个文件（projectId 复用 TodoProject.id）
```

**改动**

- 新建 `src-tauri/src/personal_memory.rs` 与 `src-tauri/src/commands/personal_memory.rs`（桌面版和 Headless 均注册，远程只读连接禁止写入）：
  - **路径与设置**：在现有配置存储中记录可选的 `personal_memory_dir`；未设置时默认 `dirs::home_dir()/TermexoMemory`（首次读取时不强行建目录，用户首次写入或初始化时再创建，保证「无记忆目录时原功能零影响」）。
  - **安全校验**：
    - `project_id` 只允许安全字符集（`[A-Za-z0-9_-]{1,64}`），拒绝 `..`、路径分隔符、符号链接和 Windows 联接点，读取和写入前均校验规范路径落在记忆根目录内。
    - 检测所选目录或其任意父目录是否存在 `.git`，返回 `inside_git_repo: bool` 供前端提醒。
  - **修改目录命令** `set_personal_memory_dir(target_dir, mode: "move" | "switch")`：
    - `move`：目标必须为空目录或不存在；先完整复制并校验再切换配置、清理旧目录，失败时保留原目录和原配置。
    - `switch`：仅改配置指向新目录，不复制、不删旧文件。
  - **读取与解析** `read_personal_memory(project_id: Option<String>)`：
    - 返回 `ME.md` 和（可选的）指定 `projects/<projectId>.md` 的原文、`mtime_ms`、`sha256`、文件列表（仅列出项目 ID，用于管理页，**预览/拼装接口只能传单个 `projectId`，绝不返回其他项目正文**）。
    - 解析可选的受限 YAML 头部，仅认三个字段：`id`、`scope`（`personal` / `project`）、`review_on`（`YYYY-MM-DD`）。遇到格式错误或未知日期只返回 `warnings: Vec<{ line, message }>`，**不拒绝读取正文**。
  - **保存与冲突检测** `save_personal_memory(target: "me" | { project_id }, content, expected_hash: Option<String>)`：
    - 若磁盘当前哈希与 `expected_hash` 不一致，返回 `Conflict { disk_content, disk_hash, disk_mtime_ms }`，不覆盖外部编辑。
    - 写入使用同目录临时文件 + 原子替换，防止写一半损坏原稿。
  - **打开目录**：复用系统文件管理器打开命令（`open_personal_memory_dir`）。

**测试**（`personal_memory.rs` 内 `#[cfg(test)]`）

- 路径安全：包含 `../`、绝对路径、符号链接的 `project_id` 全部拒绝。
- 默认目录不存在时读取返回空态，不报错也不偷偷建文件夹。
- 外部修改后保存带旧 `expected_hash` 返回 `Conflict` 并带回磁盘最新内容；带最新哈希保存成功。
- 坏 YAML 头部返回行号警告，但正文照常读出。
- `move` 模式迁移成功、目标非空时拒绝且保留原目录；`switch` 模式原目录文件完好。
- 位于 `.git` 目录下时 `inside_git_repo == true`。

---

### M2 · 个人记忆管理与冲突处理界面

**改动**

- 新建 `apps/desktop-ui/src/app/core/services/personal-memory.service.ts` 与 `apps/desktop-ui/src/app/core/models/personal-memory.models.ts`：
  - 封装 M1 命令；提供纯函数 `composeMemoryPreface(me, project)`：只拼接 `ME.md` 和当前 `projectId` 的正文，计算总字符数、是否超过 6,000 字、是否命中敏感词（复用 [project-memory.ts](../../apps/desktop-ui/src/app/project/project-memory.ts#L45) 的 `cleanExcerpt` 检测规则，只做提醒，不静默篡改用户原稿）以及过期 `review_on` 提醒。
  - 切回窗口或打开页面时重新读取文件，保证 VS Code 等外部编辑器的改动立即可见。
- [project-panel.ts](../../apps/desktop-ui/src/app/project/project-panel.ts)：在「项目记忆」旁增加「个人记忆」标签页，包含：
  - **我的偏好（`ME.md`）**与**当前项目（`<projectId>.md`）**两个切换视图，复用现有 Markdown 编辑/预览样式；首次为空时给出极简模板（`# 标题` + 结论 / 例外 / 核对方法）。
  - 顶部显示当前目录路径、「在文件夹中打开」按钮、YAML 警告行号提示、过期 `review_on` 提示，以及 Git 仓库风险提醒。
  - 保存遇到 `Conflict` 时弹出对照框，展示「我的内容」与「磁盘最新内容」，让用户选择「覆盖保存」或「放弃我的改动，载入磁盘版本」。
- 设置页（沿用 [storage-panel.ts](../../apps/desktop-ui/src/app/dialogs/storage-panel.ts) 风格）：新增「个人记忆目录」设置项，支持修改路径时在「移动现有文件」与「改用新目录」间二选一，以及恢复默认 `~/TermexoMemory`。
- 7 种语言文案。

**测试**（`personal-memory.service.spec.ts`、`project-panel.spec.ts`）

- `composeMemoryPreface`：严格只包含 `ME.md` 与当前项目文件；超过 6,000 字返回超限标志但**不截断原文**；命中密钥模式时返回敏感内容警告。
- 外部编辑后切回界面自动显示新内容；并发修改触发冲突对话框，选择任一方案后状态一致。
- 修改目录位置时必须显式选择「移动」或「切换」，处于 Git 仓库内弹出提醒。

---

### M3 · 启动与派发前预览带上记忆

**改动**

- 新建共享组件 `apps/desktop-ui/src/app/shared/memory-attach-picker.ts`：
  - 默认**不勾选**「带上个人记忆」。若 `ME.md` 和当前项目记忆均为空，折叠为一行极简入口（「尚无个人记忆 · 去填写」），不增加启动负担。
  - 勾选后直接展开只读预览区，显示：
    - 来源清单（例如 `ME.md` + `当前项目`），绝不列出其他项目名称或内容；
    - 实际将发送的完整前置文本与总字数；
    - 超过 6,000 字时显示黄色提示「建议精简，Termexo 不会自动截断」；
    - 命中敏感信息时显示提醒。
- 接入两个入口，交付方式按 Agent 能力分两档（**绝不单独发一条记忆消息**，避免 Agent 空回复白耗额度，也不改写任何 CLI 全局配置）：
  1. **新建 Agent 会话**：接入 [launch-dialog-shell.ts](../../apps/desktop-ui/src/app/dialogs/launch-dialog-shell.ts)（覆盖全部 8 款 Agent 的启动弹窗）。
     - **支持本次启动说明参数的 Agent**（如 Claude Code 的 `--append-system-prompt`，以及实施前逐一核实本机 CLI 帮助确认的同级参数，如 Codex 一次性指令覆写）：把预览确认的记忆作为本次启动参数传给后端 `prepare*Launch`（长文本通过临时文件参数或平台安全转义传递，避免 Windows 命令行长度限制），仅作用于本次进程，启动后直接等用户输入第一个问题。
     - **不支持启动参数的 Agent**：不单独发送消息；若本次启动自带初始任务提示（如 Git 任务），拼在该任务提示之前；若为空会话启动，勾选区明确提示「该 Agent 不支持启动参数，已复制到剪贴板或仅用于任务派发」。
  2. **任务执行与第二阶段拆分派发**：在任务创建/编辑和 `task-split-dialog.ts` 的每一行预览中集成 `memory-attach-picker`，按该行目标工作区对应的 `projectId` 加载记忆。新建终端执行且 Agent 支持启动参数时优先走启动参数；复用已有终端或不支持启动参数的 Agent 拼在本次任务提示最前面。切换目标工作区时自动重算预览，防止把项目 A 的记忆错发给项目 B。
- 明确边界：恢复旧会话时不自动插入记忆（避免打断上下文或审批）。

**测试**（`memory-attach-picker.spec.ts`、`launch-dialog-shell.spec.ts`、`task-split-dialog.spec.ts`、Rust `agent/*` 参数测试）

- 默认不勾选：启动 Claude、Codex 或派发任务时，启动参数和发给终端的提示与原版完全一致。
- 勾选后：Claude 等支持启动参数的 Agent 把记忆注入本次启动参数，不发送独立首条消息、不修改全局配置文件；不支持启动参数的 Agent 走任务提示前置或明确提示，不发空回复消息。
- 在项目 C 启动或将派发行从项目 A 切到项目 C：预览立刻刷新，不包含项目 A 的任何文字或名称。
- 超过 6,000 字显示提醒且原文一字不截。

---

### M4 · 任务验收后记一条经验

**改动**

- [todo-board.ts](../../apps/desktop-ui/src/app/todo/todo-board.ts) 与任务详情页：当任务验收通过（`approvedTask(task) === true`）后，在验收结果旁显示次级按钮「记一条经验」（不弹窗打扰，用户按需点）。
- 点击后读取当前项目的 `<projectId>.md`（不存在则创建草稿），在文件末尾预填一段本地生成的 Markdown 模板（**不调用任何模型**）：

  ```markdown

  ## <任务标题>
  <!-- 来源任务：<task.id> · 验收时间：YYYY-MM-DD -->
  - 结论：
  - 例外：
  - 核对方法：<引用最近一条通过的验收备注>
  ```

- 直接打开「个人记忆 → 当前项目」编辑页并滚到新插入的段落，焦点落在「结论：」后，由用户补充并手动保存。

**测试**（`todo-board.spec.ts`、`project-panel.spec.ts`）

- 未验收或验收失败的任务不显示「记一条经验」；验收通过后显示。
- 点击后打开当前项目记忆文件，末尾插入含任务标题和验收备注的模板，网络/模型调用次数为 0；用户取消不写磁盘，点击保存后写入 `<projectId>.md`。

---

### R3 · 验证与发布

1. 串行执行 Rust 桌面版、Headless 单测，以及前端全量 Vitest 和生产构建。
2. 真实环境验收：
   - 在 `~/TermexoMemory` 写一条规则，分别启动真实 Claude Code 和 Codex CLI 会话并勾选带上，确认两边都能复述该规则，且启动后没有多出一轮无任务的空回复。
   - 在项目 C 启动，确认预览无项目 A 的任何信息。
   - 用 VS Code 修改 `ME.md`，切回 Termexo 确认预览立刻刷新；故意制造两端同时改，验证冲突对照框不丢任一方内容。
   - 在设置中把目录迁移到新路径，确认「移动」与「切换」行为符合预期，选在 Git 仓库内时弹出警告。
   - 删除/清空记忆目录后，确认新建会话、任务看板和项目记忆全部照常工作。
3. 0.33.0-beta.1 交付 M1–M2，beta.2 交付 M3–M4，稳定后转 0.33.0。

## 风险与兼容

| 风险 | 处理 |
| --- | --- |
| 用户把密钥或公司机密写进 `ME.md` 并带进外部模型 | 勾选预览区强制展示全文，并用 `cleanExcerpt` 同款规则检测敏感模式并显著提醒 |
| 长记忆文本经命令行启动参数传递在 Windows 上触发长度限制或转义异常 | 启动参数优先传后端托管的临时说明文件（进程退出后清理）或校验长度上限，并补 Windows Shell 转义单测 |
| 同一仓库多个 worktree 对应不同 `TodoProject.id` | 首版严格按 `TodoProject.id` 绑定，不凭目录名猜测；用户需要共用时可手动在外部编辑器打开同一目录处理 |
| 远程客户端访问本机个人记忆 | 远程完整模式可查看/编辑主机上的记忆；远程只读模式禁止修改和切换目录 |

**明确推迟（不在 0.33）**：`published/` 版本化发布包、撤回机制、按会话授权的 MCP 记忆工具、跨项目共享规则（`shared/`）、AI 自动提炼候选经验、自动静默注入。
