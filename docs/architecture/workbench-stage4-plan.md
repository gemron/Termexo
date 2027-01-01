# 第四阶段实现计划 · 随时接手

2026-12-31 起草，2027-01-01 修订 · 对应[四阶段第二版](./workbench-four-stages-v2.md)第四阶段，目标版本 **0.34**。依赖前三个阶段的核心界面与数据模型已就位（其中断线不补发终端写入与任务快照版本号已在一期 E1 完成），并遵守「Termexo 任何阶段均不答复审批」的已确认决定。

## 代码现状（拆分依据）

| 问题 | 代码位置 | 现在的行为 |
| --- | --- | --- |
| 断线不补发写入已在一期 E1 完成，但重连后的终端代次核对与 UI 禁用态尚未补齐 | [remote-bridge-client.ts](../../apps/desktop-ui/src/app/core/services/remote-bridge-client.ts)、[terminal-panel.ts](../../apps/desktop-ui/src/app/terminal/terminal-panel.ts#L542-L546) | `onReconnected` 看到 `this.runtimeReady === true` 就直接返回；主机重启或进程重建后，终端画面、草稿和任务状态缺少显式核对与明确横幅提示 |
| 诊断能力分散在多处、缺少从故障直达的入口 | [agent-settings-dialog.ts](../../apps/desktop-ui/src/app/dialogs/agent-settings-dialog.ts#L1339)（`diagnosticRows`）、[terminal-runtime-diagnostics.ts](../../apps/desktop-ui/src/app/terminal/terminal-runtime-diagnostics.ts)、[commands/config.rs](../../src-tauri/src/commands/config.rs#L213-L441) | CLI 检测、账号登录、代理测试各自独立；从一期卡住卡片、额度失败或远程断线处无法带着上下文一键定位，修完后也没有「回到原任务」 |
| 手机端缺少「待我处理」首屏 | [app.ts](../../apps/desktop-ui/src/app/app.ts#L562)（`phoneLayout`）、[remote-read-only-view.ts](../../apps/desktop-ui/src/app/remote/remote-read-only-view.ts)、[terminal-mobile-input.ts](../../apps/desktop-ui/src/app/terminal/terminal-mobile-input.ts) | 手机打开远程页默认落在终端页或工作区切换，要多步才能找到卡住的任务；后台切回前台的订阅暂停还缺统一校验 |
| 性能尚无自动化测量基线 | [package.json](../../package.json) | 暂无针对「工作中心打开耗时」和「高输出下按键回显耗时」的基准脚本，无法客观判断优化效果 |

## 工作包

依赖关系：`F1`、`F2`、`F4` 可并行推进；`F3` 依赖 `F2` 的断线保护和二期只读快照组件。

```mermaid
flowchart LR
  F1["F1 情境诊断闭环"] --> R4["R4 验证与发布"]
  F2["F2 断线状态提示与重连代次核对"] --> F3["F3 手机端待我处理首屏"]
  F3 --> R4
  F4["F4 两项性能基线测量与瓶颈修复"] --> R4
```

| 包 | 规模 | 建议发布 |
| --- | --- | --- |
| F1 情境诊断闭环 | S | 0.34.0-beta.1 |
| F2 断线状态提示与重连代次核对 | M | 0.34.0-beta.1 |
| F3 手机端「待我处理」首屏 | M | 0.34.0-beta.2 |
| F4 两项性能基线测量与瓶颈修复 | M | 0.34.0-beta.2 |
| R4 验证与发布 | — | beta.1、beta.2 → 0.34.0 |

---

### F1 · 情境诊断闭环

**改动**

- 新建 `apps/desktop-ui/src/app/core/models/diagnostic-context.ts`：

  ```ts
  export interface DiagnosticContext {
    source: 'work-center' | 'quota' | 'remote' | 'task';
    returnTo?: { kind: 'task' | 'terminal'; workspaceId: string; id: string };
    agentType?: AgentType;
    quotaProfileId?: string;
    networkProfileId?: string;
    focusChecks: readonly ('cli' | 'account' | 'network' | 'remote')[];
  }
  ```

- 入口接入：
  - 一期工作中心「卡住原因卡片」、额度 `failure` 提示行、远程连接断开横幅均新增「诊断」按钮，携带 `DiagnosticContext` 打开设置 →「诊断」页。
- [agent-settings-dialog.ts](../../apps/desktop-ui/src/app/dialogs/agent-settings-dialog.ts) 诊断页增强：
  - 顶部增加「当前问题相关检查」分组（仅按 `focusChecks` 展示命中的 CLI 路径与版本、账号登录态、代理/网络可达性、远程主机可达性），其余正常项默认折叠。
  - 全部检查默认**只读且可取消**。
  - 修复动作全部跳到已有设置页（选择 CLI 路径、打开账号管理、编辑网络代理），不自动改配置或重启进程。
  - 提供「只复测失败项」按钮；所有相关项变为正常后，顶部突出显示「回到原任务 / 原终端」按钮（按 `returnTo` 跳回）。
- 7 种语言文案。

**测试**（`agent-settings-dialog.spec.ts`、`work-center.spec.ts`）

- 从额度超时卡片点「诊断」：直接展开账号和网络检查，CLI 正常项折叠。
- 点「只复测失败项」只重跑失败条目，不重新探测已通过的 8 个 CLI。
- 修复后点「回到原任务」准确回到原工作区和任务卡片。

---

### F2 · 断线状态提示与重连代次核对

**改动**

- [remote-bridge-client.ts](../../apps/desktop-ui/src/app/core/services/remote-bridge-client.ts)：
  - 断线禁补发（`NON_QUEUEABLE_COMMANDS`）与快照版本冲突保护已在一期 E1 落地；本包核对三期新增的 `save_personal_memory` 走自身哈希乐观锁（不覆盖远端改动）。
  - 保留现有指数退避（`RECONNECT_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 15_000]`，增加 ±20% 随机抖动避免同时重连峰值）；收到 `auth-failed`（认证失效）继续立即停止重试并展示重新登录入口。
  - 监听浏览器 `online` 事件和用户手动点击「立即重连」，在非 `unauthorized` 状态下立即触发一次重连。
- [remote-connection.service.ts](../../apps/desktop-ui/src/app/core/services/remote-connection.service.ts) 与 UI 禁用态：
  - 暴露只读信号 `disconnected = computed(() => this.mode === 'remote' && this.state() !== 'ready')`。
  - 断线时：终端输入框禁用提交按钮（但保留用户已手写的本地草稿不清空）、任务派发/重试/继续按钮禁用、顶栏显示「连接已断开 · 最后同步 HH:mm:ss」。
- [terminal-gateway.service.ts](../../apps/desktop-ui/src/app/core/services/terminal-gateway.service.ts) 与 [terminal-panel.ts](../../apps/desktop-ui/src/app/terminal/terminal-panel.ts)：
  - 每次 `onReconnected` 触发时（无论之前是否 `runtimeReady`），先调 `list_live_terminals()` 核对每个已打开终端的 `runtimeRevision`：
    - **代次一致**：对可见终端请求 `ScrollbackRequest::Resume { stream, sequence: lastSequence }` 补齐缺失输出；若后端缓冲区已滚动覆盖，则拉取 `{ kind: 'screen' }` 快照并在顶栏标注「已刷新当前画面，中间可能有遗漏输出」。
    - **代次已变或进程不存在**：不再向旧画面追加任何新进程输出，顶部显示明确横幅「主机已重启，原会话已结束」，保留本地草稿供手动复制，提供「查看新会话」或「重新启动」入口。
  - 重连后同步拉取一次工作区任务快照与 `list_open_todo_deliveries()`，核对是否有 `unconfirmed` 投递。

**测试**（`remote-bridge-client.spec.ts`、`terminal-gateway.service.spec.ts`、`terminal-panel.spec.ts`）

- 断网 30 秒后重连且进程代次不变：调用 `Resume` 补齐缺失输出，本地草稿仍在，没有任何命令被补发。
- 主机重启导致 `runtimeRevision` 变化或进程消失：显示「主机已重启，原会话已结束」，不把新进程输出拼进旧画面，草稿保留。
- 认证失效（`auth-failed`）后停止自动重连，直到用户重新输入令牌；`online` 事件在非 `unauthorized` 时立即触发重连。

---

### F3 · 手机端「待我处理」首屏

**改动**

- 新建 `apps/desktop-ui/src/app/remote/mobile-attention-home.ts`（在 `phoneLayout()` + 远程模式下默认落地到「待我处理」，桌面端仍保持原工作台布局；**设置页及顶栏提供「手机默认页：待我处理 / 终端」偏好项**，老用户可随时改回原终端落地页）：
  - 直接复用工作中心的 `WorkOverview` 数据源，首屏只显示「等我处理」（`attention` 组，含 `unconfirmed` 任务）和「待验收」（`review` 组），按紧急度排序，默认只拉摘要。
  - 点击条目进入单层全屏详情：
    - 顶栏固定主机名、工作区、Agent、任务/终端名与连接状态徽章；
    - 内容区复用一期「卡住原因卡片」和二期「只读终端快照」（点击「加载画面」或自动加载当前屏，隐藏时停止订阅）；
    - 底部唯一主动作：「进入终端」（打开现有移动终端 + [terminal-mobile-input.ts](../../apps/desktop-ui/src/app/terminal/terminal-mobile-input.ts)），**绝不提供答复审批的按钮**。
  - 只读远程链接（`remoteConnection.readOnly()`）：复用相同摘要和只读快照，不展示「进入可写终端」或任务执行按钮，深链也受同一权限校验。
- 触控与可见性：
  - 所有操作按钮、列表项和返回键在 320px / 390px 宽度下触控区域不小于 `44 × 44` CSS 像素，适配 `env(safe-area-inset-bottom)` 和软键盘避让。
  - 浏览器切后台（`document.hidden`）时，通过 `TerminalGatewayService.setPageHidden(true)` 暂停所有终端画面订阅；回到前台触发 F2 的重连/代次核对流程。
- 7 种语言文案。

**测试**（`mobile-attention-home.spec.ts`、`app` 窄屏测试）

- 手机默认打开落在「待我处理」，只列待处理和待验收项，点开看到一期卡片与只读快照，断言不存在任何审批「允许/拒绝」按钮；将默认页改为「终端」后刷新直接进入原终端页。
- 320px 和 390px 宽度下无横向溢出，所有可点击控件满足最小尺寸约束（样式/布局回归用例）。
- 手机只读模式下，通过 URL 深链直达某个任务或终端也不会显示写入控件。
- `visibilitychange` 切后台停止订阅，切回前台触发代次核对。

---

### F4 · 两项性能基线测量与瓶颈修复

**只承诺两项指标，先量后改**

| 指标 | 基准数据集 | 通过线 |
| --- | --- | --- |
| 工作中心打开到可操作 | 10 个工作区、50 个终端、1,000 条任务（生产构建） | P95 ≤ 300 ms |
| 前台按键到本地回显 | 10 个后台终端各持续输出 50 行/秒 | P95 ≤ 100 ms |

**改动**

- 新建基准脚本 `scripts/bench-workbench.mjs`（并在 `package.json` 增加 `npm run bench:workbench`，接入 CI workflow 作为独立可报告步骤）：
  - **测试 1（工作中心打开）**：在隔离的浏览器生产构建中注入 10 个工作区 / 50 个终端 / 1,000 条任务的固定测试数据，重复切换打开工作中心 100 次，测量从点击按钮到首批待办行可点击（含一帧绘制完成）的耗时，输出 P50、P95、最大值。
  - **测试 2（高负载按键回显）**：10 个后台终端以 50 行/秒推送模拟输出，前台终端连续触发 100 次按键并测量到本地字符回显的耗时，输出 P50、P95、最大值。
  - 输出 JSON + Markdown 摘要报告，供发布说明直接引用。
- **先跑出基线再定优化项**（预计最大瓶颈及对应预案，只修实测超标的项）：
  - 若测试 1 超标：在 [work-center.ts](../../apps/desktop-ui/src/app/work-center/work-center.ts) 为分组列表引入窗口化渲染（只渲染视口内及缓冲区行）并将 `WorkOverview` 索引改为按工作区增量计算，避免每次变更全量重建 1,000 条任务。
  - 若测试 2 超标：在 [terminal-gateway.service.ts](../../apps/desktop-ui/src/app/core/services/terminal-gateway.service.ts) 对非可见后台终端做按帧合批与输出缓冲上限控制，把主线程渲染预算优先让给当前聚焦的前台终端。

**测试**

- `bench-workbench.mjs` 自检：确保 100 次采样零失败、产出的 JSON 结构完整。
- 优化后若修改了工作中心或终端缓冲，补全对应单元测试并确认前端全量 Vitest 通过。

---

### R4 · 验证与发布

1. 串行跑完 Rust 桌面版、Headless 单测，前端全量 Vitest 与生产构建。
2. 真实弱网与手机验收（320px / 390px 宽度，配合真实手机浏览器或 Chrome DevTools 限速）：
   - 手机断网 30 秒后恢复：验证同一进程补齐输出、本地草稿完好、无任何补发请求。
   - 手机保持页面打开，重启桌面端/Server 主机：验证重连后提示「主机已重启，原会话已结束」，新旧画面不混拼。
   - 从一期卡住卡片、额度失败和远程断线三处点「诊断」，各走完一遍失败 → 修复 → 只复测失败项 → 回到原任务。
3. 运行 `npm run bench:workbench`，记录测试机器规格、操作系统和两项指标的 P50/P95，附进 0.34 发布说明和 [roadmap-validation.md](../roadmap-validation.md)。
4. 0.34.0-beta.1 先交付 F1–F2，beta.2 交付 F3–F4，验证通过后转 0.34.0。

## 风险与兼容

| 风险 | 处理 |
| --- | --- |
| 禁止写命令排队后，极短暂网络抖动（<1 秒）会让正在打字的远程用户立刻收到断线提示 | 仅在 `state !== 'ready'` 时拒绝；断线时保留本地草稿并给出清晰状态条，宁可让用户确认再发，绝不冒险重放旧按键 |
| 连接旧版 Server 时 `list_live_terminals` 行为有差异 | 桌面和 Headless 均已内置 `list_live_terminals`（[commands/terminal.rs](../../src-tauri/src/commands/terminal.rs#L393)）；若旧版返回缺失字段，退回「刷新当前一屏并提示手动核对」 |
| CI 虚拟机的绝对耗时受宿主机波动影响 | CI 报告同时输出基线对比和环境规格；绝对门槛以固定参考机/本地发布前复测为准，CI 重点拦截明显退化 |

**明确推迟（不在 0.34）**：系统性全量性能优化（5 项以外的指标另开议题）、脱敏诊断包一键导出（可按用户反馈在后续小版本补）。**不做**：手机端或通知栏直接答复审批。
