<p align="center">
  <img src="apps/desktop-ui/public/termexo-mark.svg" width="104" alt="Termexo 标志">
</p>

<h1 align="center">Termexo</h1>

<p align="center"><strong>让一个 AI 操控其他编程 Agent</strong></p>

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
  <img alt="Tauri 2" src="https://img.shields.io/badge/Tauri-2-24C8DB?logo=tauri&logoColor=white">
  <img alt="Angular 22" src="https://img.shields.io/badge/Angular-22-DD0031?logo=angular">
</p>

<p align="center">
  <a href="https://www.termexo.com">官方网站</a> ·
  <a href="https://www.termexo.com/demo/">免安装在线体验</a> ·
  <a href="https://www.termexo.com/#demo-highlights">亮点功能演示</a> ·
  <a href="./CONTRIBUTING.cn.md">参与贡献</a> ·
  <a href="https://github.com/gemron/Termexo/releases/latest">下载安装</a> ·
  <a href="https://www.npmjs.com/package/termexo">npm</a>
</p>

<p>
  <img src="website/assets/agent-claude.svg" alt="Claude Code" title="Claude Code" width="26" height="26">&nbsp;&nbsp;
  <img src="website/assets/agent-codex.svg" alt="Codex CLI" title="Codex CLI" width="26" height="26">&nbsp;&nbsp;
  <img src="website/assets/agent-opencode.svg" alt="OpenCode" title="OpenCode" width="26" height="26">&nbsp;&nbsp;
  <img src="website/assets/agent-antigravity.svg" alt="Antigravity" title="Antigravity" width="26" height="26">&nbsp;&nbsp;
  <img src="website/assets/agent-grok.svg" alt="Grok Build" title="Grok Build" width="26" height="26">
  <img src="website/assets/agent-pi.svg" alt="Pi Agent" title="Pi Agent" width="26" height="26">
</p>

打开[在线工作台](https://www.termexo.com/demo/)，点进示例终端，输入 `help` 并回车，再试试 `git status`。这两个命令都会返回模拟输出。

**让 AI 通过 MCP 操控 Claude Code、Codex、OpenCode、Pi Agent、Grok Build 和 Antigravity 的终端。**

对一个已连接的 AI 说一句话，它就能通过 Termexo 找到另一个 Agent 的终端，发送提示词、提交回车，再读回实际回复。你可以随时在同一个 Windows、macOS 或 Linux 工作台查看过程、接手操作，集中查看执行、等待确认和完成状态。

六种 Agent 都在本机真实终端运行。Termexo 还按项目组织工作区、恢复原生会话；需要离开电脑时，可通过自建中继、可信局域网或 VPN 从手机接回同一个工作台。

[![Termexo v0.10.6 中的两个真实 Antigravity 会话](website/assets/termexo-workbench-demo.png)](https://www.termexo.com/#workbench-demo)

*点击观看 30 秒 v0.10.6 真实桌面录屏：查看完成提醒、返回对应会话、回复后继续执行，再并排查看两个 Antigravity 会话的结果。附中英字幕，已剪去等待片段。*

**[下载 Windows / macOS / Linux 安装包](https://github.com/gemron/Termexo/releases/latest)** · [观看演示](https://www.termexo.com/#workbench-demo) · [观看 3D 悬浮窗宣传片](https://www.termexo.com/#floating-hud-promo) · [首次试用反馈](https://github.com/gemron/Termexo/issues/new?template=first-use.yml)

### 看见哪个编程 Agent 在等你

让 Claude Code 和 Codex 各跑一个任务，再从「工作状态」打开悬浮窗。即使在其他窗口写代码，也能查看正在运行的 Agent、Token 用量和通知。点击通知可回到对应终端。

[![Termexo v0.18.2 3D 透明桌面悬浮窗宣传片](website/assets/termexo-floating-hud-promo-cover.png)](https://www.termexo.com/#floating-hud-promo)

*29 秒[悬浮窗演示](https://www.termexo.com/#floating-hud-promo)展示 v0.18.2 预览中的额度视图、每终端用量曲线和贴边缩小。基础悬浮窗已可在[稳定版](https://github.com/gemron/Termexo/releases/latest)试用。*

| 让 AI 操作其他 Agent | 知道谁在等你 | 手机上接着操作 |
| --- | --- | --- |
| 通过 MCP 找到终端、发指令、提交并读回回复。 | 按项目并排查看真实终端，区分运行中、等待输入和等待审批。 | 通过自建中继跨网络连接，也支持可信局域网或 VPN。 |

## 解决什么问题

同时使用多个 AI 编程工具时，你常常要在窗口之间发需求、查进度、复制回复。Termexo 的本地 MCP 让已连接的 AI 接手这些终端操作；工作区、任务看板和状态提醒帮助你跟踪过程，原生会话恢复与交接包接续任务，手机远程访问让你离开电脑后也能继续。

<picture>
  <source media="(max-width: 600px)" srcset="website/assets/termexo-workflow-zh-mobile.svg">
  <img src="website/assets/termexo-workflow-zh.svg" alt="Termexo 工作流程：项目与任务进入本地工作台，统一管理 Agent、模型和会话，通过可选远程连接跨设备继续操作">
</picture>

## 个人与企业的使用场景

| 场景 | 个人开发者 | 企业研发团队成员 | Termexo 的解决方式 |
| --- | --- | --- | --- |
| 多项目并行 | 同时维护主业项目、个人产品和开源仓库 | 按业务项目组织各自的开发现场 | 工作区集中管理项目目录、终端、布局和配置，减少来回切换。 |
| 多 Agent 分工与进度跟踪 | 分别让 Agent 写功能、补测试、审查代码 | 由工程师分配任务、查看进度并确认结果 | 并排终端、任务看板、运行状态和等待确认提醒，减少反复查看输出。 |
| 中断后继续与任务交接 | 隔天恢复会话，或换一个 Agent 接着做 | 整理目标、进度和下一步，辅助工程师之间的任务交接 | 搜索并恢复支持的原生会话，使用交接包传递任务背景。 |
| 长任务与远程操作 | 外出后用手机看进度、回复确认、发送指令 | 任务留在研发电脑运行，通过受控入口远程接入 | 自建中继或可信局域网 / VPN，连接同一个运行中的终端；宿主电脑需保持运行。 |
| 多模型与账号配置 | 管理订阅和 API 配置，按任务选择模型 | 管理不同供应商、兼容网关和网络环境的配置 | 模型、账号和网络 Profile 集中管理，查看支持的供应商余量。 |
| 自主管理开发环境 | 项目与 Agent 运行在自己的电脑，自建远程入口 | 在企业控制的研发环境中运行工作台，自行管理中继 | 本地保存工作台状态，按需启用远程访问；模型请求的去向由 Agent 和模型服务配置决定。 |

**当前能力与规划：** 上述场景以个人和团队成员使用各自的工作台为基础，由人分配任务和处理确认；多人共享、细粒度权限、统一审计及更完整的自动编排属于[长期产品规划](Termexo.md)，尚不是现成的企业管理平台能力。

## 在 Windows、macOS 或 Linux 上开始使用

1. **[下载最新稳定版](https://github.com/gemron/Termexo/releases/latest)**。Windows 选择 EXE/MSI，Mac 按芯片选择 Apple Silicon（`aarch64`）或 Intel（`x64`）的 DMG，Linux 按架构选择 x64（`amd64`）或 ARM64（`arm64`）的 Debian 安装包。无需 Rust 或编译工具。
2. 打开 Termexo，为本机项目目录创建工作区。
3. 在工作区中新建终端，选择已安装的 Agent；若尚未安装，可在设置中查看检测结果并安装 CLI。
4. 运行一个任务，查看终端标签和右侧面板的状态；手机访问可在本地流程跑通后按需启用。

已安装 Node.js 18.18+？也可以直接运行：

```sh
npx termexo@latest
```

也可以从 [GitHub Packages](packages/termexo/README.md#github-packages) 安装 `@gemron/termexo`，需要登录 GitHub npm 注册表。

Windows 需要 Windows 10 build 17763+ 与 WebView2 Chromium 111+。Mac 需要 macOS 12+，支持 Apple Silicon 与 Intel。Linux 支持 x64 和 ARM64，需要 glibc、GTK 3、WebKitGTK 4.1 和图形桌面会话。同一个 npm 包包含五种构建，启动时在本地选择对应应用。

Mac 会缓存完整应用并通过系统启动。Linux 用户需要先安装系统库，保存 API Key 还需要已解锁的 Secret Service 钥匙环。Ubuntu 安装命令与平台要求见 [npm 安装说明](packages/termexo/README.md#linux-system-libraries)。Alpine/musl 需要从源码构建。

Windows 正式签名仍在等待 SignPath 审核；Mac 使用 ad-hoc 临时签名，尚未公证，首次打开可能需要在“隐私与安全性”中允许运行。Mac 的更多界面流程仍需实机验证。
使用 Agent 需安装相应 CLI 并配置模型服务；Termexo 不包含模型订阅。
**MIT 开源，无需注册 Termexo 账号。**

## 让一个 AI 操控另一个：三步开始

MCP 是 AI 与 Termexo 之间的连接。**你用日常语言提出要求，不用记工具名，也不用写代码。** 先安装并登录要用的 Agent CLI，然后：

1. 打开「设置 → AI 操控（MCP）」，启用本地服务，保留自动连接，开启终端权限；要创建和执行任务时再开启任务权限。点击「应用」，确认显示「运行中」。
2. 在 Termexo 新开或重新启动一个 Agent 终端。Claude Code、Codex、OpenCode、Pi Agent、Grok Build 和 Antigravity CLI 都支持自动接入，无需复制地址、令牌或配置文件。
3. 把下面这句话发给 **AI 终端**，确认它返回你电脑上的实际工作区和终端：

> 请通过 Termexo MCP 列出我的工作区和终端，告诉我哪些正在运行。先不要修改任何内容。

![Termexo MCP：查找终端、发送指令、提交回车、读取结果](website/assets/termexo-mcp-control-flow-v0.10.11.png)

*按已实现工具绘制的操作流程，非软件截图。使用期间保持 Termexo 桌面运行。*

第一次可以先在 Termexo 打开一个 OpenCode 终端，再对已连接的 AI 说：

> 请通过 Termexo MCP 找到当前工作区中正在运行的 OpenCode 终端，发送 hi 并提交回车，然后读取它的回复。如果有多个匹配的终端，先列出名称让我选择。

通过后，再试一个项目任务：

> 请通过 Termexo MCP，在当前项目创建一个 Claude Code 任务，标题是“梳理项目结构”。使用已配置的默认模型，先只阅读项目，说明主要目录、运行方法和测试入口，不修改文件。启动后查看终端，确认提示词已提交，再把实际输出整理给我。

**已有终端的交互适用于六种 Agent；任务看板执行支持 Claude Code、Codex、OpenCode、Pi Agent 和 Grok Build。** Antigravity 请先在工作台中启动，再通过 MCP 操作它的终端。普通终端创建工具创建的是 Shell。

“已发送”和“已启动”都不代表任务完成，要继续读取输出、查看任务状态，并按任务需要检查代码和测试结果。MCP 默认关闭，仅供本机使用；它与手机远程访问独立，Agent 自身的工具审批仍生效。

[完整 MCP 使用说明与排查](./docs/mcp-server.md) · [在线图文指南](https://www.termexo.com/guide.html#ai-control)

## 用 Termexo Fleet 跨机器编排任务

如果你希望统一编排**一台或多台 Termexo**，实现按 `L1–L4` 任务难度自动选择账号与模型、让父 Agent 在独立 Git Worktree 中自主派生子 Agent、限流自动容灾升档，并用本地账本量化节省比例与推送飞书/微信告警——欢迎体验独立配套应用 **[Termexo Fleet](https://github.com/gemron/Termexo-Fleet)**。所有执行依然全程透明运行在 Termexo 真实终端中，零黑盒。

[![Termexo Fleet 任务指挥甲板](website/assets/fleet-mission-deck.png)](https://www.termexo.com/#fleet)

**[下载 Fleet（Windows、macOS 或 Linux）](https://github.com/gemron/Termexo-Fleet/releases/latest)** · [观看 45 秒演示](https://www.termexo.com/#fleet-promo) · [Termexo Fleet 仓库](https://github.com/gemron/Termexo-Fleet)

## 通过自建中继，从电脑接到手机

1. 在电脑上打开项目，启动 Claude Code、Codex、OpenCode、Pi Agent、Antigravity 或 Grok Build。
2. 按 **[termexo-relay 文档](https://github.com/gemron/termexo-relay)** 部署双方可达的 HTTPS 中继，或使用管理员提供的入口。
3. 在「设置 → 远程访问」中启用访问、填写中继地址，使用注册码或中继账号登记设备。
4. 手机打开生成的中继访问链接或扫描二维码，按提示完成中继登录和桌面访问令牌校验，接回原来的终端。

桌面主动建立出站隧道，无需公网 IP 或路由器端口映射。**电脑需保持开机、Termexo 运行并连接中继。** 同一可信局域网或受控 VPN 内，也可直接连接桌面地址。

中继登录与桌面访问令牌独立校验；v2 会话握手后使用 AES-256-GCM 加密会话帧，中继转发加密的终端会话。中继服务支持 Linux、macOS、Windows 的 x64 / arm64 和容器部署；Termexo 桌面版提供 Windows x64、macOS Apple Silicon / Intel 和 Linux x64 / ARM64 安装包。只读远程链接允许查看工作台，不允许发送终端输入或修改设置。

[![Termexo 手机工作台](website/assets/termexo-phone.png)](https://www.termexo.com/guide.html#remote)

上图展示手机界面，完整设置步骤见 **[手机连接指南](https://www.termexo.com/guide.html#remote)**。
远程访问默认关闭。中继浏览器入口需使用 HTTPS；桌面直连默认使用自签名 HTTPS。请保管好令牌和二维码；关闭 Termexo 或停止电脑会结束运行中的进程。

## 最新版本

**[最新稳定版和安装包](https://github.com/gemron/Termexo/releases/latest)**。查看 [v0.21.8 发布说明](docs/releases/v0.21.8.md)，了解 Codex 会话恢复与终端切换器的层叠、分栏视图。
[完整更新记录](CHANGELOG.cn.md)。

如果 Termexo 帮到了你，欢迎 **给仓库点一个 Star**，帮助更多开发者发现它。
遇到问题请 [提交 Issue](https://github.com/gemron/Termexo/issues)，附上操作系统、芯片架构和复现步骤。

第一次试用？欢迎 [告诉我们是否顺利、卡在了哪一步](https://github.com/gemron/Termexo/issues/new?template=first-use.yml)，简单描述即可。

<details>
<summary><strong>更多功能与截图</strong></summary>


## 现在已经能做什么

<table>
  <tr>
    <td width="50%" valign="top">
      <strong>六个 Agent，一块屏幕。</strong><br><br>
      Claude Code、Codex、OpenCode、Pi Agent、Antigravity 和 Grok Build 可以并排跑在真实 PTY 终端里，想开多少开多少，再选择当前
      要显示的终端，排成 1–6 行/列的自定义网格。标签支持拖拽排序和中键关闭，工作台支持键盘
      快捷键。每个工作空间都会记住目录、标签、布局、模型和主题。
      <br><br>
      <a href="https://www.termexo.com/#workbench-demo"><img src="website/assets/termexo-workbench-demo.png" alt="Termexo v0.10.6 中的两个真实 Antigravity 会话"></a>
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
      跨项目、账号、分支和模型搜索本机 Claude Code/Codex/OpenCode/Pi/Antigravity/Grok Build 会话。Termexo 调用 CLI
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
      Git 视图跟随当前终端，以该终端启动时的 HEAD 为基线：它动过哪些文件、提交了哪些内容，
      任意一个都能看单栏或双栏 Diff。停留在这个视图时会持续读取仓库，不用手动刷新；离开再
      回来，还是原来那个文件、原来那种布局。
      <br><br>
      <a href="website/assets/termexo-git.png"><img src="website/assets/termexo-git.png" alt="Termexo 当前终端的 Git 图谱与会话 Diff"></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <strong>把一条任务直接跑成 Agent。</strong><br><br>
      任务看板按项目管理任务，带优先级和验收标准。把任务交给 Claude Code、Codex、OpenCode 或 Grok Build，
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
| 多终端工作台       | 不限终端数量、指定窗口显示、1–6 行列网格、终端/工作区最大化；桌面端启动真实 PTY   |
| 内容预览 | 多个文件、图片或网站标签，宽度可调；代码高亮保留原始行与空格，支持 MCP 打开 |
| 常用操作 | 同一窗口识别、全选、逐项编辑、自动去重，并从固定底部入口确认 |
| 第三方通知 | 顶部总开关与带时间、会话信息的消息；桌面微信通知仅限 Windows |
| Agent 检测         | 在 Windows / macOS 上检测 Claude Code、Codex、OpenCode、Pi Agent、Antigravity 与 Grok Build 的可执行文件、版本与健康状态 |
| 新建 Agent 会话    | 按目录启动 Claude/Codex/OpenCode/Pi/Antigravity/Grok Build，并选择对应 CLI 可用的账号、模型和确认选项 |
| Agent 会话中心     | 只读发现 Claude/Codex/OpenCode/Pi/Antigravity/Grok Build 会话，支持搜索、Workspace 过滤、原生恢复，以及接管 CLI 仍持有的 Claude 后台会话 |
| Agent 状态识别     | 为每个终端生成隔离 Hooks 设置，识别思考、工具调用、权限确认、用户输入和完成状态   |
| MCP 操控 Agent     | 六种 Agent 自动接入本地 MCP；让已连接的 AI 查询真实终端、发送提示词或控制按键并读取输出，任务工具支持 Claude Code、Codex、OpenCode、Pi Agent 和 Grok Build |
| 模型与 MCP Profile | 管理模型、Endpoint、API Key 与 MCP 配置；Claude CLI 可切换 Anthropic 兼容后端     |
| 网络与 npm Profile | 按全局/Workspace 管理 HTTP/HTTPS/SOCKS 与 npm 配置，测试连通性并在启动时注入      |
| 多账号管理         | 管理多个隔离 Claude 与 ChatGPT/Codex 登录、默认账号、认证状态和启动时选择         |
| CLI 生命周期管理   | 选择 Agent 后一键安装或检查更新，自动选择安装方式、验证结果；缺少运行环境和下载失败时提供下一步指引，指定版本与日志收进高级选项 |
| 余量查询           | 显示支持的供应商报告的额度，包括 Grok Build 免费额度已用尽状态；未知百分比保持不可用 |
| 任务看板           | 按项目管理任务，带优先级与验收标准；可将一条任务跑成 Claude/Codex/OpenCode/Pi/Grok Build 终端，并从待办跟踪到执行中、已完成、已验收 |
| 提示词资产         | 按终端恢复实时草稿；搜索、收藏、置顶、删除和复用已提交提示词                     |
| 会话交接           | 生成带脱敏和 Token 预算的 Git/任务包；导入导出文档并交给另一个 Agent 继续         |
| Git Graph 与 Diff  | 展示当前终端的分支、提交拓扑和启动后的代码变更，支持单栏或双栏 Diff              |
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
- Windows 和 macOS 构建均支持六类 Agent 的检测与启动，并从会话中心寻找和恢复原生会话。macOS 各 Agent 的运行验证范围不同，已知限制见发布说明。各 CLI 提供的状态事件与启动选项不同；兼容供应商模型切换目前适用于 Claude 终端。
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
