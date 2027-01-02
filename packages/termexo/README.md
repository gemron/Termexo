# Termexo

**Your private AI engineering team.** This package runs the Windows, macOS or Linux desktop application for
[Termexo](https://www.termexo.com/). Let a connected AI use MCP to operate
Claude Code, Codex, OpenCode, Pi Agent, Grok Build, Antigravity, Kimi Code CLI
and Amp CLI. Find a terminal, send a prompt and read the reply. All eight agents
run in a local workbench you can view and take over — with a Global AI Work Center
(`Ctrl+Shift+K`), cross-agent project memory, GitHub Issue delivery drafts,
portable workflow templates, content previews, and optional phone access. MIT
licensed, with no Termexo account required. Install and sign in to the Agent CLIs
you use; Termexo does not include a model subscription.

## Install

The npm launcher requires Node.js 18.18 or later.

| Operating system | Included architecture | Requirements |
| --- | --- | --- |
| Windows | x64 | Windows 10 build 17763+; WebView2 Chromium 111+ |
| macOS | Apple Silicon (arm64) and Intel (x64) | macOS 12+ |
| Linux | x64 and ARM64 (aarch64) | glibc, GTK 3, WebKitGTK 4.1 and a graphical desktop session |

```sh
npm install --global termexo@latest
termexo
```

The same npm package includes five complete application builds across these three
operating systems, selecting the matching one locally. No separate Termexo
application download is needed. To update a global installation, run the install
command again, then restart Termexo and your Agent terminals.

On Windows, the npm launcher runs a versioned copy from `%LOCALAPPDATA%\Termexo\npm`.
If the first upgrade from an older release reports `EBUSY` or `EPERM` in the
Termexo npm directory, exit Termexo and stop any OpenCode or MCP processes still
using that directory. If a background process persists, restart Windows and run
the install command before reopening Termexo.

You can also run without a global installation:

```sh
npx termexo@latest
```

Run `npx termexo@latest` for the stable release or `npx termexo@0.31.2` for this exact version.

### GitHub Packages

The scoped distribution is available as [`@gemron/termexo`](https://github.com/gemron/Termexo/packages).
For npm installs from GitHub Packages, sign in with your GitHub username and a
classic personal access token with `read:packages`. Install under the local
`termexo` name so the command and the Windows updater can find it.

```sh
npm login --scope=@gemron --registry=https://npm.pkg.github.com --auth-type=legacy
npm install --global termexo@npm:@gemron/termexo@latest
termexo --version
```

### Linux system libraries

Unlike a `.deb` installation, npm does not install desktop libraries or run `sudo`.
On Ubuntu 24.04 and later, install the required system libraries first:

```sh
sudo apt-get install libwebkit2gtk-4.1-0 libgtk-3-0t64 libayatana-appindicator3-1 \
  libsecret-1-0 gnome-keyring fontconfig xdg-utils
```

Other distributions require equivalent libraries. Alpine/musl requires a source build.
Saving API keys needs an unlocked Secret Service keyring.

## Commands

```text
termexo              Start the bundled Termexo desktop app
termexo start        Start the bundled Termexo desktop app
termexo download     Open the latest release page
termexo --version    Show the launcher version
termexo --help       Show command help
```

Set `TERMEXO_PATH` to another `termexo.exe`, `Termexo.app`, or Linux executable to override the
bundled application. On macOS, the matching app is extracted once into
`~/Library/Caches/Termexo/npm/` and opened through Launch Services. Its archive
preserves executable permissions, resources and signatures. macOS packages use
ad-hoc signing and are not notarized; macOS may ask you to allow the app in
Privacy & Security. Windows packages are unsigned while code-signing approval is pending.

On Linux, the complete `usr/bin` + `usr/lib/Termexo` application is extracted into
`${XDG_CACHE_HOME:-~/.cache}/Termexo/npm/`, preserving executable permissions and
application resources. Cache entries include the version, architecture and
archive hash. Missing shared libraries, unsupported architectures and headless
launches produce a diagnostic. Application data remains in its separate XDG data
directory. `--help` and `--version` work without a display.

Linux desktop and npm distribution are available in v0.12.1. For source builds and
local package validation, see the [Linux guide](https://github.com/gemron/Termexo/blob/main/docs/linux.md).

## Version 0.31.2

- Each terminal follows confirmed Codex model, effort and Fast changes. Claude Code, Pi and Antigravity sync the settings they report.
- Choose supported effort and Fast settings at launch or from the toolbar when idle. Fast may cost extra.
- Sort workspaces, drag them into folders and filter by tag. A restored Codex terminal clears its previous failure badge when ready.
- Read the daily briefing in English or Chinese. Click the sidebar version to open About Termexo.

## Version 0.31.1

- **Lighter, steadier desktop and remote sessions.** On-demand terminal restore by default, off-thread PTY/Git cleanup, automatic WebView2 crash recovery, faster remote delivery with gzip caching, compact mobile controls, and automatic desktop terminal width reclaim after a phone connects.
- **Refreshed Work Center, launcher cards and daily briefing.** Workspace tool switches (Common Actions, Tasks, Git, Session Center) now live in Work Center (`Ctrl+Shift+K`), **+ New** and **Choose an Agent** use two-column cards with official-style brand marks, and the top bar adds an in-app AI Agent Daily Briefing drawer backed by `termexo.com/daily`.
- **Faster Work Center & cross-project workflows.** Blue unread badges with filtered bulk mark-read, delivery checks without reconnect replay, read-only cross-project **View here**, **Split and dispatch** with single-item retry, opt-in `~/TermexoMemory` sharing with preview, mobile **Needs attention** home, and Work Center P95 cut from 385.6 to 60.2 ms.
- **Search, direct editing and code folding.** Fuzzy/whole-word/regex/exclusion search in Project files, draggable tree and Markdown split dividers, direct desktop file editing with 3-second auto-save, code folding, Ctrl+right-click open in default app, and main window geometry restore.

## Version 0.31.0

- **Find the terminal that needs you.** Press `Ctrl+Shift+K` to filter unread questions, approvals, failures and reviews across projects. Queued terminals appear under Other terminals as Waiting to restore. They no longer inflate In progress. Open a failed restore to retry it from the terminal.
- **Carry decisions between agents.** Save notes with source excerpts in Project Memory, preview what you share and restore split layouts from saved work scenes.
- **Check a GitHub issue against the right commit.** Review follow-up comments, match checks to HEAD and prepare a local report and reply. Share workflow templates with Fleet or queue checks from your phone on Termexo Server.
- **Edit and review in the workbench.** Preview Markdown while typing, customize shortcuts and paste screenshots into all eight desktop agents. Check approval settings before starting a session. The default Full auto mode skips tool confirmations and disables the Codex sandbox.

## Version 0.30.0

- **Point an agent to the exact lines.** Pin the project tree on either side, select lines in a code preview and insert a reference such as `@a.log#L10-15` into the terminal. Add your instructions before sending.
- **Keep the terminal beside the result.** Drag tabs to a pane edge to split or to the center to merge. Arrange files, web previews, common actions, tasks, Git and the session center alongside terminals. Desktop users can also open separate windows.
- **Terminal input and permissions.** Improved Shift handling for Windows IMEs. Ctrl+C copies selected text and still interrupts a command when nothing is selected. Claude can now accept file edits or deny actions that need approval.
- **Remote access and updates.** Closing a remote tab hides the view. Read-only development previews require per-port approval on the host. Updates default to stable, with an optional beta channel in Settings.

## Version 0.29.0

- **Check an agent’s changes without leaving Termexo.** Open the folder button in the tab bar to search by filename or path and preview files read-only. Pin the tree beside the workbench or locate the current file from its preview.
- **Windows terminal recovery and input.** Eight agents can reuse their original launcher in PowerShell after an interruption. This release also addresses lost English text on Shift commit with some IMEs and accidental window restores when dragging the maximized tab bar.
- **Claude permissions.** Auto stays available and can still prompt for approval. The separate high-risk option to skip permission checks requires explicit confirmation and applies to one launch only.

## Version 0.28.1

- **Remote access scrolling fixes**. Scrolling up at the top of a normal-buffer terminal (such as Antigravity) now hydrates full ANSI scrollback inside the live terminal on demand instead of opening the plain-text history snapshot; alternate-screen terminals such as Codex suppress remote `?1003h` hover floods, send line-mode wheel reports above the composer, forward host-margin wheel events, and expand the remote input queue.
- **Provider allowance account routing fix**. Fixed system Grok, Kimi Code, OpenCode, and Pi accounts falling back to ChatGPT/Codex credentials; isolated Grok and OpenCode accounts now read their own directories.
- **Direct MCP common-action management**. Added `common_action_create` and `common_action_update` MCP tools and made `requestId` optional on `common_action_propose` so agents can add or edit saved project actions at any time without entering recognition mode.

## Version 0.28.0

- **Desktop SSH setup for Termexo Server**. Under **More tools → Remote hosts → SSH setup**, verify the SSH host key and install, upgrade with backup, or pair Termexo Server on ARM64 / x64 OpenWrt and iStoreOS routers on your LAN. Verified HTTPS host cards also add an **Open & share** shortcut.
- **Windows Codex self-update recovery and long-prompt hardening**. Detects in-place Codex updates on Windows desktop, pauses queued startup tasks or handoffs, confirms clean exit, and relaunches the exact saved Codex session; hardens long-prompt paste verification and interruption guards.
- **Agent compatibility alignment**. Fixed the missing `kimi` entry in automatic local MCP wiring, added Antigravity to the Task Board, and aligned Task Board and MCP documentation across all eight agents.

## Version 0.27.0

- **Share this computer’s network**. Connect to Termexo Server from the desktop app and choose a direct connection or a local HTTP proxy. Once enabled, sharing applies to new agents on that server and stops when you close the workbench or disconnect. Update both ends to v0.27.0.

## Version 0.26.1

- **Paste file paths**. Copy files or folders in your file manager and paste them into a desktop agent terminal. Termexo keeps the selection order, quotes paths with spaces and lets you edit the prompt before you press Enter.

## Version 0.26.0

- **Pinned actions**. Under **New → Common actions**, use the pin beside a command to keep it above the status bar. Each workspace has its own pins. Click once to start a command or open its running terminal. Use the adjacent menu to restart, stop or unpin it.
- **Terminal startup**. The desktop app restores visible terminals first and starts the remaining tabs in the current workspace gradually. To start saved terminals only when they become visible, choose **Settings → Window behavior → Restore terminals on startup → On demand**.
- **Large pastes**. Paste multiple lines into an agent terminal, review or edit the text, then press Enter to send it. Pasting and editing long drafts is faster.

## Version 0.25.2

- When you return to a browser tab or reconnect, the terminal matches the host's rows and columns before drawing the screen. This fixes vertical text, misplaced progress counters and overlapping output. Tap **Refresh screen** to redraw the terminal without restarting the session.
- You can now scroll to and select the last terminal on a phone, including in landscape or with the on-screen keyboard open.

## Version 0.25.0

- **Git view**. Open another folder, switch between recent repositories or follow the active session. Choose **Ask AI** to review changes, draft a commit message, commit, pull or push. Check the target and edit the instructions before sending.
- **Saved actions**. The compact view shows names and controls by default. Search, filter and reorder actions by dragging or using the arrow keys. Duplicate entries merge while running terminals and distinct environments are preserved.
- **Remote terminals**. Phones load the current screen first and fetch history on demand. On reconnect, Termexo catches up with missed output when possible, reducing blank screens and delays over a relay.
- **Windows screenshots**. Fixed an image conversion error when pressing Ctrl+V in Codex terminals with bitmaps copied by PixPin and similar capture tools.

## Version 0.24.1

- Press Ctrl+V in a desktop Codex terminal to paste a screenshot. If the clipboard contains both an image and text, only the image is pasted. Press Enter to send it.

## Version 0.24.0

- Choose **New → Amp CLI** to start a thread with an optional mode or model, continue the latest thread in the current directory or pick one in Amp. Install the CLI in Settings and sign in through Amp.
- Run Amp tasks on the Task Board, resume locally recorded threads in Session Center, connect to MCP automatically and hand off context to another agent.

## Version 0.23.1

- On Windows, dictating with Doubao IME now inserts the final text once, even when you correct yourself mid-sentence. No settings changes are needed.

## Version 0.23.0

- Get email alerts for input requests, approvals and errors. Open **More tools → Email notifications** to connect a mailbox using SMTP.
- Enable LAN HTTPS or a self-hosted HTTPS relay to reply in the running terminal. Anyone with the single-use link can use that terminal for up to 15 minutes from issue. Keep it private.
- Preserve the task and next action when long prompts fill the handoff budget. An over-budget draft stays editable.

## Version 0.22.0

- Open a remote workspace with a self-signed HTTPS certificate after verifying the fingerprint for that host.
- Install Codex CLI or Claude Code from the desktop app when a remote host cannot reach the package registry. Select a trusted offline package or let Termexo download the correct build.
- Run a separate headless workspace on Linux, Windows or macOS. The standalone `Termexo-server_*` archives are available on [GitHub Releases](https://github.com/gemron/Termexo/releases/tag/v0.22.0). This npm package launches the desktop app.

## Version 0.21.9

- Press `Ctrl+Shift+H` to search Session Center with multiple keywords. Select a conversation and press Enter to review its resume settings.
- Press `Ctrl+Shift+P` to open the prompt library. Edit a copy, save a favorite, or fill a terminal and send it when ready.
- Use `Ctrl+Shift+Space` to find terminals across workspaces. Batch model changes restart selected terminals for the same agent. Running terminals and those waiting for approval are skipped by default.
- Open a handoff from the current terminal to pass available context to another agent while keeping the source terminal open.

## Version 0.21.8

- Session Center identifies Codex subagents and lets you resume the main conversation.
- Choose a stacked or split terminal switcher view beside the New button. Termexo remembers your choice.

## Version 0.21.7

- Opening the tab switcher sinks the active terminal and fans remaining workspace tabs into a 3D layered stack behind it.
- Hovering across tabs keeps the layered stack visible while revealing the highlighted terminal's full live output and cycling earlier tabs behind it.
- Improved updater npm packument parsing and added automatic retry with proxy fallback for transient network or proxy tunnel errors.

## Version 0.21.6

- Hover over the right-side switcher or press Ctrl+Shift+Space to browse all workspace tabs.
- Drag terminals to reorder them and pin them to the tab bar. Order and pins are saved.
- Hover over a workspace agent icon to see the terminal title.
- On Windows, launching Termexo again brings the existing window to the front.
- Ctrl-click wrapped terminal links and paths without including surrounding punctuation or prose.

## Version 0.21.5

- Search and preview terminal sessions in the switcher.
- Upload or paste images with progress feedback in remote terminals. On phones, use Backspace from the shortcut bar and switch tabs while keeping your reading position.
- Ctrl-click either row of a wrapped address or file path to open the complete target.
- Drag the floating widget between displays with improved scaling and edge docking.

## Version 0.21.3

- The tray icon remains available while Termexo is running, and the enabled floating widget stays visible when the main window is hidden.
- The redesigned close dialog can remember your choice. Use Settings → Window behavior to ask, keep running in the background, or exit when closing the main window.

## Version 0.21.2

- Close the workbench to keep terminal tasks running in the background or exit and stop them.
- Linux ARM64 joins x64 in the bundled npm app and in the Debian downloads.
- Windows runs the bundled desktop app from a versioned cache outside the npm package so running processes leave package files available for upgrade.
- Supported Agent CLIs can receive the handoff prompt at launch.

## Version 0.20.1

- Fixes HTTP `CONNECT` proxy authentication (`407`) during Network Profile connection tests and improves npm-proxy / enterprise-CA handling and error diagnostics during in-app updates.
- Fixes fractional-DPI (`125%` / `175%`) edge residual lines on the floating widget helicopter canvas when particles diffuse to the perimeter.
- Redesigns the active terminal tab into a seamless bottom-fused sheet with borderless inactive status tabs, polishes the workspace sidebar and right inspector panel, fixes clicking empty space beside workspace agent icons, and removes the inner focus box inside the sidebar search input.

## Version 0.20.0

- Full Kimi Code CLI (`kimi`) integration: detection, npm and official script install/update, isolated `KIMI_CODE_HOME` accounts, lifecycle hooks, automatic MCP connection, session scanning, cross-agent handoff, launch dialog, slash commands, and Task Board execution.
- Refined terminal tab strip and pane header with floating pill tabs, `+N` overflow badge with quick-close actions, unified status pills, and cleaner single-accent styling.
- Click workspace sidebar agent icons to switch directly to the corresponding terminal.

## Version 0.19.0

- Choose Tide, Amber, Iris or Pine in Settings → Appearance. Tide pairs deep blue surfaces with a mint accent and is the new default. The workbench, terminals and floating widget share the palette. Workspace accent overrides are optional.
- Choose an interface font and a text size from 12 to 16 px independently of terminal text. Preferences persist across restarts. Secondary text has higher contrast, and wide, short windows keep terminals side by side.
- Antigravity CLI versions with `--settings` support now use per-session status-line settings and preserve the user's existing status-line command.

## Version 0.18.7

- Antigravity (`agy`) installs and updates now stream directly from the official release manifest with HTTP `Range` resume, live progress/speed, official SHA-512 verification, and no total download timeout.
- Fixed Termexo automatically reopening after being manually closed following a Windows in-app update.

## Version 0.18.6

- Added live streaming execution output and elapsed timing directly inside the Install & Update Agents panel.
- Removed automatic timeouts during agent CLI installs and updates (such as Antigravity `agy`).
- Added manual Stop (terminating the child process tree) and Retry controls.

## Version 0.18.5

- Fixed first-click Codex selection when restoring an Antigravity session from Session Center.
- Added per-workspace switches that remember which Common Actions, Tasks, Git, and Session Center tabs are open.
- Fixed visible borders and clipped shadows around the transparent floating HUD on Windows.

## Version 0.18.4

- Fixed duplicate IME commits in the Linux desktop terminal under WebKitGTK, including fcitx5 with Rime.
- Fixed the native `termexo --version` command so it prints the version and exits without opening the GUI.

## Version 0.18.3

- Stabilized remote terminals against repeated re-initialization and desktop/mobile focus-size fights (unfocused desktop guard, no-op ConPTY resize skip, monotonic remote `runtimeRevision`, and rows-only resize preservation).
- Added desktop-like `/` slash-command hints, quick run, and direct CLI `/` menu passthrough to the mobile terminal input across all 6 agents.
- Restored mobile access to the right-side Work Status panel with a direct top-right reveal button, keyboard-resize-resilient menus, and fixed mobile drawer grid anchoring and stacking.
- Reorganized expanded 3D floating HUD (`Active` / `All` / `Notices` tabs) with active agents and matched provider quotas side by side, per-terminal mini token sparklines, and edge-docking shrink mode.
- Fixed live token telemetry for OpenCode v2 (`session_v2` / `session_message`) and mid-turn Grok Build (`updates.jsonl`), plus custom account directory lookup.
- Refined 3D floating HUD rotor thermal thresholds with a subtler overdrive ember glow.
- Interactive 3D desktop floating HUD with live agent activity, token telemetry, notification quick-jump, and a Work status header toggle.
- Session Center resume picker (target Agent, model, and account) with automatic cross-agent / cross-account / model-switch context preservation.
- Improved terminal status accuracy across all 6 agents and global proxy / configured npm registry support for app updates.
- Smoother remote terminal updates when clear and redraw arrive separately.
- Per-task agent accounts and MCP profiles for tasks created or updated through MCP.
- Opt-in MCP access over the LAN and a first-prompt retry for OpenCode.

- Antigravity status reporting enabled by default with automatic session restore on reopen.
- Fixed Git commit diff loading display and stability.
- Compact Git history with older commits, commit details and branch comparison.
- Content previews fill the available workbench width.
- Windows x64, macOS Apple Silicon / Intel and Linux x64 builds in one npm package.
- Multiple content preview tabs and syntax highlighting that keeps source whitespace intact.
- Saved project actions with working directories and environment variables.
- Native Agent sessions, isolated multi-account support (Claude, Codex, OpenCode, Pi, and Grok Build), model profiles with `/v1/models` provider API discovery, and task status visibility.
- Optional remote access, including read-only links; the host computer must stay on.
- Local MCP control of supported agent terminals and tasks.
- An app update page with background downloads, verified packages and a mainland China mirror.
- Compact attention reminders and a visible active tab in narrow windows.
- A dropdown for extra tabs and a more visible selected tab.
- Terminal counts, prompts, handoffs, fonts and layouts in one menu.
- File links that continue across terminal output lines and a Git commit graph filter for local or locally tracked remote branches.

GitHub Actions builds and publishes the combined npm package and the Windows EXE/MSI,
macOS DMG and Linux `.deb` installers. See the [release notes](https://github.com/gemron/Termexo/releases/tag/v0.31.2)
and [full changelog](https://github.com/gemron/Termexo/blob/main/CHANGELOG.md).

## Let one AI operate another through MCP

Install and sign in to the agent CLIs you want to use, then:

1. In **Settings → AI control (MCP)**, enable the local server, keep automatic
   connection enabled, allow terminal access, and click Apply. Also allow task
   access if you want to create and execute tasks. Check for Running.
2. Start or restart an agent terminal in Termexo. All eight supported agents
   connect automatically as `termexo-desktop`; no address or token to copy.
3. Send this to the AI terminal and check for your actual workspaces and terminals:

> Use Termexo MCP to list my workspaces and terminals, and tell me which are running. Do not change anything yet.

Open an OpenCode terminal in the workbench, then try this from the connected AI:

> Use Termexo MCP to find the running OpenCode terminal in the current workspace. Send hi, submit Enter, and read its reply. If several terminals match, list their names so I can choose.

Existing-terminal interaction and Task-board execution work with all eight agent types
(Claude Code, Codex, OpenCode, Pi Agent, Grok Build, Antigravity, Kimi Code CLI and Amp CLI).
The terminal creation tool creates a Shell. Input delivery and task startup do not mean
completion: keep reading output and task status to check the actual result.

The MCP server is off by default and listens only on localhost, separately
from phone remote access. Terminal and task access default on when enabled;
settings access is separate, and agent tool approvals still apply. Keep the desktop window
open while using MCP. Grok and Antigravity use user-level configuration;
disabling automatic connection removes Termexo-owned entries.

Read the [English user guide](https://www.termexo.com/guide.en.html#ai-control)
or [中文使用说明](https://www.termexo.com/guide.html#ai-control) for first-call
examples, external clients and downloadable PDFs.

Project source and desktop releases are available at
[github.com/gemron/Termexo](https://github.com/gemron/Termexo).
