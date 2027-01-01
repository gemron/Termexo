const translations = {
  "en": {
    "caseJump": "Watch the 37 missing orders story",
    "caseLabel": "A worked example · 37 missing orders",
    "caseTitle": "Your agent spent 119 minutes waiting for one answer.",
    "caseHook": "At 6 pm you ask why 37 orders are missing from March. A minute later, your agent asks which date counts. The orders were placed in February but paid in March. You see the question at 8.",
    "caseReply": "With email alerts and HTTPS access set up, open the same terminal on your phone. Reply “Use the payment date.” The check continues over dinner.",
    "caseSetup": "Set up phone replies",
    "caseTry": "Find two missing orders",
    "caseCaption": "Illustrative scenario · Music and on-screen text",
    "caseQuestion": "Reply preview · Which date counts?",
    "caseOrdered": "Order date",
    "casePaid": "Payment date",
    "caseOrderedTotals": "Feb 37 · Mar 0",
    "casePaidTotals": "Feb 0 · Mar 37",
    "caseOrderedResult": "March is still short by 37.",
    "casePaidResult": "All 37 counted once in March.",
    "caseExercise": "Try the phone walkthrough",
    "repoStar": "Star on GitHub",
    "repoStarLabel": "Star Termexo on GitHub",
    "caseDesk": "Pass Claude Code’s findings to Codex for a second look. Review the actual changes in Git.",
    "caseServer": "Start the check on an always-on host. Close your browser and the terminal keeps running there.",
    "caseFleet": "Prepare the same code and sample on two connected desktops. Run both exports in parallel and check that each order appears once.",
    "skip": "Skip to content",
    "navWorkbench": "Workbench",
    "navTools": "Try it",
    "navGuide": "User guide",
    "menuLabel": "Menu",
    "eyebrow": "Local-first · Open source",
    "heroLine1": "Your private",
    "heroLine2": "AI engineering team.",
    "heroLead": "One developer, multiple AI agents, shipping continuously from anywhere. Run Claude Code, Codex, Antigravity and five more CLIs side by side with a Global Work Center, project memory, and mobile host queue.",
    "heroDemo": "Try the live demo",
    "heroDownload": "Download Termexo",
    "agentStrip": "Bring your CLI",
    "benchLabel": "Product tour",
    "tourdesk": "Split view",
    "tourhandoff": "Handoff",
    "tourhud": "Floating HUD",
    "demoCaption": "Development build · Sample project with recorded local output.",
    "handoffAlt": "Agent, model and account selectors in Termexo’s session handoff window",
    "handoffCaption": "Live handoff · From Claude Code to Codex in the same project.",
    "hudCaption": "Floating HUD · Sample notifications and activity.",
    "focusArea": "Explore handoff settings",
    "focusAgent": "Agent",
    "focusModel": "Model & account",
    "focusContext": "Context",
    "explainAgent": "Switch from Claude to Codex. Codex starts a new session with the available conversation.",
    "explainModel": "Choose a model and a signed-in account for the receiving CLI, or keep its defaults.",
    "explainContext": "A handoff from a running terminal includes its recent output.",
    "stageReplay": "Reset example",
    "toolsHint": "Open the Codex alert, check the patch, then run the tests from the phone.",
    "gitGuide": "How Git compares changes",
    "stageTabs": "Example terminals",
    "stageProblem": "Uploads fail on a brief disconnect.",
    "stageAnswer": "Updated the retry limit. An upload can now make three attempts.",
    "stageEditing": "Edited",
    "stageNotice": "Go to the Codex terminal",
    "stageWaiting": "Needs a reply",
    "stageBusy": "Running tests",
    "stageDone": "3 tests passed",
    "stageReview": "Review diff",
    "stageHide": "Hide diff",
    "stageQuestion": "Run the upload tests now?",
    "stageControl": "Control",
    "stageRead": "Read only",
    "stageControlLabel": "Allow input in this phone example",
    "stageRun": "Run tests",
    "stageAgain": "Run again",
    "stageSent": "Run the upload tests.",
    "stageMobileLabel": "Remote terminal example",
    "stageConnection": "Connected",
    "stageSee": "Turn on control to reply",
    "stageFinal": "All three tests passed.",
    "stagePatch": "Change the number of upload attempts from 1 to 3.",
    "stageSide": "Session diff",
    "stageInfo": "Local example only. No commands are run.",
    "stagePrivacy": "Your CLI runs on your machine. You choose whether to enable remote access and MCP.",
    "stageMark": "Windows, macOS and Linux installers on GitHub",
    "installPlatform": "Choose your desktop platform",
    "installWindows": "In Assets, choose the EXE installer or the MSI for deployment. Run it and follow the prompts.",
    "installWindowsSpecs": "Windows 10 build 17763 or later · WebView2 Chromium 111+",
    "installMac": "In Assets, choose aarch64 for Apple silicon or x64 for Intel. Open the DMG and drag Termexo into Applications.",
    "installMacSpecs": "macOS 12 or later · Apple silicon or Intel",
    "installLinux": "In Assets, choose amd64 for x64 or arm64 for ARM64. Open the .deb with your package installer.",
    "installLinuxSpecs": "Linux desktop · glibc, GTK 3 and WebKitGTK 4.1",
    "installRelease": "Find installers on GitHub",
    "installNpx": "Or launch with npm",
    "serverDownload": "Download a headless server",
    "serverDescription": "Choose the host’s platform. Each archive includes the browser workbench. Linux builds include systemd and OpenWrt templates.",
    "serverGuide": "Setup and remote Agent installation",
    "serverHashes": "Checksums",
    "installAccountQ": "Do I need a Termexo account?",
    "installAccountA": "No. Open a local terminal straight away. To use an agent, sign in to its CLI or connect your model provider with an API key.",
    "installStartQ": "How do I start my first session?",
    "installStartA": "Choose a project folder for your workspace. In Settings → Install & update, check your CLI. Then select New and choose the agent you want to run.",
    "installGuide": "First session guide",
    "toolsLabel": "Interactive example · Upload retry",
    "toolsTitle": "One fix, three views.",
    "remoteTitle": "Reply from your phone.",
    "remoteIntro": "When an Agent needs input, open the email alert and reply in the same terminal. Use LAN HTTPS or your own HTTPS relay.",
    "relaySetup": "Read the connection guide ↗",
    "solutionsTitle": "Jump to the right terminal.",
    "projectIntro": "Run several CLIs in one project. Click a floating alert to jump straight to the agent waiting for you.",
    "workGuide": "Explore workspaces",
    "localTitle": "Review the patch.",
    "localIntro": "Compare files against Git HEAD when the terminal started. Changes made by other tools in the same worktree show up too.",
    "privacyGuide": "Read about local data",
    "mcpIndex": "Termexo MCP",
    "mcpTitle": "From prompt to output.",
    "mcpLead": "Pick a step to see how a connected AI finds a terminal through Termexo MCP, sends an instruction and reads what the agent returns.",
    "mcpDemoLabel": "Interactive example",
    "mcpDemoSteps": "MCP example steps",
    "mcpConnect": "Connect",
    "mcpConnectBody": "Find a running terminal.",
    "mcpSend": "Send an instruction",
    "mcpSendBody": "Submit input to the selected agent.",
    "mcpRead": "Read the output",
    "mcpReadBody": "See what the terminal returned.",
    "mcpFlowCaption": "Illustrative output. Your results come from a running terminal connected to Termexo.",
    "mcpSetup": "Set up MCP on your computer",
    "mcpStep1Title": "Prepare your workspace",
    "mcpStep1Body": "Open Termexo and a project. Make sure your agent CLI is installed and signed in, and keep Termexo running.",
    "mcpStep2Title": "Enable the connection",
    "mcpStep2Body": "In Settings → AI Control (MCP), enable the local service and automatic connection, choose permissions and Apply. Once the service shows Running, start or restart your agent in Termexo.",
    "mcpStep3Title": "Check it with one sentence",
    "mcpStep3Body": "Paste the read-only check below into your connected agent. A real tool call returning your workspaces and terminals confirms the connection.",
    "mcpCheckLabel": "FIRST, CHECK THE CONNECTION",
    "mcpCheckPrompt": "Use Termexo MCP to list my workspaces and terminals, and tell me which are running. Do not change anything yet.",
    "mcpTryLabel": "THEN, TRY AN EXISTING OPENCODE TERMINAL",
    "mcpTryPrompt": "Use Termexo MCP to find the running OpenCode terminal in my current workspace, send hi, submit Enter and read its reply. If several terminals match, list their names and let me choose.",
    "mcpBoundary": "MCP tools can read and write existing terminals with the permissions you select. Read the output to check how a task finished.",
    "mcpFullGuide": "Open the step-by-step MCP guide →",
    "fleetTitle": "A desk for the whole fleet.",
    "fleetIntro": "When a task spans agents or machines, use the Fleet companion to route mission stages, verify clean-commit checks across nodes, compare agent history, and share portable JSON workflows. Open any worker’s Termexo terminal to see what actually ran.",
    "fleetLink": "Explore Fleet",
    "fleetFilm": "Watch the Fleet film",
    "fleetAlt": "Mission Deck with a sample three-stage workflow and worker route",
    "fleetLibrary": "Browse the Fleet screen archive",
    "fleetTabDeck": "Mission Deck & DAG",
    "fleetTabSwarm": "Sub-Agent Swarm Tree",
    "fleetTabRouting": "L1–L4 Routing Ladder",
    "fleetTabTopology": "Multi-Machine Topology",
    "fleetTabAnalytics": "Ledger & Alerts",
    "fleetFrameBadge": "Zero Black-Box · Real Termexo PTYs",
    "fleetCapDeck": "Mission Composer with one-click templates, live L1–L4 route forecast, and multi-stage DAG pipelines executing inside real Termexo terminals.",
    "installLabel": "Get Termexo",
    "navDaily": "Daily briefing",
    "dailyIndex": "Daily briefing",
    "dailyTitle": "What the agent leads are signaling.",
    "dailyLead": "Every morning we track the people behind Claude Code, Codex, OpenCode and the rest — what they announced, when usage resets land, and what their signals suggest ships next. The briefing itself is in Chinese.",
    "dailyLatest": "Latest issue",
    "dailyRead": "Read today's briefing",
    "dailyArchive": "All issues",
        "cmpIndex": "Compare",
    "cmpTitle": "One AI operates the others.",
    "cmpLead": "Most tools in this category help you run many agent terminals at once — you stay the operator. Termexo's bet is different: one AI drives the other coding agents through local MCP, and you approve from your phone.",
    "cmpWho": "Who operates whom",
    "cmpWhoTermexo": "An AI drives other agents via MCP; you approve",
    "cmpWhoHerdr": "You manage agent terminals",
    "cmpWhoManage": "You manage agents",
    "cmpWhoOrca": "You orchestrate agents",
    "cmpWhoTmux": "You script it yourself",
    "cmpPlatforms": "Platforms",
    "cmpPlatTermexo": "Windows, macOS, Linux (native)",
    "cmpPlatCross": "Cross-platform",
    "cmpPlatOrca": "Cross-platform + iOS/Android apps",
    "cmpPlatConductor": "macOS only",
    "cmpPlatTmux": "Depends on your setup",
    "cmpAgents": "Agents",
    "cmpAgentsTermexo": "Claude Code, Codex, OpenCode, Pi, Grok, Antigravity, Kimi, Amp",
    "cmpAgentsHerdr": "Any terminal agent",
    "cmpAgentsT3": "Mainly Codex / Claude",
    "cmpAgentsOrca": "30+ agents",
    "cmpAgentsConductor": "Mainly Claude Code",
    "cmpAgentsAny": "Any",
    "cmpPhone": "Phone approval",
    "cmpPhoneTermexo": "Yes, through your own relay",
    "cmpPhoneYes": "Yes",
    "cmpPhoneOrca": "Mobile apps",
    "cmpPhoneNo": "No",
    "cmpOpen": "Open source",
    "cmpOpenClosed": "Closed source",
    "cmpAccount": "Account / telemetry",
    "cmpAccountTermexo": "No account, no cloud workspace; data stays on your machine",
    "cmpAccountLocal": "Local",
    "cmpAccountT3": "Telemetry on by default",
    "cmpAccountConductor": "Free local tier + paid cloud",
    "cmpNote": "Honest limits: Termexo's community and ecosystem are much smaller than herdr's or T3 Code's — there is no plugin marketplace yet — and it is built by one developer, so some platform details are still being polished in the open with early users. Termexo checks for updates and fetches model data from models.dev by default; see the privacy notes in the repository.",
"installTitle": "Open your workbench.",
    "installIntro": "Download the desktop app or launch it with npm. Termexo is open source under the MIT license.",
    "copyCommand": "Copy",
    "installer": "Desktop installers",
    "navPrinciples": "Privacy",
    "footerReleases": "Releases",
    "contribute": "Good first issues",
    "siteVisits": "Website visits (PV)",
    "counterNotice": "Third-party counter",
    "copied": "Copied",
    "copyFailed": "Select command to copy",
    "pauseMotion": "Pause motion",
    "resumeMotion": "Enable motion",
    "reducedMotion": "Motion reduced",
    "mcpStop": "Stop example",
    "mcpPlay": "Play example",
    "fleetCapSwarm": "Inspect parent-child sub-agent spawning trees, isolated Git Worktree branches, and real-time depth, concurrency, and budget guardrails.",
    "fleetCapRouting": "Test any natural-language prompt against the live L1–L4 ladder, view slot health and concurrency pips, and toggle tier assignments in one click.",
    "fleetCapTopology": "Hub-and-spoke view of connected Windows, macOS, and Linux Termexo nodes with live load meters, OS tags, and RTT connectivity probes.",
    "fleetCapAnalytics": "Local SQLite execution ledger quantifying L1–L4 routing savings, model/node rankings, and Feishu / WeCom / Slack / WeChat alert channels.",
    "fleetCaption": "Mission Deck · sample project",
    "fullImage": "Enlarge handoff settings",
    "playFilm": "Play",
    "loadingFilm": "Loading…",
    "retryFilm": "Retry",
    "openVideo": "Open video in full size",
    "handoffLabel": "Session handoff",
    "handoffTitle": "Pick up where Claude left off.",
    "handoffIntro": "Claude found the bug. Now ask Codex to write the fix. In Session Center, select the conversation and choose Codex to start a new session with the available context.",
    "previewNote": "Choose Hand off to another Agent in the active terminal menu. The new agent gets the available conversation and recent output, and the original terminal stays open.",
    "watchHandoff": "Watch the handoff",
    "guideSessions": "Session guide",
    "previewCaption": "Handoff settings · Active terminal",
    "zoomImage": "100%",
    "fitImage": "Fit",
    "closeImage": "Close",
    "betaEyebrow": "v0.31.1 Stable · End-to-end developer workflow",
    "betaTitle": "From GitHub Issue to beta release, without losing your place.",
    "betaLead": "Follow an indie developer’s afternoon fixing a real QuickMark issue with follow-up comments across Global Work Center, Project Memory, Mobile Host Queue, Fleet Acceptance, and Portable Workflows.",
    "betaPreviewAlt": "QuickMark interactive walkthrough preview showing Work Center, Issue Delivery, and Mobile Host Queue",
    "betaPreviewCap": "Interactive tour + bilingual 1080p walkthrough (ZH / EN)",
    "betaOpenTour": "Open tour ↗",
    "betaCard1Title": "Global AI Work Center",
    "betaCard1Body": "Press Ctrl+Shift+K to see unread alerts across workspaces. Open a question, approval or failed restore, then return to your split view.",
    "betaCard2Title": "Project Memory & Work Scenes",
    "betaCard2Body": "Capture local project decisions linked to native session excerpts, search transcripts safely, preview before sending to another agent, and restore split scenes.",
    "betaCard3Title": "Server Mobile Host Queue",
    "betaCard3Body": "Queue saved non-interactive checks from your phone with revision preview. Runs survive disconnects and mark restart checkpoints clearly with zero auto-replay.",
    "betaCard4Title": "GitHub Issue Delivery",
    "betaCard4Body": "Import public issues and triage follow-up comments explicitly, fill current Git HEAD with one click, attach passing receipts, and export local beta drafts safely.",
    "betaCard5Title": "Portable Workflows",
    "betaCard5Body": "Export and import sanitized JSON v1 workflow templates across Termexo and Termexo Fleet, starting with the runnable QuickMark bug-fix & beta example.",
    "betaCard6Title": "Fleet Multi-Node Acceptance",
    "betaCard6Body": "Verify clean-commit receipts across Windows, macOS, and Linux nodes, compare historical agent pass rates and spend, and switch Fleet between English and Chinese.",
    "betaWatchCta": "Open QuickMark interactive tour",
    "betaWorkflowStory": "Watch the 36s workflow demo",
    "betaNotesLink": "Read v0.31.1 release notes",
    "betaRepoLink": "Run QuickMark locally on GitHub",
    "betaTryHint": "Install v0.31.1 with npx termexo@latest or choose a desktop installer below."
  },
  "zh": {
    "caseJump": "看短片 · 消失的 37 笔订单",
    "caseLabel": "情景演示 · 消失的 37 笔订单",
    "caseTitle": "你以为 AI 干了两小时，其实它等了你 119 分钟。",
    "caseHook": "18:00，你让 AI 查查 3 月报表为什么少了 37 笔订单。18:01，它就问了你一句“2 月下单，3 月付款，算哪个月？”可你吃完饭回来看到时，已经 20:00 了。",
    "caseReply": "提前配好邮箱通知和 HTTPS 远程访问，点邮件里的「查看并回复」，手机就能进入原来的终端。回一句“按付款时间算”。它接着查，你接着吃。",
    "caseSetup": "设置手机回复",
    "caseTry": "进阶题，找出漏掉的两单",
    "caseCaption": "情景演示 · 画面配有文字和音乐",
    "caseQuestion": "模拟回复 · 这 37 笔按哪天算？",
    "caseOrdered": "按下单时间",
    "casePaid": "按付款时间",
    "caseOrderedTotals": "2 月 37 笔 · 3 月 0 笔",
    "casePaidTotals": "2 月 0 笔 · 3 月 37 笔",
    "caseOrderedResult": "3 月报表仍然少了 37 笔。",
    "casePaidResult": "3 月找回 37 笔，2 月没有重复算。",
    "caseExercise": "跟着教程用手机回复",
    "repoStar": "去 GitHub 加星",
    "repoStarLabel": "去 GitHub 给 Termexo 加星",
    "caseDesk": "让 Claude Code 查报表逻辑，把排查结果交给 Codex 复查，再用 Git 窗口核对改动。",
    "caseServer": "在常开的服务器上启动对账任务。关掉浏览器、合上笔记本，服务器上的终端仍在运行。",
    "caseFleet": "在已连接的两台桌面端备好相同的代码和样本，让 Windows 和 Mac 同时导出报表，核对每笔订单只算一次。",
    "skip": "跳到主要内容",
    "navWorkbench": "工作台",
    "navTools": "互动体验",
    "navGuide": "使用说明",
    "menuLabel": "菜单",
    "eyebrow": "本地优先 · 开源",
    "heroLine1": "你的私人",
    "heroLine2": "AI 研发团队。",
    "heroLead": "一个人，多个 AI，随时随地，持续开发。在本地分屏运行 Claude Code、Codex、Antigravity 等八款编程 Agent，用全局工作中心、项目记忆与手机主机队列协同交付。",
    "heroDemo": "在线体验",
    "heroDownload": "下载 Termexo",
    "agentStrip": "支持的 CLI",
    "benchLabel": "产品实录",
    "tourdesk": "终端分屏",
    "tourhandoff": "会话交接",
    "tourhud": "悬浮窗",
    "demoCaption": "开发版实录 · 示例项目回放本地命令输出。",
    "handoffAlt": "Termexo 会话交接窗口中的 Agent、模型和账号选择器",
    "handoffCaption": "终端交接 · 在同一项目中从 Claude Code 交接给 Codex。",
    "hudCaption": "悬浮状态窗 · 使用示例通知和活动数据。",
    "focusArea": "探索交接设置",
    "focusAgent": "接手 Agent",
    "focusModel": "模型与账号",
    "focusContext": "上下文",
    "explainAgent": "从 Claude 切到 Codex，后者会读入可用的对话记录并新开会话。",
    "explainModel": "给接手的 CLI 指定模型和已登录的账号，也可以保留默认配置。",
    "explainContext": "从当前终端交接时，还会带上最近的终端输出。",
    "stageReplay": "重置示例",
    "toolsHint": "点开 Codex 提醒，核对改动，再从手机发起测试。",
    "gitGuide": "了解 Git 对比方式",
    "stageTabs": "示例终端",
    "stageProblem": "网络闪断时，图片就传不上去了。",
    "stageAnswer": "已调整上传次数。网络闪断后会重试，最多尝试三次。",
    "stageEditing": "已修改",
    "stageNotice": "回到 Codex 终端",
    "stageWaiting": "等待回复",
    "stageBusy": "测试中",
    "stageDone": "3 项测试通过",
    "stageReview": "查看差异",
    "stageHide": "收起差异",
    "stageQuestion": "现在运行上传测试吗？",
    "stageControl": "可控制",
    "stageRead": "只读",
    "stageControlLabel": "允许在示例手机上输入",
    "stageRun": "运行测试",
    "stageAgain": "再跑一次",
    "stageSent": "运行上传测试。",
    "stageMobileLabel": "手机远程终端示例",
    "stageConnection": "已连接",
    "stageSee": "切换为可控制后即可回复",
    "stageFinal": "三项测试全部通过。",
    "stagePatch": "将上传尝试次数从 1 改为 3。",
    "stageSide": "会话差异",
    "stageInfo": "仅为页面示例，不会执行命令。",
    "stagePrivacy": "CLI 在本机运行，远程访问和 MCP 由你选择是否开启。",
    "stageMark": "在 GitHub 上查看 Windows、macOS 和 Linux 安装包",
    "installPlatform": "选择桌面系统",
    "installWindows": "在 Assets 中下载 EXE 安装程序，批量部署可选 MSI。双击安装包，按提示完成安装。",
    "installWindowsSpecs": "Windows 10 内部版本 17763 及以上 · WebView2 Chromium 111+",
    "installMac": "在 Assets 中，Apple 芯片选 aarch64，Intel 芯片选 x64。打开 DMG，将 Termexo 拖入「应用程序」。",
    "installMacSpecs": "macOS 12 及以上 · Apple 芯片或 Intel 处理器",
    "installLinux": "在 Assets 中，x64 选 amd64，ARM64 选 arm64。用系统的安装工具打开 .deb 文件。",
    "installLinuxSpecs": "Linux 图形桌面 · glibc、GTK 3 和 WebKitGTK 4.1",
    "installRelease": "前往 GitHub 下载最新版",
    "installNpx": "或使用 npm 启动",
    "serverDownload": "下载无界面服务端",
    "serverDescription": "按目标主机选择，解压后即可使用内置浏览器工作台。Linux 包附带 systemd 和 OpenWrt 启动模板。",
    "serverGuide": "服务部署与远程安装 Agent",
    "serverHashes": "校验和",
    "installAccountQ": "需要注册 Termexo 账号吗？",
    "installAccountA": "无需注册，打开即可使用本地终端。要使用 Agent，请登录对应的 CLI，或配置模型服务商的 API Key。",
    "installStartQ": "怎么开始第一次会话？",
    "installStartA": "选择项目文件夹创建工作区，在「设置 → 安装与更新」中检查 CLI。点击「新建」，选择要运行的 Agent。",
    "installGuide": "首次使用指南",
    "toolsLabel": "互动示例 · 上传重试",
    "toolsTitle": "一次修复，三种视角。",
    "remoteTitle": "离开电脑，照样能回复。",
    "remoteIntro": "Agent 等待输入时，点开提醒邮件，直接在原终端回复。支持局域网 HTTPS 和自建 HTTPS 中继。",
    "relaySetup": "查看连接步骤 ↗",
    "solutionsTitle": "一键回到对应终端。",
    "projectIntro": "同一项目里可以并行运行多个 CLI。点悬浮窗里的提醒，直接回到等你回复的终端。",
    "workGuide": "了解工作区",
    "localTitle": "看清这一轮改了什么。",
    "localIntro": "对照终端启动时的 Git HEAD 查看差异。同一工作树里其他工具的改动也会显示。",
    "privacyGuide": "了解本地数据",
    "mcpIndex": "Termexo MCP",
    "mcpTitle": "从指令到结果。",
    "mcpLead": "点选任一步，看看接入的 AI 如何通过 Termexo MCP 找到终端、发出指令，再读回 Agent 的实际输出。",
    "mcpDemoLabel": "交互示例",
    "mcpDemoSteps": "MCP 示例步骤",
    "mcpConnect": "找到终端",
    "mcpConnectBody": "在项目中找到正在运行的 Agent。",
    "mcpSend": "发送指令",
    "mcpSendBody": "把指令提交给选中的 Agent。",
    "mcpRead": "读回结果",
    "mcpReadBody": "查看终端实际返回的内容。",
    "mcpFlowCaption": "输出为示意。使用时，回复来自 Termexo 中运行的真实终端。",
    "mcpSetup": "在电脑上配置 MCP",
    "mcpStep1Title": "准备好工作台",
    "mcpStep1Body": "打开 Termexo 和项目，确认 Agent CLI 已安装、已登录，并保持 Termexo 运行。",
    "mcpStep2Title": "打开 MCP 连接",
    "mcpStep2Body": "进入「设置 → AI 操控（MCP）」，开启本地服务和自动接入，选择权限并应用。服务显示「运行中」后，启动或重启 Termexo 里的 Agent。",
    "mcpStep3Title": "用一句话检查连接",
    "mcpStep3Body": "把下面的只读检查发给已接入的 Agent。看到真实工具调用返回你的工作区和终端，就说明接好了。",
    "mcpCheckLabel": "第一次：先确认连接成功",
    "mcpCheckPrompt": "请通过 Termexo MCP 列出我的工作区和终端，告诉我哪些正在运行。先不要修改任何内容。",
    "mcpTryLabel": "然后：操作已有的 OPENCODE 终端",
    "mcpTryPrompt": "请通过 Termexo MCP 找到当前工作区中正在运行的 OpenCode 终端，发送 hi 并提交回车，然后读取它的回复。如果有多个匹配的终端，先列出名称让我选择。",
    "mcpBoundary": "MCP 工具按你选择的权限读写已有终端。可以读回输出，核对任务的实际结果。",
    "mcpFullGuide": "打开 MCP 逐步使用说明 →",
    "fleetTitle": "让整支 Agent 团队协作。",
    "fleetIntro": "当任务需要跨 Agent 或跨设备协作，用配套的 Fleet 编排任务阶段、核对多机同提交验收单、对照历史 Agent 表现，并与 Termexo 共享脱敏工作流模板。点开执行者终端即可查看真实过程。",
    "fleetLink": "了解 Fleet",
    "fleetFilm": "观看 Fleet 短片",
    "fleetAlt": "Fleet Mission Deck 中的三阶段示例任务和执行路由",
    "fleetLibrary": "浏览 Fleet 历史界面",
    "fleetTabDeck": "任务甲板与 DAG",
    "fleetTabSwarm": "子 Agent 蜂群树",
    "fleetTabRouting": "L1–L4 难度天梯",
    "fleetTabTopology": "多机舰队拓扑",
    "fleetTabAnalytics": "效能账本与告警",
    "fleetFrameBadge": "零黑盒 · 真实 Termexo 终端执行",
    "fleetCapDeck": "内置一键场景模板与实时路由预判条，直观编排三段式流水线与多阶段 DAG，点击卡片即可拉出侧滑实时终端抽屉直接对话。",
    "installLabel": "开始使用",
    "navDaily": "简报",
    "dailyIndex": "每日简报",
    "dailyTitle": "各家负责人在释放什么信号。",
    "dailyLead": "每天早晨追踪 Claude Code、Codex、OpenCode 等各家 agent 负责人的公开动态：宣布了什么、用量重置什么时候落地、信号预示接下来发布什么。",
    "dailyLatest": "最新一期",
    "dailyRead": "读今日简报",
    "dailyArchive": "往期归档",
        "cmpIndex": "对比",
    "cmpTitle": "一个 AI 操作其他 AI。",
    "cmpLead": "同类工具大多帮你同时开很多个 Agent 终端，你来操作。Termexo 的路线不同：一个 AI 通过本地 MCP 驱动其他 coding agent，你在手机上审批。",
    "cmpWho": "谁操作谁",
    "cmpWhoTermexo": "AI 通过 MCP 驱动其他 Agent，你审批",
    "cmpWhoHerdr": "你管理 Agent 终端",
    "cmpWhoManage": "你管理 Agent",
    "cmpWhoOrca": "你编排 Agent",
    "cmpWhoTmux": "自己拼脚本",
    "cmpPlatforms": "平台",
    "cmpPlatTermexo": "Windows、macOS、Linux 原生",
    "cmpPlatCross": "跨平台",
    "cmpPlatOrca": "跨平台 + iOS/Android 双端",
    "cmpPlatConductor": "仅 macOS",
    "cmpPlatTmux": "看自己配置",
    "cmpAgents": "Agent",
    "cmpAgentsTermexo": "Claude Code、Codex、OpenCode、Pi、Grok、Antigravity、Kimi、Amp",
    "cmpAgentsHerdr": "以终端为单位，不限 Agent",
    "cmpAgentsT3": "以 Codex / Claude 为主",
    "cmpAgentsOrca": "30+ 个 Agent",
    "cmpAgentsConductor": "以 Claude Code 为主",
    "cmpAgentsAny": "任意",
    "cmpPhone": "手机审批",
    "cmpPhoneTermexo": "有，通过自建中继",
    "cmpPhoneYes": "有",
    "cmpPhoneOrca": "有双端 App",
    "cmpPhoneNo": "无",
    "cmpOpen": "开源",
    "cmpOpenClosed": "闭源",
    "cmpAccount": "账号 / 遥测",
    "cmpAccountTermexo": "无账号、无云工作区，数据留在本机",
    "cmpAccountLocal": "本地",
    "cmpAccountT3": "默认开启遥测",
    "cmpAccountConductor": "免费本地版 + 云端收费",
    "cmpNote": "诚实短板：Termexo 的社区和生态远小于 herdr 与 T3 Code，还没有插件市场；项目由一名开发者维护，平台细节还在和早期用户一起公开打磨。Termexo 默认有更新检查与 models.dev 数据拉取，详见仓库隐私说明。",
"installTitle": "打开你的工作台。",
    "installIntro": "下载安装桌面应用，也可以用 npm 启动。Termexo 以 MIT 许可开源。",
    "copyCommand": "复制",
    "installer": "桌面安装包",
    "navPrinciples": "隐私",
    "footerReleases": "发布版本",
    "contribute": "适合入门的 Issue",
    "siteVisits": "官网累计访问量（PV）",
    "counterNotice": "第三方统计",
    "copied": "已复制",
    "copyFailed": "请选择命令复制",
    "pauseMotion": "暂停动效",
    "resumeMotion": "开启动效",
    "reducedMotion": "已跟随系统减少动效",
    "mcpStop": "停止播放",
    "mcpPlay": "播放示例",
    "fleetCapSwarm": "清晰呈现父子 Agent 派生树、独立 Git Worktree 分支与递归深度 / 并发 / 总派生预算三大安全护栏仪表盘。",
    "fleetCapRouting": "输入任意需求实时测试 L1–L4 命中哪台机器与账号；点击槽位上的档位胶囊即可即时调整分工并查看健康状态。",
    "fleetCapTopology": "星型拓扑统一管理 Windows、macOS、Linux 多台 Termexo，支持局域网 / Tailscale VPN 连通性探测与标签亲和派发。",
    "fleetCapAnalytics": "本地 SQLite 账本量化难度路由节省比例、模型与节点效能排行，支持飞书 / 企微 / Slack Webhook 与 Termexo 微信联动告警。",
    "fleetCaption": "Mission Deck · 示例项目",
    "fullImage": "放大查看交接配置",
    "playFilm": "播放",
    "loadingFilm": "加载中…",
    "retryFilm": "重试",
    "openVideo": "打开原视频",
    "handoffLabel": "会话交接",
    "handoffTitle": "Claude 找到问题，Codex 接着改。",
    "handoffIntro": "在会话中心选中 Claude 的对话，指定 Codex 接手。新会话会带上能读取的上下文，你可以直接讨论修复方案。",
    "previewNote": "在当前终端菜单选择「交接给其他 Agent」。接手的 Agent 能看到可用的对话和最近的终端输出，原终端也会继续保留。",
    "watchHandoff": "播放交接演示",
    "guideSessions": "会话使用指南",
    "previewCaption": "会话交接配置 · 当前终端",
    "zoomImage": "原图",
    "fitImage": "适应",
    "closeImage": "关闭",
    "betaEyebrow": "v0.31.1 正式版 · 完整研发交付闭环",
    "betaTitle": "从一条 GitHub Issue 到测试版发布，全程不丢现场。",
    "betaLead": "跟随独立开发者的一个下午，看 QuickMark 如何用全局工作中心、项目记忆、手机主机队列、Fleet 多机验收与可分享工作流修完带追加评论的 Bug 并准备 Beta。",
    "betaPreviewAlt": "QuickMark 全功能交互导览预览，展示全局工作中心、Issue 交付与手机主机队列",
    "betaPreviewCap": "交互式沙盒 + 中英双语 1080p 有声演示",
    "betaOpenTour": "打开交互导览 ↗",
    "betaCard1Title": "全局 AI 工作中心",
    "betaCard1Body": "按 Ctrl+Shift+K 查看各工作区的未读提醒，跳到需要回答、审批或重试的终端，处理后可返回原来的分屏。",
    "betaCard2Title": "项目记忆与工作现场",
    "betaCard2Body": "在本机记录带原始会话出处的项目决定，支持跨会话正文检索、发送前勾选预览，以及一键保存与恢复当前分屏现场。",
    "betaCard3Title": "Server 手机主机队列",
    "betaCard3Body": "手机远程排队执行已保存的非交互检查，提交前预览命令与 Git 版本；断网继续运行，服务重启清晰标出中断点且绝不自动重放。",
    "betaCard4Title": "GitHub Issue 交付管理",
    "betaCard4Body": "导入公开 Issue 并逐条确认追加评论，一键读取当前 Git HEAD 核验检查回执，在本地生成验证报告、测试版发布说明与回复草稿。",
    "betaCard5Title": "可分享工作流模板",
    "betaCard5Body": "在 Termexo 与 Termexo Fleet 之间导入导出脱敏 JSON v1 工作流模板，内置可本地运行的 QuickMark 修 Bug 发 Beta 示例。",
    "betaCard6Title": "Fleet 多机同提交验收",
    "betaCard6Body": "核对多台节点同一干净提交的验收回执，对照不同 Agent 的历史通过率与耗时实付，并支持 Fleet 界面一键中英切换。",
    "betaWatchCta": "打开 QuickMark 全功能交互导览",
    "betaWorkflowStory": "看 36 秒多 Agent 协作演示",
    "betaNotesLink": "查看 v0.31.1 正式版发布说明",
    "betaRepoLink": "在 GitHub 获取 QuickMark 示例仓库",
    "betaTryHint": "运行 npx termexo@latest 或在下方下载安装包，即可使用 v0.31.1 正式版。"
  }
};

const languageButtons = document.querySelectorAll("[data-lang]");
const translatedElements = document.querySelectorAll("[data-i18n]");
const nav = document.querySelector("[data-nav]");
const menuToggle = document.querySelector("[data-menu-toggle]");
const copyCommandButton = document.querySelector("[data-copy-command]");
const copyCommandLabel = document.querySelector("[data-copy-label]");
let activeLanguage = "en";

function setLanguage(language) {
  const dictionary = translations[language] || translations.en;
  activeLanguage = language in translations ? language : "en";
  document.documentElement.lang = language === "zh" ? "zh-CN" : "en";
  document.querySelectorAll("[data-i18n-alt]").forEach((image) => {
    image.alt = dictionary[image.dataset.i18nAlt];
  });
  document.querySelectorAll("[data-guide-chapter]").forEach((link) => {
    link.href = (activeLanguage === "zh" ? "guide.html#" : "guide.en.html#") + link.dataset.guideChapter;
  });
  document.querySelectorAll("[data-order-lab]").forEach((link) => {
    link.href = "order-audit.html?lang=" + activeLanguage;
  });
  document.querySelectorAll("[data-workflow-story]").forEach((link) => {
    link.href = activeLanguage === "zh" ? "updates/0.31.1/" : "updates/0.31.1/en.html";
  });
  document.querySelectorAll("[data-quickmark-tour]").forEach((link) => {
    link.href = "quickmark.html?lang=" + activeLanguage;
  });
  document.title =
    language === "zh"
      ? "Termexo — 你的私人 AI 研发团队"
      : "Termexo — Your private AI engineering team";

  translatedElements.forEach((element) => {
    const value = dictionary[element.dataset.i18n];
    if (value) element.textContent = value;
    if (element.dataset.i18n === "navGuide") {
      element.setAttribute(
        "href",
        language === "zh" ? "guide.html" : "guide.en.html",
      );
    }
    if (element.dataset.i18n === "mcpFullGuide") {
      element.setAttribute("href", language === "zh" ? "guide.html#ai-control" : "guide.en.html#ai-control");
    }
    if (element.dataset.i18n === "relaySetup") {
      element.setAttribute(
        "href",
        language === "zh" ? "guide.html#remote" : "guide.en.html#remote",
      );
    }
  });

  document.querySelectorAll("[data-i18n-aria]").forEach((element) => {
    const value = dictionary[element.dataset.i18nAria];
    if (value) element.setAttribute("aria-label", value);
  });

  languageButtons.forEach((button) => {
    button.classList.toggle("active", button.dataset.lang === language);
    button.setAttribute(
      "aria-pressed",
      String(button.dataset.lang === language),
    );
  });

  try {
    localStorage.setItem("termexo.website.language", activeLanguage);
  } catch {
    /* Preferences are optional. */
  }
  document.dispatchEvent?.(new Event("languagechange"));
}

languageButtons.forEach((button) => {
  button.addEventListener("click", () => setLanguage(button.dataset.lang));
});

copyCommandButton.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText("npx termexo@latest");
  } catch {
    const range = document.createRange();
    range.selectNodeContents(document.querySelector(".install-command code"));
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    copyCommandLabel.textContent = translations[activeLanguage].copyFailed;
    return;
  }
  copyCommandLabel.textContent = translations[activeLanguage].copied;
  copyCommandButton.classList.add("copied");
  window.setTimeout(() => {
    copyCommandLabel.textContent = translations[activeLanguage].copyCommand;
    copyCommandButton.classList.remove("copied");
  }, 1600);
});

menuToggle.addEventListener("click", () => {
  const open = nav.classList.toggle("open");
  menuToggle.setAttribute("aria-expanded", String(open));
});

nav.querySelectorAll("a").forEach((link) => {
  link.addEventListener("click", () => {
    nav.classList.remove("open");
    menuToggle.setAttribute("aria-expanded", "false");
  });
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && nav.classList.contains("open")) {
    nav.classList.remove("open");
    menuToggle.setAttribute("aria-expanded", "false");
    menuToggle.focus();
  }
});
document.addEventListener("pointerdown", (event) => {
  if (!nav.contains(event.target) && !menuToggle.contains(event.target)) {
    nav.classList.remove("open");
    menuToggle.setAttribute("aria-expanded", "false");
  }
});

document.querySelector("[data-year]").textContent = new Date().getFullYear();
function storedPreference(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}
const preferredLanguage = storedPreference("termexo.website.language");
setLanguage(preferredLanguage === "en" || preferredLanguage === "zh"
  ? preferredLanguage : navigator.language.startsWith("zh") ? "zh" : "en");

const motionPreference = window.matchMedia("(prefers-reduced-motion: reduce)");
const motionToggle = document.querySelector("[data-motion-toggle]");
// Native fragment navigation measures the target during the first paint.
// Keep the dock in its final position when arriving through a shared link.
if (location.hash) document.documentElement.classList.add("skip-intro");
let motionPausedByUser = storedPreference("termexo.website.motionPaused") === "true";
function isMotionPaused() {
  return motionPausedByUser || motionPreference.matches;
}
function updateMotionControl() {
  const paused = isMotionPaused();
  document.documentElement.classList.toggle("motion-paused", paused);
  if (paused) {
    // Resume the ambient light without replaying the opening or a previous wipe.
    document.documentElement.classList.add("skip-intro");
    document.querySelector(".launch-hero").classList.remove("tour-changed");
    document.getAnimations?.().forEach((animation) => animation.cancel());
  }
  motionToggle.setAttribute("aria-pressed", String(paused));
  motionToggle.disabled = motionPreference.matches;
  motionToggle.querySelector(".motion-icon").textContent = paused ? "▷" : "Ⅱ";
  motionToggle.querySelector("[data-motion-label]").textContent = translations[activeLanguage][
    motionPreference.matches ? "reducedMotion" : paused ? "resumeMotion" : "pauseMotion"
  ];
}
motionToggle.addEventListener("click", () => {
  motionPausedByUser = !motionPausedByUser;
  try { localStorage.setItem("termexo.website.motionPaused", String(motionPausedByUser)); } catch { /* optional */ }
  updateMotionControl();
});
document.addEventListener("languagechange", updateMotionControl);
motionPreference.addEventListener("change", updateMotionControl);
updateMotionControl();

const hero = document.querySelector(".launch-hero");
const art = hero.querySelector(".hero-art");
const finePointer = window.matchMedia("(hover: hover) and (pointer: fine)");
let artFrame = 0;
function restArt() {
  cancelAnimationFrame(artFrame);
  artFrame = 0;
  art.style.removeProperty("--lean-x");
  art.style.removeProperty("--lean-y");
}
hero.addEventListener("pointermove", (event) => {
  if (!finePointer.matches || isMotionPaused() || hero.classList.contains("watching") || artFrame) return;
  artFrame = requestAnimationFrame(() => {
    artFrame = 0;
    const bounds = hero.getBoundingClientRect();
    const x = (event.clientX - bounds.left) / bounds.width - 0.5;
    const y = (event.clientY - bounds.top) / bounds.height - 0.5;
    art.style.setProperty("--lean-x", (-3 * y).toFixed(2) + "deg");
    art.style.setProperty("--lean-y", (4 * x).toFixed(2) + "deg");
  });
}, { passive: true });
hero.addEventListener("pointerleave", restArt);
motionPreference.addEventListener("change", restArt);
motionToggle.addEventListener("click", restArt);
if ("IntersectionObserver" in window) {
  const sections = new IntersectionObserver((entries) => {
    for (const entry of entries) entry.target.classList.toggle("offscreen", !entry.isIntersecting);
  });
  sections.observe(hero);
  sections.observe(document.querySelector(".workshop"));
  sections.observe(document.querySelector(".handoff-story"));
  const pauseHiddenFilms = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const film = entry.target;
      if (entry.isIntersecting || film.paused || film === document.pictureInPictureElement) continue;
      // An earlier offscreen notification may arrive after a direct jump to the film.
      const bounds = film.getBoundingClientRect();
      if (!bounds.height || bounds.bottom <= 0 || bounds.top >= innerHeight) film.pause();
    }
  });
  document.querySelectorAll("video").forEach((film) => pauseHiddenFilms.observe(film));
  const enters = new IntersectionObserver((entries, observer) => {
    for (const entry of entries) {
      if (entry.isIntersecting) {
        entry.target.classList.add("arrived");
        observer.unobserve(entry.target);
      }
    }
  }, { threshold: 0.08 });
  document.querySelectorAll(".agent-strip, .handoff-story, .stage-grid, .mcp-demo, .fleet-layout").forEach((element) => enters.observe(element));
}
document.addEventListener("visibilitychange", () => {
  document.documentElement.classList.toggle("page-hidden", document.hidden);
  if (document.hidden) {
    document.querySelectorAll("video").forEach((video) => {
      if (video !== document.pictureInPictureElement) video.pause();
    });
  }
});

// The links also work as a static gallery when JavaScript is unavailable.
const tourList = document.querySelector("[data-tour-tabs]");
const tourTabs = [...tourList.querySelectorAll("[data-tour-tab]")];
const tourPanels = tourTabs.map((tab) => document.getElementById(tab.hash.slice(1)));
tourList.setAttribute("role", "tablist");
let currentTour;
function showTour(index) {
  const next = tourPanels[index];
  if (next === currentTour) return;
  // Keep a poster underneath the reveal. Only the selected player is ever
  // visible or focusable, even if the visitor arrows through tabs rapidly.
  const previousFilm = currentTour?.querySelector("video");
  const screen = next.querySelector(".tour-screen");
  const transition = previousFilm && !isMotionPaused() && !hero.classList.contains("offscreen");
  hero.classList.toggle("tour-changed", Boolean(transition));
  if (transition && !previousFilm.controls) {
    screen.style.setProperty("--outgoing", 'url("' + previousFilm.poster + '")');
  } else {
    screen.style.removeProperty("--outgoing");
  }
  currentTour = next;
  hero.dataset.scene = next.id;
  tourList.style.setProperty("--selected", index);
  tourTabs.forEach((tab, i) => {
    const selected = i === index;
    const panel = tourPanels[i];
    if (!selected) panel.querySelector("video")?.pause();
    tab.setAttribute("aria-selected", String(selected));
    tab.tabIndex = selected ? 0 : -1;
    panel.hidden = !selected;
  });
}
function selectLinkedTour() {
  const target = document.getElementById(location.hash.slice(1));
  const index = tourPanels.findIndex((panel) => panel.contains(target));
  if (index >= 0) {
    showTour(index);
    revealTour();
  }
}
function chooseTour(index, playImmediately = false) {
  showTour(index);
  if (location.protocol !== "file:") history.replaceState(history.state, "", tourTabs[index].hash);
  revealTour(playImmediately);
}
const tourStage = document.getElementById("workbench");
function revealTour(playImmediately = false) {
  const screen = tourStage.getBoundingClientRect();
  const top = document.querySelector("[data-header]").getBoundingClientRect().bottom;
  if (screen.top < top || screen.bottom > window.innerHeight) {
    tourStage.scrollIntoView({
      block: "center",
      behavior: playImmediately || isMotionPaused() ? "instant" : "smooth",
    });
  }
}

// Leave the native player and MP4 link usable if enhancement is unavailable.
function prepareFilm(panel) {
  const video = panel.querySelector("video");
  const button = panel.querySelector(".film-start");
  const label = button.querySelector("[data-i18n]");
  let attempt = 0;
  let timeout;
  let focusPlayer = false;
  function setLabel(key) {
    label.dataset.i18n = key;
    label.textContent = translations[activeLanguage][key];
  }
  function setPoster(failed) {
    attempt++;
    clearTimeout(timeout);
    button.hidden = false;
    button.disabled = false;
    video.controls = false;
    setLabel(failed ? "retryFilm" : "playFilm");
  }
  function start() {
    if (button.disabled) return;
    const current = ++attempt;
    focusPlayer = button.matches(":focus-visible");
    if (!button.hidden) {
      if (label.dataset.i18n === "retryFilm") video.load();
      setLabel("loadingFilm");
      button.disabled = true;
      timeout = window.setTimeout(() => {
        video.pause();
        setPoster(true);
      }, 20000);
    }
    video.play().catch((error) => {
      if (attempt === current) setPoster(error.name !== "AbortError");
    });
  }
  video.addEventListener("playing", () => {
    if (panel === currentTour) hero.classList.remove("tour-changed");
    clearTimeout(timeout);
    video.controls = true;
    button.disabled = false;
    button.hidden = true;
    if (focusPlayer && document.activeElement === document.body) video.focus({ preventScroll: true });
    focusPlayer = false;
  });
  // Chromium can leave play() pending when the single <source> fails.
  video.querySelector("source").addEventListener("error", () => setPoster(true));
  video.addEventListener("error", () => setPoster(true));
  video.addEventListener("ended", () => {
    video.currentTime = 0;
    setPoster(false);
  });
  button.addEventListener("click", start);
  setPoster(false);
  return start;
}
const startFilms = tourPanels.map(prepareFilm);
prepareFilm(document.getElementById("fleet-promo"));
document.querySelectorAll(".order-film").forEach(prepareFilm);
document.querySelector("[data-play-handoff]").addEventListener("click", (event) => {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  const index = tourPanels.findIndex((panel) => panel.id === "session-handoff");
  chooseTour(index, true);
  tourTabs[index].focus({ preventScroll: true });
  startFilms[index]();
});

// The highlight follows the actual controls in the development screenshot.
const handoffGuide = document.querySelector(".handoff-picture");
const focusButtons = handoffGuide.querySelectorAll("[data-focus-part]");
const focusNotes = handoffGuide.querySelectorAll("[data-focus-note]");
function highlightHandoff(part) {
  handoffGuide.dataset.part = part;
  for (const control of focusButtons) {
    control.setAttribute("aria-pressed", String(control.dataset.focusPart === part));
  }
  for (const note of focusNotes) {
    note.setAttribute("aria-hidden", String(note.dataset.focusNote !== part));
  }
}
for (const button of focusButtons) {
  button.addEventListener("click", () => highlightHandoff(button.dataset.focusPart));
}
handoffGuide.querySelector(".handoff-inspector").hidden = false;
highlightHandoff("agent");

const viewer = document.querySelector(".image-viewer");
if (typeof viewer.showModal === "function") {
  const imageScroll = viewer.querySelector(".image-scroll");
  const zoom = viewer.querySelector(".image-zoom");
  function changeZoom(enlarged) {
    imageScroll.classList.toggle("zoomed", enlarged);
    const key = enlarged ? "fitImage" : "zoomImage";
    zoom.dataset.i18n = key;
    zoom.textContent = translations[activeLanguage][key];
    imageScroll.scrollTo(0, 0);
  }
  zoom.addEventListener("click", () => changeZoom(!imageScroll.classList.contains("zoomed")));
  imageScroll.querySelector("img").addEventListener("click", () => {
    if (zoom.offsetWidth) zoom.click();
  });
  document.querySelector("[data-enlarge]").addEventListener("click", (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    viewer.showModal();
    changeZoom(false);
  });
  viewer.addEventListener("click", (event) => {
    if (event.target === viewer) viewer.close();
  });
}

tourTabs.forEach((tab, index) => {
  const panel = tourPanels[index];
  panel.setAttribute("role", "tabpanel");
  tab.setAttribute("role", "tab");
  tab.setAttribute("aria-controls", panel.id);
  tab.addEventListener("click", (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    chooseTour(index);
  });
  tab.addEventListener("keydown", (event) => {
    const next = {ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1}[event.key];
    let target;
    if (next) target = (index + next + tourTabs.length) % tourTabs.length;
    else if (event.key === "Home") target = 0;
    else if (event.key === "End") target = tourTabs.length - 1;
    else if (event.key === " ") target = index;
    else return;
    event.preventDefault();
    chooseTour(target);
    tourTabs[target].focus({ preventScroll: true });
  });
});
selectLinkedTour();
if (!currentTour) showTour(0);
window.addEventListener("hashchange", selectLinkedTour);

const mcpExamples = {
  connect: {
    command: "terminal_list",
    en: ["Find the OpenCode terminal in this workspace.", "✓ demo-web / OpenCode found\n  running · terminal: opencode-1"],
    zh: ["在当前工作区查找 OpenCode 终端。", "✓ 已找到 demo-web / OpenCode\n  运行中 · 终端 opencode-1"],
  },
  send: {
    command: "terminal_write",
    en: ["Ask OpenCode to run the project tests and summarize the result.", "→ Run the tests and summarize the result.\n✓ Submitted to opencode-1"],
    zh: ["请 OpenCode 运行项目测试并总结结果。", "→ 运行测试并总结结果。\n✓ 已将指令提交给 opencode-1"],
  },
  read: {
    command: "terminal_read",
    en: ["Read the latest output from the same terminal.", "✓ 12 tests passed\n  No failing tests. Ready for code review."],
    zh: ["读回同一个终端的最新输出。", "✓ 12 项测试通过\n  所有测试均已通过，可开始代码审查。"],
  },
};
const demo = document.querySelector("[data-mcp-demo]");
const demoSteps = [...demo.querySelectorAll("[data-mcp-step]")];
const demoTerminal = demo.querySelector(".mcp-demo-terminal");
const demoCommand = demo.querySelector("[data-mcp-command]");
const demoInstruction = demo.querySelector("[data-mcp-instruction]");
const demoOutput = demo.querySelector("[data-mcp-output]");
const demoPlayButton = demo.querySelector("[data-mcp-play]");
const demoPlayLabel = demo.querySelector("[data-mcp-play-label]");
const demoInterval = 2_600;
let demoStepIndex = 0;
let demoTransition;
let demoPlaybackTimer;

function showMcpStep() {
  const example = mcpExamples[demoSteps[demoStepIndex].dataset.mcpStep];
  const [instruction, output] = example[activeLanguage];
  demoCommand.textContent = example.command;
  demoInstruction.textContent = instruction;
  demoOutput.textContent = output;
}

function selectMcpStep(index) {
  if (demoStepIndex === index) return;
  demoStepIndex = index;
  demoSteps.forEach((step, index) => step.setAttribute("aria-pressed", String(index === demoStepIndex)));
  showMcpStep();
  demoTransition?.cancel();
  if (!isMotionPaused() && typeof demoTerminal.animate === "function") {
    // Reveal the command in monospace cells, then let the result follow it.
    // The live region receives complete strings only once, even on rapid clicks.
    demoCommand.getAnimations().forEach((animation) => animation.cancel());
    demoCommand.animate(
      [{ clipPath: "inset(0 100% 0 0)" }, { clipPath: "inset(0 0 0 0)" }],
      { duration: 240, easing: "steps(" + demoCommand.textContent.length + ", end)" },
    );
    demoTransition = demoTerminal.animate(
      [
        { clipPath: "inset(0 0 48% 0)" },
        { clipPath: "inset(0 0 44% 0)", offset: 0.36, easing: "ease-out" },
        { clipPath: "inset(0 0 0 0)" },
      ],
      { duration: 520 },
    );
  }
}

function updateDemoPlayLabel() {
  demoPlayLabel.textContent = translations[activeLanguage][demoPlaybackTimer ? "mcpStop" : "mcpPlay"];
}

function stopMcpPlayback() {
  clearTimeout(demoPlaybackTimer);
  demoPlaybackTimer = undefined;
  demo.removeAttribute("data-playing");
  updateDemoPlayLabel();
}

function advanceMcpPlayback() {
  if (demoStepIndex === demoSteps.length - 1) {
    stopMcpPlayback();
    return;
  }
  selectMcpStep(demoStepIndex + 1);
  demoPlaybackTimer = setTimeout(advanceMcpPlayback, demoInterval);
}

demoPlayButton.addEventListener("click", () => {
  if (demoPlaybackTimer) {
    stopMcpPlayback();
    return;
  }
  selectMcpStep(0);
  demo.style.setProperty("--mcp-step-duration", `${demoInterval}ms`);
  demo.setAttribute("data-playing", "");
  demoPlaybackTimer = setTimeout(advanceMcpPlayback, demoInterval);
  updateDemoPlayLabel();
});

demoSteps.forEach((button, index) => {
  button.addEventListener("click", () => {
    stopMcpPlayback();
    selectMcpStep(index);
  });
});
motionToggle.addEventListener("click", () => { if (isMotionPaused()) demoTransition?.cancel(); });
motionPreference.addEventListener("change", () => { if (isMotionPaused()) demoTransition?.cancel(); });
document.addEventListener("visibilitychange", () => { if (document.hidden) stopMcpPlayback(); });
if ("IntersectionObserver" in window) {
  new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting) stopMcpPlayback();
  }).observe(demo);
}
document.addEventListener("languagechange", () => {
  showMcpStep();
  updateDemoPlayLabel();
});
showMcpStep();
updateDemoPlayLabel();

// The Fleet gallery keeps one focusable tab and announces the active screenshot.
const fleetShowcase = document.querySelector("[data-fleet-showcase]");
if (fleetShowcase) {
  const fleetTabs = [...fleetShowcase.querySelectorAll("[data-fleet-tab]")];
  const fleetScreen = fleetShowcase.querySelector("[data-fleet-screen]");
  const fleetCaption = fleetShowcase.querySelector("[data-fleet-caption]");
  const captionKeyByTab = {
    deck: "fleetCapDeck",
    swarm: "fleetCapSwarm",
    routing: "fleetCapRouting",
    topology: "fleetCapTopology",
    analytics: "fleetCapAnalytics",
  };
  let activeFleetTab = "deck";
  let fleetTransition;

  function stopFleetMotion() {
    if (isMotionPaused()) fleetTransition?.cancel();
  }
  motionToggle.addEventListener("click", stopFleetMotion);
  motionPreference.addEventListener("change", stopFleetMotion);

  fleetScreen.addEventListener("load", () => {
    fleetTransition?.cancel();
    if (!isMotionPaused() && typeof fleetScreen.animate === "function") {
      fleetTransition = fleetScreen.animate(
        [{ opacity: 0.72, transform: "scale(1.008)" }, { opacity: 1, transform: "scale(1)" }],
        { duration: 550, easing: "cubic-bezier(.2,.8,.2,1)" },
      );
    }
  });

  const syncFleetCaption = () => {
    const key = captionKeyByTab[activeFleetTab] || "fleetCapDeck";
    fleetCaption.dataset.i18n = key;
    const dict = translations[activeLanguage] || translations.en;
    fleetCaption.textContent = dict[key];
    fleetScreen.alt = dict[key];
  };

  fleetTabs.forEach((btn, index) => {
    btn.tabIndex = btn.getAttribute("aria-selected") === "true" ? 0 : -1;
    btn.addEventListener("click", () => {
      if (activeFleetTab === btn.dataset.fleetTab) return;
      activeFleetTab = btn.dataset.fleetTab || "deck";
      fleetTabs.forEach((other) => {
        const isCurrent = other === btn;
        other.classList.toggle("active", isCurrent);
        other.setAttribute("aria-selected", String(isCurrent));
        other.tabIndex = isCurrent ? 0 : -1;
      });
      if (btn.dataset.fleetImg && fleetScreen) {
        fleetScreen.src = btn.dataset.fleetImg;
      }
      fleetScreen.closest("[role=tabpanel]").setAttribute("aria-labelledby", btn.id);
      syncFleetCaption();
    });
    btn.addEventListener("keydown", (event) => {
      const nextIndex = {
        ArrowRight: (index + 1) % fleetTabs.length,
        ArrowLeft: (index + fleetTabs.length - 1) % fleetTabs.length,
        Home: 0,
        End: fleetTabs.length - 1,
      }[event.key];
      if (nextIndex === undefined) return;
      event.preventDefault();
      fleetTabs[nextIndex].focus();
      fleetTabs[nextIndex].click();
    });
  });

  document.addEventListener("languagechange", syncFleetCaption);
}
