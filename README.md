<p align="center">
  <img src="./src-tauri/icons/icon.png" width="104" height="104" alt="Termexo logo">
</p>

<h1 align="center">Termexo</h1>

<p align="center"><strong>One AI operates your other coding agents.</strong></p>

<p align="center">
  <strong>English</strong> · <a href="./README.cn.md">简体中文</a>
</p>

<p align="center">
  <a href="https://github.com/gemron/Termexo/actions/workflows/release.yml"><img alt="Release build status" src="https://github.com/gemron/Termexo/actions/workflows/release.yml/badge.svg?event=push"></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/github/license/gemron/Termexo"></a>
  <a href="https://github.com/gemron/Termexo/releases/latest"><img alt="Latest stable release" src="https://img.shields.io/github/v/release/gemron/Termexo?label=stable%20release&amp;color=58c7a0"></a>
  <img alt="Windows" src="https://img.shields.io/badge/platform-Windows-0078D4?logo=windows">
  <img alt="macOS" src="https://img.shields.io/badge/platform-macOS-222222?logo=apple">
  <img alt="Linux" src="https://img.shields.io/badge/platform-Linux-FCC624?logo=linux&logoColor=black">
</p>

<p align="center">
  <a href="https://www.termexo.com/demo/"><strong>Try the workbench</strong></a> ·
  <a href="https://www.termexo.com/">Website</a> ·
  <a href="https://www.termexo.com/#workbench-demo">Watch the tour</a> ·
  <a href="https://github.com/gemron/Termexo/releases/latest">Download</a> ·
  <a href="https://www.termexo.com/guide.en.html">User guide</a> ·
  <a href="./CONTRIBUTING.md">Contribute</a>
</p>

Termexo is a local-first workbench for Claude Code, Codex, OpenCode, Pi Agent, Grok Build, Antigravity, Kimi Code CLI, and Amp CLI on Windows, macOS, and Linux. Each agent gets a terminal in your project; you see who is waiting for you, answer from your phone, and let one agent hand work to another through a local MCP server.

```sh
npx termexo@latest
```

No Termexo account. No cloud workspace. Your projects, terminals, and session history stay on your machine — [how Termexo handles your data](./docs/privacy.md).

One developer, multiple AI agents, shipping continuously from anywhere. Let Claude Code implement a change while Codex reviews the diff beside it. Read its output, answer a question, open the **Global AI Work Center (`Ctrl+Shift+K`)** to jump straight to whichever agent needs you, capture cross-agent project memory, or use local MCP to ask one agent to give another a task.

[![Switch between coding agent terminals in a Termexo workspace. Select to watch the tour.](website/assets/workspace-tour.webp)](https://www.termexo.com/#workbench-demo)

*The 16-second workbench tour follows Claude Code and Codex in a split workspace. On the homepage you can also select a close-up of the handoff or watch the floating HUD in action.*

**Explore v0.31.1 with QuickMark.** [Watch the QuickMark interactive tour & 1080p walkthrough](https://www.termexo.com/quickmark.html) or [run the zero-dependency QuickMark repo locally](./examples/quickmark/) to see Global Work Center, Project Memory, Mobile Host Queue, GitHub Issue Delivery, and Portable Workflows working together.

**Would you trust two reports that both say 37?** [Find the two missing orders in your browser](https://www.termexo.com/order-audit.html?lang=en) or [run the checks in two terminals](./examples/order-audit/). See how to answer the agent from your phone in this [44-second walkthrough](https://www.termexo.com/#orders).

- [Try a fix across devices](https://www.termexo.com/#capabilities). Open the Codex alert, check the Git diff and run the tests from the on-screen phone. The example runs entirely in your browser.
- [Open the browser demo](https://www.termexo.com/demo/). Click a sample terminal, run `git status` to see simulated output, then switch tabs.

### When several agents are at work

- **One Work Center across every project (`Ctrl+Shift+K`).** See agents waiting for input, approval requests, failures, and tasks awaiting review across every workspace. Filter by project, agent, or status, search with `/`, jump straight to the target terminal, and return with your split layout, focus, and reading line intact. [Work Center guide](./docs/work-center.md)
- **Keep project decisions across agents.** Save local project decisions linked to their original conversation excerpts, search local transcripts across sessions, preview selected notes before sending to another agent, and save/restore split work scenes. [End-to-end guide](./docs/roadmap-validation.md)
- **Check the approval mode.** The terminal shield shows the saved **Launch** setting separately from the last mode reported by Claude Code, Codex CLI or Grok Build. In Claude, `Shift+Tab` changes the running session only. A question mark means the mode came from the terminal screen and Claude has yet to confirm it. To restore the saved setting, wait for the task to finish and choose **Reapply** from the shield to restart and resume the session. The global default applies to new sessions.
- **Hand a conversation to another agent.** Open the handoff from the current terminal or Session Center, choose the receiving CLI and model, and continue with the available context. The source terminal stays open. [Watch Claude Code hand off to Codex](https://www.termexo.com/#session-handoff)
- **See which terminal needs you.** Open the floating HUD from **Work status**. While you edit, it shows which agent needs input or approval. Select a notice to return to that terminal. [Watch the HUD tour](https://www.termexo.com/#floating-hud-promo)
- **Reply and queue checks from your phone.** Leave Termexo or Termexo Server running and reconnect through your own relay, a trusted LAN, or a VPN. Queue saved non-interactive checks that keep running after you disconnect, with clear restart checkpoints and no automatic replay. [Phone setup guide](https://www.termexo.com/guide.en.html#remote)
- **Track GitHub Issues to release drafts & share workflows.** Import public GitHub Issues (with follow-up comment triage), load the current Git HEAD with one click, attach passing verification receipts, generate local Markdown beta release notes & replies without auto-publishing, and share sanitized JSON workflow templates with Fleet. [QuickMark example](./examples/quickmark/)
- **Route tasks across machines.** Termexo Fleet, a separate companion app, matches task difficulty to accounts and models on connected nodes, verifies multi-node clean-commit acceptance receipts, compares agent history, and opens the corresponding Termexo terminal to follow execution. [Explore Fleet](https://www.termexo.com/#fleet)

<details>
<summary>See more use cases for individuals and teams</summary>

| Scenario | Individual developers | Enterprise team members | How Termexo helps |
| --- | --- | --- | --- |
| Multiple projects | Maintain work projects, a side product, and open-source repositories | Organize each business project's development environment | Workspaces group project folders, terminals, layouts, and configuration, reducing window switching. |
| Agent task allocation and progress | Assign agents to implementation, tests, and code review | Engineers assign tasks, follow progress, and approve results | Side-by-side terminals, a task board, status indicators, and approval reminders reduce repeated output checks. |
| Resuming and handing off work | Resume yesterday's session or continue with another agent | Summarize goals, progress, and next steps to help another engineer take over | Search and resume supported native sessions; carry task context in a handoff package. |
| Long tasks and remote access | Check progress, answer approvals, and send instructions from your phone | Leave tasks running on a development PC and reconnect through a controlled entry point | A self-hosted relay or trusted LAN / VPN connects to the same running terminal; the host PC must stay on. |
| Models and account configuration | Manage subscriptions and API profiles; choose a model for each task | Manage providers, compatible gateways, and network configuration | Model, account, and network profiles in one place, with quota visibility for supported providers. |
| Control over the development environment | Run projects and agents on your own PC and host your own remote entry point | Run the workbench in an environment controlled by your organization and manage your relay | Workbench state stays local and remote access is optional; agent and model configuration determines where model requests go. |

**Available today and planned:** These scenarios center on individuals and team members operating their own workbenches, with people assigning tasks and handling approvals. Shared workspaces, granular permissions, centralized audit, and broader automatic orchestration are part of the [long-term product direction](Termexo.md), not a ready-made enterprise administration platform.

</details>

### Everyday controls

- **Switch and close tabs.** Use `Ctrl+Tab` and `Ctrl+Shift+Tab` to move between tabs, and `Ctrl+Shift+X` to close the current tab. Toggle the left and right sidebars with `Ctrl+Shift+B` and `Ctrl+Shift+E`. In **Settings → Keyboard shortcuts**, click a binding to change it or press `Esc` to cancel.
- **Edit Markdown with a live preview.** Open a writable Markdown file in the main desktop window and choose **Edit and preview**. The panes sit side by side on wide screens and stack on narrow screens. Switching views keeps your draft. Save with `Ctrl+S` or `⌘+S`.
- **See files your agent just changed.** In **Settings → Workbench**, choose whether to refresh on tab focus and on returning to a workspace or entering a folder. Set the interval in seconds for periodic checks. The default of 0 disables the timer. Checks pause during editing and leave web pages alone.
- **Blank lines after a Claude prompt closes?** Try **Fullscreen** under **Settings → Workbench → Claude Code** on the next launch or resume. This uses Claude’s scrollback. Choose **Classic** to keep the terminal’s native scrollback.

## Get started on Windows, macOS or Linux

1. **[Download the latest stable release](https://github.com/gemron/Termexo/releases/latest)**. Choose Windows EXE/MSI, the Mac DMG for Apple Silicon (`aarch64`) or Intel (`x64`), or the Linux Debian package for x64 (`amd64`) or ARM64 (`arm64`). No Rust or build tools needed.
2. Open Termexo and create a workspace for a project folder on your PC.
3. Start a terminal with an installed agent. If none is installed, check detection and install a CLI from Settings.
4. Run a task and watch its status in the terminal tab and right panel. Enable phone access later if you need it.

With Node.js 18.18+ installed, you can launch the [npm package](https://www.npmjs.com/package/termexo) directly.

```sh
npx termexo@latest
```

You can also install through [GitHub Packages](packages/termexo/README.md#github-packages).

Windows requires Windows 10 build 17763+ and WebView2 Chromium 111+. Mac builds require macOS 12+ on Apple Silicon or Intel. Linux builds support x64 and ARM64 with glibc, GTK 3, WebKitGTK 4.1 and a graphical desktop session. The same npm package contains five builds across these three operating systems and selects the matching application locally.

On Mac, npm caches the complete app and opens it through Launch Services. On Linux, install the required system libraries first. API key storage requires an unlocked Secret Service keyring. See the [npm installation guide](packages/termexo/README.md#linux-system-libraries) for the Ubuntu command and platform requirements. Alpine/musl builds require a source build.

Windows code signing is awaiting SignPath approval. Mac builds use ad-hoc signing and are not notarized; macOS may require allowing the app in Privacy & Security. Broader Mac GUI testing is still needed.
Install and configure your chosen agent CLI and model access; Termexo does not include a model subscription.
**MIT licensed. No Termexo account required.**

### Using Amp CLI

Install Amp CLI (`@ampcode/cli`) in desktop Settings or use an existing `amp` executable. For a custom installation, set `TERMEXO_AMP_PATH` to the executable path. Open a workspace, choose **New → Amp CLI**, and follow the terminal sign-in prompt. Amp manages authentication and tool approvals.

For a new thread, enter a mode such as `high`, enter a `provider/model` ID, or leave the field blank for the Amp default. You can also continue the last thread in this checkout or use the Amp thread picker. Ctrl+O opens the command palette and Ctrl+S opens the model selector.

On first launch Termexo places `termexo-status.ts` in the Amp user plugin directory (normally `~/.config/amp/plugins`). It reports status only for Amp terminals launched by Termexo and indexes thread metadata such as ID, directory, and title for project-based resume in the session center. Use the Amp picker for other threads. Termexo preserves any existing file with the same name.

## Let one AI operate another: start in three steps

MCP connects AI to Termexo. **Ask in everyday language; no tool names or code required.** Install and sign in to the agent CLIs you want to use, then:

1. Open **Settings → AI control (MCP)**. Enable the local server, keep automatic connection checked, and allow terminal access; also allow task access if you want to create and execute tasks. Click Apply and check for Running.
2. Start a new agent terminal in Termexo, or restart an existing one. Claude Code, Codex, OpenCode, Pi Agent, Grok Build, Antigravity, Kimi Code CLI, and Amp CLI support automatic connection, with no address, token, or configuration file to copy.
3. Send this to the **AI terminal** and check that it returns the actual workspaces and terminals on your PC:

> Use Termexo MCP to list my workspaces and terminals, and tell me which are running. Do not change anything yet.

![One instruction, five agent types: Termexo MCP](website/assets/termexo-mcp-control-cover-en-v0.10.11.png)

*A diagram of implemented capabilities, not a software screenshot. Keep the Termexo desktop running during use.*

For a first exchange, open an OpenCode terminal in Termexo, then tell the connected AI:

> Use Termexo MCP to find the running OpenCode terminal in the current workspace. Send hi, submit Enter, and read its reply. If several terminals match, list their names so I can choose.

After that, try a project task:

> Use Termexo MCP to create a Claude Code task in the current project titled “Map the project.” Use its configured default model. Read the project and explain its main folders, how to run it, and its test entry points without changing files. Start the task, inspect the terminal to confirm the prompt was submitted, and summarize the actual output.

Existing-terminal interaction and new Task Board runs work with all eight agents (Claude Code, Codex, OpenCode, Pi Agent, Grok Build, Antigravity, Kimi Code CLI, and Amp CLI). The terminal creation tool creates a Shell.

“Sent” and “started” do not mean “finished.” Continue reading output and task status, and check code changes and test results as the task requires. MCP is off by default and available only on the host PC; phone remote access is a separate feature, and the agent's own tool approvals still apply.

[Online illustrated guide](https://www.termexo.com/guide.en.html#ai-control) · [MCP reference and troubleshooting](./docs/mcp-server.md)

## Multi-machine task routing with Termexo Fleet

Connect Termexo instances to Fleet, then describe a task in the Mission Deck. Before you dispatch it, the route forecast shows the difficulty tier, target machine, account, and model. Each stage links to its Termexo terminal. Fleet also supports sub-agents in isolated Git worktrees, rate-limit failover, and a local cost ledger.

[![Fleet Mission Deck with a routing forecast and a three-stage task pipeline populated from sample data](website/assets/fleet-deck-tour.webp)](https://www.termexo.com/#fleet)

**[Download Fleet for Windows, macOS or Linux](https://github.com/gemron/Termexo-Fleet/releases/latest)** · [Watch the 9-second routing demo](https://www.termexo.com/#fleet-promo) · [Termexo Fleet repository](https://github.com/gemron/Termexo-Fleet)

## From your desk to your phone, through your own relay

1. Open a project on your PC and start Claude Code, Codex, OpenCode, Antigravity, Grok Build, or Amp CLI.
2. Follow the **[termexo-relay documentation](https://github.com/gemron/termexo-relay)** to deploy an HTTPS relay reachable by both devices, or use an entry point from its administrator.
3. Enable Remote Access in Settings, enter the relay address, and enroll with an enrollment code or relay account.
4. Open the generated relay link or scan its QR code on your phone. Complete the required relay login and desktop access-token check to reconnect to your terminal.

The desktop opens an outbound tunnel, with no public IP or router port forwarding required. **Keep the PC on with Termexo running and connected to the relay.** Direct access over a trusted LAN or controlled VPN is also available.

Relay login and the desktop access token are independent checks. After the v2 handshake, session frames use AES-256-GCM; the relay forwards encrypted terminal sessions. The relay has Linux, macOS and Windows x64 / arm64 binaries and container deployment; Termexo desktop packages are available for Windows x64, macOS Apple Silicon / Intel and Linux x64 / ARM64. Read-only remote links let a viewer inspect the workbench without sending terminal input or changing settings.

[![Termexo mobile workbench](website/assets/termexo-phone.png)](https://www.termexo.com/guide.en.html#remote)

The image shows the mobile interface. **[Read the phone connection guide](https://www.termexo.com/guide.en.html#remote)** for the complete setup.
Remote access is off by default. The relay browser entry point requires HTTPS; direct desktop access uses self-signed HTTPS by default.
Keep the token private. Closing Termexo or stopping the PC ends the running processes.

### Email alerts and quick replies

Open **More tools → Email notifications**, enter the sender address and its app password, then choose **Test and enable**. Mail goes to the sender by default. Use **Advanced settings** to change the recipient or configure SMTP with TLS or required STARTTLS. The host sends a test before saving. Headless hosts use the same settings in a browser connected with full access over HTTPS.

Input requests, approvals and errors trigger alerts by default. Turn on task completion if needed. When the host has a connected HTTPS relay or a reachable LAN HTTPS address, **Open terminal and reply** goes straight to the running terminal. Anyone with the single-use link can read and type in that terminal for up to 15 minutes from issue. Keep it private. Turn off links for notification-only mail. Replying to the email itself has no effect.

### Headless servers

Extract the matching `Termexo-server_*` archive from [Releases](https://github.com/gemron/Termexo/releases/latest)
or build the standalone host with `npm --prefix apps/desktop-ui ci` and `npm run build:server`.
Run `artifacts/server/termexo-server serve` as an unprivileged user, then run
`artifacts/server/termexo-server token` as the same user to sign in at `https://127.0.0.1:7420/`.
Use `--bind` with the server's LAN IPv4 address for direct access, or enroll a self-hosted relay.
In **More tools → Remote Hosts**, verify the host’s SHA-256 certificate fingerprint and open the workbench.
For a host that cannot reach the package registry, choose **Install Agent** to download the matching
Codex CLI or Claude Code package on this computer or send a trusted offline package over HTTPS.
The host runs the CLI under its own service account and needs its own credentials and API access.

On the desktop, **Remote hosts → SSH setup** can install, upgrade and pair Termexo Server on ARM64 or x64 iStoreOS and OpenWrt routers on your LAN. The wizard supports the standard procd layout and root password authentication.

Choose **Open & share** on a verified HTTPS host to share this computer’s direct connection, or expand **Share this computer’s network** to select a local HTTP proxy. Sharing applies to newly started Agents on that server that honor proxy environment variables. Closing the remote window or disconnecting ends forwarding.

See the [deployment guide](docs/headless.md), [systemd unit](deploy/systemd/termexo-server.service)
and [OpenWrt init script](deploy/openwrt/termexo).

## Latest release

**[Stable release and installers (v0.31.1)](https://github.com/gemron/Termexo/releases/latest)** · [What's new in v0.31.1](docs/releases/v0.31.1.md)

- **Lighter, steadier desktop and remote sessions.** On-demand terminal restore by default, off-thread PTY/Git cleanup, automatic WebView2 crash recovery, faster remote delivery with gzip caching, compact mobile controls, and automatic desktop terminal width reclaim after a phone connects.
- **Refreshed Work Center, launcher cards and daily briefing.** Workspace tool switches (Common Actions, Tasks, Git, Session Center) now live in Work Center (`Ctrl+Shift+K`), **+ New** and **Choose an Agent** use two-column cards with official-style brand marks, and the top bar adds an in-app AI Agent Daily Briefing drawer backed by `termexo.com/daily`.
- **Faster Work Center & cross-project workflows.** Blue unread badges with filtered bulk mark-read, delivery checks without reconnect replay, read-only cross-project **View here**, **Split and dispatch** with single-item retry, opt-in `~/TermexoMemory` sharing with preview, mobile **Needs attention** home, and Work Center P95 cut from 385.6 to 60.2 ms.
- **Search, direct editing and code folding.** Fuzzy/whole-word/regex/exclusion search in Project files, draggable tree and Markdown split dividers, direct desktop file editing with 3-second auto-save, code folding, Ctrl+right-click open in default app, and main window geometry restore.

[Full changelog](CHANGELOG.md).

If Termexo helps your workflow, a **Star on this repository** helps other developers discover it.
Found a problem? [Open an issue](https://github.com/gemron/Termexo/issues) with your operating system, CPU architecture and reproduction steps.

Trying it for the first time? [Tell us what worked or where you got stuck](https://github.com/gemron/Termexo/issues/new?template=first-use.yml). A short report is enough.

<details>
<summary><strong>More features and screenshots</strong></summary>


## Review an agent’s work alongside its terminal

In a build from the current source, you can check an order page, its implementation and the agent’s explanation without losing the running terminal.

1. **Open the file.** Ctrl-click a file link in the terminal or use the folder button in the tab bar. Pin the tree on either side or let it close when you pick a file. Each file opens in its own tab. In the main desktop window, writable text files are ready to edit and save automatically after three seconds without typing. Set the auto-save delay to 0 in Settings → Workbench to turn it off.
2. **Compare views.** Terminals, file and web previews, Common Actions, Tasks, Git and Session Center share a fixed-width tab strip. Drag a tab to an edge to split, or to the center to group it with another view. Drag a divider to resize or double-click to equalize. The tab menu also lets you open a separate window connected to the same session.
3. **Copy or interrupt.** Select terminal text and press `Ctrl+C` to copy. With no selection, the keystroke goes to the running program.
4. **Continue on your phone.** Tap **Links** below the terminal to pick a file location or URL on screen. Narrow screens show one pane at a time. The × on a remote terminal hides it on that device. Reopen it from the tab switcher. To stop the process everywhere, choose **End terminal on host…** from the tab menu and confirm. Desktop tabs keep their usual close behavior.

To check `localhost:5173/orders` from a phone, allow port 5173 on the host under **Remote access → Development port previews**. On Termexo Server, append `--preview-port 5173` to `serve` for that run. Then enter the address in the remote preview. Ports are off by default. Controllers can read static pages, styles, images, text and JSON from the approved loopback HTTP service. Scripts and forms are disabled. Only approve trusted services without private data. Remove the grant when finished.

## What Works Today

<table>
  <tr>
    <td width="50%" valign="top">
      <strong>View terminals side by side.</strong><br><br>
      Run Claude Code, Codex, OpenCode, Pi Agent, Antigravity, Grok Build, Kimi Code CLI, and Amp CLI side by side in as many real PTY
      terminals as you need, choose which stay visible, and arrange them in a custom 1–6
      row/column grid. Reorder tabs by dragging, close one with the middle mouse button, and drive the workbench from the
      keyboard. Each workspace remembers its folder, tabs, layout, model, and theme.
      <br><br>
      <a href="https://www.termexo.com/assets/termexo-workbench-demo.mp4"><img src="website/assets/termexo-workbench-demo.png" alt="Two real Antigravity sessions in Termexo v0.10.6"></a>
    </td>
    <td width="50%" valign="top">
      <strong>Know when an agent needs you.</strong><br><br>
      Waiting for input, waiting for approval, completed, and failed states are distinct. A
      persistent banner, native Windows notification, and taskbar flash bring you back to the
      exact terminal that needs attention.
      <br><br>
      <a href="website/assets/termexo-attention.png"><img src="website/assets/termexo-attention.png" alt="Termexo agent attention notifications"></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <strong>Pick up yesterday's conversation.</strong><br><br>
      Search local Claude Code, Codex, OpenCode, Pi Agent, Antigravity, Grok Build, Kimi Code CLI, and Amp CLI sessions across projects,
      accounts, branches, and models. Termexo restores them through the CLIs' own
      <code>claude --resume</code>, <code>codex resume</code>, <code>opencode --session</code>,
      <code>agy --conversation</code>, and <code>grok --resume</code> commands. It can reclaim a Claude session the CLI still holds
      open and keeps native session files read-only.
      <br><br>
      <a href="website/assets/termexo-session-center.png"><img src="website/assets/termexo-session-center.png" alt="Termexo native session center"></a>
    </td>
    <td width="50%" valign="top">
      <strong>Same CLI. Different model.</strong><br><br>
      Point Claude Code at Anthropic, DeepSeek, MiniMax, GLM, or a custom Anthropic-compatible
      endpoint. Save providers as profiles, keep API keys in Windows Credential Manager / macOS Keychain / Linux Secret Service, and
      switch every Claude terminal in a workspace together.
      <br><br>
      <a href="website/assets/termexo-models.png"><img src="website/assets/termexo-models.png" alt="Termexo model provider profiles"></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <strong>Answer it from your phone.</strong><br><br>
      Turn on remote access and any phone, tablet, or second computer connected through your own relay, trusted LAN or VPN
      opens the whole workbench in a browser — the same workspaces and the same live terminals,
      reading and writing the very PTYs the desktop is running. Terminals scroll by finger, the
      layout folds down to one terminal with panels that float over it, and the link is HTTPS
      behind an access token you can reveal, turn into a QR code, or rotate.
      <br><br>
      <a href="website/assets/termexo-phone.png"><img src="website/assets/termexo-phone.png" alt="The Termexo workbench open on a phone through remote access"></a>
    </td>
    <td width="50%" valign="top">
      <strong>See what this session changed.</strong><br><br>
      The Git view follows the active terminal and uses its starting HEAD as the baseline.
      Review files and commits in a unified or split diff, or open another repository to compare
      its working tree with HEAD. Choose Ask AI to send a Git task or Follow session to return
      to your original changes.
      <br><br>
      <a href="website/assets/termexo-git.png"><img src="website/assets/termexo-git.png" alt="Termexo Git graph and session diff for the active terminal"></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <strong>Turn a task into a running agent.</strong><br><br>
      The task board keeps projects and tasks with priorities and acceptance criteria. Hand one
      to Claude Code, Codex, OpenCode, Grok Build, or Amp CLI and it becomes a real terminal, moving through todo,
      executing, completed, and verified as that terminal reports its own status.
    </td>
    <td width="50%" valign="top">
      <strong>Let it run without babysitting.</strong><br><br>
      Start any agent with automatic confirmation — <code>--permission-mode auto</code> for
      Claude, <code>--approve-for-me</code> for Codex, <code>--auto</code> for OpenCode,
      <code>--dangerously-skip-permissions</code> for Antigravity — so the
      AUTO chip on a terminal means the same thing whichever agent drew it.
    </td>
  </tr>
</table>

Termexo is local by default: it has no account, cloud service, or required sync. Workspace
state stays in local SQLite storage, credentials stay in Windows Credential Manager / macOS Keychain / Linux Secret Service, and
Claude/Codex session histories are read-only. The agent CLIs still connect to the providers
you configure under their own terms and privacy policies.

The interface is available in Simplified Chinese, English, Spanish, French, German, Japanese,
and Korean. It follows the system language automatically, or you can choose a language from
the main toolbar and keep that choice across restarts.

</details>

## Why Termexo

AI coding tools usually run in isolated terminals and sessions. As the number of projects
grows, developers have to remember:

- which terminal belongs to which project, branch, and agent;
- which sessions are running, waiting for input, or waiting for approval;
- how to resume a specific Claude session;
- how model, endpoint, API key, and MCP configurations fit together;
- which parts of a workspace can actually be restored after an application restart.

Termexo uses the **Workspace** as its organizing unit and turns this scattered state into
a local control plane that is observable, recoverable, and extensible.

### How Termexo differs from similar tools

Most tools in this category are terminal multiplexers: they help **you** run many agent
terminals at once, and you stay the operator. Termexo's bet is different — **one AI
operates the other coding agents through local MCP**, and you approve from your phone.

|  | Termexo | herdr | T3 Code | Orca | Conductor | tmux + worktrees |
| --- | --- | --- | --- | --- | --- | --- |
| Who operates whom | An AI drives other agents via MCP; you approve | You manage agent terminals | You manage agents | You orchestrate agents | You manage agents | You script it yourself |
| Platforms | Windows, macOS, Linux (native) | Cross-platform | Cross-platform | Cross-platform + iOS/Android apps | macOS only | Depends on your setup |
| Agents | Claude Code, Codex, OpenCode, Pi, Grok, Antigravity, Kimi, Amp | Terminal-based, agent-agnostic | Mainly Codex / Claude | 30+ agents | Mainly Claude Code | Any |
| Phone approval | Yes, through your own relay | — | Yes | Mobile apps | — | No |
| Open source | MIT | Apache-2.0 | MIT | MIT | Closed source | — |
| Account / telemetry | No account, no cloud workspace; data stays on your machine (default update check and models.dev fetch, see privacy notes) | Local | Telemetry on by default | Local | Free local tier + paid cloud | Local |

Honest limits: Termexo's community and ecosystem are much smaller than herdr's or
T3 Code's — there is no plugin marketplace yet — and it is built by one developer,
so some platform details (for example Windows IME behavior) are still being polished
in the open with early users.

## Pi Agent

Termexo supports detecting, installing and launching [Pi Coding Agent](https://github.com/earendil-works/pi), status tracking, native session resume, task-board execution and remote terminal operation.

```sh
npm install -g --ignore-scripts @earendil-works/pi-coding-agent
pi
```

Run `/login` in Pi to configure a provider, then select **Pi Agent** from Termexo's new-terminal menu. Leave the model blank to use Pi's configuration, or enter `provider/model`. The continue option uses `--continue`; Session Center resolves a native session ID to its transcript file before launching `--session`.

Termexo stores its extension in its own runtime directory and injects it with `--extension`. Pi transcripts, credentials, model settings and extension configuration remain read-only. Current Pi releases can register Termexo MCP through the extension; older releases without `registerMcpServer` retain launch, session and status support. Pi has no per-tool confirmation CLI flag, so its launch dialog does not offer one.

Set `TERMEXO_PI_PATH` to override the executable. Session discovery respects `PI_CODING_AGENT_DIR` (default `~/.pi/agent`) and `PI_CODING_AGENT_SESSION_DIR`.

## Implemented Features

| Capability               | Current implementation                                                                                             |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| Workspace management     | Create, rename, theme, drag to reorder, and switch workspaces; persist paths, layouts, and terminal configuration |
| Global AI Work Center    | Cross-workspace triage (`Ctrl+Shift+K`) for prompts, approvals, failures, and reviews with combined filters, `/` search, and one-click return restoring split layout and reading line |
| Project memory & scenes  | Local project decisions linked to native session excerpts, full-text transcript search, preview-before-send to another agent, and restorable split work scenes |
| Issue delivery & drafts  | Import public GitHub Issues or offline snapshots, triage follow-up comments, fill current Git HEAD with one click, attach verification receipts, and generate local Markdown release/reply drafts |
| Portable workflows       | Export and import sanitized JSON v1 workflow templates across Termexo and Termexo Fleet (including the QuickMark example) |
| Server mobile host queue | Enqueue saved non-interactive actions on Termexo Server with revision preview, disconnect survival, log tails, and restart checkpoints without auto-replay |
| Multi-terminal workbench | Fixed-width tabs, drag to split, independent windows, configurable 1–6 row/column grids, pane/workspace maximize and real PTYs |
| Content previews | Files, images and websites beside terminals, code references, MCP opening and read-only previews of host-approved development ports |
| Saved project actions | Search, filter and reorder compact or detailed entries. Actions with matching folders, commands and environments merge automatically. |
| Third-party notifications | [Email alerts and quick replies](#email-alerts-and-quick-replies) on desktop and headless hosts, plus desktop WeChat delivery on Windows |
| Agent detection          | Detect the Claude Code, Codex, OpenCode, Pi Agent, Antigravity, Grok Build, Kimi Code CLI, and Amp CLI executables, their versions, and health on Windows and macOS |
| Start agent sessions     | Launch Claude, Codex, OpenCode, Pi Agent, Antigravity, Grok Build, Kimi Code CLI, or Amp CLI with a working directory and the available account, model, and confirmation options for that CLI |
| Session center           | Read-only discovery of Claude/Codex/OpenCode/Pi/Antigravity/Grok Build/Kimi/Amp sessions, search, workspace filtering, native resume, and reclaim of a Claude session the CLI still holds open |
| Agent status tracking    | Isolated hooks per terminal for thinking, tool use, approval, user input, completion, and failure states           |
| MCP agent control        | All eight agents support automatic local MCP connection. A connected AI can find terminals, send prompts or control keys, and read output |
| Model and MCP profiles   | Manage endpoints, keys, and MCP configuration; switch Claude CLI across Anthropic-compatible backends              |
| Network and npm profiles | Scope HTTP/HTTPS/SOCKS and npm settings globally or per workspace, test reachability, and inject them at launch    |
| Account management       | Manage multiple isolated Claude and ChatGPT/Codex logins, defaults, authentication status, and launch-time choice  |
| Managed CLI lifecycle    | Pick an agent to install or check for updates. Termexo chooses the installer, verifies the result, and offers recovery steps; version selection and logs stay in advanced options |
| Allowance visibility     | Show reported quota where supported, including Grok Build's exhausted free allowance; unknown percentages remain unavailable |
| Task board               | Organise projects and tasks with priorities and acceptance criteria, run one as a Claude/Codex/OpenCode/Pi/Grok Build/Antigravity/Kimi/Amp terminal, and track it from todo through executing, completed, and verified |
| Prompt assets            | Recover live per-terminal drafts; search, favorite, pin, delete, and reuse submitted prompts                       |
| Session handoff          | Build redacted, token-budgeted Git/task packages; import/export documents and continue in another Agent            |
| Git graph and diff | Follow a session or open another repository, compare branches, inspect unified or split diffs and send Git tasks to an agent. |
| Remote access            | Serve the whole workbench over HTTPS to phones and other computers on the network, gated by an access token with QR entry and rotation, with every remote call passing an explicit command allowlist |
| Local data and secrets   | Store workspace/session/event data in SQLite and API keys in Windows Credential Manager / macOS Keychain / Linux Secret Service                            |
| Browser preview          | Preview the complete UI without Rust and exercise layout flows through an interactive simulated terminal           |

![Termexo model profiles](website/assets/termexo-models.png)

<p align="center">
  <sub>Models, endpoints, and credential entry are managed in one place. Stored secrets are never returned to the frontend.</sub>
</p>

## Design Goals

1. **Local first** — Project paths, terminals, session indexes, and configuration stay on
   the local machine by default. Termexo does not require a Termexo cloud service.
2. **Preserve native agent semantics** — Prefer native session and configuration
   mechanisms instead of pretending that a terminated process is still alive.
3. **Coordinate terminals, do not replace them** — Termexo provides the workbench,
   state, and orchestration layer. Commands still run inside real PTYs and agents.
4. **Make agent state observable** — Map agent-specific events into common running,
   thinking, input, approval, completed, and failed states.
5. **Keep security boundaries explicit** — Secrets belong in the operating-system
   credential store, not in SQLite, snapshots, hook payloads, or logs.
6. **Grow into a multi-agent architecture** — Evolve around adapters, PTY, hooks,
   snapshots, and routing boundaries so more CLIs can be added without rebuilding the core.
7. **Extend workspaces across trusted devices** — Add sharing, remote access, mobile
   approvals, and collaboration without weakening local ownership or security boundaries.

## Current Boundaries

- macOS updates use a new DMG or `npm install --global termexo@latest`; in-app automatic updates and Windows system-proxy discovery are not provided on Mac.
- Linux x64 and ARM64 are available through `.deb` or npm. They require a graphical desktop, GTK / WebKitGTK libraries and an unlocked Secret Service keyring for API keys. Update through a new package or npm.
- Windows and macOS builds support detection and launch for all eight agent types, with native sessions discoverable and resumable from the session center. macOS runtime coverage varies by Agent; see the release notes for known limits. Status events and launch options vary by CLI; compatible-provider model switching currently applies to Claude terminals.
- Termexo restores terminal configuration after an app restart. An exited operating-system process is not treated as still running; resume a historical agent session explicitly from the session center.
- Native session files remain read-only. Cross-agent handoff uses a redacted context package rather than rewriting a provider's private transcript.
- Git session changes are repository deltas observed since terminal start; concurrent editors or other terminals may contribute.
- Cross-network phone access needs a running PC connected to a self-hosted relay. Shared workspaces, granular permissions, and centralized audit are long-term plans.

See [Termexo.md](./Termexo.md) for the complete product plan and
[V0.2 architecture](./docs/architecture/v0.2.md) for current technical boundaries.

## Build from source

These requirements are for contributors building Termexo, not for installing the release.

### Requirements

macOS source builds require macOS 12+ and Xcode command-line tools. The Windows-specific runtime requirements below do not apply to Mac builds.

Linux x64 desktop and npm packages are published in v0.12.1. See [Linux build and desktop testing](docs/linux.md) for dependencies, `.deb` packaging, and real WebKit/PTY smoke tests.

For local Linux package development, build the `.deb`, then run `npm run npm:stage:linux`
followed by `npm run npm:pack:linux`. This produces a Linux-only test archive, not the
combined package distributed on npm. The source toolchain requirements below are separate
from the npm launcher's Node.js 18.18+ requirement.

- Windows 10 build 17763 (October 2018) or newer, the first to carry the pseudo console the
  terminals run on;
- the WebView2 runtime at Chromium 111 or newer — the interface states its colours through
  `color-mix()` and `oklch()`, which older runtimes drop. Termexo says so and offers the download
  when it finds an older one, and Windows 11 and the installers both provide a current runtime;
- Node.js `^22.22.3`, `^24.15.0`, or `>=26.0.0`;
- Rust stable, with Visual Studio C++ Build Tools on Windows or Xcode command-line tools on macOS;
- a local installation of at least one agent CLI (Termexo can also install and upgrade them).

### 1. Clone and install frontend dependencies

```sh
git clone https://github.com/gemron/Termexo.git
cd Termexo
npm --prefix apps/desktop-ui install
```

### 2. Run the browser preview

```sh
npm run dev
```

Open <http://127.0.0.1:4200>. Browser mode uses a simulated terminal with `help`,
`status`, `git status`, and `clear`, making it suitable for UI development and review.

### 3. Run the desktop application

```sh
npm run tauri:dev
```

On macOS, use `npm run tauri:dev:mac` for development and `npm run tauri:build:mac` for packaging. [GitHub Actions](docs/releases.md) also builds both Mac architectures and publishes the npm package.

Desktop mode uses real PTYs. If Claude Code is not available on PATH, specify it:

Linux/macOS (Bash):

```sh
TERMEXO_CLAUDE_PATH="$HOME/.local/bin/claude" npm run tauri:dev
```

Windows (PowerShell):

```powershell
$env:TERMEXO_CLAUDE_PATH = "C:\path\to\claude.exe"
npm run tauri:dev
```

## How It Works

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

- **Angular UI** — workspaces, terminal layouts, session center, settings, and Inspector.
- **Tauri Commands** — a minimal IPC boundary between the frontend and desktop core.
- **PTY Service** — creates, writes to, resizes, and closes real terminal processes.
- **Agent Adapters** — Claude/Codex installation detection, read-only session scanning, and native launch/resume.
- **Hooks Pipeline** — receives agent lifecycle events, deduplicates them, and maps common terminal states.
- **SQLite / Credential Manager** — stores structured local data and sensitive credentials separately.

## Data and Security

| Data                                  | Storage                       | Policy                                       |
| ------------------------------------- | ----------------------------- | -------------------------------------------- |
| Workspaces and terminal configuration | SQLite                        | Local persistence                            |
| Claude/Codex session index            | SQLite                        | Upserted from read-only native session files |
| Agent events                          | JSONL spool + SQLite          | Deduplicated by `event_key`                  |
| Model and MCP profiles                | SQLite                        | Plaintext API keys never enter the database  |
| Prompt assets and handoff packages    | SQLite                        | Common credentials are redacted before save  |
| API keys                              | Windows Credential Manager / macOS Keychain / Linux Secret Service    | The frontend can read only `hasCredential`   |
| Native agent sessions                 | Claude/Codex data directories | Read-only; never modified or deleted         |

For compatibility with early installations, the database filename and some internal Tauri
identifiers still use a legacy name. This does not affect the Termexo product name or new
`TERMEXO_*` environment variables.

## Roadmap

| Version | Delivered scope | Status |
| --- | --- | --- |
| V0.1–0.5 | Workspaces, real terminals, native session resume, model profiles, and handoff | Released |
| V0.6 | OpenCode, task board, and agent confirmation options | Released |
| V0.7 | Custom window chrome, GPU terminal rendering, and account workflows | Released |
| V0.8.0–0.8.4 | Phone access, first-run guidance, input latency and mobile scrolling improvements | Released |
| V0.8.5 | Bundled ConPTY and WebView2 startup diagnostics | Released |
| V0.8.6 | Screen-accurate terminal replay and reconnect stability | Released |
| V0.8.7 | A screen parser that cannot strand a terminal | Released |
| V0.8.8 | A storage panel, and data that can be moved | Released |
| V0.9.0 | Antigravity as a fourth agent, and vendor installers | Released |
| V0.10.0 | A self-hosted relay, and end-to-end encrypted remote access | Released |
| V0.10.1 | Phone keypad, keyboard-aware remote pages, and settings that keep unsaved edits | Released |
| V0.10.2 | Reliable agent status and notifications, and a multilingual task board | Released |
| V0.10.3 | Clean agent prompts with several viewers, Ctrl+click links, and copying from OpenCode | Released |
| V0.10.4 | Grok Build, reliable Git changes, quieter terminals, and workspace ordering | Released |
| V0.10.5 | Todo board persistence and snapshot transfer, and lightweight Antigravity quota queries | Released |
| V0.10.6 | OpenCode v2 proxy reliability and current CLI installer | Shipped |
| V0.10.7 | Guided first run, CLI readiness and reliable project creation | Released |
| V0.10.8 | Accurate agent status and workspace state indicators | Released |
| V0.10.9 | Compact agent states, completion confirmation, and verified branch display | Released |
| V0.10.10 | Local MCP control and automatic connection for five Agents | Released |
| V0.10.11 | Agent status and launch fixes, mobile shortcuts, and clearer setup | Released |
| V0.10.12 | Responsive terminals, Windows paste, and Codex mobile shortcuts | Released |
| V0.10.13 | Proxy cleanup, older OpenCode scans, clean Codex titles, distinct completed tabs | Released |
| V0.10.14 | Easier setup, Pi Agent, official Antigravity updates, persistent reminders | Released |
| V0.10.15 | Workspace organization, login choices, model discovery, active terminal close confirmation | Released |
| V0.11.0 | Content preview tabs, saved actions, notifications, macOS builds, automated releases | Released |
| V0.12.1 | Remove built-in workflow engine and runtime; smaller desktop and npm packages | Released |
| V0.12.0 | Linux, read-only links, command environments, account and mobile input improvements | Released |
| V0.13.0 | Simpler model settings, compact workbench, terminal layout controls and saved remote hosts | Released |
| V0.14.0 | Tab overflow, terminal tools menu, wrapped paths and Git branch history | Released |
| V0.15.0 | App updates, China mirror downloads, notice layout and narrow-window improvements | Released |
| V0.16.0 | Multi-account isolation for OpenCode / Pi / Grok, provider API model fetching, and login/switch fixes | Released |
| V0.17.0 | Compact Git graph, older history, commit details, branch comparison and preview layout | Released |
| V0.17.1 | Default Antigravity status reporting, session auto-restore and Git commit diff fix | Released |
| V0.17.2 | Remote terminal flicker fix, per-task MCP settings and OpenCode prompt retry | Released |
| V0.18.0 | 3D interactive floating HUD, live token telemetry, cross-agent session recovery, and proxy-aware updates | Released |
| V0.18.1 | Refined floating HUD rotor thermal curve and restrained overdrive glow | Released |
| V0.18.2 | Floating HUD active-agent & matched-quota flight deck, per-terminal token sparklines, edge docking, and OpenCode v2 / Grok Build live token telemetry | Released |
| V0.18.3 | Remote terminal re-initialization & focus-fight fixes, mobile `/` slash-command suggestions, and restored mobile Work Status drawer access | Released |
| V0.18.4 | Linux terminal IME commit fix and headless `termexo --version` | Released |
| V0.18.5 | First-click Codex session restore, persistent workspace tool switches, and the Windows HUD edge fix | Released |
| V0.18.6 | Live agent install/update output, no automatic timeout, and manual stop & retry | Released |
| V0.18.7 | Resumable direct Antigravity (`agy`) downloads with live progress and Windows post-update reopen fix | Released |
| V0.19.0 | Four color themes, interface typography and per-session Antigravity status lines | Released |
| V0.20.0 | Full Kimi Code CLI integration, refined terminal tab strip & pane header, and workspace agent-icon switching | Released |
| V0.21.2 | Background operation, Linux ARM64, Windows npm upgrades, and native context handoff | See [Releases](https://github.com/gemron/Termexo/releases) for installer availability |
| V0.20.1 | Proxy-auth test & npm-proxy updater fixes, fractional-DPI floating HUD fix, and docked fused tabs & sidebars | See [Releases](https://github.com/gemron/Termexo/releases) for installer availability |
| V0.21.3 | Persistent tray, visible floating widget in the background, and configurable close behavior | See [Releases](https://github.com/gemron/Termexo/releases) for installer availability |
| V0.21.9 | Session and prompt search, cross-workspace terminal switching, batch model changes, and handoff from the current terminal | [Release notes](docs/releases/v0.21.9.md) |
| V0.24.1 | Paste images with Ctrl+V in desktop Codex terminals | [Release notes](docs/releases/v0.24.1.md) |
| V0.25.0 | Git repository switching and AI tasks, sortable actions, faster mobile terminal loading and PixPin paste support | [Release notes](docs/releases/v0.25.0.md) |
| V0.25.2 | Mobile terminal screen recovery, manual refresh and scrolling to the last terminal | [Release notes](docs/releases/v0.25.2.md) |
| V0.31.1 | Lower memory & crash recovery, faster remote & mobile UI, Work Center & launcher redesign, daily briefing, direct editing & code folding | [Release notes](docs/releases/v0.31.1.md) |
| V0.31.0 | Work Center, Project Memory, mobile host queue, Issue delivery, live previews and session approvals | [Release notes](docs/releases/v0.31.0.md) |
| V0.31.0-beta.1 | Global AI Work Center (`Ctrl+Shift+K`), cross-agent project memory & work scenes, Termexo Server mobile host queue, GitHub Issue delivery drafts, and portable workflow templates | [Beta release notes](docs/releases/v0.31.0-beta.1.md) |
| V0.30.0 | Shared tabs, split views, code references, remote previews, input and permission improvements, update channels | [Release notes](docs/releases/v0.30.0.md) |
| V0.29.0 | Pinnable project tree, Windows session recovery and input fixes, and Claude permission choices | [Release notes](docs/releases/v0.29.0.md) |
| V0.28.1 | Remote access scrolling fixes, provider allowance account routing fix, and direct MCP common-action creation & editing | [Release notes](docs/releases/v0.28.1.md) |
| V0.28.0 | Desktop SSH setup for Termexo Server, Windows Codex self-update recovery, Kimi MCP fix, and Antigravity Task Board support | [Release notes](docs/releases/v0.28.0.md) |
| V0.27.0 | Share a direct connection or local HTTP proxy with remote agents | [Release notes](docs/releases/v0.27.0.md) |
| V0.26.1 | Paste file and folder paths into desktop agent terminals | [Release notes](docs/releases/v0.26.1.md) |
| V0.26.0 | Pinned actions, gradual or on-demand startup and multiline paste without automatic submission | [Release notes](docs/releases/v0.26.0.md) |
| V0.24.0 | Amp CLI threads, Task Board runs, automatic MCP connection and cross-agent handoff | [Release notes](docs/releases/v0.24.0.md) |
| V0.23.1 | Fix duplicate Doubao voice input in Windows desktop terminals | [Release notes](docs/releases/v0.23.1.md) |
| V0.23.0 | Email alerts, quick terminal replies and more reliable handoffs | [Release notes](docs/releases/v0.23.0.md) |
| V0.22.0 | Headless servers, self-signed HTTPS hosts and remote Agent installation | [Release notes](docs/releases/v0.22.0.md) |
| V0.21.8 | Codex main session recovery and a choice of stacked or split terminal switcher views | See [Releases](https://github.com/gemron/Termexo/releases) for installer availability |
| V0.21.7 | Layered terminal switcher animation, cyclic full-content hover previews, and updater proxy retry fallback | See [Releases](https://github.com/gemron/Termexo/releases) for installer availability |
| V0.21.6 | Vertical terminal switcher, keyboard navigation and ordering, tab pins, and Windows background window restore | See [Releases](https://github.com/gemron/Termexo/releases) for installer availability |
| V0.21.5 | Terminal previews, remote image uploads and Backspace, wrapped links, and floating widget docking improvements | See [Releases](https://github.com/gemron/Termexo/releases) for installer availability |
| V1.0 | Stability, security hardening, and recovery experience | Planned |

See [open issues](https://github.com/gemron/Termexo/issues) for ongoing work and
[CHANGELOG.md](CHANGELOG.md) for released changes. Planned work has no promised delivery date.

## Repository Layout

```text
Termexo/
├── apps/desktop-ui/       # Angular desktop UI and browser preview
├── src-tauri/             # Rust core, PTY, agents, hooks, database, and commands
├── docs/architecture/     # Architecture notes for implemented versions
├── docs/images/           # README screenshots
└── Termexo.md             # Product design and long-term roadmap
```

## Development and Verification

Cargo can run directly on a fresh checkout. Install frontend dependencies with `npm --prefix apps/desktop-ui ci` before building the desktop UI.

```sh
npm run build
npm test
cargo test --manifest-path src-tauri/Cargo.toml
npm --prefix apps/desktop-ui run e2e:smoke
npm run tauri:build
```

With the local development server running, regenerate the README screenshots with:

```sh
npm run capture:readme
```

## Star History

<a href="https://www.star-history.com/?repos=gemron%2Ftermexo&amp;type=date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=gemron%2Ftermexo&amp;type=Date&amp;theme=dark" />
    <img src="https://api.star-history.com/svg?repos=gemron%2Ftermexo&amp;type=Date" alt="Termexo GitHub stars over time" />
  </picture>
</a>

## Contributing

Start with the [contributor guide](CONTRIBUTING.md) for a browser-only setup, checks for each part of the project, and the pull request workflow. [Find an open good first issue](https://github.com/gemron/Termexo/issues?q=is%3Aissue%20is%3Aopen%20label%3A%22good%20first%20issue%22).

## Code signing policy

An application to the free open-source SignPath Foundation program was submitted
on 27 October 2026 and is awaiting review. Read the [Code signing policy](docs/code-signing-policy.md)
and [Privacy and network connections](docs/privacy.md). Current build metadata records
whether signatures were requested and verified.

## License

Released under the [MIT License](LICENSE).
