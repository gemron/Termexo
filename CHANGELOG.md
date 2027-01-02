# Termexo Changelog

Release notes for every Termexo version, newest first. The current release is summarised in [README.md](README.md).

## V0.31.2

- **Terminal toolbars follow the session.** Confirm a model, effort or Fast change in Codex to update just that pane. Claude Code, Pi and Antigravity sync the model and effort they report. Choose supported settings at launch or in an idle terminal.
- **Organize workspaces.** Switch between manual, folders-first and name sorting, drag workspaces into folders and filter by tag. Restored Codex sessions now clear stale failure badges when ready.
- **Briefings and version details.** The daily briefing follows the interface language and caches Chinese and English separately. Click the sidebar version to open About Termexo. [Release notes](docs/releases/v0.31.2.md)

## V0.31.2-beta.4

- **Choose reasoning effort and Fast per terminal.** Available controls depend on the agent and model. Set them at launch or resume an idle session with new settings from the toolbar.
- **About Termexo.** Click the sidebar version to copy it, explore the main features and open the website, GitHub or App updates. [Release notes](docs/releases/v0.31.2-beta.4.md)

## V0.31.2-beta.3

- **Three ways to sort the workspace sidebar.** Switch between manual order, folders first and sorting by name. Drop an item in the middle of a folder to group it, or at an edge to reorder it. Returning to manual order restores your arrangement.
- **Clearer tags and quicker editing.** Tag names and counts are separate. Click a tag to filter workspaces or add several tags from the workspace menu. Narrow sidebars collapse extra tags and keep your filters active. [Release notes](docs/releases/v0.31.2-beta.3.md)

## V0.31.2-beta.2

- **Fixed false failure badges after workspace restore.** When Codex is ready for input, the toolbar and sidebar no longer carry over a failed status from an earlier session. New errors and approval requests during startup stay visible. [Release notes](docs/releases/v0.31.2-beta.2.md)

## V0.31.2-beta.1

- **Daily briefing in your language.** The briefing is now published in Chinese and English at termexo.com/daily, and the in-app drawer picks the edition by interface language: Chinese interfaces read the Chinese issue, every other language reads the English one. Switching the app language switches the briefing, date picker and headlines with it, and offline caches stay separate per language. [Release notes](docs/releases/v0.31.2-beta.1.md)

## V0.31.1

- **Lower startup memory, smoother close and crash recovery.** Desktop defaults to on-demand terminal restore, moves PTY and Git watcher cleanup off the UI thread (fixing Windows `git.exe (0xc0000142)` shutdown popups), adds WebView2 renderer crash recovery, and cuts hidden-terminal and idle background work without sacrificing floating-widget animation smoothness. [Release notes](docs/releases/v0.31.1.md)
- **Faster remote sessions, compact mobile UI and desktop width reclaim.** Added PTY micro-chunk coalescing, remote event pre-filtering and gzip/immutable static asset caching. Tightened mobile controls for more screen space and automatically reclaim desktop terminal width on focus or keypress after a phone narrows it.
- **Launcher & Work Center redesign + in-app daily briefing.** Moved workspace tool toggles (Common Actions, Tasks, Git, Session Center) into Work Center (`Ctrl+Shift+K`), upgraded all eight agent marks to larger official-style two-column cards, and added the top-bar AI Agent Daily Briefing drawer backed by `termexo.com/daily` with offline caching and manual refresh.
- **Faster Work Center, cross-project collaboration and opt-in personal memory.** Blue unread alerts with filtered bulk mark-read, delivery checks without reconnect replay, read-only cross-project **View here**, **Split and dispatch** with single-item retry, opt-in `~/TermexoMemory` sharing with preview, mobile **Needs attention** home, and Work Center open P95 cut from 385.6 to 60.2 ms.
- **File search, direct auto-save editing, code folding and window restore.** Fuzzy/whole-word/regex/exclusion search in Project files, draggable tree and Markdown split dividers, direct desktop file editing with 3-second auto-save, code folding, Ctrl+right-click open in default app, localized Claude `Shift+Tab` labels, and main window geometry restore.

## V0.31.1-beta.4

- **Read the daily briefing in the app.** The new newspaper button in the top bar opens a right-side drawer with today's AI Agent Daily: lead activity, usage and resets, products and competitors, major news, and inference and outlook. A red dot marks an unread issue, dates switch to past issues, and source links open in your system browser. [Release notes](docs/releases/v0.31.1-beta.4.md)
- **Loaded from the website, cached locally.** Briefing content comes from the public pages at termexo.com/daily, not from GitHub. The latest issue is cached for offline reading. The briefing is published in Chinese.
- **Website gains a briefing module and comparison.** The homepage adds a Daily briefing card, a Daily nav entry and a bilingual comparison against herdr, T3 Code, Orca and Conductor.

## V0.31.1-beta.3

- **Check delivery before resending.** Work Center shows the source of the approval mode and flags stale or unknown quota readings. Check the original terminal when delivery is uncertain. Reconnecting never resends the prompt.
- **Work across projects.** View another workspace’s terminal in read-only mode. Split a task, review each prompt, retry a single failure and check the results together.
- **Include personal memory when needed.** Keep general preferences and project notes separate. Record lessons from reviewed tasks. Sharing is off by default and includes a full preview.
- **Resume on your phone.** Start with pending work and reviews. Drafts stay local while disconnected. Termexo checks the original process before resuming output and lets you rerun only failed diagnostics.
- **Open Work Center faster.** P95 time to first interaction fell from 385.6 to 60.2 ms in a local test with 1,000 tasks. [Test conditions and release notes](docs/releases/v0.31.1-beta.3.md)

## V0.31.1-beta.2

🎉 Happy New Year! Thank you to everyone who tried Termexo, shared feedback and helped us reproduce issues.

Hover over the Termexo logo in the top left for a little New Year’s surprise.

- **Edit files as you open them.** Each file gets its own tab. In the main desktop window, auto-save runs after three seconds of inactivity. Click the save status to adjust the delay or set it to 0 to turn it off.
- **Fold code.** Click a gutter arrow to collapse a block or its hidden line count to expand it. Customize the shortcuts, undo edits and cut across folds. Search expands only the blocks containing the match. [#72](https://github.com/gemron/Termexo/issues/72)
- **Mark alerts as read in bulk.** Work Center uses blue for unread alerts and respects your filters. Opening a terminal marks the current alert as read. Pending work updates when the agent resumes.
- **Restore your workspace.** The main window remembers its size, position, maximized state and full screen. Background terminals use measured pane dimensions when available to reduce premature wrapping in scrollback.

## V0.31.1-beta.1

- **Find files and folders.** Search names and paths with fuzzy matching, whole words, regular expressions and exclusions. Right-click a result or press → to reveal it in the project tree. [#72](https://github.com/gemron/Termexo/issues/72#issuecomment-8241043800)
- **Resize the project tree and preview.** Drag the edge of Project files or the divider between the Markdown editor and preview. Double-click to reset.
- **Open files directly from desktop terminals.** Ctrl+right-click a path to use the system default app. Ctrl+left-click still opens the workbench preview. [#72](https://github.com/gemron/Termexo/issues/72#issuecomment-8240717413)
- **Read Claude Code approval modes after Shift+Tab.** The toolbar uses localized mode labels. Hover to check the source of the mode and the saved launch setting. [#65](https://github.com/gemron/Termexo/issues/65#issuecomment-8240854613)

## V0.31.0

- **Find the terminal that needs you.** Press `Ctrl+Shift+K` to filter unread questions, approvals, failures and reviews across projects. Queued terminals appear under Other terminals as Waiting to restore. They no longer inflate In progress. Open a failed restore to retry it from the terminal.
- **Carry decisions between agents.** Save notes with source excerpts in Project Memory, preview what you share and restore split layouts from saved work scenes.
- **Check a GitHub issue against the right commit.** Review follow-up comments, match checks to HEAD and prepare a local report and reply. Share workflow templates with Fleet or queue checks from your phone on Termexo Server.
- **Edit and review in the workbench.** Preview Markdown while typing, customize shortcuts and paste screenshots into all eight desktop agents. Check approval settings before starting a session. The default Full auto mode skips tool confirmations and disables the Codex sandbox.

## V0.31.0-beta.8

- **Find unread alerts in Work Center.** Collapsed groups show a red unread count. Expand a group to see which items are new, or select **Unread** to filter across workspaces. Opening an item marks it as viewed and keeps pending work in **To do**. See the [follow-up in #72](https://github.com/gemron/Termexo/issues/72#issuecomment-8217082871).
- **Use your usual Claude Code permission settings.** Choose **Follow Claude settings** to keep Claude’s own default mode. **Smart auto** now requests `--permission-mode auto` on GLM and other gateways too. Use **Auto-accept edits** for the previous `acceptEdits` behavior. See [#65](https://github.com/gemron/Termexo/issues/65#issuecomment-8210059229).
- **Match the shortcuts in your IDE.** Bind `Ctrl+W`, `Ctrl+Alt+J`, `Ctrl+/` or a single function key in **Settings → Keyboard shortcuts**. The panel identifies conflicts and explains when a binding affects terminal input. See [#72](https://github.com/gemron/Termexo/issues/72#issuecomment-8205389580).

## V0.31.0-beta.6

- **Distinguish startup approvals from the current CLI mode.** The shield separates saved launch settings, recent CLI reports and pending changes. Claude Code’s smart option explains when it uses `auto` or `acceptEdits`. Reapply the saved setting after a temporary `Shift+Tab` change. Protected operations, including some reads outside the project, may still prompt. See [#65](https://github.com/gemron/Termexo/issues/65#issuecomment-8171153428).
- **Customize frequent actions.** The right sidebar toggle now sits beside Work Center. Change, check or reset bindings in **Settings → Keyboard shortcuts**. Fixed dropped Shift commits such as `test-aa` with Windows IMEs. **Settings → Workbench** adds an optional fullscreen renderer for Claude Code to help with blank space left by prompts. See [#72](https://github.com/gemron/Termexo/issues/72).
- **Preview Markdown as you edit.** The main desktop window offers preview, edit and split views. File previews can refresh on focus, workspace or folder changes, and at a chosen interval. Checks pause during editing. See [the follow-up in #72](https://github.com/gemron/Termexo/issues/72#issuecomment-8181244458).
- **Find pending work and reuse project decisions.** Work Center counts reflect your filters and actions take you to the relevant session or task. Project Memory adds a guided start, source lookup, and a review of selected notes before copying or sending. App updates and diagnostics now group versions, status and actions more clearly.

## V0.31.0-beta.5

- **Work Center remembers expanded and collapsed groups.** Expand In progress and collapse Completed terminals in the unfiltered view. Your choices persist across restarts. Changes made while searching or filtering are temporary. See [#70](https://github.com/gemron/Termexo/issues/70#issuecomment-8149685653).
- **Right-click to copy selected text in Markdown previews.** Select text in the rendered document and right-click to copy the visible text. A brief confirmation appears at the bottom and the selection stays in place. See [#71](https://github.com/gemron/Termexo/issues/71#issuecomment-8149498328).

## V0.31.0-beta.4

- **Switch approvals from the terminal toolbar.** All eight agents support Full auto, Smart auto and Manual approval. New sessions default to Full auto. Existing sessions retain their choices. Change the default in Settings → Approval policy. Full auto skips tool confirmations and disables the Codex sandbox. Use it only in trusted environments.
- **Adjusted Claude Code Smart auto for third-party endpoints such as GLM.** It now uses `acceptEdits` for file edits and some file operations. Commands such as SQL queries may still require approval. See [#65](https://github.com/gemron/Termexo/issues/65#issuecomment-8149696744).
- **Edit local text files in the preview pane.** Save with `Ctrl+S`. Termexo keeps your draft if the file changes on disk and warns before closing unsaved files or quitting.
- **Improved terminal input, pasted images and handoffs.** Use `Shift+Enter` for a new line in agent terminals. Confirming an IME candidate no longer submits the prompt. Preview grouped images as thumbnails and track the stage and elapsed time during a handoff.
- **Fixed MCP detection after Grok reformats its settings.** Termexo can reuse its existing proxy configuration. Project links now appear next to the version under Settings → App updates.

## V0.31.0-beta.3

- **Preview pasted images in the terminal.** Hover over a recognized marker such as `[Image #1]` for a quick look, or click to open the viewer. The image button at the bottom of the terminal also works when an agent shows no marker.
- **Fixed intermittent typing problems in Project Memory and Git file search.** Starting terminals no longer take focus from Project Memory. Pressing Enter to confirm an IME candidate no longer triggers a search or jumps to a file.
- **Fixed cleared terminal history reappearing after a split.** Resizing, splitting a pane or reconnecting now respects scrollback erasure while keeping output written after the clear. See [#68](https://github.com/gemron/Termexo/issues/68#issuecomment-8137201629).

## V0.31.0-beta.2

- **Fixed Work Center auto-closing during multi-terminal startup.** Anchored menus now dismiss on scroll only when the anchor's scroll container or document scrolls (ignoring unrelated `.xterm-viewport` scrolls), and mounting terminals no longer steal focus while Work Center is open.
- **Desktop `Ctrl+V` image paste for all 8 coding agents.** Extended clipboard image pasting beyond Codex to Claude Code, OpenCode, Pi Agent, Grok Build, Antigravity (`agy`), Kimi Code CLI, and Amp CLI across Windows, macOS, and Linux.
- **Open terminal links in the system browser.** Added an OSC 8 hyperlink handler and unified URL routing so external `http(s)://` links open in the default browser, local `file:///` links open in file preview at the target line, and localhost dev URLs remain in web preview.
- **Removed preview file size and line limits.** Lifted the 1 MB text, 30,000-line, and 24 MB media limits in file preview and optimized large image/PDF decoding while keeping binary and path-boundary checks intact.

## V0.31.0-beta.1

- **Global AI Work Center (`Ctrl+Shift+K`).** Centralize prompts waiting for input, approval requests, failures, and tasks awaiting review across workspaces with combined filters, `/` search, direct jumps, and one-click return restoring split layout, focus, and scroll line.
- **Cross-agent project memory and work scenes.** Store local project decisions with source excerpts, search local session transcripts safely, resolve concurrent edits, preview selected decisions before sending to another agent, and snapshot/restore split work scenes directly from the workspace menu.
- **Termexo Server mobile host queue.** Enqueue saved non-interactive actions from mobile with command/revision preview; runs survive disconnects, report exit codes and log tails, and mark restarts without auto-replay.
- **GitHub Issue delivery and local drafts.** Import public issues or offline snapshots, triage follow-up comments explicitly, fill the current Git HEAD with one click, attach passing checks, and generate local Markdown verification reports, beta release notes, and issue replies.
- **Portable workflow templates and Fleet verification hooks.** Share sanitized JSON v1 templates between Termexo and Termexo Fleet (including a QuickMark bug-fix & beta example) alongside desktop MCP verification endpoints.
- **Seven-language localization and usability fixes.** Removed hardcoded Chinese strings in the preview panel, completed 7-language translations for new modules, and fixed narrow-screen board overlays and transcript search partial reporting.

## V0.30.1-beta.2

- **Return to the line you were reading.** Opening a link and closing its preview now keeps your place in terminal history when that line is still available. Terminals at the bottom keep following new output.
- **Navigate by path.** Click a filename to see its folder, or a path segment to browse sibling folders. Choose a file to open it in a new tab. You can still type a path in the address bar. Choose **Project files** to locate the current file in the existing tree.
- **Preview local paths outside the project on desktop.** Ctrl-click a path such as `~/.claude/CLAUDE.md` in the terminal to open a read-only preview. Remote, Server and MCP previews remain scoped to the project.
- **Read the ends of long lines.** Fixed invisible scrollbars in HTML, Markdown and other source views. Wide Markdown tables and code blocks are easier to scroll.
- **Keep split-view controls together.** The tab switcher, project files and New stay next to the layout buttons. Pin the tree on the right to toggle both panels with one button and reopen the last selected tab.
- **Start a shell in the current project.** Use the adjacent folder button to choose another directory. Hovering over a tab shows a pointer until you start dragging.

## V0.30.1-beta.1

- **Know when Codex needs an answer.** Open the waiting banner to jump to the session that asked. Background tools keep running without clearing the alert. Multi-part questions stay open through the last answer.
- **Keep Files and Work status in the same sidebar.** Pin the project tree on the right and switch tabs to check progress without unpinning it.
- **Improved Shift handling in Windows terminals.** Following a Sogou IME report, Termexo now handles delayed English text commits after the composition has cleared, reducing missing or duplicate input.
- **Check Claude permissions.** Termexo verifies the launch flag when you select Auto. The terminal toolbar’s … menu separates the saved preference, the mode reported by Claude and the `Auto mode server` state last seen in `/status`.

## V0.30.0

- **Point an agent to the exact lines.** Pin the project tree on either side, select lines in a code preview and insert a reference such as `@a.log#L10-15` into the terminal. Add your instructions before sending.
- **Keep the terminal beside the result.** Drag tabs to a pane edge to split or to the center to merge. Arrange files, web previews, common actions, tasks, Git and the session center alongside terminals. Desktop users can also open separate windows.
- **Terminal input and permissions.** Improved Shift handling for Windows IMEs. Ctrl+C copies selected text and still interrupts a command when nothing is selected. Claude can now accept file edits or deny actions that need approval.
- **Remote access and updates.** Closing a remote tab hides the view. Read-only development previews require per-port approval on the host. Updates default to stable, with an optional beta channel in Settings.

## V0.29.0

- **Check an agent’s changes without leaving Termexo.** Open the folder button in the tab bar to search by filename or path and preview files read-only. Pin the tree beside the workbench or locate the current file from its preview.
- **Windows terminal recovery and input.** Eight agents can reuse their original launcher in PowerShell after an interruption. This release also addresses lost English text on Shift commit with some IMEs and accidental window restores when dragging the maximized tab bar.
- **Claude permissions.** Auto stays available and can still prompt for approval. The separate high-risk option to skip permission checks requires explicit confirmation and applies to one launch only.

## V0.28.1

- **Remote access scrolling fixes**. Scrolling up past the top of a normal-buffer terminal (such as Antigravity) now hydrates full ANSI scrollback inside the live terminal on demand instead of popping the plain-text history snapshot overlay; alternate-screen terminals such as Codex now suppress unpressed `?1003h` hover floods over remote links, dispatch line-mode wheel events above the composer, forward margin wheel events from `.terminal-host`, and use a 256-slot remote input queue.
- **Provider allowance account routing fix**. Fixed system Grok, Kimi Code, OpenCode, and Pi accounts falling back to `~/.codex/auth.json` and showing ChatGPT/Codex subscription allowance; isolated Grok and OpenCode accounts now read their own directories.
- **Direct MCP common-action management**. Added `common_action_create` and `common_action_update` MCP tools and made `requestId` optional on `common_action_propose`, allowing agents to add or edit saved project actions at any time without entering recognition mode (saved actions never auto-run).

## V0.28.0

- **Desktop SSH setup for Termexo Server**. Under **More tools → Remote hosts → SSH setup**, verify the SSH host key and install, upgrade with backup, or pair Termexo Server on ARM64 / x64 OpenWrt and iStoreOS routers on your LAN. Verified HTTPS host cards also add an **Open & share** shortcut.
- **Windows Codex self-update recovery and long-prompt hardening**. Detects in-place Codex updates on Windows desktop, pauses queued startup tasks or handoffs, confirms the process exited cleanly, and relaunches the exact saved Codex session; hardens long-prompt paste verification and user-input interruption guards.
- **Agent compatibility alignment**. Fixed the missing `kimi` entry in automatic local MCP wiring, added Antigravity to the Task Board, and aligned Task Board and MCP documentation across all eight agents.

## V0.27.0

- **Share this computer’s network**. Connect to Termexo Server from the desktop app and choose a direct connection or a local HTTP proxy. Once enabled, sharing applies to new agents on that server and stops when you close the workbench or disconnect. Update both ends to v0.27.0.

## V0.26.1

- **Paste file paths**. Copy files or folders in your file manager and paste them into a desktop agent terminal. Termexo keeps the selection order, quotes paths with spaces and lets you edit the prompt before you press Enter.

## V0.26.0

- **Pinned actions**. Under **New → Common actions**, use the pin beside a command to keep it above the status bar. Each workspace has its own pins. Click once to start a command or open its running terminal. Use the adjacent menu to restart, stop or unpin it.
- **Terminal startup**. The desktop app restores visible terminals first and starts the remaining tabs in the current workspace gradually. To start saved terminals only when they become visible, choose **Settings → Window behavior → Restore terminals on startup → On demand**.
- **Large pastes**. Paste multiple lines into an agent terminal, review or edit the text, then press Enter to send it. Pasting and editing long drafts is faster.

## V0.25.2

- When you return to a browser tab or reconnect, the terminal matches the host's rows and columns before drawing the screen. This fixes vertical text, misplaced progress counters and overlapping output. Tap **Refresh screen** to redraw the terminal without restarting the session.
- You can now scroll to and select the last terminal on a phone, including in landscape or with the on-screen keyboard open.

## V0.25.0

- **Git view**. Open another folder, switch between recent repositories or follow the active session. Choose **Ask AI** to review changes, draft a commit message, commit, pull or push. Check the target and edit the instructions before sending.
- **Saved actions**. The compact view shows names and controls by default. Search, filter and reorder actions by dragging or using the arrow keys. Duplicate entries merge while running terminals and distinct environments are preserved.
- **Remote terminals**. Phones load the current screen first and fetch history on demand. On reconnect, Termexo catches up with missed output when possible, reducing blank screens and delays over a relay.
- **Windows screenshots**. Fixed an image conversion error when pressing Ctrl+V in Codex terminals with bitmaps copied by PixPin and similar capture tools.

## V0.24.1

- Press Ctrl+V in a desktop Codex terminal to paste a screenshot. If the clipboard contains both an image and text, only the image is pasted. Press Enter to send it.

## V0.24.0

- **Amp CLI**. Open **New → Amp CLI** to start a thread with an optional mode or model, continue the latest thread in the current directory or pick one in Amp. Termexo can detect, install and update the CLI. Amp handles sign-in and approvals.
- **Tasks and handoff**. Run, monitor and interrupt Amp tasks from the Task Board. Resume locally recorded Amp threads in Session Center, connect to MCP automatically, hand off context to another agent and use shortcuts on mobile.

## V0.23.1

- **Windows dictation**. Fixed a bug that could insert a sentence twice or leave both the draft and the corrected text in the terminal when using Doubao IME. Each dictation now inserts the final text once. Intentional repeats still work. Thanks to [@jombLiu](https://github.com/jombLiu) for the steps to reproduce [#62](https://github.com/gemron/Termexo/issues/62).

## V0.23.0

- **Email alerts**. Open **More tools → Email notifications**, enter an email address and app password, then choose **Test and enable**. Desktop and headless hosts send mail over SMTP with presets for common providers. Input requests, approvals, errors and rate limits are on by default. Task completion is optional.
- **Reply from your inbox**. With LAN HTTPS or a connected self-hosted HTTPS relay, choose **Open terminal and reply** to see the running terminal and respond. The single-use link grants access for up to 15 minutes from issue. Opening the page never approves a request. Anyone who redeems the link can read and type in that terminal. Keep it private.
- **Session handoff**. Long drafts, prompt history and large file lists now leave room for the task and next action. Generation, edits and imports use the same estimate for the serialized JSON. If an edit cannot fit, the draft stays editable. Thanks to [@Galaxy-ht](https://github.com/Galaxy-ht) for [#61](https://github.com/gemron/Termexo/pull/61).

## V0.22.0

- **Headless server**. Run `termexo-server` under an unprivileged account and open the same workspaces and terminals from a phone or computer. Use LAN HTTPS, a self-hosted relay, or both. Read-only access is available. Closing the browser leaves tasks running. Restarting the server ends its terminals.
- **Remote hosts**. Paste `host:port` in the desktop app to connect over HTTPS. For a self-signed certificate, verify its SHA-256 fingerprint through a trusted channel before accepting. Trust applies to that host only. A changed certificate needs a new check.
- **Install an Agent from your computer**. If the remote host cannot reach the package registry, have the desktop app fetch the matching official Codex CLI or Claude Code package, or select a trusted offline package. The host verifies the file and checks the CLI version before replacement. Installation requires control access. Sign-in and model API access still belong on the remote host.
- **Remote typing**. Rapid input, pastes and the Enter key now reach the terminal in order.

## V0.21.9

- **Live terminal handoff**. Choose **Hand off to another Agent** from the terminal menu and select the model and account. The new terminal picks up the context while the original stays open.
- **Batch model switching**. Restart terminals running the same agent across workspaces with a new model and their existing accounts. Only idle and completed terminals are selected by default, leaving busy tasks alone.
- **Terminal switcher and floating widget**. Press Ctrl+Shift+Space to search across workspaces or filter by **Needs you**. Wide tab bars prioritize pinned and recent terminals. Hover over an agent in the widget to pause rotation and click to return to its terminal.
- **Session Center**. Press Ctrl+Shift+H to combine project, account, branch, and model keywords. Use ↑↓ to select a session and Enter to review its settings. Retry a failed launch without losing your choices.
- **Prompt library**. Press Ctrl+Shift+P to open the library. **Insert** and Ctrl+Enter in the editor both fill the terminal without sending. Termexo asks before replacing a draft.

## V0.21.8

- **Codex session recovery**. Session Center identifies subagent records and opens the corresponding main session for confirmation. The launcher checks saved records before starting Codex.
- **Terminal switcher views**. The switcher sits beside New. Choose between the stacked view and a split view with live terminal output beside the tab list. Termexo remembers the selected view.

## V0.21.7

- **Layered terminal switcher transition**. Opening the switcher sinks the active terminal and fans the other workspace tabs into a 3D layered stack behind it, rising smoothly back when closed.
- **Continuous cyclic hover preview**. Gliding across tabs keeps the layered stack visible, displays the highlighted terminal's full live output in place, and cycles earlier tabs translucently behind it with interruptible transitions.
- **Updater retry and proxy fallback**. Supports full npm packument metadata on configured registries and retries transient disconnects or closed proxy tunnels with scheme-aware proxy fallback.

## V0.21.6

- **Terminal switcher**. Browse all workspace tabs in a vertical list under the right-side switcher. Hover to open it, drag terminals to reorder them, and pin frequently used terminals to the tab bar. Order and pins persist.
- **Keyboard navigation**. Open the switcher with Ctrl+Shift+Space. Use the arrow keys to browse, Enter to switch, Ctrl+Up or Ctrl+Down to reorder, Alt+P to pin, and Esc to close.
- **Workspace controls**. Hover over an agent icon to see its terminal name. The Work Status collapse button now sits beside the title on the left.
- **Background operation**. On Windows, launching Termexo again restores the running window and keeps its sessions in place.
- **Terminal links**. Ctrl-click opens the complete wrapped link without trailing brackets or nearby Chinese prose. Paired brackets within a URL or file name are preserved.

## V0.21.5

- **Terminal tabs and switcher**. Single-pane tabs keep terminal controls within reach. Browse live terminal previews, search by name, and reveal clipped cards by hovering near the switcher edge.
- **Mobile remote access**. Running terminals accept input while their size is synchronizing. Switching tabs keeps loaded output and reading position. Choose or paste an image with progress feedback, and use the Backspace shortcut to edit a draft or send a terminal key.
- **Terminal links**. Ctrl-click either row of a wrapped web address or file path to open the complete target.
- **Floating widget**. Edge docking and dragging between monitors account for the active display's scale and work area.

## V0.21.3

- The tray icon appears at startup and stays available when the workbench is reopened. The floating widget stays visible in the background when enabled.
- The redesigned close dialog offers background operation, exit, and cancel. It can remember your choice. Settings → Window behavior lets you ask every time, keep Termexo running, or exit when the main window closes.

## V0.21.2

- **Background operation**. Closing the workbench offers to keep running, exit, or cancel. Restore the window from the Windows tray, the macOS menu bar or Dock, or the Linux tray or taskbar. Exiting stops the terminal process trees that Termexo manages.
- **Linux ARM64**. Added native Debian packages, application archives, npm payload selection, and the ARM64 installer path for in-app updates.
- **Windows npm upgrades**. The launcher runs a versioned copy outside `node_modules`, and in-app updates restart through the newly installed launcher.
- **Native context handoff**. Supported Agent CLIs receive the first prompt at launch, with terminal input as a fallback.
- **Mobile and remote terminals**. Improved keyboard and IME submission, added inline quick keys and message history, and deferred terminal attachment until a remote tab becomes visible. Large scrollback replays are streamed across frames.

## V0.20.1

- **Proxy auth probe & npm-proxy updater fixes**: Network Profile connection tests now include `Proxy-Authorization: Basic` on HTTP `CONNECT` probes and read full response headers; in-app updates now send clean Title-Case `Proxy-Authorization` headers via `custom_http_auth` (handling special-character passwords reliably), apply enterprise CA certificates across both GitHub and npm clients, support `http://` tarballs from configured private npm registries, validate `npm proxy`/`npm https-proxy` schemes, and display actionable root causes for request errors.
- **Floating widget fractional-DPI artifact fix**: Cleared the full physical canvas backing store in identity coordinates and added soft perimeter feathering on the helicopter drone canvas so 125%/175% display scaling never leaves glowing right/bottom edge lines when particles diffuse.
- **Docked fused active tabs & sidebar polish**: Elevated the active terminal tab into a bottom-fused sheet with concave outer fillets and top accent crown while removing competing box borders from inactive completed/status tabs; refined the left workspace sidebar and right inspector panel, fixed clicking the empty space next to agent icons on workspace cards, and removed the duplicate inner focus rectangle on the workspace search input.

## V0.20.0

- **Full Kimi Code CLI (`kimi`) integration**: Added automatic detection, npm (`@moonshot-ai/kimi-code`) and official script install/update, isolated multi-account `KIMI_CODE_HOME` profiles with interactive `/login`, reversible lifecycle hooks (`config.toml`), automatic MCP wiring (`mcp.json`), session scanning and cross-agent context handoff, launch dialog, slash commands, and Task Board execution.
- **Refined terminal tab strip and pane header**: Redesigned the tab bar with floating pill tabs, hover-fading dividers, non-cramped active captions, a `+N` overflow badge with inline status dots and quick-close buttons, and a cleaner single-accent pane header with unified status pills, model badges, and separated pane controls.
- **Workspace agent icon switching & test hardening**: Clicking agent icons in workspace sidebar cards jumps directly to the matching terminal; added MCP enum validation and terminal theme preset tests alongside updated bilingual guides and architecture documentation.

## V0.19.0

- Choose Tide, Amber, Iris or Pine in Settings → Appearance. Tide pairs deep blue surfaces with a mint accent and is the new default. The workbench, terminals and floating widget share the palette. Workspace accent overrides are optional.
- Choose an interface font and a text size from 12 to 16 px independently of terminal text. Preferences persist across restarts. Secondary text has higher contrast, and wide, short windows keep terminals side by side.
- Antigravity CLI versions with `--settings` support now use per-session status-line settings and preserve the user's existing status-line command.

## V0.18.7

- Antigravity (`agy`) installs and updates now download directly from Google's official release manifest with live progress/speed, HTTP `Range` resume, official SHA-512 verification, and no total download timeout, avoiding `agy update`'s internal Go `Client.Timeout` interruptions on slower connections.
- Fixed an issue on Windows where manually closing Termexo after an in-app update caused the update helper to reopen it automatically.

## V0.18.6

- Added a live execution output panel to Install & Update Agents showing the active command, elapsed timer, and streaming `stdout`/`stderr` output with one-click copy.
- Removed automatic timeouts during agent CLI installs and updates so slow downloads such as Antigravity (`agy`) are no longer cut off mid-run.
- Added manual Stop (terminating the full child process tree) and Retry support during both check and install/update phases.

## V0.18.5

- Fixed the first-click selection of Codex when restoring an Antigravity session from Session Center. The selected agent stays in place when installation details refresh.
- Added per-workspace switches for Common Actions, Tasks, Git, and Session Center. Termexo remembers which tabs are open when you restart the app.
- Fixed visible borders and clipped shadows around the transparent floating HUD on Windows, including at fractional display scaling.

## V0.18.4

- Fixed duplicate Chinese input commits on Linux desktops using WebKitGTK, including fcitx5 with Rime. Each direct IME commit is sent to the terminal once. [#49](https://github.com/gemron/Termexo/issues/49)
- Fixed `termexo --version` so the native executable prints its version and exits without opening the GUI. The Linux npm smoke test now checks both the launcher and the native executable without a display.

## V0.18.3

- **Eliminated repeated remote terminal re-initialization and focus/size fights.** Background desktop windows no longer claim PTY size or terminal focus without `document.hasFocus()`, ConPTY skips redundant same-size resizes, remote workspace sync preserves the higher `runtimeRevision` without remounting panels, and height-only resizes (such as mobile virtual keyboards) no longer clear and replay the terminal.
- **Desktop-like `/` slash-command hints in mobile terminal input.** Added a `/` trigger button and live filtered command suggestion drawer above the mobile composer across all 6 agents (supporting English prefix/substring and localized Chinese search, quick one-tap send, direct `/` passthrough to open native CLI slash menus, and non-bracketed submission for single-line slash commands).
- **Restored right-side Work Status panel access on mobile.** Restored the direct top-right Work Status reveal icon on narrow phone screens (with compact 365px topbar rules), kept overflow menus anchored open across height-only mobile keyboard resizes, and fixed mobile overlay drawer CSS grid anchoring and stacking above the scrim.

## V0.18.2

- **Reorganized expanded 3D floating HUD with active agents and matched provider quotas.** Added `Active` / `All` / `Notices` tabs; the default `Active` view splits live agents alongside only the provider quota groups they are currently consuming, with inline remaining-quota pills and bidirectional hover highlighting.
- **Per-terminal mini token sparklines.** Every terminal card inside the floating HUD now plots a smooth rolling SVG token-rate curve alongside cumulative tokens and live `tok/s`.
- **Floating HUD edge docking and shrink mode.** Drag the floating HUD to the left or right screen edge (or click the dock button) to collapse it into a slim vertical pill with a mini 3D rotor and active badge, persisting the docked edge across restarts.
- **Live token telemetry fixes for OpenCode v2 and Grok Build.** Added OpenCode v2 (`session_v2` / `session_message`) SQLite support and custom account `config_dir` lookup, plus real-time Grok Build mid-turn telemetry via `updates.jsonl` (`_meta.totalTokens` + `turn_completed`), `signals.json` context usage, and custom `GROK_HOME` lookup.

## V0.18.1

- **Refined 3D floating HUD rotor thermal curve and subtle overdrive glow.** Raised the ignition threshold so everyday concurrency, short bursts, and mouse interactions never trigger flames prematurely, keeping sustained peak overdrive visually restrained with soft warm embers and delicate micro-sparks.

## V0.18.0

- **Interactive 3D desktop floating HUD with real-time token telemetry.** Added an always-on-top transparent 3D floating HUD toggled from the Work status header or More tools menu, showing live agent activity, token usage and burn rate, quotas, and one-click notification jumps; the interactive 3D rotor parks when idle and shifts from calm cool blue to blazing overdrive at peak load.
- **Session Center resume picker and context preservation across agents, accounts, and model switches.** Resuming from Session Center prompts for target Agent, model, and account (defaulting to previous settings) and extracts local transcripts across all 6 agents for cross-agent or cross-account handoff; in-terminal account and model switches preserve context via native resume or automatic transcript/scrollback handoff.
- **More accurate terminal status across all 6 agents.** Refined startup, active, waiting, and idle state transitions across Claude Code, Codex, OpenCode, Pi Agent, Grok Build, and Antigravity.
- **Proxy- and registry-aware app updates.** Automatic and Mainland China update modes now use the enabled global default proxy profile (including SOCKS, TLS, and configured npm registry), while Official sources skips the configured registry.

## V0.17.2

- **Smoother terminal updates in the remote browser.** If an erase command arrives ahead of its replacement content, the terminal briefly keeps the previous screen visible and applies the update together.
- **Choose accounts and tools per task through MCP.** Select the agent account and the MCP profiles to load when creating or updating a task through MCP. LAN access to the MCP server is opt-in and still requires a token.
- **More reliable OpenCode task prompts.** Termexo retries the first prompt once if OpenCode still shows an empty composer after startup.
- **Termexo Fleet preview on the website.** The website and project README now include preview screenshots.

## V0.17.1

- **Antigravity status reporting is enabled by default.** Removed the standalone toggle and opt-out setting; Termexo automatically installs and refreshes the status feed whenever an Antigravity terminal starts or reconnects.
- **Automatic restore for Antigravity sessions on reopen.** Reopening Termexo now resumes Antigravity terminals with their recorded conversation ID (`--conversation`) or falls back to `--continue`, and fixes resuming Antigravity sessions from Session Center and launching them from tasks.
- **Fixed Git commit diff loading display and stability.** Resolved a DaisyUI `.status` class collision that squeezed the loading indicator into a vertical column with a grey dot, and kept unrelated workspace or terminal state updates from cancelling or resetting in-flight revision diffs.

## V0.17.0

- **See more commits at once.** The graph now uses 32-pixel rows, down from 48, with colored lines for branches and merges. Select **Load older commits** to continue through the selected history.
- **Open a commit to see what changed.** View its full message, author, date, hash and changed files. Pick a file to see additions and deletions. Merge changes are shown against the first parent.
- **Compare branches directly.** Choose local or tracked remote branches to see how many commits are unique to each side and review per-file differences from the base branch to the target. A button swaps the branches.
- **Content preview fills the available width.** The preview uses the space freed by the Work status panel. The panel returns to its previous state when you switch back to a terminal.

## V0.16.0

- **Multi-account isolation for OpenCode, Pi, and Grok Build.** Manage isolated accounts for OpenCode (`XDG_DATA_HOME`), Pi Agent (`PI_CODING_AGENT_DIR`), and Grok Build (`GROK_HOME`) in **Settings → Accounts**, pick an account at launch, scan sessions per account, and switch accounts from a terminal's account chip.
- **Fetch available models from provider APIs.** Click **Fetch models from API** in **Settings → Models** to query OpenAI- or Anthropic-compatible `/v1/models` endpoints using either an inline API key or a saved keyring credential over the active workspace proxy, then pick models directly from the dropdown.
- **More reliable multi-account sign-in and switching.** Windows login terminals now exit with the CLI exit code so sign-in confirmation completes reliably; system and reconnecting login terminals no longer inherit model keys or hooks; exited terminals can switch accounts cleanly; background status refreshes update in place without reordering lists, and deleting a default account restores the system default and removes its managed folder.

## V0.15.0

- **Open the update page from a reminder.** Select **View update** to see the installed version and release notes in **Settings → App updates**. The More tools menu keeps a badge after the reminder closes.
- **Download first and install when ready.** Keep working while Termexo downloads and verifies the package. Windows offers **Close and install** when ready. macOS and Debian-based Linux can open the platform installer.
- **Faster downloads in mainland China.** Choose Automatic, Mainland China acceleration, or Official sources. Automatic prefers the China mirror in Simplified Chinese. Termexo tries the official sources if the mirror is out of date or the download or verification fails.
- **Waiting and error reminders stay above the workbench.** A compact banner leaves terminals and the task board usable. The notices list opens below the bell and closes with Escape or an outside click.
- **The active tab stays visible in narrow windows.** Compact notice and connection indicators leave room for the active tab, New and terminal tools.

## V0.14.0

- **Find tabs when the row fills up.** Extra tabs move into the dropdown beside **New**. Pick one to bring it back into the row. A stronger background, bold text and a bright bottom edge mark the selected tab.
- **Open terminal tools from one button.** Select the sliders icon to open a panel below it with terminal counts, prompts, handoffs, font settings and split layouts.
- **Open the full file path from terminal output.** Ctrl-click a path that wraps onto another line. Termexo checks the continued path inside the project when the first fragment cannot be found.
- **Browse Git commits by branch.** Open **Commit graph** in the Git tab and choose a local or locally tracked remote branch. Colored lines show branches and merges. Each row shows the commit message, author, date and hash.

## V0.13.0

- **Simpler model settings.** Choose a provider, account and model when launching an Agent. Switch Claude Code and Codex models from the terminal header and review the choice before restarting the session.
- **A compact workbench.** A single tab row keeps workspaces and terminals close together. Open saved actions, tasks, Git and session history as tabs from **New**, and find settings, language, remote access and notifications in the **⋯** menu.
- **Two terminal layout controls.** Maximize a terminal from its title bar to hide the workspace sidebar, Work status and tabs. Fill layout expands a pane within the terminal area. Restore the prior layout with the title-bar control or **Shift+Esc**.
- **Saved remote hosts.** Save and check connections from a single list, and open each host in a dedicated window.
- **Git, saved actions and session reliability.** Navigate diffs more easily, control saved actions from their terminals, retry a failed terminal shutdown, and see grouped Antigravity quota windows.

## V0.12.1

- Remove the built-in One Ring panel, workflow engine, internal Worker bridge and related agent launch integration.
- Remove its bundled Node.js runtime, engine, plugins and resources from Windows, macOS, Linux and npm packages.
- Restore the npm launcher's Node.js minimum to 18.18. Cargo no longer requires generated workflow resources on a fresh checkout.
- Reopen previously managed workflow terminals as ordinary agent sessions while preserving saved workflow data.
- Preserve Linux support, public MCP tools, remote read-only links, common command environments, account authorization and mobile input fixes.

## V0.12.0

- **Linux desktop and npm distribution.** Ship a Debian package and complete application archive, with native desktop, PTY and npm installation checks, alongside Windows and both macOS architectures. Thanks to [wuyh410](https://github.com/wuyh410) for [#45](https://github.com/gemron/Termexo/pull/45).
- **Built-in One Ring workflows.** Integrate workflow launch and review into the workbench, bundle the MCP runtime, and improve native worker routing, Codex hook identity and Windows paths. Includes [#41](https://github.com/gemron/Termexo/pull/41).
- **Saved actions with execution context.** Search and organize commands, choose working directories and set per-command environment variables. AI discovery supplies directory and environment settings for review and reuse.
- **Independent read-only remote links.** Keep a control connection while sharing a viewer link with backend-enforced permissions.
- **Clear account authorization feedback.** Show account-specific steps and verification status, invalid-code errors, a 30-second response timeout and a fresh-login retry. Prevent existing credentials and stale terminal events from falsely confirming a new attempt.
- **Stable mobile input and fewer redraws.** Use a separate touch input field, disable xterm's moving hidden input, retain failed drafts, batch output and replay history atomically.
- **Preview, translation and quota improvements.** Refine preview navigation, Markdown rendering and controls, translate remaining German toolbar labels, and improve Antigravity credentials and quota-window labels. Document One Ring staging before direct Cargo commands.
- **Updated dependencies.** Includes Angular and Rust updates from [#43](https://github.com/gemron/Termexo/pull/43).
- **Keep npm publishing within its size budget.** The launcher requires Node.js 24+ and reuses its Node executable on Windows; standalone installers retain a bundled runtime. Validate the packed archive size before uploading.

## V0.11.0

- **Preview content in its own tabs.** Open multiple file or website previews alongside terminals, switch files without losing the browser, resize the panel, and highlight code without changing whitespace. MCP can open project and web previews without unrelated terminal activity stealing focus.
- **Discover and review saved actions in one flow.** A compact view keeps discovery progress and results together, with select-all, individual edits, duplicate removal, and a fixed confirmation footer.
- **Control third-party notifications.** A global toolbar switch covers configured notification channels. Notifications include local time and session context; Windows WeChat delivery restores minimized windows and locates the configured contact before sending.
- **Build for macOS.** Apple Silicon and Intel builds include platform-specific terminal, account, path, notification, and file-opening support. macOS packages use ad-hoc signing and are not notarized.
- **Publish desktop and npm releases from GitHub Actions.** Version tags run tests, build Windows EXE/MSI and both macOS architectures, combine all three builds into one npm package, verify checksums and source commits, and publish using npm OIDC provenance. On Mac, `npx termexo` selects the matching complete app, caches it and opens it with Launch Services. SignPath Foundation approval remains pending; Windows packages are currently unsigned.

## V0.10.15

- **Organize workspaces in a tree.** Create nested folders, reorder projects and folders by dragging, add tags and icons, search the sidebar, and open a project directory from its menu.
- **Choose how to sign in.** Claude Code accounts support browser, Console and SSO sign-in; Codex supports browser and device-code sign-in. Save the account and start its login terminal directly in the current project.
- **Discover models and available upgrades.** Model settings load a public model directory and visible models from the local Codex cache, with upgrade suggestions for supported default profiles and an explicit choice before applying changes.
- **Confirm before closing active work.** Running Agent terminals ask for confirmation near the close button; account login terminals use their own status so they do not appear as coding tasks.

## V0.10.14

- **Easier Agent installation and updates.** Settings → Install & update shows six Agents with clear readiness states. Install a missing Agent with one click, check existing versions before updating, and return to the result after closing settings. Advanced version, command and log details stay collapsed.
- **Official Antigravity upgrades.** Existing installations use `agy update`, avoiding the install script's already-installed skip.
- **Reminders keep flashing until handled.** Approval, input and completion notices keep the Windows taskbar icon flashing until acknowledged or cleared, including after activating the window.
- **Pi Agent joins the workbench.** Install and launch Pi, resume native sessions, execute tasks, receive lifecycle events and connect through local MCP. Thanks to [wuyh410](https://github.com/wuyh410) for the integration in [#33](https://github.com/gemron/Termexo/pull/33).
- **Clear setup and network recovery.** Missing Node.js has a guided setup link, newly installed npm can be found without restarting Termexo, and a failed version lookup shows retry and network settings instead of offering an unverified update.

## V0.10.13

- **Cleaner proxy environment on Windows.** Only the uppercase `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY` and `NO_PROXY` forms are injected there, instead of two casings fighting over one system variable. Unix keeps both spellings.
- **Every terminal gets the default network profile.** Tasks, new terminals, MCP-created terminals and remote terminals all launch with the same proxy; plain shells no longer miss it.
- **Older OpenCode CLIs scan again.** Session queries retry once without `--pure` when the installed CLI predates the flag, instead of failing the whole scan.
- **Codex session titles lose instruction markup.** Titles no longer show raw AGENTS.md instruction text; markup-only titles fall back to the default session name.
- **Completed tabs read apart from the selected one.** Finished terminals show a check mark instead of a bottom bar, which now belongs to selection alone.

## V0.10.12

- **Desktop and mobile terminal control stay in sync.** Reconnecting or switching between phone and desktop views no longer leaves the desktop terminal stuck without input or scrolling.
- **Windows clipboard paste works in the terminal.** Ctrl+V, Ctrl+Shift+V, Shift+Insert and the context menu send clipboard text to the active Agent.
- **Mobile shortcuts follow the selected Agent.** The Codex keypad includes ⇧← to edit queued input; each Agent keeps its own shortcut panel.
- **Agent failure notices are clearer.** Global failure popups now use red styling.

## V0.10.11

- **Codex resumes idle and reports completion.** Restoring a saved session no longer treats process startup as active work. When lifecycle callbacks are missing, Termexo follows new main-session rollout events for thinking, completion and interruption, without replaying history or treating side conversations as completed tasks.
- **Grok and Antigravity launch fixes.** Grok status hooks use correctly quoted PowerShell commands on Windows. Blank or BOM-only Antigravity MCP configuration can be initialized safely; malformed non-empty configuration remains untouched.
- **Mobile shortcuts match the Agent.** The floating shortcut button opens a panel suited to Claude Code, Codex, OpenCode, Grok Build, Antigravity or a plain shell.
- **Remote access is easier to find.** A top-bar entry explains LAN access and internet relay setup, links to self-hosting instructions, and offers free-relay test applications by email.
- **Clearer MCP setup and project links.** Updated bilingual guides and PDFs walk through enabling MCP and making a first tool call. Settings provide homepage and GitHub Star links.

## V0.10.10

- **Control the workbench through MCP.** Enable the local server in Settings → AI control (MCP), with separate terminal, task and settings permissions. Its 19 tools query workspaces, read and write terminals, manage and execute tasks, and update existing model and network profiles. The server starts disabled, listens only on localhost, and stores its independent token in Windows Credential Manager.
- **Automatically connect Agents launched by Termexo.** With the server enabled, automatic connection defaults on for Claude Code, Codex, OpenCode, Grok Build and Antigravity. New terminals, restarted native sessions and task execution share the connection path. Existing MCP configuration is preserved and launch commands contain no token. Restart already running Agents; Grok and Antigravity use user-level configuration, with Termexo-owned entries removed when automatic connection is disabled.
- **Verified the release MCP bridge with real clients.** The release stdio bridge completed a handshake, discovered 19 tools and queried workspaces. An automatically connected Codex task session actually called MCP; Grok discovered tools, a private OpenCode V2 server connected, and Antigravity recognized its configuration. See the [integration record](docs/mcp-live-test.md) for coverage and prompt-delivery limits.
- **Updated the website and user guides.** Both languages and downloadable PDFs explain setup, automatic connection, permission controls, external clients and what a successful tool call means.

## V0.10.9

- **Workspace agent states fit in a compact row.** Agent icons keep terminal order and state colors without repeated labels. Hovering an icon shows its terminal's current name, including renames.
- **Completed work can be acknowledged in its terminal.** A completed agent shows a Confirm completion button. Confirming clears its notice and returns a live terminal to idle, or marks an exited terminal stopped.
- **Terminal branch names come from Git.** The selected terminal shows the branch reported for its launch directory by the repository overview. Until Git confirms a branch, and for other visible terminals, the footer leaves the branch blank instead of showing a saved guess.

## V0.10.8

- **Agent status matches its real work.** Claude Code, Codex, OpenCode, Grok Build, and Antigravity status flows were checked against their installed CLIs and saved events. OpenCode 2 now loads the correct plugin API and reports execution, input requests, failures, and completion; Grok Build now reports lifecycle events through its hooks. Startup and delayed idle reports no longer overwrite newer states.
- **Workspace rows show agents at a glance.** The Git branch line is replaced by each agent's name and state: idle is gray, running and thinking flash green, errors and approval requests are red, and completion has a green check mark.
- **Closing an active terminal is clearer.** Its confirmation appears below the top toolbar with a short entrance animation.

## V0.10.7

- **A clearer first run.** New and empty workspaces guide you through choosing a project, checking Agent CLIs, and opening launch configuration. Available CLIs appear first; detection failures, missing installations, and repair actions have distinct states and retry controls in all seven interface languages.
- **Project creation finishes before Agent launch.** Termexo remembers the Agent you selected, waits for the project to save, and prevents duplicate submissions. A save failure keeps your inputs and selection so you can retry; cancelling clears the pending Agent choice.
- **Launch problems explain the next step.** Blocked launch reasons are visible beside the action for keyboard and touch users.
- **Updated product introduction and demo.** The website and bilingual READMEs focus on the Windows multi-Agent workflow and link to a real 30-second desktop recording. Media content hashes ensure returning visitors get the current video and poster.

## V0.10.6

- **OpenCode v2 keeps the selected proxy.** Each Termexo session starts a private OpenCode server with its workspace proxy environment. Restored terminals rebuild the proxy and hook settings; existing saved commands gain the private-server flag when launched again.
- **OpenCode installation uses its current npm package.** The CLI installer now installs `@opencode/cli`.

## V0.10.5

- **Todo board persistence and snapshot transfer.** Task board snapshots are now saved to the local SQLite database, persisting across app restarts; snapshots can also be exported or imported as backup files, with real-time updates broadcast to connected remote clients.
- **Faster, lightweight Antigravity allowance queries.** Quotas are queried directly via the Antigravity HTTP quota endpoint rather than spawning background CLI runs, keeping the UI snappy and quota refreshes instant.

## V0.10.4

- **Grok Build joins the workbench as a fifth agent.** Detect and launch its CLI from a workspace,
  resume its sessions, and select it for tasks. Its usage card recognizes an exhausted free allowance
  and no longer presents an unavailable percentage as 0%; the agent also has its own icon.
- **Session code changes and the Git panel stay current.** Change counts and file lists refresh after
  the app has been open, instead of dropping to zero or becoming empty.
- **Terminal startup is quieter.** The launch command is hidden behind a startup animation. Claude Code
  accepts Ctrl+V paste, and the close confirmation uses the correct actions and wording for a running agent.
- **Workspace controls are easier to use.** Drag workspace rows to reorder them; the row menu appears
  on hover or keyboard focus. The task board no longer duplicates the global Settings button, and
  dialogs, menus, and responsive layouts received further fixes.

## V0.10.3

- **Codex no longer finds `]11;rgb:…` typed into its prompt.** Codex CLI asks the terminal for its
  colours when it starts and reads any answer later than about a tenth of a second as typing. Every
  window showing the terminal used to answer, so with the desktop and a phone open at once — or an
  answer crossing the relay too slowly — the extra reply landed in the input box. Termexo now answers
  colour queries itself, once and at once, whoever is watching; OpenCode gets its colours the same way.
- **Ctrl+click opens links wherever the pointer already rests.** Pressing Ctrl over a link used to
  find nothing until the pointer left the line and came back. The underline and hand cursor now
  follow Ctrl immediately, and a plain click still only selects.
- **Text copied in OpenCode reaches your clipboard.** OpenCode keeps its own selection and copies it
  on Ctrl+C through the terminal's clipboard sequence (OSC 52), which the terminal used to ignore — in
  a phone or other browser nothing was copied at all. The window you are using now receives it;
  requests to read the clipboard are refused. To select with the terminal itself inside OpenCode or
  Claude Code, hold Shift while dragging and right-click to copy.

## V0.10.2

- **Terminal status you can trust for all four agents.** Every state — running, waiting for approval,
  waiting for input, failed and completed — was checked end to end against real Claude Code 2.1.270,
  Codex CLI 0.154, OpenCode 1.18.30 and Antigravity 1.2.2 sessions, and the defects found are fixed.
  A state change reaches the interface in about a second.
- OpenCode terminals report completion again: every turn used to end stuck on "thinking". A turn that
  errored stays failed instead of turning into "completed" two seconds later, and interrupting, declining
  an approval or dismissing a question returns the terminal to idle.
- **Failures and rate limits now notify** — attention banner, global notice panel and desktop
  notification — and a failed terminal shows the error colour in the tab strip and inspector. The task
  board card now says the agent reported an error rather than that its terminal ended.
- Claude Code: a question it asks shows "waiting for input" instead of "waiting for approval"; `/clear`
  no longer flashes "stopped" or marks the task failed; a finished turn is no longer followed by a
  second "waiting for input" notice a minute later; failures are classified from the error code rather
  than from words in the reply.
- Codex CLI: interrupting a turn or declining an approval returns the terminal to idle; your own
  `notify` program (for example Computer Use) keeps running inside Termexo terminals; an API error Codex
  prints marks the terminal failed.
- Antigravity: opening a terminal no longer notifies "task completed"; a turn completes exactly once;
  declining an approval returns to idle; status updates are no longer written several times a second.
- A freshly launched agent shows idle rather than running. Pressing Esc to interrupt, or answering an
  approval with a number or letter, updates the status at once.
- Status follows the order events happened in: an older event no longer overrides a newer state,
  events that arrive after a terminal exited are ignored, and remote clients or a page reload no longer
  repeat notifications.
- Plain shells and quoted code are no longer mistaken for a rate limit or a timeout.
- The task board is available in all seven languages, including the instructions it sends to the agent.
- Settings → Storage is reorganised: changing or restoring the data directory now sits in the data
  directory section, apart from the program's own path and version, so it no longer reads as moving
  the application. Copying a path confirms it was copied, errors are shown in red, and the page is
  translated into all seven languages.

## V0.10.1

- **Phone remote access got the keys a phone keyboard lacks.** The active terminal carries a
  translucent floating button that opens a keypad with Esc, the arrow keys, Shift+Tab, Tab, Enter
  and Ctrl+C. It types exactly what a keyboard would — arrows included in the form a full-screen
  agent asks for — stays open between presses, and never pulls focus, so an open on-screen keyboard
  stays up and a closed one stays down. Only touch devices on a remote page see it.
- The on-screen keyboard no longer covers the agent's input line. A remote page now shrinks to the
  space above the keyboard — Android through the viewport's `interactive-widget`, iOS by following
  the visual viewport — and the terminal refits, so the input line is redrawn right above the keys.
- The phone menu (⋯) can take the page full screen on Android and iPad, hiding the browser's address
  bar and navigation bar. Safari on iPhone cannot do that for a page; *Add to Home Screen* now opens
  Termexo without the browser's bars instead.
- In the phone menu the language picker opens again, instead of closing the menu under the tap, and
  the terminal font list no longer shuts the instant it opens. It also no longer raises the keyboard
  on its own.
- **Settings keeps what you typed.** Model, account, MCP and network profiles remember their edits
  across profile and tab switches, show *Unsaved changes*, and ask before closing with edits. A
  profile counts as saved only once the save succeeds, and a typed API key or proxy password is
  cleared only then. Invalid MCP JSON is flagged inline and blocks saving, and *Test connection*
  waits until network edits are saved. The editor's actions stay pinned while its fields scroll; on a
  phone the tabs become a dropdown. Settings still closes while agents are being detected or a CLI
  installs.
- Launching Claude Code, Codex CLI, OpenCode or Antigravity goes straight to its launch dialog in the
  workspace folder, with a *Change directory* button, instead of opening a folder picker first.
- Every dialog handles the keyboard the same way: it focuses its first field, keeps Tab inside, closes
  only the top dialog on Esc, and returns focus to the button that opened it.
- A handoff's task and next step can be edited, saved back to its history entry, and are saved before
  sending; leaving with unsaved edits asks first. Reopening the handoff dialog after switching
  workspaces no longer shows the previous workspace's handoff.
- The model and account switch dialogs link to their settings tab. The workspace sidebar search now
  filters by name, path and branch — it did nothing before — and each row's actions sit behind a ⋯
  button instead of a hover overlay over the name. The inspector lists every terminal in the
  workspace, shells included, and switches to one when clicked. Task board columns are wider, with a
  stage bar to jump between them on narrow windows, and the prompt library's filter tabs show their
  names instead of translation keys.
- Fixed a console window flashing up a few seconds after Termexo started. A restored Antigravity
  terminal launched without Termexo's environment, so the CLI's self-updater ran — on Windows in a
  console window of its own. Restored Antigravity terminals now also report their status and use the
  workspace's proxy again. Building a handoff no longer flashes a window for each Git command it runs.
- Settings tabs without a profile list are no longer flush against the dialog edge, and the
  Antigravity launch dialog's *Continue the last conversation* checkbox is laid out like the others.

## V0.10.0

- Remote access is no longer confined to one local network. The desktop can dial out to a **relay**,
  and a phone or another computer then opens this machine's full workbench from anywhere — no public
  IP, no port forward. The relay is yours to host: a single cross-platform binary with its own admin
  console, in the [termexo-relay](https://github.com/gemron/termexo-relay) repository. Settings →
  remote access gained a section for it: give it the address, join with an enrolment code or an
  account on the relay, and the relay's address then sits beside the LAN ones in the same address
  list, QR code and all.
- **A relay cannot read the terminals it carries.** The `/ws` handshake between the browser and the
  desktop is now v2: the access token is never sent, it proves itself and keys the session instead,
  and every frame after that is sealed with AES-256-GCM under a key of its own per direction. A
  2.68 MB capture taken between a relay and a browser holds no token, no workspace name and no path,
  while the same browser renders all of them. A LAN page served over HTTPS gets this too.
- A relay can hang off another relay. An office relay behind NAT publishes its desktops on a public
  one, to any depth, and the desktop lists every address it can be reached at and which relay each
  one goes through.
- A device can require a relay sign-in before anyone reaches it — a gate on the relay's side, quite
  separate from the desktop's own access token.
- A relay with a self-signed certificate can be joined. When the relay address starts with
  `https://`, the join form asks for a certificate fingerprint: paste the SHA-256 the relay prints
  at startup, colons or not, and the desktop trusts that one certificate and no other, for the
  tunnel as well. A join that cannot connect now says why — an untrusted certificate, a certificate
  that does not match the fingerprint, or an `https` address for a relay that is not serving HTTPS —
  instead of only `error sending request for url`.
- When the desktop requires the sealed handshake and the page was opened over plain HTTP, the
  browser now sends no part of the token and tells you to open it over HTTPS. It used to send the
  token in the clear under the old handshake first, and only then be refused.
- OpenCode terminals now show the ChatGPT Codex and OpenCode Go subscriptions connected through
  OpenCode in the provider allowance panel, including their five-hour, weekly and monthly windows
  and reset times. An unresolved default model shows both connected subscriptions; every figure is
  read directly from the service's own internal usage endpoint and treated as undocumented data.

## V0.9.0

- Antigravity is a fourth agent, alongside Claude Code, Codex CLI and OpenCode. Termexo detects
  the CLI where its installer puts it (it is not on PATH), lists the conversations it has on this
  machine and resumes them, offers its models and reasoning efforts, and reads its allowance
  through the CLI's own `/usage`.
- Antigravity reports what its agent is doing, which is how a terminal knows whether it is
  thinking, running a tool or waiting for an answer. It has no per-launch configuration of any
  kind, so this is the one place Termexo writes into a file it does not own: the status line in
  the CLI's own settings. Everything about it is reversible — a status line of the user's own is
  kept and put back, and the block is recognised by the command it points at rather than by a
  path, so a Termexo that moved still knows its own work.
- Every agent is now shown by the mark its own project publishes, wherever it appears: the
  new-terminal menu, a terminal's own title, the tab strip, the session centre, the settings
  health strips and the task board. Three of the four used to share one generic icon.
- A CLI can be installed from its vendor's own Windows installer instead of npm, where the vendor
  publishes one — Claude Code, Codex CLI and Antigravity do. npm can be pinned to a version and
  rolled back to one; a vendor's script always installs what that vendor currently publishes. The
  choice is the user's, and asking for one an agent does not have is refused rather than quietly
  swapped.
- Starting a session for an agent that is not installed now offers the installer from the dialog
  that discovered it, opened on that agent, instead of leaving the user to find the settings page
  and the right tab themselves.
- The split diff no longer draws a long line over the other column. Its columns grow to their own
  content and the panel scrolls sideways as a whole, and the column headings follow them.
- The diff toolbar steps through the changes in a file, by run of changed lines rather than by
  line, with `Alt+Up` and `Alt+Down`. Where a jump lands is marked, and it keeps the lines leading
  into the change in view.
- An OpenCode terminal reads its own state correctly again. OpenCode goes idle at the end of every
  step of its own loop, and the next step begins in the same instant; taking the first of those
  for a finished turn announced completion several times per turn, and announced it again while
  the agent sat waiting for an answer. Waiting for a person is no longer reported as work or as
  completion, and a subagent — OpenCode runs those as sessions of their own — no longer takes the
  turn over from the session that started it, which had left the real turn unable to end at all.

## V0.8.8

- Settings has a Storage panel. It names the data directory, lists what is in it with the size of
  each file, and gives the executable's own path and version. The database is the thing worth
  watching: one had reached 208 MB of agent events with nothing in the interface that could have
  said so.
- The data directory can be moved to another drive. Termexo's default sits on the system drive,
  which is the one that runs out. Choosing an empty directory copies everything there and records
  it for the next start.
- Nothing is deleted by the move. The previous copy stays exactly where it was and the panel names
  it, so a move that turns out to be wrong is undone by pointing the setting back — and the space
  is reclaimed by the user, once they are satisfied. The database makes its own copy rather than
  being copied as a file, because a file copy of an open database can be torn: SQLite's write-ahead
  log holds pages the file does not.
- A data directory that cannot be reached no longer stops Termexo starting. A drive that is not
  currently attached falls back to the default, and the panel reports which directory is actually
  in use — the setting is only reachable from inside the application, so being unable to start
  would leave no way to correct it.
- The provider allowance panel was reworked. Each row leads with a two-letter provider mark and
  carries the profile name above the provider it belongs to; a provider that could not be reached
  marks its row unavailable rather than showing a blank allowance, and the panel reports loading
  through aria-busy.

## V0.8.7

- A terminal can no longer be left permanently stuck. The screen kept for replay was parsed by a
  library that asserts its own invariants rather than repairing them, and a resize can break one:
  a wide character left where the narrower grid has no room for its second half was enough. The
  unwind poisoned the mutex the screen lives behind, and a poisoned mutex never recovers — every
  later read failed, so the terminal showed an empty screen marked "stopped" while its agent kept
  running with nothing able to reach it. Switching to an agent in one client and then activating
  it in another was a reliable way to reach it, because both the wide characters and the resize
  were there.
- The screen parser is now avt, the terminal model asciinema uses for its recorder, player and
  server. Fed the same 30 000 sessions of realistic agent output — mixed scripts, colours, cursor
  moves, scroll regions, the alternate screen and resizes — the previous parser failed 1 169 times
  and this one never did.
- A fault inside the parser now costs a terminal its scrollback rather than the terminal. The
  screen is rebuilt at the same grid and the terminal carries on, and a lock a panic had already
  poisoned is recovered instead of refused, so one fault can no longer disable everything behind
  it for the life of the process.
- A redraw that never answers no longer holds a terminal silent. Everything a terminal produces
  while one is in flight waits to be written until it ends, so a backend that never replied did
  not merely fail to redraw — it stopped the terminal showing anything at all. Falling behind is
  recoverable on the agent's next frame; silence is not.
- Reading a terminal's screen no longer blocks every other terminal. The snapshot was taken while
  holding the lock that each terminal's input, output, resize and launch passes through, so one
  terminal's redraw stalled all of them; it now runs outside that lock, as does encoding and
  publishing each chunk of output.
- Mouse reporting, bracketed paste and the keypad mode survive a reload. The new parser models the
  screen but not how input is reported, so those are read from the output stream and restored
  alongside it — losing the mouse ones is what stops a phone scrolling an agent's viewer.

## V0.8.6

- Reloading a window no longer kills the agents running in it. The backend outlives a reloaded
  window, but loading was treated as starting: a reload — or a right-click on a menu that still
  offered Reload — bumped every terminal's revision, which `create_terminal` reads as a relaunch
  and answers by killing the process that was running. A dozen agents mid-task were lost to one
  click. A terminal the backend is still running is now left at the launch it is running, so
  mounting it re-attaches instead, and its launch is no longer regenerated either — asking the CLI
  to hand over a session its own live process still holds is what raised the reclaim prompt on
  every reload.
- The desktop window no longer carries the browser behaviours it has no use for. It is a WebView2,
  so it arrived with Back, Reload, Save as and Print in its own menu and accelerators, where reload
  is worse than useless — it throws the workbench away and rebuilds it while the terminals keep
  running. Text fields keep their editing commands. Remote clients and the browser preview are
  untouched: those are real browsers, where the same menu carries the long-press selection a phone
  has no other way to reach, and reload is how a page recovers.
- Terminal replay now sends a screen rather than the output that drew it. The backend kept the raw
  PTY stream and replayed the tail of it, but that buffer has to be bounded, and a cut anywhere
  lands in the middle of a frame: the cursor position, character attributes, scroll region and
  screen mode that everything after the cut was written against are all in the part that was
  dropped. The emulator ran those instructions against whatever it happened to hold, which is why a
  reloaded page came back with duplicated frames, a misplaced cursor and rewrapped lines. The PTY's
  output is now parsed into a terminal of its own, and a client is sent a redraw of that screen —
  history, visible grid, cursor and input modes — which stands on its own. Mouse reporting is part
  of what is restored, so a phone can still scroll an agent's viewer after a reload.
- A resize no longer costs a terminal its history. The old buffer was discarded whenever the grid
  moved, because output drawn for one width cannot be replayed into another. The parsed screen is
  re-laid out at the new grid instead, the way the terminal in front of the user is.
- A burst of resync signals no longer redraws the same terminal several times over. The server
  raises one per gap it has to leave, and a client still settling after a reload leaves several, so
  passes ran concurrently over one connection: each released the buffered live output when it
  finished, so output held for the first was written into the middle of the second one's history,
  and each wrote its own idea of how far the stream had been consumed. The compounding part was
  worse — every extra redraw is work the interface must finish before it can read the socket again,
  and falling behind the socket is what raises the next resync. Redrawing one pass at a time, with
  later signals folded into a single follow-up, is what stops that feeding itself.
- Switching to a terminal that was off screen shows what it actually holds. A hidden panel is
  `display: none`: it has no size to fit to and never claims the terminal, so its history was
  written for whichever grid the PTY happened to have, into a renderer with nothing to paint onto.
  Switching to it then resized the emulator underneath frames drawn for the previous grid. Such a
  view now takes its own grid first and is drawn again from the backend's screen, and any change of
  grid — a window dragged wider, another client claiming the terminal — redraws from the same
  place, rather than leaving the emulator to rewrap frames an agent never drew that way.
- Addresses and file paths in terminal output can be opened with Ctrl and a click. An agent spends
  most of its output naming things the user then wants to look at: a file it changed, a test that
  failed at a line, a page it is quoting. Detection never touches the disk, so a word that merely
  looks like a path costs nothing, and the backend decides whether it exists. Paths naming an
  extension Windows runs rather than displays are revealed in the file manager instead of opened.
- Resuming a Codex session checks the rollout is still on disk first. The CLI answers a resume it
  cannot satisfy by exiting with "No saved session found", which left the terminal sitting at its
  shell prompt with the agent never started.
- A Codex turn ending on a side thread no longer reports the task as done. The CLI runs its
  catch-up recap on a thread of its own and a side conversation gets one too, neither of which is
  the task the user is watching; completion is now taken from the `Stop` hook, which fires only
  when the main turn ends. The session a terminal resumes into is taken from `session_id`, which
  names a rollout that exists, rather than from the thread id of whichever turn just finished.
- Agent events no longer grow without bound. A tool's result was stored whole, up to 2 MB in a
  single row, while the interface only ever reads a few short fields out of it — and it re-reads the
  newest 250 events every second, so all of it was parsed, re-serialised and sent across the IPC
  boundary once a second, for as long as the app was open. Details are now capped when written, a
  count limit backs up the 30-day window, and a database written before the cap is compacted and
  reclaimed on first launch.

## V0.8.5

- Termexo ships its own ConPTY. Every terminal runs through the pseudo console
  `CreatePseudoConsole` opens, and which one that was had been left to whatever the user's Windows
  build carries. ConPTY re-synthesises terminal input as Win32 key records before the program reads
  it back as VT, and older builds lose sequences in that round trip: `CSI Z` arrives as a plain Tab,
  so Claude Code never sees Shift+Tab, and mouse reports are dropped outright, so OpenCode cannot be
  scrolled. The same builds reflow wrapped lines themselves, which xterm then reflows a second time.
  `conpty.dll` and `OpenConsole.exe` — Microsoft.Windows.Console.ConPTY 1.24.260710001, MIT — now
  sit beside `termexo.exe` in both installers and in the npm package, which `portable-pty` prefers
  over the one in `kernel32.dll`, so every install behaves the same whatever Windows it runs on.
- The terminal is told which pseudo console it is attached to. On an old system ConPTY it stops
  reflowing wrapped lines on top of the reflow ConPTY has already done, rather than assuming the
  reflow is its own to perform.
- A WebView2 runtime too old to draw the interface now says so. Below Chromium 111 the stylesheets'
  `color-mix()` and `oklch()` colours are dropped and parts of the layout break, with nothing on
  screen connecting that to a runtime version; the notice names the version, the one it needs, the
  download page and the `winget` line, and keeps the address readable for when the browser cannot be
  launched from here. A runtime missing altogether — which an install from npm never had an
  installer to deploy — is reported before startup rather than failing behind a panic message no
  one sees.

## V0.8.4

- Codex scrolls on a phone. A finger drag reached xterm as a synthetic wheel event, and xterm reads
  a wheel two ways that a drag does not survive: it damps pixel deltas under 50px to 30%, taking a
  row-sized step for a trackpad's, and it answers the alternate buffer with a single arrow key
  however far the wheel turned. Codex CLI runs full-screen without tracking the mouse, so those
  arrow keys are all it ever sees — a drag of four rows moved its transcript one line, which on a
  phone reads as not scrolling at all. A drag now takes the route that matches the program on the
  other end: the wheel report an agent that tracks the mouse expects, one arrow key per row for a
  full-screen one, xterm's own scrollback for everything else. It follows the finger row for row.
- A wheel notch over a full-screen agent scrolls three lines rather than one, the distance both a
  native Windows terminal and xterm's own scrollback move, whichever unit the browser measures the
  wheel in.

## V0.8.3

- Typing keeps up with a busy Agent. Every synchronous backend command ran on the single IPC thread,
  so the Git overview poll — around half a second, every three — and the per-second event sync
  queued ahead of each keystroke, and keys arrived in bursts. Every command except `write_terminal`
  and `resize_terminal` now runs on the async thread pool, leaving the keystroke path the IPC thread
  to itself: measured p99 keystroke latency fell from 514ms to 19ms.
- Git status is watched rather than polled. A notify watcher per repository root, filtered to the
  paths that change what the overview shows and debounced, raises a repository-changed event the UI
  re-reads on, with a 60s safety poll behind it. One `git status --porcelain=v2 --branch` yields
  HEAD, branch and worktree together, and repository roots and HEAD-derived data are cached, cutting
  a poll from five to eight git processes down to one.
- Hook events stop piling up. The spool and its table grew without bound, into hundreds of megabytes
  that every launch re-read from the start. Events now carry only the fields the inspector reads,
  the spool cursor is persisted and a drained spool truncated, an index serves the newest-first
  read, and events older than 30 days are pruned on startup. The startup event read fell from around
  1.1s to a few milliseconds.
- Tasks can be interrupted and amended mid-run. Stopping a running task keeps its terminal and
  session, so it can resume or return to 待办, and a running task takes further instructions through
  the same Agent session instead of only after a failed verification.
- The Agent status panel gains a pinned overview — current Agent, lowest allowance, change count,
  branch, running count — above collapsible sections that remember what was left open.
- Thinking events name the Agent that produced them rather than whichever one was active (#21).

## V0.8.2

- Typing keeps up with a working agent. Every open terminal subscribed to the output stream
  separately, so each chunk an agent produced woke all of them and ran change detection across the
  whole workbench, and keystrokes queued behind that work. Output now arrives through one shared
  subscription dispatched by terminal id, registered outside the Angular zone, with change detection
  coalesced to one pass per frame.
- Restoring terminals no longer stalls. Replayed scrollback is marked as such so the task, handoff
  and startup readers skip it, rather than re-analysing every terminal's whole history on every
  reconnect.
- Emergency prompt drafts are mirrored in memory and written from an idle callback instead of
  parsing and rewriting the localStorage store on every keystroke, and typing no longer measures the
  DOM through `proposeDimensions`.
- Model profiles carry a 1M context switch and a reasoning effort level per agent — `claude
  --effort` and `codex -c model_reasoning_effort` — and both launch dialogs can override them for a
  single terminal.
- The empty workspace lists the same agents as the tab strip menu. Its button opened a plain Shell
  and left starting an Agent to a menu that had not been found yet.

## V0.8.1

- Open a first run on a guide rather than on three invented workspaces. A new install seeded
  samples named Termexo, MTS Cloud and Device Health, pointed at a path that exists on nobody's
  machine, whose Agent terminals resumed session ids that never existed — so the first screen was
  two terminals reporting "Invalid session ID". The workspace area now says what a workspace is,
  what the first three steps are, and that nothing leaves the machine, with one button that opens
  the create dialog. The browser preview keeps the samples: its simulated terminal has nothing to
  run in without them.
- Move new terminal onto the tab strip, where the plain + button already was, and give it the agent
  menu. It had sat in the window's own toolbar beside the workspace toggle — workspace-level company
  for an action that adds one tab to one strip — and the button now follows the last tab instead of
  waiting at the far end of an empty row.
- Open the terminal that was just created. The active terminal was set, but the task board and the
  Git view draw no terminal at all, so one started from either of them appeared nowhere and nothing
  said why. Every path that opens a terminal at the user's request now returns to the terminal view
  and reveals it in the layout.
- Light up the rows of that menu under the pointer: they hovered in a colour three shades from the
  menu's own background, which read as no hover at all. The Agents also come before the plain shell
  now, which is the order they are picked in, and the add button carries the accent instead of
  looking like the tab close buttons beside it.
- Rework the remote access settings. The listening address and the port are one setting but sat at
  opposite edges of the dialog, with a port field wide enough for a paragraph; the copy button
  wrapped below the link it copies; the address picker was narrower than that link; and the QR code
  stood beside empty space. The master switch is now set apart from the HTTPS option below it, with
  the connected-device count beside it rather than floating between two form fields.
- Fix the listening address and port not sitting on the same line. The port cell is taller because
  it carries the range hint, the grid stretched both labels to that height, and a grid label
  stretches its own rows — leaving the select several pixels deeper than the input beside it.

## V0.8.0

- Remote access. Turn it on in the settings and any phone, tablet, or second computer on the same
  network or VPN opens the whole workbench in a browser: the same workspaces and terminals, reading
  and writing the same live PTYs. Self-signed HTTPS by default, entered with an access token the
  settings panel can reveal, turn into a QR code, or rotate.
- Remote requests replay through the desktop's own command table rather than a second backend.
  Application commands are not covered by Tauri's ACL under a local origin, so every remote call
  must first pass an explicit allowlist — npm self-updates, native file reads and writes, and
  changing the remote access settings themselves are all refused.
- Terminals scroll by finger. xterm 6 draws the buffer to a canvas and moves its own scrollbar, so
  a drag reached nothing scrollable; it now synthesises a wheel event for xterm to dispatch, which
  scrolls the normal buffer and reports the wheel to full-screen agents such as Claude Code and
  OpenCode exactly as the desktop wheel does, with inertia after the finger lifts.
- A terminal's size follows whichever view is in use: work on the desktop and it uses the desktop's
  width, pick up the phone and it becomes the phone's, come back and it returns. Every other client
  renders that same grid, panning sideways when its window cannot hold it.
- The workbench fits a phone. Below 640px the split layouts fold to a single terminal, both side
  panels float over the workspace instead of taking a column of it, controls grow to a finger's
  size, and the tools at the right of the top bar collapse into one menu — the toolbar was
  scrolling nearly half its buttons, new terminal among them, out of reach behind a gesture
  nothing hinted at.
- Ask for a working folder in an in-app dialog rather than `window.prompt`, which some mobile
  browsers suppress outright, leaving a remote client no way to start a terminal at all. It arrives
  prefilled with the workspace folder, since the path names a folder on the machine running the
  desktop app and cannot be browsed from the phone holding the page.
- Keep the Git view on screen. It dropped back to the terminals whenever the repository overview
  went missing — which happens on every change of active terminal, and on any failed read — and it
  stopped polling the moment it was opened, so the one view that shows these changes was the only
  place they went stale. It now leaves only on a finished read that reports no repository, says why
  a read failed instead of rendering nothing, and returns to the file and diff layout it was left
  on.
- Fixed a terminal failing to restart with "invalid handle" or "end of file". portable-pty inverts
  the result of `TerminateProcess` on Windows, reporting a stale `GetLastError` value that has
  nothing to do with the call.

## V0.7.0

- Drop the system title bar and give the window its own chrome: the top bar now spans the whole window with minimise, maximise, and close at its right edge, and both side panels start beneath it the way an editor lays out. Dragging the bar moves the window and double-clicking it maximises, as before.
- Move the product mark and the settings entry into the title bar, and put the build version at the foot of the workspace panel, so the panel can be hidden without losing either.
- Replace the reveal button that only appeared once the workspace panel was hidden with a permanent Workspace toggle, and fold "new terminal" into the agent menu as a single New menu grouped into Terminal and AI Agents. Each agent now reports its installed version, or that it was not detected, before it is picked.
- Render terminals on the GPU, so a long scrollback scrolls without the stutter the DOM renderer produced. Machines without a usable GPU fall back to the previous renderer.
- Restore drag-to-reorder for terminal tabs in the desktop build, where the webview's own drag handling had been consuming the events.
- Keep a terminal on the account it was launched with when it reconnects, including after the app restarts. Its account directory, proxy settings, and provider key are rebuilt from what the terminal records, instead of being lost with the one-shot launch environment.
- Detect a finished sign-in on its own and refresh the account, rather than waiting for a login CLI that keeps running after the browser flow returns. Accounts are also re-read when the launch dialog or settings opens.
- Name the login account a terminal is running on in its header, and switch it from there: picking another account restarts that terminal on it with a new session, leaving its model, MCP profile, and automatic confirmation alone. The inspector's session details name the account too.
- Stop asking a signed-in managed Claude account to sign in again the first time a terminal opens on it. Claude runs its first-run wizard on `hasCompletedOnboarding` alone, and the wizard always includes a login step; earlier `claude auth login` builds never set the flag, so Termexo now sets it once the account directory holds credentials. An account that has not signed in still gets the wizard.
- Copy settings, instructions, plugins, and skills from one account to another. Credentials, account identity, and session history are never copied, so both accounts stay signed in as themselves.
- Say plainly, before launching, that a chosen account is not signed in yet and that the terminal will open on the CLI's own login prompt.
- Offer OpenCode the same resume settings as the other agents — model and automatic confirmation — and file an imported handoff under the workspace importing it, which previously left the record invisible once the preview closed.
- Warn when a generated handoff carries no evidence to pass on, instead of sending a package that looks complete but holds only its fallback task and summary.

## V0.6.2

- Draw terminal rows at the font's own line height, the spacing the Windows console uses. Rows were 35% taller than a native terminal, which loosened dense output and broke box-drawing frames apart between lines.

## V0.6.1

- Answer Claude Code's folder-trust screen by moving the highlight onto the option that grants trust. Its current build preselects "No, exit", so a task launched into a folder Claude had not seen before was declined by the automatic Enter instead of started.
- Tighten the inspector rail — smaller type, shorter section headers, denser agent rows, session details, allowance cards, and activity entries — so a workspace with several terminals shows its whole status column without scrolling.

## V0.6.0

- Run OpenCode as a third first-class agent beside Claude Code and Codex, with the same launch, resume, restart-restore, and automatic-confirmation controls.
- Turn a task into a running agent terminal from the task board: each task carries its project, agent, model, and acceptance criteria, and moves through todo, executing, completed, and verified as its terminal reports status.
- Launch any agent with automatic confirmation — `--permission-mode auto` for Claude, `--approve-for-me` for Codex, and `--auto` for OpenCode — so the AUTO chip means the same thing whichever agent drew it.
- Reclaim a Claude session the CLI still holds open through background-session inspection, fork, and attach, instead of starting a terminal that exits on its first message.
- Reorder terminal tabs by dragging, close one with the middle mouse button, scroll the tab strip with the wheel, and drive the workbench from the keyboard.
- Bound every CLI version and session probe with a timeout that terminates the whole Windows command tree, so an unresponsive agent no longer hangs the session centre.
- Skip a single unreadable session record instead of failing the whole list, matching how the Claude and Codex transcript scanners already behave.

## V0.5.0

- Capture live Claude Code and Codex input independently per terminal, recover unsent drafts after an abnormal close, and keep submitted prompt history searchable, favoritable, and pinnable.
- Redact common API keys, bearer tokens, passwords, and secrets before prompt assets or handoff packages are persisted.
- Generate terminal- or workspace-scoped handoff packages with task state, session summaries, recent prompts, terminal output, Git status/diff, changed files, validation evidence, risks, and next actions.
- Enforce a configurable Token budget and truncate bulky terminal output or Git diff without breaking UTF-8 content.
- Export and import readable Markdown or machine-readable JSON handoff documents, then send the handoff directly to another Claude Code or Codex terminal to continue work.
- Keep Chinese IME composition anchored to the active terminal caret when another terminal is producing output.

## V0.4.0

- Create global or workspace-scoped network profiles for HTTP, HTTPS, SOCKS, and `NO_PROXY`.
- Manage npm registry, proxy, `https-proxy`, `strict-ssl`, and enterprise CA settings without rewriting the user's global npm configuration.
- Keep proxy passwords in the operating-system credential store and reject credentials embedded directly in proxy URLs.
- Test DNS/TCP reachability and apply the effective workspace-over-global profile to Claude and Codex launch environments.
- Preview and confirm one-click Claude Code/Codex installation or upgrades from their official npm packages, with exact version or dist-tag selection.
- Apply the effective network profile to npm, preflight the registry, prevent overlapping mutations, enforce a timeout, and verify CLI health after completion.
- Discover standard proxy environment variables or the current Windows user proxy and import it as an editable Profile without reading passwords.
- Restore the previously detected CLI version automatically when npm mutation or post-install health verification fails.
- Switch one or many Claude/Codex terminals as a transaction: preflight every launch, and restore original commands, sessions, and profiles after a partial failure.
- Extract per-turn Token usage from native Claude/Codex event and transcript data, then show cumulative totals, Tokens/minute, per-terminal totals, and a recent activity curve.
- Configure a Plan allowance, reset time, and alert threshold per provider Profile. The inspector shows remaining allowance, reset countdown, one-time threshold warnings, and blocks switching to an exhausted Profile.
- Provider quota APIs are not universally available. V0.4 labels configured/local figures as estimates and unsupported providers as unavailable instead of presenting estimates as official data.

## V0.3.18 Updates

- Model profiles are organised by provider. One profile now holds the Claude side (Anthropic
  protocol) and the Codex side (OpenAI protocol) together — a model and endpoint each, a switch
  each, both on by default, and one shared API key. A provider serves the two agents on different
  paths (DeepSeek answers on `/anthropic` and `/v1`), which the previous single-endpoint profile
  could not express.
- DeepSeek, MiniMax, GLM, Kimi, and SCNet ship as presets taken from their published API docs.
  Selecting a provider fills both sides at once and shows where the values came from. The official
  Anthropic and OpenAI presets remain, alongside a blank Custom entry, and every field stays
  editable.
- A side the provider publishes no endpoint for switches itself off rather than sitting half
  configured, so "enabled" always means "reachable".
- Launching an agent only ever picks a profile enabled for it: naming one that is switched off for
  that agent falls back to the default instead of pointing it at the other protocol's URL.
- On upgrade, existing single-protocol profiles move to the side their protocol served, with the
  other side left off.
- Fix Codex never actually switching to a third-party provider. The endpoint was passed as
  `OPENAI_BASE_URL` and `OPENAI_MODEL`, neither of which Codex reads — it resolves providers from
  its own config, so every session kept talking to the official endpoint. Termexo now declares the
  provider through the `-c` overrides Codex supports (`model_provider`, `base_url`, `env_key`,
  `wire_api`), with the API key staying in the environment rather than on the command line. Note
  that current Codex speaks only the Responses API (`{base_url}/responses`), so reaching a provider
  depends on it offering that interface.

## V0.3.17 Updates

- Fix the IME candidate window appearing in a screen corner, with a second small box pinned to the
  top-left. The IME anchors to xterm's hidden textarea, which xterm moves only once the cursor
  moves inside the viewport — before that it sits off-screen (`left: -9999em`, zero-sized). Typing
  on a terminal that has just opened, or one scrolled away from its cursor, left Windows without a
  caret rect. Termexo now re-anchors it from the cursor coordinates when a composition starts or
  the terminal takes focus.
- Waiting statuses can be cleared. Each entry in the global notice panel has a clear button, and
  the header clears them all at once. A waiting terminal returns to Running and a completed one to
  Idle, so the bell, the attention banner, and the terminal header all settle together; the agent
  raises a fresh notice when something changes.

## V0.3.16 Updates

- Fix right-click pasting twice in Claude Code. Claude turns on mouse reporting (`?1000h`), so
  xterm forwarded the right button to it and Claude read the clipboard and pasted a copy of its
  own on top of Termexo's. Codex leaves mouse reporting off, which is why only Claude doubled the
  text. The right button is now stopped before it reaches xterm and Termexo alone acts on it —
  copy with a selection, paste without one. No TUI receives the right button any more, matching
  the Windows terminal convention Termexo already follows.

## V0.3.15 Updates

- Fix Shift+Tab doing nothing in Claude Code and other agents. xterm emits no input for that
  combination, so the key never reached the terminal; Termexo now sends the reverse-tab sequence
  (CSI Z) and stops the browser from treating it as focus navigation.
- Fix right-click paste inserting the text twice. Paste previously came from the native WebView2
  menu and the agent handled it again; Termexo now owns the right-click — copy when there is a
  selection, paste when there is not, written exactly once.
- Rename a terminal by double-clicking its title. Enter saves, Escape cancels.
- The model name in each agent terminal's header is now a button that switches only that
  terminal. The toolbar button becomes "Switch all", making the batch scope explicit.
- The agent menu closes on an outside click or Escape.
- CLI upgrade checks query the published version before comparing, so an already-current CLI no
  longer offers an upgrade — only "Reinstall anyway" — and installs show a progress indicator.
- Builds installed through npm can update themselves: Termexo closes, npm installs the new
  version, and the app reopens. Windows locks a running executable, so the install has to happen
  after the app exits. Installer builds still open the release page.

## V0.3.14 Updates

- Fix agents hanging on every message when a proxy was entered as `https://`. A proxy URL's
  scheme says how to *reach the proxy*, not what it forwards: `https://` asks the client to
  complete a TLS handshake with the proxy port, which ordinary proxies drop, so requests stall
  until they time out. Saving now rejects it and suggests the corrected address.
- Proxy connectivity tests go beyond a TCP handshake: they issue a `CONNECT` through the proxy
  and verify the tunnel actually reaches the model endpoint, distinguishing authentication
  required (407), a refused destination, and a tunnel that opens but leads nowhere.
- Add import/export for proxy profiles. Exported files carry **no passwords** and no
  machine-local credential handles; imported profiles are always created fresh, never overwrite
  a profile of the same name, never become the default, and pass the same validation as a
  manual save.
- Setting `NO_PROXY` now also sets npm's `noproxy`, since npm's own config outranks the
  environment variable and would otherwise bypass the exclusion list.

## V0.3.13 Updates

- Add update checks: once at launch, then every 6 hours against the latest GitHub release. A
  published update raises an in-app notice and a Windows notification, and the download page is
  one click away. Each version is announced only once.
- Update checks can be switched off under Settings → Diagnostics, which stops the background
  requests immediately. Failed checks stay silent; only a manual check reports an error.
- Fix the top toolbar overlapping the window buttons in narrow windows, while keeping the
  toolbar centred on wide ones.
- Refine the Diagnostics and CLI panels: an unavailable CLI no longer keeps the success palette,
  body text is larger, the selected agent card reads more clearly, and the detail grids collapse
  earlier in narrow windows.

## V0.3.12 Updates

- Fix terminal model profiles being lost on restart. The backend snapshot struct was missing the
  `profileId` and `mcpProfileId` fields, so switching to a third-party model and reopening the
  window fell back to the native default. The session model persistence V0.3.11 announced never
  actually worked; it does now.
- Fix missing Windows notifications when Termexo runs from npm. The app registers its
  AppUserModelID at startup, so toasts are delivered even without an installer.
- Report notification delivery failures instead of swallowing them, so a failed toast falls back
  to a system dialog.

## V0.3.11 Updates

- Keep the model profile a session last ran with when resuming it, so a third-party model no longer
  falls back to the native default after restarting the app. An explicit pick in the resume settings
  still wins.
- Rebuild the session center around the session list: agent health collapses into a status line,
  search and filters share one toolbar row, and the resume settings fold into an expandable panel
  that summarizes the active profiles while collapsed.
- Fix the Codex resume settings grid, where the model field wrapped onto its own row out of
  alignment with the rest of the form.

## V0.3.10 Updates

- Add Simplified Chinese, English, Spanish, French, German, Japanese, and Korean interface support.
- Follow the operating-system language by default, react to system-language changes, and fall back
  to English when the locale is not supported.
- Add a compact language picker to the main toolbar; manual selections apply immediately, persist
  across restarts, and can return to automatic system-language mode at any time.
- Localize the workspace, terminal layout, Agent status, session center, model switching, settings,
  directory picker, runtime diagnostics, in-app alerts, Windows notifications, and taskbar prompts.
- Add language-family resolution, persistence, interpolation, and document-locale tests while
  retaining the complete existing desktop UI test suite.

## V0.3.9 Updates

- Rebuild restored Claude launch commands, model profiles, credentials, provider URLs, and hook
  environments before mounting terminals; migrate legacy `MiniMax-M3[1m]` profiles to
  `MiniMax-M3` so restored MiniMax sessions no longer fall back to Claude Sonnet.
- Add Codex lifecycle hooks for prompts, tools, permissions, compaction, subagents, completion, and
  session boundaries, with accurate terminal states for new and restored sessions.
- Add persistent waiting/approval banners, Windows notifications, and taskbar attention while
  keeping completed-task feedback concise and actionable.
- Add workspace merging with terminal preservation and safe persistence.
- Improve responsive sidebar behavior, terminal refitting, grid sizing, maximized/fullscreen views,
  hidden initial Codex commands, and narrow-window usability.
- Document the repository architecture and release workflow for Claude Code contributors.

## V0.3.8 Updates

- Enable keyring's native Windows Credential Manager backend instead of its process-local mock
  backend, so MiniMax and other model-provider API keys survive new sessions and app restarts.
- Read back every credential immediately after writing it and fail the save if secure storage did
  not persist the exact secret.
- Add compile-time backend coverage and an explicit native credential-store round-trip test.
- Existing V0.3.7 users need to re-enter third-party model-provider API keys once after upgrading.

## V0.3.7 Updates

- Add safe workspace deletion and a native folder picker when creating a workspace.
- Surface waiting-input, approval, and completed terminals across every workspace through a global
  attention center and prominent notifications.
- Keep workspace terminal views mounted, stabilize xterm sizing and focus after workspace switches,
  and restore reliable mouse-wheel scrollback without selecting an unrelated pane.
- Align the animated terminal status indicator before the title and improve its running-state
  background treatment.
- Integrate Codex's native `agent-turn-complete` notification so new and resumed sessions reliably
  transition from running or thinking to completed.
- Regenerate restored Codex launch commands before terminal mounting so existing workspaces also
  receive native completion events instead of remaining in a stale running state.
- Route a missing MiniMax or other compatible-provider API key directly to the affected Profile,
  require a replacement before saving or switching, and keep the value in Windows secure storage.
- Turn each workspace color into a complete application theme, including DaisyUI surfaces, sidebars,
  dialogs, terminal background, selection, ANSI accents, and cursor.

## V0.3.6 Updates

- Verify model-profile API keys against Windows secure storage instead of trusting a stale database
  reference.
- Treat a deleted secure-storage entry as an unconfigured credential and stop preserving invalid
  references when a profile is saved.
- Replace the low-level keyring error during provider switching with an actionable localized prompt.

## V0.3.5 Updates

- Adjust terminal font size from the workspace toolbar and persist the preference between launches.
- Move CLI tabs left or right without disrupting the selected terminal or workspace order.
- Make waiting, approval, rate-limit, and completed states visually distinct in tabs, panels, and
  the Inspector; keep up to 250 Agent events and show more recent activity.
- Preserve xterm scrollback and refit terminals when hidden panes become visible, fixing terminals
  that could no longer scroll vertically.
- Start a fresh session when switching model providers, validate custom provider credentials, and
  update the MiniMax preset to `MiniMax-M3[1m]`.
- Detect Claude 429/rate-limit and timeout failures, surface actionable notices, and resolve
  managed-account sessions against the correct isolated Claude configuration directory.
- Explain that an explicit native session resume reloads its historical context, while provider
  switching deliberately avoids replaying the previous session.

## V0.3.4 Updates

- Apply the Termexo DaisyUI theme from the document root so global surfaces inherit the correct
  foreground and background colors on every supported system.
- Replace OKLCH-only critical theme tokens with equivalent hexadecimal colors and use
  `color-mix()` only as a progressive enhancement.
- Add explicit website and desktop color fallbacks to prevent black text on black backgrounds.
- Extend browser smoke coverage to verify the root theme and computed foreground/background
  contrast.

## V0.3.3 Updates

- Published the official [`termexo`](https://www.npmjs.com/package/termexo) package with the
  complete Windows x64 desktop executable included.
- Run the desktop app directly with `npx termexo@latest`, or install the command globally with
  `npm install --global termexo@latest`.
- Kept the package practical for npm delivery: about 4.8 MB compressed and 13.6 MB installed.
- Added release-time PE validation, build-to-package SHA-256 verification, isolated installation
  tests, and direct process-launch verification.

## V0.3.2 Updates

- Create, authenticate, manage, and switch isolated Claude Code and ChatGPT/Codex accounts.
- Launch or resume Codex with a selected account and optional model while keeping native rollout files read-only.
- Scan session indexes across system and managed account homes, and preserve the originating account during recovery.
- Resize and independently collapse both sidebars; widths and visibility persist across launches.
- Remove the Google CLI entry and hide unfinished Snapshot, Tasks, and prototype Git surfaces.
- Verify toolbar alignment, menus, dialogs, toast surfaces, compact layouts, and sidebar interactions with automated browser tests.

## V0.3.0 Updates

- Keep any number of terminal tabs and choose which terminals are visible in the active layout.
- Configure and persist grid layouts from `1–6 columns × 1–6 rows`; unused rows collapse automatically.
- Maximize an individual terminal or the entire workspace, then restore with `Shift+Esc`.
- Keep the Claude Code CLI while switching model profiles between Anthropic, DeepSeek,
  MiniMax, GLM, or a custom Anthropic-compatible endpoint.
- Batch-switch Claude Code terminals in the active workspace and restart them with their existing session IDs.
- Use `--resume` when a local transcript exists and fall back to `--session-id` when it does not.

- Detect the native Codex CLI executable and report its installed version without opening a console window.
- Start Codex in a selected workspace directory through the same managed PTY used by other terminals.
- Read Codex rollout metadata from `CODEX_HOME/sessions` without modifying native JSONL files.
- Resume a Codex session by its native UUID using `codex resume`.
- Show Claude and Codex sessions together in the Agent session center while preserving Agent-specific resume options.
- Search and filter sessions by agent, health, workspace, and scope, with partial-scan error handling.
- Adjust grid rows and columns with steppers, a visual preview, dimension swapping, and live capacity feedback.
- Use the new compact circuit-line identity across the desktop app, installers, and website.
