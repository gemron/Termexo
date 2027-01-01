<p align="center">
  <img src="./src-tauri/icons/icon.png" width="104" height="104" alt="Termexo 标志">
</p>

<h1 align="center">Termexo</h1>

<p align="center"><strong>让一个 AI 指挥你其他的 coding agent。</strong></p>

<p align="center">
  <a href="./README.md">English</a> · <strong>简体中文</strong>
</p>

<p align="center">
  <a href="https://github.com/gemron/Termexo/actions/workflows/release.yml"><img alt="发布构建状态" src="https://github.com/gemron/Termexo/actions/workflows/release.yml/badge.svg?event=push"></a>
  <a href="LICENSE"><img alt="MIT 许可证" src="https://img.shields.io/github/license/gemron/Termexo"></a>
  <a href="https://github.com/gemron/Termexo/releases/latest"><img alt="最新稳定版" src="https://img.shields.io/github/v/release/gemron/Termexo?label=stable%20release&amp;color=58c7a0"></a>
  <img alt="Windows" src="https://img.shields.io/badge/platform-Windows-0078D4?logo=windows">
  <img alt="macOS" src="https://img.shields.io/badge/platform-macOS-222222?logo=apple">
  <img alt="Linux" src="https://img.shields.io/badge/platform-Linux-FCC624?logo=linux&logoColor=black">
</p>

<p align="center">
  <a href="https://www.termexo.com/demo/"><strong>打开在线工作台</strong></a> ·
  <a href="https://www.termexo.com/">官网</a> ·
  <a href="https://www.termexo.com/#workbench-demo">观看操作演示</a> ·
  <a href="https://github.com/gemron/Termexo/releases/latest">下载桌面版</a> ·
  <a href="https://www.termexo.com/guide.html">使用指南</a> ·
  <a href="./CONTRIBUTING.cn.md">参与贡献</a>
</p>

Termexo 是本地优先的 AI 编程智能体工作台，支持 Claude Code、Codex、OpenCode、Pi Agent、Grok Build、Antigravity、Kimi Code CLI 和 Amp CLI，运行在 Windows、macOS 和 Linux 上。每个 agent 在你的项目里有自己的终端；你能一眼看清谁在等你、从手机上回复审批，还能通过本地 MCP 让一个 agent 给另一个派活。

```sh
npx termexo@latest
```

无 Termexo 账号，无云工作区。你的项目、终端和会话历史都留在本机——[Termexo 如何处理你的数据](./docs/privacy.md)。

一个人，多个 AI，随时随地，持续开发。让 Claude Code 改功能，让 Codex 在旁边审查改动。按 **`Ctrl+Shift+K` 打开全局 AI 工作中心**一眼看清谁在等你回复，沉淀跨 Agent 项目记忆，或通过本地 MCP 让一个 Agent 给另一个派活。

[![在 Termexo 工作区中切换编程 Agent 终端，点击观看演示](website/assets/workspace-tour.webp)](https://www.termexo.com/#workbench-demo)

*16 秒工作台实录展示了如何在分屏中切换 Claude Code 和 Codex。官网还可以单独播放会话交接的近景和桌面悬浮窗的操作。*

**v0.31.1 正式版实景演示。** [打开 QuickMark 交互式导览与双语 1080p 演示视频](https://www.termexo.com/quickmark.html)，或[在本地运行零依赖 QuickMark 示例仓库](./examples/quickmark/README.cn.md)，完整体验工作中心、项目记忆、手机主机队列、Issue 交付与可分享工作流。

**两份报表都是 37 笔，哪一份敢交给财务？** [直接在网页找出漏掉的两单](https://www.termexo.com/order-audit.html?lang=zh)，也可以[开两个终端跑一遍](./examples/order-audit/README.cn.md)。再用 [44 秒看看怎样从手机接回原终端](https://www.termexo.com/#orders)。

- [体验一次跨设备修复](https://www.termexo.com/#capabilities)。点开 Codex 提醒，核对 Git 差异，再用画面里的手机运行测试。整个示例都在浏览器内模拟。
- [打开在线工作台](https://www.termexo.com/demo/)。点进示例终端，输入 `git status` 查看模拟输出，再切换到另一个标签。

### 多个 Agent 同时工作时

- **跨项目全局 AI 工作中心（`Ctrl+Shift+K`）。** 集中查看所有工作区中等待回答、需要审批、执行失败与待验收的任务。按项目、Agent、状态组合筛选或按 `/` 搜索，一键跳回原终端，处理完后原位恢复原来的分屏、焦点与阅读行。[工作中心说明](./docs/work-center.md)
- **跨 Agent 沉淀项目记忆与工作现场。** 在本机记录带原生会话出处的项目决定，支持跨会话正文检索、发送前手动勾选预览，以及一键保存和恢复当前分屏现场。[端到端功能说明](./docs/roadmap-validation.md)
- **看清当前审批模式。** 终端盾牌把「启动」设置和 Claude Code、Codex CLI、Grok Build 最近上报的模式分开显示。Claude 中按 `Shift+Tab` 只改变本次运行，带问号的模式来自终端画面，等 Claude 上报后才确认。要恢复保存的设置，等任务结束后点盾牌，选择「重新应用」即可重启并恢复会话。全局默认只影响新会话。
- **换个 Agent 接着做。** 从当前终端或会话中心打开交接配置，选择接手的 CLI 和模型，再带着可用的上下文到新终端继续。原终端会保留。[观看 Claude Code 交接给 Codex](https://www.termexo.com/#session-handoff)
- **有事再切回终端。** 从「工作状态」打开桌面悬浮窗。切回编辑器后仍能看到哪个 Agent 在等输入或审批，点通知即可返回对应终端。[悬浮窗演示](https://www.termexo.com/#floating-hud-promo)
- **离开电脑也能回复并排队检查。** 保持 Termexo 或 Termexo Server 运行，手机通过自建中继、可信局域网或 VPN 连回原终端；在独立服务端可排队执行已保存的非交互检查，断网继续运行，服务重启清晰标出中断点且绝不自动重放。[手机连接指南](https://www.termexo.com/guide.html#remote)
- **把 GitHub 反馈跟到测试版交付与可分享模板。** 导入公开 GitHub Issue（逐条核对追加评论），一键读取当前 Git HEAD 完整提交号并关联通过的检查回执，在本地生成验证报告、测试版发布说明与回复草稿（绝不私自外发），还可导出脱敏 JSON 工作流模板与 Fleet 互通。[QuickMark 示例](./examples/quickmark/README.cn.md)
- **在多台机器之间分配任务。** 独立应用 Termexo Fleet 按任务难度为已连接的节点选择账号和模型，支持多机同提交验收单、历史对照与中英双语界面，可随时打开对应 Termexo 终端查看执行过程。[了解 Fleet](https://www.termexo.com/#fleet)

<details>
<summary>查看个人开发者与企业研发团队的使用场景</summary>

| 场景 | 个人开发者 | 企业研发团队成员 | Termexo 的解决方式 |
| --- | --- | --- | --- |
| 多项目并行 | 同时维护主业项目、个人产品和开源仓库 | 按业务项目组织各自的开发现场 | 工作区集中管理项目目录、终端、布局和配置，减少来回切换。 |
| 多 Agent 分工与进度跟踪 | 分别让 Agent 写功能、补测试、审查代码 | 由工程师分配任务、查看进度并确认结果 | 并排终端、任务看板、运行状态和等待确认提醒，减少反复查看输出。 |
| 中断后继续与任务交接 | 隔天恢复会话，或换一个 Agent 接着做 | 整理目标、进度和下一步，辅助工程师之间的任务交接 | 搜索并恢复支持的原生会话，使用交接包传递任务背景。 |
| 长任务与远程操作 | 外出后用手机看进度、回复确认、发送指令 | 任务留在研发电脑运行，通过受控入口远程接入 | 自建中继或可信局域网 / VPN，连接同一个运行中的终端；宿主电脑需保持运行。 |
| 多模型与账号配置 | 管理订阅和 API 配置，按任务选择模型 | 管理不同供应商、兼容网关和网络环境的配置 | 模型、账号和网络 Profile 集中管理，查看支持的供应商余量。 |
| 自主管理开发环境 | 项目与 Agent 运行在自己的电脑，自建远程入口 | 在企业控制的研发环境中运行工作台，自行管理中继 | 本地保存工作台状态，按需启用远程访问；模型请求的去向由 Agent 和模型服务配置决定。 |

**当前能力与规划：** 上述场景以个人和团队成员使用各自的工作台为基础，由人分配任务和处理确认；多人共享、细粒度权限、统一审计及更完整的自动编排属于[长期产品规划](Termexo.md)，尚不是现成的企业管理平台能力。

</details>

### 常用操作

- **切换与关闭页签**。按 `Ctrl+Tab` 切到下一个页签，按 `Ctrl+Shift+Tab` 返回上一个，按 `Ctrl+Shift+X` 关闭当前页签。用 `Ctrl+Shift+B` 或 `Ctrl+Shift+E` 切换左、右侧栏。在「设置 → 快捷键」点击组合键即可修改，按 `Esc` 取消。
- **边写边看 Markdown**。在桌面主窗口打开可编辑的 Markdown 文件，选择「编辑和预览」。宽屏左右并排，窄屏上下排列，`Ctrl+S` 或 `⌘+S` 保存。切换视图会保留草稿。
- **查看 Agent 刚改的文件**。在「设置 → 工作台」分别控制页签获焦和切回工作空间或进入目录时的刷新，也可设置定时刷新的秒数。默认 0 秒关闭定时刷新。编辑中暂停自动刷新，网页不受影响。
- **Claude 确认框消失后仍有留白**。在「设置 → 工作台 → Claude Code」试用全屏模式，再启动或恢复会话。此模式使用 Claude 的滚动历史。需要终端原生滚动历史时选择经典模式。

## 在 Windows、macOS 或 Linux 上开始使用

1. **[下载最新稳定版](https://github.com/gemron/Termexo/releases/latest)**。Windows 选择 EXE/MSI，Mac 按芯片选择 Apple Silicon（`aarch64`）或 Intel（`x64`）的 DMG，Linux 按架构选择 x64（`amd64`）或 ARM64（`arm64`）的 Debian 安装包。无需 Rust 或编译工具。
2. 打开 Termexo，为本机项目目录创建工作区。
3. 在工作区中新建终端，选择已安装的 Agent；若尚未安装，可在设置中查看检测结果并安装 CLI。
4. 运行一个任务，查看终端标签和右侧面板的状态；手机访问可在本地流程跑通后按需启用。

如果你已经安装 Node.js 18.18+，也可以直接运行 [npm 包](https://www.npmjs.com/package/termexo)。

```sh
npx termexo@latest
```

也可以从 [GitHub Packages](packages/termexo/README.md#github-packages) 安装 `@gemron/termexo`，需要登录 GitHub npm 注册表。

Windows 需要 Windows 10 build 17763+ 与 WebView2 Chromium 111+。Mac 需要 macOS 12+，支持 Apple Silicon 与 Intel。Linux 支持 x64 和 ARM64，需要 glibc、GTK 3、WebKitGTK 4.1 和图形桌面会话。同一个 npm 包包含五种构建，启动时在本地选择对应应用。

Mac 会缓存完整应用并通过系统启动。Linux 用户需要先安装系统库，保存 API Key 还需要已解锁的 Secret Service 钥匙环。Ubuntu 安装命令与平台要求见 [npm 安装说明](packages/termexo/README.md#linux-system-libraries)。Alpine/musl 需要从源码构建。

Windows 正式签名仍在等待 SignPath 审核；Mac 使用 ad-hoc 临时签名，尚未公证，首次打开可能需要在“隐私与安全性”中允许运行。Mac 的更多界面流程仍需实机验证。
使用 Agent 需安装相应 CLI 并配置模型服务；Termexo 不包含模型订阅。
**MIT 开源，无需注册 Termexo 账号。**

### 使用 Amp CLI

在桌面端的设置中安装 Amp CLI（`@ampcode/cli`），或使用已有的 `amp`。自定义安装位置可通过 `TERMEXO_AMP_PATH` 指向可执行文件。打开工作区，选择「新建 → Amp CLI」，首次使用按终端提示登录。登录和工具审批由 Amp 管理。

新线程可选模式（如 `high`）或填写 `provider/model`，留空使用 Amp 默认设置。可继续当前目录的最近线程，也可在 Amp 中打开线程选择器。按 Ctrl+O 打开命令面板，按 Ctrl+S 调整模型。

首次启动时，Termexo 会在 Amp 的用户插件目录（默认 `~/.config/amp/plugins`）放置 `termexo-status.ts`。插件只在 Termexo 启动的 Amp 终端中回传状态，并记录线程 ID、目录、标题等元数据，供会话中心按项目恢复。其他历史线程请使用 Amp 选择器。已有同名文件不会被覆盖。

## 让一个 AI 操控另一个：三步开始

MCP 是 AI 与 Termexo 之间的连接。**你用日常语言提出要求，不用记工具名，也不用写代码。** 先安装并登录要用的 Agent CLI，然后：

1. 打开「设置 → AI 操控（MCP）」，启用本地服务，保留自动连接，开启终端权限；要创建和执行任务时再开启任务权限。点击「应用」，确认显示「运行中」。
2. 在 Termexo 新开或重新启动一个 Agent 终端。Claude Code、Codex、OpenCode、Pi Agent、Grok Build、Antigravity、Kimi Code CLI 和 Amp CLI 都支持自动接入，无需复制地址、令牌或配置文件。
3. 把下面这句话发给 **AI 终端**，确认它返回你电脑上的实际工作区和终端：

> 请通过 Termexo MCP 列出我的工作区和终端，告诉我哪些正在运行。先不要修改任何内容。

![Termexo MCP：查找终端、发送指令、提交回车、读取结果](website/assets/termexo-mcp-control-flow-v0.10.11.png)

*按已实现工具绘制的操作流程，非软件截图。使用期间保持 Termexo 桌面运行。*

第一次可以先在 Termexo 打开一个 OpenCode 终端，再对已连接的 AI 说：

> 请通过 Termexo MCP 找到当前工作区中正在运行的 OpenCode 终端，发送 hi 并提交回车，然后读取它的回复。如果有多个匹配的终端，先列出名称让我选择。

通过后，再试一个项目任务：

> 请通过 Termexo MCP，在当前项目创建一个 Claude Code 任务，标题是“梳理项目结构”。使用已配置的默认模型，先只阅读项目，说明主要目录、运行方法和测试入口，不修改文件。启动后查看终端，确认提示词已提交，再把实际输出整理给我。

已有终端的交互和新建任务均支持上述八种 Agent（Claude Code、Codex、OpenCode、Pi Agent、Grok Build、Antigravity、Kimi Code CLI 和 Amp CLI）。普通终端创建工具创建的是 Shell。

“已发送”和“已启动”都不代表任务完成，要继续读取输出、查看任务状态，并按任务需要检查代码和测试结果。MCP 默认关闭，仅供本机使用；它与手机远程访问独立，Agent 自身的工具审批仍生效。

[完整 MCP 使用说明与排查](./docs/mcp-server.md) · [在线图文指南](https://www.termexo.com/guide.html#ai-control)

## 用 Termexo Fleet 跨机器编排任务

把 Termexo 节点接入 Fleet，在任务指挥甲板输入目标。派发前就能看到预测的难度、机器、账号与模型。运行后可从各阶段打开对应终端。Fleet 还支持子 Agent 在独立 Git worktree 中执行、限流时切换账号，以及查看本地费用账本。

[![Fleet 示例任务的路由预测与三阶段任务流水线](website/assets/fleet-deck-tour.webp)](https://www.termexo.com/#fleet)

**[下载 Fleet（Windows、macOS 或 Linux）](https://github.com/gemron/Termexo-Fleet/releases/latest)** · [观看 9 秒路由演示](https://www.termexo.com/#fleet-promo) · [Termexo Fleet 仓库](https://github.com/gemron/Termexo-Fleet)

## 通过自建中继，从电脑接到手机

1. 在电脑上打开项目，启动 Claude Code、Codex、OpenCode、Pi Agent、Antigravity、Grok Build 或 Amp CLI。
2. 按 **[termexo-relay 文档](https://github.com/gemron/termexo-relay)** 部署双方可达的 HTTPS 中继，或使用管理员提供的入口。
3. 在「设置 → 远程访问」中启用访问、填写中继地址，使用注册码或中继账号登记设备。
4. 手机打开生成的中继访问链接或扫描二维码，按提示完成中继登录和桌面访问令牌校验，接回原来的终端。

桌面主动建立出站隧道，无需公网 IP 或路由器端口映射。**电脑需保持开机、Termexo 运行并连接中继。** 同一可信局域网或受控 VPN 内，也可直接连接桌面地址。

中继登录与桌面访问令牌独立校验；v2 会话握手后使用 AES-256-GCM 加密会话帧，中继转发加密的终端会话。中继服务支持 Linux、macOS、Windows 的 x64 / arm64 和容器部署；Termexo 桌面版提供 Windows x64、macOS Apple Silicon / Intel 和 Linux x64 / ARM64 安装包。只读远程链接允许查看工作台，不允许发送终端输入或修改设置。

[![Termexo 手机工作台](website/assets/termexo-phone.png)](https://www.termexo.com/guide.html#remote)

上图展示手机界面，完整设置步骤见 **[手机连接指南](https://www.termexo.com/guide.html#remote)**。
远程访问默认关闭。中继浏览器入口需使用 HTTPS；桌面直连默认使用自签名 HTTPS。请保管好令牌和二维码；关闭 Termexo 或停止电脑会结束运行中的进程。

### 收到邮件后直接回复终端

在 **更多工具 → 邮箱通知** 中填入邮箱和客户端授权码，点 **测试并启用**。默认提醒等待输入、待审批和错误，可选任务完成。主机有可用的局域网 HTTPS 或安全中继时，点邮件中的 **查看并回复** 可直接进入对应的运行中终端。一次性链接自签发起 15 分钟内有效，持有者可操作终端，请勿转发。[绑定与安全说明](docs/email-notifications.md)

### 无图形界面的服务器

在 [Releases](https://github.com/gemron/Termexo/releases/latest) 下载并解压对应平台的 `Termexo-server_*` 压缩包，或用 `npm run build:server` 构建。独立进程内置浏览器工作台。它支持局域网 HTTPS 直连、自建中继和只读访问。浏览器断开时，终端会继续在服务账号下运行。详见[无界面部署指南](docs/headless.md)，包含 Linux systemd、OpenWrt / iStoreOS 和跨平台启动方式。

在桌面端「更多工具 → 远程主机」中核对自签名证书指纹后可直接打开工作台。远端无法访问软件仓库时，使用「安装 Agent」从本机下载匹配远端平台的 Codex CLI 或 Claude Code 官方包，也可选择可信的本地离线包，通过 HTTPS 传输并安装。远端需自行配置登录凭据和 API 访问。

在桌面端「远程主机 → SSH 配置」可以为局域网内的 ARM64 或 x64 iStoreOS / OpenWrt 设备[安装、升级和配对 Termexo Server](docs/headless.md#桌面端-ssh-配置)。

远端 Agent 需要借用本机网络时，在 HTTPS 主机卡片点「打开并共享」即可使用本机直连，也可展开「共享本机网络」选择本机 HTTP 代理。共享只影响该服务器新启动且支持代理环境变量的 Agent，断线或关闭远程窗口即停止转发。[使用方法与限制](docs/headless.md#为远程-agent-共享本机网络)

## 最新版本

**[最新稳定版和安装包（v0.31.1）](https://github.com/gemron/Termexo/releases/latest)** · [查看 v0.31.1 发布说明](docs/releases/v0.31.1.md)

- **更轻、更稳的桌面端与手机远程体验。** 默认按需恢复历史终端，后台清理 PTY 与 Git 监听并支持 WebView2 崩溃自动恢复；远程访问启用微批合并、事件预过滤与静态资源 gzip 缓存，收紧手机界面布局并在手机缩窄终端后自动恢复桌面宽屏列数。
- **工作中心整合、启动器改版与应用内每日简报。** 将常用操作、任务、Git 与会话中心开关整合进工作中心（`Ctrl+Shift+K`），「+ 新建」与空工作区「选择助手」采用双列卡片与官方风格大图标；顶栏新增来自 `termexo.com/daily` 的每日简报抽屉，支持往期切换、刷新与离线缓存。
- **工作中心提速与跨项目协作。** 未读提醒改为蓝色并支持按筛选批量标已读，投递核对且断线不自动重放，新增跨项目只读「在这里看」、任务「拆分并派发」单失败项重试、可预览全文的个人记忆（`~/TermexoMemory`），手机默认进入「待我处理」，工作中心打开 P95 从 385.6 ms 降至 60.2 ms。
- **项目文件搜索、直接编辑与代码折叠。** 支持模糊/全词/正则/排除搜索与树中定位，拖动调整文件树和 Markdown 分栏宽度；桌面主窗口单击文件直接编辑并默认 3 秒自动保存，支持代码折叠、Ctrl+右键默认应用打开终端路径及主窗口位置尺寸恢复。

[完整更新记录](CHANGELOG.cn.md)。

如果 Termexo 帮到了你，欢迎 **给仓库点一个 Star**，帮助更多开发者发现它。
遇到问题请 [提交 Issue](https://github.com/gemron/Termexo/issues)，附上操作系统、芯片架构和复现步骤。

第一次试用？欢迎 [告诉我们是否顺利、卡在了哪一步](https://github.com/gemron/Termexo/issues/new?template=first-use.yml)，简单描述即可。

<details>
<summary><strong>更多功能与截图</strong></summary>


## 把 Agent 输出和改动放在一起看

以下操作适用于当前源码构建。比如 Agent 刚改完订单页，你想同时看它的解释、核对代码，再看看页面。

1. **保留终端，打开文件。** 在终端里按住 `Ctrl` 点击文件链接，或从标签栏的文件夹按钮打开项目文件。文件树可浮动或固定在任一侧，单击不同文件会分别打开标签。桌面主窗口可直接编辑可写文本，默认停止输入 3 秒后自动保存。在「设置 → 工作台」中将自动保存延迟设为 0 可关闭。
2. **拖到边缘分屏，拖到中间合并。** 终端、文件和网页预览、常用操作、任务、Git、会话中心共用一排固定宽度的标签。可以拖动排序，或用标签菜单选择分屏和独立窗口。拖动分隔线调整大小，双击均分。独立窗口连接原终端，关闭窗口后仍能在主窗口继续。
3. **复制或中断。** 在终端里选中文字后按 `Ctrl+C` 复制。没有选中文字时，`Ctrl+C` 仍会发给正在运行的程序。
4. **手机接着看。** 点远程终端底部的 **链接**，选择画面中的文件位置或网址。窄屏一次显示一个窗格。远程终端的 × 只在当前设备收起，打开标签切换器可重新显示。要停止进程，请在标签菜单选择 **结束主机上的终端…** 并确认。桌面端沿用原来的关闭流程。

要在手机上核对订单页，先在开发机的 **远程访问 → 开发端口预览** 中单独允许对应端口，再在远程预览地址栏输入 `localhost:5173/orders`。默认不开放端口。仅有控制权限的连接能读取已授权 HTTP 服务的静态内容。页面脚本和表单不会运行。请只授权没有敏感数据的可信服务。[Server 示例与限制](docs/headless.md#开发端口只读预览)

## 现在已经能做什么

<table>
  <tr>
    <td width="50%" valign="top">
      <strong>在同一屏幕并排查看终端。</strong><br><br>
      Claude Code、Codex、OpenCode、Pi Agent、Antigravity、Grok Build、Kimi Code CLI 和 Amp CLI 可以并排跑在真实 PTY 终端里，想开多少开多少，再选择当前
      要显示的终端，排成 1–6 行/列的自定义网格。标签支持拖拽排序和中键关闭，工作台支持键盘
      快捷键。每个工作空间都会记住目录、标签、布局、模型和主题。
      <br><br>
      <a href="https://www.termexo.com/assets/termexo-workbench-demo.mp4"><img src="website/assets/termexo-workbench-demo.png" alt="Termexo v0.10.6 中的两个真实 Antigravity 会话"></a>
    </td>
    <td width="50%" valign="top">
      <strong>Agent 需要你时，马上知道。</strong><br><br>
      等待输入、等待授权、已完成和失败状态一眼可分；常驻提示条、Windows 系统通知与任务栏
      闪烁会把你带回真正需要处理的那个终端。
      <br><br>
      <a href="website/assets/termexo-attention.png"><img src="website/assets/termexo-attention.png" alt="Termexo Agent 状态提醒"></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <strong>接着昨天的会话继续。</strong><br><br>
      跨项目、账号、分支和模型搜索本机 Claude Code/Codex/OpenCode/Pi/Antigravity/Grok Build/Kimi/Amp 会话。Termexo 调用 CLI
      原生的 <code>claude --resume</code>、<code>codex resume</code>、<code>opencode --session</code>
      、<code>agy --conversation</code> 与 <code>grok --resume</code>
      恢复完整上下文，也能接管 CLI 仍然持有的 Claude 后台会话，并始终只读原生会话文件。
      <br><br>
      <a href="website/assets/termexo-session-center.png"><img src="website/assets/termexo-session-center.png" alt="Termexo 原生会话中心"></a>
    </td>
    <td width="50%" valign="top">
      <strong>同一个 CLI，换个模型运行。</strong><br><br>
      让 Claude Code 使用 Anthropic、DeepSeek、MiniMax、GLM 或自定义 Anthropic 兼容 Endpoint。
      供应商保存为 Profile，API Key 交给 Windows 凭据管理器、macOS 钥匙串或 Linux Secret Service保管，还能一次切换工作空间里的全部 Claude 终端。
      <br><br>
      <a href="website/assets/termexo-models.png"><img src="website/assets/termexo-models.png" alt="Termexo 模型供应商 Profile"></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <strong>在手机上回它一句。</strong><br><br>
      打开远程访问，手机、平板、另一台电脑通过自建中继跨网络连接，也可在可信局域网或 VPN 内直连。浏览器打开完整工作台——
      同一批工作空间、同一批终端，实时读写桌面正在跑的那些 PTY 进程。终端支持手指拖拽滚动，
      布局在窄屏收成单终端、侧栏浮在工作区之上，连接是 HTTPS，凭访问令牌进入，令牌可显示、
      可生成二维码、可随时更换。
      <br><br>
      <a href="website/assets/termexo-phone.png"><img src="website/assets/termexo-phone.png" alt="通过远程访问在手机上打开的 Termexo 工作台"></a>
    </td>
    <td width="50%" valign="top">
      <strong>看清这次会话改了什么。</strong><br><br>
      Git 视图默认以当前终端启动时的 HEAD 为基线。查看文件和提交，切换单栏或双栏 Diff，
      也可以打开另一份仓库，对比工作区与当前 HEAD 的差异。点「交给 AI」可编辑并发送 Git 任务，
      点「回到会话」继续查看原来的改动。
      <br><br>
      <a href="website/assets/termexo-git.png"><img src="website/assets/termexo-git.png" alt="Termexo 当前终端的 Git 图谱与会话 Diff"></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <strong>把一条任务直接跑成 Agent。</strong><br><br>
      任务看板按项目管理任务，带优先级和验收标准。把任务交给 Claude Code、Codex、OpenCode、Grok Build 或 Amp CLI，
      它就变成一个真实终端，并随该终端上报的状态在待办、执行中、已完成、已验收之间流转。
    </td>
    <td width="50%" valign="top">
      <strong>不用盯着一路点确认。</strong><br><br>
      每个 Agent 都可以带自动确认启动——Claude 用 <code>--permission-mode auto</code>，Codex 用
      <code>--approve-for-me</code>，OpenCode 用 <code>--auto</code>，Antigravity 用
      <code>--dangerously-skip-permissions</code>——终端上的 AUTO 标记在任意
      Agent 下含义一致。
    </td>
  </tr>
</table>

Termexo 默认只在本地工作：没有 Termexo 账号、云服务或强制同步。工作空间状态保存在本机
SQLite，密钥保存在 Windows Credential Manager / macOS Keychain / Linux Secret Service，Claude/Codex 历史会话只读。Agent CLI
仍会按照你选择的供应商及其隐私政策连接对应模型服务。

界面支持简体中文、英语、西班牙语、法语、德语、日语和韩语。默认自动跟随
系统语言，也可通过主工具栏手动切换并跨重启保留选择。

</details>

## 为什么做 Termexo

AI 编程工具通常以独立终端或独立会话运行。项目一多，开发者需要自己记住：

- 哪个终端属于哪个项目、分支和 Agent；
- 哪些会话正在运行、等待输入或等待权限确认；
- 某次 Claude 会话如何恢复；
- 不同模型、Endpoint、API Key 和 MCP 配置应当如何组合；
- 应用重启后哪些只是终端配置，哪些是真正可恢复的原生会话。

Termexo 以 **Workspace** 为组织单位，把这些信息集中到一个可观察、可恢复、
可扩展的本地控制面中。

### 与同类工具的区别

同类工具大多是终端复用器：帮**你**同时开很多个 Agent 终端，你来操作。
Termexo 的路线不同——**一个 AI 通过本地 MCP 操作其他 coding agent**，
你在手机上审批。

|  | Termexo | herdr | T3 Code | Orca | Conductor | tmux + worktree |
| --- | --- | --- | --- | --- | --- | --- |
| 谁操作谁 | AI 通过 MCP 驱动其他 Agent，你审批 | 你管理 Agent 终端 | 你管理 Agent | 你编排 Agent | 你管理 Agent | 自己拼脚本 |
| 平台 | Windows、macOS、Linux 原生 | 跨平台 | 跨平台 | 跨平台 + iOS/Android 双端 | 仅 macOS | 看自己配置 |
| Agent | Claude Code、Codex、OpenCode、Pi、Grok、Antigravity、Kimi、Amp | 以终端为单位，不限 Agent | 以 Codex / Claude 为主 | 30+ 个 Agent | 以 Claude Code 为主 | 任意 |
| 手机审批 | 有，通过自建中继 | — | 有 | 有双端 App | — | 无 |
| 开源 | MIT | Apache-2.0 | MIT | MIT | 闭源 | — |
| 账号 / 遥测 | 无账号、无云工作区，数据留在本机（默认有更新检查与 models.dev 拉取，见隐私说明） | 本地 | 默认开启遥测 | 本地 | 免费本地版 + 云端收费 | 本地 |

诚实短板：Termexo 的社区和生态远小于 herdr 与 T3 Code，还没有插件市场；
项目由一名开发者维护，Windows 输入法等平台细节还在和早期用户一起公开打磨。

## Pi Agent

Termexo 可检测、安装及启动 [Pi Coding Agent](https://github.com/earendil-works/pi)，并支持状态追踪、历史会话恢复、任务看板与远程终端操作。

```sh
npm install -g --ignore-scripts @earendil-works/pi-coding-agent
pi
```

先在 Pi 中运行 `/login` 配置供应商，然后在 Termexo 的新建终端菜单中选择 **Pi Agent**。模型留空时使用 Pi 自身配置；也可填写 `provider/model`。勾选“继续该目录最近的会话”使用 `--continue`，会话中心则通过原生会话文件恢复指定会话。

Termexo 将扩展写入自己的运行时目录，以 `--extension` 注入每个 Pi 终端。会话文件及 Pi 的登录、模型、扩展配置保持只读。当前 Pi 支持通过扩展自动注册 Termexo MCP；较旧、没有 `registerMcpServer` 的 Pi 仍可使用启动、会话和状态功能。Pi 没有工具调用确认开关，启动对话框不提供此选项。

可用 `TERMEXO_PI_PATH` 指定可执行文件。会话发现遵循 `PI_CODING_AGENT_DIR`（默认 `~/.pi/agent`）以及 `PI_CODING_AGENT_SESSION_DIR`。

## 已实现功能

| 能力               | 当前实现                                                                          |
| ------------------ | --------------------------------------------------------------------------------- |
| Workspace 管理     | 创建、改名、换色、拖拽排序和切换 Workspace，并持久化项目路径、布局与终端配置      |
| 全局 AI 工作中心   | 跨工作区集中处理待回答、待审批、失败与待验收（`Ctrl+Shift+K`），支持组合筛选、`/` 搜索及原位恢复分屏与阅读行 |
| 项目记忆与工作现场 | 本机沉淀带原生会话出处的项目决定，支持正文检索、防并发覆盖、发送前预览，以及保存和恢复分屏现场 |
| Issue 交付与草稿   | 导入公开 GitHub Issue 或快照，逐条确认追加评论，一键读取当前 HEAD 并关联检查回执，在本地生成验证报告、发布说明与回复草稿 |
| 可分享工作流模板   | 在 Termexo 与 Termexo Fleet 之间导入导出脱敏 JSON v1 工作流模板（内置 QuickMark 示例） |
| 手机主机任务队列   | 在独立 Server 排队执行已保存的非交互常用操作，断网继续运行，重启标出中断点且绝不自动重放 |
| 多终端工作台 | 固定宽度标签、拖动分屏、独立窗口、1–6 行列网格、窗格和工作区最大化、真实 PTY |
| 内容预览 | 文件、图片和网页与终端并排显示，支持代码高亮、行号引用、MCP 打开和主机逐项授权的开发端口只读预览 |
| 常用操作 | 支持精简和详情布局、搜索筛选、拖拽或键盘排序，并按目录、命令和环境变量自动去重 |
| 第三方通知 | 桌面端和无界面服务支持[邮箱通知与快捷回复](docs/email-notifications.md)，Windows 桌面端另支持微信通知 |
| Agent 检测         | 在 Windows / macOS 上检测 Claude Code、Codex、OpenCode、Pi Agent、Antigravity、Grok Build、Kimi Code CLI 与 Amp CLI 的可执行文件、版本与健康状态 |
| 新建 Agent 会话    | 按目录启动 Claude/Codex/OpenCode/Pi/Antigravity/Grok Build/Kimi/Amp，并选择对应 CLI 可用的账号、模型和确认选项 |
| Agent 会话中心     | 只读发现 Claude/Codex/OpenCode/Pi/Antigravity/Grok Build/Kimi/Amp 会话，支持搜索、Workspace 过滤、原生恢复，以及接管 CLI 仍持有的 Claude 后台会话 |
| Agent 状态识别     | 为每个终端生成隔离 Hooks 设置，识别思考、工具调用、权限确认、用户输入和完成状态   |
| MCP 操控 Agent     | 八种 Agent 支持自动接入本地 MCP。已连接的 AI 可以查询真实终端、发送提示词或控制按键并读取输出 |
| 模型与 MCP Profile | 管理模型、Endpoint、API Key 与 MCP 配置；Claude CLI 可切换 Anthropic 兼容后端     |
| 网络与 npm Profile | 按全局/Workspace 管理 HTTP/HTTPS/SOCKS 与 npm 配置，测试连通性并在启动时注入      |
| 多账号管理         | 管理多个隔离 Claude 与 ChatGPT/Codex 登录、默认账号、认证状态和启动时选择         |
| CLI 生命周期管理   | 选择 Agent 后一键安装或检查更新，自动选择安装方式、验证结果；缺少运行环境和下载失败时提供下一步指引，指定版本与日志收进高级选项 |
| 余量查询           | 显示支持的供应商报告的额度，包括 Grok Build 免费额度已用尽状态；未知百分比保持不可用 |
| 任务看板           | 按项目管理任务，带优先级与验收标准；可将一条任务跑成 Claude/Codex/OpenCode/Pi/Grok Build/Antigravity/Kimi/Amp 终端，并从待办跟踪到执行中、已完成、已验收 |
| 提示词资产         | 按终端恢复实时草稿；搜索、收藏、置顶、删除和复用已提交提示词                     |
| 会话交接           | 生成带脱敏和 Token 预算的 Git/任务包；导入导出文档并交给另一个 Agent 继续         |
| Git Graph 与 Diff | 查看会话改动或切换仓库，浏览提交图谱、分支对比和单栏或双栏 Diff，确认后可交给 AI 执行 Git 任务 |
| 远程访问           | 以 HTTPS 把完整工作台提供给同网络的手机和其他电脑，凭访问令牌进入，支持二维码与令牌更换；远程调用需通过显式命令白名单 |
| 本地数据与密钥     | Workspace、会话索引和事件保存到 SQLite；API Key 保存到 Windows Credential Manager / macOS Keychain / Linux Secret Service |
| 浏览器预览         | 无需 Rust 即可预览完整 UI，并使用可交互的模拟终端验证布局与基础流程               |

![Termexo 模型 Profile](website/assets/termexo-models.png)

<p align="center">
  <sub>模型、Endpoint 与凭据入口集中管理；已保存的密钥不会回传给前端。</sub>
</p>

## 设计目标

1. **本地优先**：项目路径、终端、会话索引和配置默认留在本机，不依赖 Termexo 云服务。
2. **尊重 Agent 原生能力**：优先调用 Agent 自己的会话恢复与配置机制，不伪造对话恢复。
3. **统一管理而非替代终端**：Termexo 提供工作台、状态和编排层，命令仍在 PTY 与原生 Agent 中运行。
4. **状态可观察**：将不同 Agent 的事件映射为运行、思考、等待输入、等待确认、完成和失败等统一状态。
5. **安全边界清晰**：密钥进入操作系统凭据存储，不写入 SQLite、快照、Hook payload 或日志。
6. **面向多 Agent 扩展**：以后端 Adapter、PTY、Hooks、Snapshot 和 Router 等边界逐步接入更多 CLI。
7. **安全延伸到可信设备**：在不削弱本地所有权和安全边界的前提下，增加共享、远程访问、
   手机审批与协作能力。

## 当前边界

- macOS 通过新版 DMG 或 `npm install --global termexo@latest` 手动更新；Mac 当前不提供应用内自动更新及 Windows 系统代理导入。
- Linux x64 和 ARM64 可通过 `.deb` 或 npm 安装，需要图形桌面与 GTK / WebKitGTK 系统库，保存 API Key 需要已解锁的 Secret Service 钥匙环。通过新版安装包或 npm 手动更新。
- Windows 和 macOS 构建均支持八种 Agent 的检测与启动，并从会话中心寻找和恢复原生会话。macOS 各 Agent 的运行验证范围不同，已知限制见发布说明。各 CLI 提供的状态事件与启动选项不同；兼容供应商模型切换目前适用于 Claude 终端。
- 应用退出后，已退出的操作系统进程不会被“伪恢复”。Termexo 恢复终端配置；历史 Agent 会话需从会话中心显式恢复。
- 原生会话文件只读，Termexo 不修改、重命名或删除。跨 Agent 交接使用脱敏上下文包，不改写供应商私有记录。
- Git 会话变更表示终端启动后观察到的仓库差异；同期运行的编辑器或其他终端也可能参与这些改动。
- 手机跨网络访问需要电脑持续运行并接入自建中继；多人共享、细粒度权限和集中审计仍是长期规划。

完整产品规划见 [Termexo.md](./Termexo.md)，当前架构边界见
[V0.2 架构说明](./docs/architecture/v0.2.md)。

## 从源码构建

以下要求面向构建 Termexo 的开发者；普通用户使用上方安装包即可。

### 环境要求

macOS 源码构建需要 macOS 12+ 与 Xcode 命令行工具。下方 Windows 专属运行时要求不适用于 Mac 构建。

v0.12.1 已发布 Linux x64 桌面安装包和 npm 分发。依赖安装、`.deb` 打包和真实 WebKit/PTY 冒烟测试见 [Linux 构建与运行验证](docs/linux.md)。

开发本地 Linux 包时，构建 `.deb` 后运行 `npm run npm:stage:linux`、`npm run npm:pack:linux`
生成 Linux 专用测试包；它不同于 npm 上发布的多平台组合包。下方源码工具链要求与 npm 启动器的
Node.js 18.18+ 要求分别适用。

- Windows 10 build 17763（2018 年 10 月）或更高——终端所依赖的伪控制台从这个版本开始才有；
- WebView2 运行时需 Chromium 111 或更高——界面的配色用 `color-mix()` 和 `oklch()` 表达，更旧的
  运行时会直接丢弃这些声明。遇到旧版本时 Termexo 会提示并提供下载入口；Windows 11 自带，安装包
  也会补装；
- Node.js `^22.22.3`、`^24.15.0` 或 `>=26.0.0`；
- 桌面模式需要 Rust stable；Windows 使用 Visual Studio C++ Build Tools，macOS 使用 Xcode 命令行工具；
- 本机已安装至少一个 Agent CLI（也可由 Termexo 安装与升级）。

### 1. 获取代码与安装前端依赖

```sh
git clone https://github.com/gemron/Termexo.git
cd Termexo
npm --prefix apps/desktop-ui install
```

### 2. 运行浏览器预览

```sh
npm run dev
```

打开 <http://127.0.0.1:4200>。浏览器模式使用模拟终端，支持 `help`、`status`、
`git status` 和 `clear`，适合查看界面与开发前端。

### 3. 运行桌面应用

```sh
npm run tauri:dev
```

macOS 开发使用 `npm run tauri:dev:mac`，打包使用 `npm run tauri:build:mac`。[GitHub Actions](docs/releases.md) 也会自动构建两种 Mac 架构并发布 npm 包。

桌面模式使用真实 PTY。若 Claude Code 不在 PATH 中，可以显式指定：

Linux/macOS（Bash）：

```sh
TERMEXO_CLAUDE_PATH="$HOME/.local/bin/claude" npm run tauri:dev
```

Windows（PowerShell）：

```powershell
$env:TERMEXO_CLAUDE_PATH = "C:\path\to\claude.exe"
npm run tauri:dev
```

## 工作方式

```mermaid
flowchart LR
    UI["Angular Desktop UI"]
    IPC["Tauri Commands"]
    PTY["PTY Service"]
    Adapters["Agent Adapters"]
    Hooks["Hooks / Event Pipeline"]
    DB[("SQLite")]
    Vault["Windows Credential Manager / macOS Keychain / Linux Secret Service"]
    Agents["Claude Code / Codex"]

    UI <--> IPC
    IPC --> PTY
    PTY --> Agents
    IPC --> Adapters
    Adapters --> Agents
    Agents --> Hooks
    Hooks --> DB
    IPC <--> DB
    IPC --> Vault
```

- **Angular UI**：Workspace、终端布局、会话中心、设置和 Inspector。
- **Tauri Commands**：前后端 IPC 边界，暴露最小化桌面能力。
- **PTY Service**：创建、输入、调整尺寸和关闭真实终端进程。
- **Agent Adapters**：检测 Claude/Codex 安装、只读扫描会话，并生成原生启动/恢复命令。
- **Hooks Pipeline**：接收 Agent 生命周期事件，去重并映射统一终端状态。
- **SQLite / Credential Manager**：分别保存结构化本地数据和敏感凭据。

## 数据与安全

| 数据                  | 存储位置                   | 处理原则                               |
| --------------------- | -------------------------- | -------------------------------------- |
| Workspace、终端配置   | SQLite                     | 本地持久化                             |
| Claude/Codex 会话索引 | SQLite                     | 从 Agent 原生会话文件只读解析后 Upsert |
| Agent 事件            | JSONL spool + SQLite       | 按 `event_key` 去重                    |
| 模型与 MCP Profile    | SQLite                     | API Key 明文不进入数据库               |
| 提示词资产与交接包    | SQLite                     | 保存前自动清除常见凭据                 |
| API Key               | Windows Credential Manager / macOS Keychain / Linux Secret Service | 前端只能读取 `hasCredential`           |
| Agent 原始会话        | Claude/Codex 数据目录      | 只读，不修改、重命名或删除             |

为兼容早期安装，数据库文件和部分 Tauri 内部标识仍沿用旧标识；这不影响产品名称
与新的 `TERMEXO_*` 环境变量。

## 路线图

| 版本 | 已交付内容 | 状态 |
| --- | --- | --- |
| V0.1–0.5 | 工作空间、真实终端、原生会话恢复、模型配置与会话交接 | 已发布 |
| V0.6 | OpenCode、任务看板与 Agent 确认选项 | 已发布 |
| V0.7 | 自绘窗口、GPU 终端渲染与账号流程改进 | 已发布 |
| V0.8.0–0.8.4 | 手机访问、首次使用引导、输入延迟和手机滚动改进 | 已发布 |
| V0.8.5 | 自带 ConPTY 与 WebView2 启动诊断 | 已发布 |
| V0.8.6 | 屏幕级准确的终端重放与重连稳定性 | 已发布 |
| V0.8.7 | 不会让终端卡死的屏幕解析器 | 已发布 |
| V0.8.8 | 存储面板与可迁移的数据目录 | 已发布 |
| V0.9.0 | 第四个 agent Antigravity 与厂商安装脚本 | 已发布 |
| V0.10.0 | 自建中继与端到端加密的远程访问 | 已发布 |
| V0.10.1 | 手机快捷键、适配输入法的远程页面与保留未保存修改的设置 | 已发布 |
| V0.10.2 | 可靠的 Agent 状态与通知，以及多语言任务看板 | 已发布 |
| V0.10.3 | 多端查看时 Agent 输入框不再出现乱码、Ctrl+点击打开链接与 OpenCode 复制 | 已发布 |
| V0.10.4 | Grok Build、可靠的 Git 变更显示、安静的终端启动与工作区排序 | 已发布 |
| V0.10.5 | 任务看板持久化与快照迁移、轻量快速的 Antigravity 余量查询 | 已发布 |
| V0.10.6 | OpenCode v2 代理稳定生效与 CLI 安装更新 | 已发布 |
| V0.10.7 | 首次使用引导、CLI 状态与可靠的项目创建 | 已发布 |
| V0.10.8 | Agent 状态修正与工作区状态提示 | 已发布 |
| V0.10.9 | 紧凑状态图标、完成确认与准确的分支显示 | 已发布 |
| V0.10.10 | 本地 MCP 操控与五种 Agent 自动接入 | 已发布 |
| V0.10.11 | Agent 状态与启动修复、移动快捷键和更清楚的设置引导 | 已发布 |
| V0.10.12 | 桌面终端响应、Windows 粘贴和 Codex 手机快捷键 | 已发布 |
| V0.10.13 | 代理清理、旧版 OpenCode 扫描、干净标题、可区分的完成态 | 已发布 |
| V0.10.14 | 简化安装与更新、Pi Agent、官方 Antigravity 升级、持续闪动提醒 | 已发布 |
| V0.10.15 | 工作区整理、登录方式、模型目录、活动终端关闭确认 | 已发布 |
| V0.11.0 | 内容预览标签、常用操作、第三方通知、macOS 构建和自动发布 | 已发布 |
| V0.12.1 | 移除内置工作流引擎与运行时，减小包体积 | 已发布 |
| V0.13.0 | 简化模型设置、工作台标签与终端布局操作，新增远程主机 | 已发布 |
| V0.14.0 | 标签下拉、终端工具菜单、跨行文件路径及 Git 分支提交图 | 已发布 |
| V0.15.0 | 应用升级、中国大陆加速、通知布局与窄窗口改进 | 已发布 |
| V0.16.0 | OpenCode / Pi / Grok 多账号隔离、API 自动拉取模型列表与多账号登录切换修复 | 已发布 |
| V0.17.0 | 紧凑提交图、历史分页、提交详情、分支对比和预览布局修复 | 已发布 |
| V0.17.1 | Antigravity 默认状态回传与会话自动恢复、Git 提交 Diff 加载修复 | 已发布 |
| V0.17.2 | 远程终端闪黑修复、任务 MCP 配置与 OpenCode 指令重试 | 已发布 |
| V0.18.0 | 3D 互动悬浮窗、Token 实时遥测、跨 Agent 会话恢复与代理更新支持 | 已发布 |
| V0.18.1 | 悬浮窗 3D 螺旋桨热力阈值与克制余烬效果调优 | 已发布 |
| V0.18.2 | 悬浮窗活动与余量同屏重构、每终端迷你 Token 曲线、贴边缩小及 OpenCode / Grok Build 实时 Token 修复 | 已发布 |
| V0.18.3 | 远程终端防反复初始化与焦点抢占修复、移动端 `/` 斜杠命令提示及右侧工作状态面板恢复 | 已发布 |
| V0.18.4 | Linux 终端输入法重复提交与 `termexo --version` 修复 | 已发布 |
| V0.18.5 | 首次恢复会话选择 Codex、工作区工具开关记忆、Windows 悬浮窗边缘修复 | 已发布 |
| V0.18.6 | Agent 安装与更新实时输出、取消自动超时、支持手动停止与重试 | 已发布 |
| V0.18.7 | Antigravity (`agy`) 断点续传直连下载与实时进度、修复 Windows 更新后关闭自启 | 已发布 |
| V0.19.0 | 四套配色主题、持久化界面字体设置和 Antigravity 会话状态栏 | 已发布 |
| V0.20.0 | Kimi Code CLI 全链路集成、标签栏与终端标题栏视觉焕新及工作区 Agent 图标快捷切换 | 已发布 |
| V0.21.2 | 后台运行、Linux ARM64、Windows npm 升级和原生上下文交接 | 安装包状态见 [Releases](https://github.com/gemron/Termexo/releases) |
| V0.20.1 | 代理鉴权与 npm 代理更新修复、悬浮窗分数 DPI 残影修复，以及融合式选中页签与左右侧栏美化 | 安装包状态见 [Releases](https://github.com/gemron/Termexo/releases) |
| V0.21.3 | 常驻托盘、后台悬浮窗和可配置的关闭窗口行为 | 安装包状态见 [Releases](https://github.com/gemron/Termexo/releases) |
| V0.21.9 | 会话与提示词检索、跨工作区终端切换、批量切换模型，以及从当前终端交接给其他 Agent | [发布说明](docs/releases/v0.21.9.md) |
| V0.24.1 | 桌面端 Codex 终端支持 Ctrl+V 粘贴图片 | [发布说明](docs/releases/v0.24.1.md) |
| V0.25.0 | Git 仓库切换与 AI 操作、常用操作排序、手机终端按需加载、PixPin 截图粘贴 | [发布说明](docs/releases/v0.25.0.md) |
| V0.25.2 | 手机终端恢复时修正文字错位，支持手动刷新，可滚动到终端列表末尾 | [发布说明](docs/releases/v0.25.2.md) |
| V0.31.1 | 内存/崩溃/远程优化、手机布局与宽屏恢复、工作中心与双列启动器改版、每日简报、直接编辑与代码折叠 | [发布说明](docs/releases/v0.31.1.md) |
| V0.31.0 | 全局工作中心、项目记忆、手机主机队列、Issue 交付、实时预览与会话审批 | [发布说明](docs/releases/v0.31.0.md) |
| V0.31.0-beta.1 | 全局 AI 工作中心（`Ctrl+Shift+K`）、跨 Agent 项目记忆与工作现场、Server 手机主机队列、Issue 交付草稿与可分享工作流模板 | [测试版发布说明](docs/releases/v0.31.0-beta.1.md) |
| V0.30.0 | 统一标签与分屏、文件引用、远程只读预览、输入和权限改进、双更新渠道 | [发布说明](docs/releases/v0.30.0.md) |
| V0.29.0 | 浮动与固定项目文件树、Windows 会话恢复与输入修复、Claude 权限选项 | [发布说明](docs/releases/v0.29.0.md) |
| V0.28.1 | 远程访问终端滚动修复、供应商余量多账号路由修复、Agent 随时直添与修改常用操作 | [发布说明](docs/releases/v0.28.1.md) |
| V0.28.0 | 桌面端 SSH 部署远程服务、Windows Codex 自更新自动恢复、Kimi MCP 修复与 Antigravity 任务看板 | [发布说明](docs/releases/v0.28.0.md) |
| V0.27.0 | 通过本机直连或本机 HTTP 代理为远程 Agent 提供网络 | [发布说明](docs/releases/v0.27.0.md) |
| V0.26.1 | 在桌面端 Agent 终端粘贴文件和文件夹路径 | [发布说明](docs/releases/v0.26.1.md) |
| V0.26.0 | 固定常用操作、分批或按需恢复终端、多行粘贴后手动发送 | [发布说明](docs/releases/v0.26.0.md) |
| V0.24.0 | Amp CLI 启动与续聊、任务看板、MCP 自动连接和跨 Agent 交接 | [发布说明](docs/releases/v0.24.0.md) |
| V0.23.1 | 修复 Windows 桌面端豆包语音输入重复上屏 | [发布说明](docs/releases/v0.23.1.md) |
| V0.23.0 | 邮箱通知、终端快捷回复和长提示词交接修复 | [发布说明](docs/releases/v0.23.0.md) |
| V0.22.0 | 无界面服务、自签名 HTTPS 主机和远程安装 Agent | [发布说明](docs/releases/v0.22.0.md) |
| V0.21.8 | Codex 主会话恢复与终端切换器双视图 | 安装包状态见 [Releases](https://github.com/gemron/Termexo/releases) |
| V0.21.7 | 层叠终端切换动画、跟手循环完整预览，以及更新下载代理容错 | 安装包状态见 [Releases](https://github.com/gemron/Termexo/releases) |
| V0.21.6 | 竖排终端切换、键盘操作、标签排序与置顶、Windows 后台窗口恢复 | 安装包状态见 [Releases](https://github.com/gemron/Termexo/releases) |
| V0.21.5 | 终端预览、远程图片上传与退格、跨行链接和悬浮窗贴边改进 | 安装包状态见 [Releases](https://github.com/gemron/Termexo/releases) |
| V1.0 | 稳定性、安全加固与恢复体验 | 规划中 |

进行中的工作见 [Issues](https://github.com/gemron/Termexo/issues)，实际交付内容见
[CHANGELOG.cn.md](CHANGELOG.cn.md)。规划中的工作尚无承诺发布日期。

## 项目结构

```text
Termexo/
├── apps/desktop-ui/       # Angular 桌面界面与浏览器预览
├── src-tauri/             # Rust Core、PTY、Agent、Hooks、数据库与命令
├── docs/architecture/     # 当前版本架构说明
├── docs/images/           # README 截图
└── Termexo.md             # 产品设计与长期路线图
```

## 开发与验证

```sh
npm run build
npm test
npm --prefix apps/desktop-ui ci
cargo test --manifest-path src-tauri/Cargo.toml
npm --prefix apps/desktop-ui run e2e:smoke
npm run tauri:build
```

本地开发服务运行后，可重新生成 README 截图：

```sh
npm run capture:readme
```

## Star History（星标趋势）

<a href="https://www.star-history.com/?repos=gemron%2Ftermexo&amp;type=date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=gemron%2Ftermexo&amp;type=Date&amp;theme=dark" />
    <img src="https://api.star-history.com/svg?repos=gemron%2Ftermexo&amp;type=Date" alt="Termexo 的 GitHub 星标增长曲线" />
  </picture>
</a>

## 参与贡献

从[中文贡献指南](CONTRIBUTING.cn.md)开始，了解如何运行浏览器预览、验证改动和提交 PR。[查看开放的入门任务](https://github.com/gemron/Termexo/issues?q=is%3Aissue%20is%3Aopen%20label%3A%22good%20first%20issue%22)。

## 许可证

本项目基于 [MIT 许可证](LICENSE) 开源。
