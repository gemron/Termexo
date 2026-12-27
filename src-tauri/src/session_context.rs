//! Cross-agent, cross-account, and model-switch session context extraction and handoff.
//!
//! When a session cannot be resumed natively by the target CLI (because the user switched to a
//! different Agent, switched to an isolated login account directory, or changed to an incompatible
//! API provider), this module extracts the real conversation transcript from the source Agent's
//! local storage (plus live PTY scrollback when available), writes a clean Markdown context file
//! under Termexo's app data directory, and produces a concise bootstrap prompt directing the new
//! Agent to read that file and continue seamlessly.

use std::collections::HashMap;
use std::env;
use std::fs::{self, File};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::runtime::State;
use rusqlite::{Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::database::WorkspaceDatabase;
use crate::pty::PtyManager;
use crate::storage::DataDirectories;

#[cfg(feature = "desktop")]
pub mod project_search;

/// Maximum UTF-8 bytes written for the conversation transcript section of a handoff document.
const MAX_TRANSCRIPT_BYTES: usize = 64 * 1024;
/// Maximum UTF-8 bytes kept from a single message before trimming its middle.
const MAX_SINGLE_MESSAGE_BYTES: usize = 6 * 1024;
/// Maximum UTF-8 bytes retained from live PTY scrollback fallback.
const MAX_SCROLLBACK_BYTES: usize = 12 * 1024;
/// Maximum number of retained handoff files in `session-handoffs/` before pruning oldest.
const MAX_RETAINED_HANDOFF_FILES: usize = 60;
/// Maximum preview characters for inline recap in the bootstrap prompt.
const INLINE_RECAP_CHARS: usize = 320;
/// Maximum UTF-8 bytes accepted for a manual handoff Markdown document.
const MAX_MANUAL_HANDOFF_BYTES: usize = 2 * 1024 * 1024;

/// Keeps the initial prompt on one line without changing spaces inside filesystem paths.
pub fn normalize_cli_prompt(prompt: &str) -> String {
    prompt
        .split(['\r', '\n'])
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManualHandoffDocumentRequest {
    pub title: Option<String>,
    pub target_agent_type: String,
    pub markdown: String,
    pub language: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ManualHandoffDocumentResult {
    pub document_path: String,
    pub prompt: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionContextHandoffRequest {
    pub source_agent_type: String,
    pub target_agent_type: String,
    pub native_session_id: Option<String>,
    pub transcript_path: Option<String>,
    pub source_account_profile_id: Option<String>,
    pub source_terminal_id: Option<String>,
    pub title: Option<String>,
    pub project_path: Option<String>,
    pub branch: Option<String>,
    pub source_model: Option<String>,
    pub reason: String,
    pub language: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionContextHandoff {
    pub document_path: String,
    pub message_count: usize,
    pub has_transcript: bool,
    pub has_scrollback: bool,
    pub prompt: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ConversationTurn {
    role: &'static str, // "user" | "assistant"
    text: String,
    tools: Vec<String>,
}

#[crate::runtime::command(async)]
pub fn prepare_manual_handoff_document(
    request: ManualHandoffDocumentRequest,
    data_dirs: State<'_, DataDirectories>,
) -> Result<ManualHandoffDocumentResult, String> {
    build_manual_handoff_in_dir(&request, &data_dirs.active)
}

fn build_manual_handoff_in_dir(
    request: &ManualHandoffDocumentRequest,
    app_data_dir: &Path,
) -> Result<ManualHandoffDocumentResult, String> {
    if request.markdown.len() > MAX_MANUAL_HANDOFF_BYTES {
        return Err("The handoff document exceeds the 2 MB safety limit.".into());
    }
    let handoff_dir = app_data_dir.join("session-handoffs");
    fs::create_dir_all(&handoff_dir)
        .map_err(|error| format!("无法创建会话上下文交接目录：{error}"))?;
    prune_old_handoffs(&handoff_dir);

    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let target = sanitize_filename_segment(&request.target_agent_type);
    let document_path = handoff_dir.join(format!("handoff-manual-{now_ms}-{target}.md"));
    fs::write(&document_path, &request.markdown)
        .map_err(|error| format!("无法写入会话上下文文档：{error}"))?;

    let doc_path_str = document_path.to_string_lossy().into_owned();
    let is_zh = request
        .language
        .as_deref()
        .is_none_or(|lang| lang.to_ascii_lowercase().starts_with("zh"));
    let title = request
        .title
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Termexo handoff");
    let prompt = if is_zh {
        format!(
            "请先读取本地 Termexo 交接上下文文件 {doc_path_str}（交接主题：「{title}」），核对当前仓库状态并保留无关工作区改动，然后按其中的 Next action 继续推进并报告结果。"
        )
    } else {
        format!(
            "Please read the Termexo handoff document at {doc_path_str} (title: {title}) first, verify the current repository state while preserving unrelated worktree changes, then continue with the Next action and report your results."
        )
    };

    Ok(ManualHandoffDocumentResult {
        document_path: doc_path_str,
        prompt: normalize_cli_prompt(&prompt),
    })
}

#[crate::runtime::command(async)]
pub fn prepare_session_context_handoff(
    request: SessionContextHandoffRequest,
    database: State<'_, WorkspaceDatabase>,
    pty: State<'_, PtyManager>,
    data_dirs: State<'_, DataDirectories>,
) -> Result<SessionContextHandoff, String> {
    let source_config_dir = resolve_account_config_dir(
        &database,
        request.source_account_profile_id.as_deref(),
        &request.source_agent_type,
    );

    let scrollback_text = request
        .source_terminal_id
        .as_deref()
        .filter(|id| !id.trim().is_empty())
        .and_then(|terminal_id| pty.read_scrollback(terminal_id).ok())
        .map(|sb| clean_terminal_scrollback(&sb.data))
        .filter(|text| !text.trim().is_empty());

    build_handoff_in_dir(
        &request,
        source_config_dir.as_deref(),
        scrollback_text.as_deref(),
        &data_dirs.active,
    )
}

fn resolve_account_config_dir(
    database: &WorkspaceDatabase,
    account_profile_id: Option<&str>,
    agent_type: &str,
) -> Option<PathBuf> {
    let profiles = database.list_account_profiles().ok()?;
    let profile = match account_profile_id.filter(|id| !id.trim().is_empty()) {
        Some(id) => profiles.iter().find(|p| p.id == id),
        None => profiles
            .iter()
            .find(|p| p.agent_type == agent_type && p.is_default),
    }?;
    profile
        .config_dir
        .as_deref()
        .filter(|dir| !dir.trim().is_empty())
        .map(PathBuf::from)
}

fn build_handoff_in_dir(
    request: &SessionContextHandoffRequest,
    source_config_dir: Option<&Path>,
    scrollback_text: Option<&str>,
    app_data_dir: &Path,
) -> Result<SessionContextHandoff, String> {
    let (turns, resolved_source_path) = extract_agent_turns(
        &request.source_agent_type,
        request.native_session_id.as_deref(),
        request.transcript_path.as_deref(),
        source_config_dir,
    );

    let has_transcript = !turns.is_empty();
    let has_scrollback = scrollback_text.is_some_and(|s| !s.trim().is_empty());

    let handoff_dir = app_data_dir.join("session-handoffs");
    fs::create_dir_all(&handoff_dir)
        .map_err(|error| format!("无法创建会话上下文交接目录：{error}"))?;
    prune_old_handoffs(&handoff_dir);

    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let short_id = sanitize_filename_segment(
        request
            .native_session_id
            .as_deref()
            .or(request.source_terminal_id.as_deref())
            .unwrap_or("session"),
    );
    let filename = format!(
        "handoff-{}-{}-{}.md",
        now_ms,
        sanitize_filename_segment(&request.source_agent_type),
        short_id
    );
    let document_path = handoff_dir.join(filename);

    let markdown = render_handoff_markdown(
        request,
        &turns,
        resolved_source_path.as_deref(),
        scrollback_text,
    );
    fs::write(&document_path, markdown)
        .map_err(|error| format!("无法写入会话上下文文档：{error}"))?;

    let doc_path_str = document_path.to_string_lossy().into_owned();
    let prompt = build_bootstrap_prompt(
        request,
        &doc_path_str,
        resolved_source_path.as_deref(),
        &turns,
        has_scrollback,
    );

    Ok(SessionContextHandoff {
        document_path: doc_path_str,
        message_count: turns.len(),
        has_transcript,
        has_scrollback,
        prompt,
    })
}

fn agent_display_name(agent_type: &str) -> &str {
    match agent_type {
        "claude" => "Claude Code",
        "codex" => "Codex CLI",
        "opencode" => "OpenCode",
        "pi" => "Pi Agent",
        "grok" => "Grok Build",
        "antigravity" => "Antigravity",
        "kimi" => "Kimi Code",
        "amp" => "Amp CLI",
        other => other,
    }
}

fn render_handoff_markdown(
    request: &SessionContextHandoffRequest,
    turns: &[ConversationTurn],
    resolved_source_path: Option<&Path>,
    scrollback_text: Option<&str>,
) -> String {
    let mut doc = String::new();
    doc.push_str("# Termexo Session Context Handoff\n\n");
    doc.push_str(&format!(
        "- **Source Agent**: {}\n",
        agent_display_name(&request.source_agent_type)
    ));
    doc.push_str(&format!(
        "- **Target Agent**: {}\n",
        agent_display_name(&request.target_agent_type)
    ));
    doc.push_str(&format!("- **Transfer Reason**: {}\n", request.reason));
    if let Some(title) = request.title.as_deref().filter(|s| !s.trim().is_empty()) {
        doc.push_str(&format!("- **Session Title**: {}\n", title.trim()));
    }
    if let Some(id) = request
        .native_session_id
        .as_deref()
        .filter(|s| !s.trim().is_empty())
    {
        doc.push_str(&format!("- **Native Session ID**: `{}`\n", id.trim()));
    }
    if let Some(model) = request
        .source_model
        .as_deref()
        .filter(|s| !s.trim().is_empty())
    {
        doc.push_str(&format!("- **Previous Model**: `{}`\n", model.trim()));
    }
    if let Some(path) = request
        .project_path
        .as_deref()
        .filter(|s| !s.trim().is_empty())
    {
        doc.push_str(&format!("- **Project Directory**: `{}`\n", path.trim()));
    }
    if let Some(branch) = request.branch.as_deref().filter(|s| !s.trim().is_empty()) {
        doc.push_str(&format!("- **Git Branch**: `{}`\n", branch.trim()));
    }
    if let Some(source_path) = resolved_source_path {
        doc.push_str(&format!(
            "- **Original Transcript Path**: `{}`\n",
            source_path.display()
        ));
    }
    doc.push_str(&format!("- **Extracted Messages**: {}\n\n", turns.len()));

    if !turns.is_empty() {
        doc.push_str("## Conversation History\n\n");
        let rendered_turns: Vec<String> = turns
            .iter()
            .enumerate()
            .map(|(index, turn)| format_turn(index + 1, turn))
            .collect();

        let total_bytes: usize = rendered_turns.iter().map(String::len).sum();
        if total_bytes <= MAX_TRANSCRIPT_BYTES {
            for entry in rendered_turns {
                doc.push_str(&entry);
            }
        } else {
            // Preserve the initial objective (first 2 turns) plus as many latest turns as fit.
            let head_count = rendered_turns.len().min(2);
            let mut head_chunk = String::new();
            for entry in &rendered_turns[..head_count] {
                head_chunk.push_str(entry);
            }
            let tail_budget = MAX_TRANSCRIPT_BYTES.saturating_sub(head_chunk.len() + 256);
            let mut tail_indices = Vec::new();
            let mut used = 0usize;
            for index in (head_count..rendered_turns.len()).rev() {
                let len = rendered_turns[index].len();
                if used + len > tail_budget && !tail_indices.is_empty() {
                    break;
                }
                used += len;
                tail_indices.push(index);
            }
            tail_indices.reverse();
            let omitted = rendered_turns
                .len()
                .saturating_sub(head_count + tail_indices.len());
            doc.push_str(&head_chunk);
            if omitted > 0 {
                doc.push_str(&format!(
                    "\n> *[... {omitted} earlier intermediate turns omitted for brevity; full raw transcript available at the Original Transcript Path above ...]*\n\n"
                ));
            }
            for index in tail_indices {
                doc.push_str(&rendered_turns[index]);
            }
        }
    }

    if let Some(scrollback) = scrollback_text.filter(|s| !s.trim().is_empty()) {
        doc.push_str("## Recent Live Terminal Output\n\n```text\n");
        doc.push_str(tail_utf8(scrollback, MAX_SCROLLBACK_BYTES));
        if !scrollback.ends_with('\n') {
            doc.push('\n');
        }
        doc.push_str("```\n");
    }

    doc
}

fn format_turn(index: usize, turn: &ConversationTurn) -> String {
    let heading = if turn.role == "user" {
        format!("### #{index} User\n\n")
    } else {
        format!("### #{index} Assistant\n\n")
    };
    let mut out = heading;
    if !turn.text.trim().is_empty() {
        out.push_str(&clamp_message_body(turn.text.trim(), MAX_SINGLE_MESSAGE_BYTES));
        out.push_str("\n\n");
    }
    if !turn.tools.is_empty() {
        out.push_str(&format!("*Tools used*: `{}`\n\n", turn.tools.join("`, `")));
    }
    out
}

fn build_bootstrap_prompt(
    request: &SessionContextHandoffRequest,
    document_path: &str,
    resolved_source_path: Option<&Path>,
    turns: &[ConversationTurn],
    has_scrollback: bool,
) -> String {
    let is_zh = request
        .language
        .as_deref()
        .is_none_or(|lang| lang.to_ascii_lowercase().starts_with("zh"));
    let source_name = agent_display_name(&request.source_agent_type);
    let title = request
        .title
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("previous session");

    let last_user = turns
        .iter()
        .rev()
        .find(|t| t.role == "user" && !t.text.trim().is_empty())
        .map(|t| compact_preview(&t.text, INLINE_RECAP_CHARS));
    let last_assistant = turns
        .iter()
        .rev()
        .find(|t| t.role == "assistant" && !t.text.trim().is_empty())
        .map(|t| compact_preview(&t.text, INLINE_RECAP_CHARS));

    if is_zh {
        let reason_label = match request.reason.as_str() {
            "cross_agent" => format!("从 {source_name} 跨 Agent 恢复会话"),
            "terminal_handoff" => format!("接手 {source_name} 终端的当前任务"),
            "account_switch" => format!("{source_name} 切换账号后恢复上下文"),
            "model_switch" => format!("{source_name} 切换模型后恢复上下文"),
            _ => format!("接续 {source_name} 的历史会话"),
        };
        let mut lines = vec![format!(
            "请接续之前的会话上下文（{reason_label}，原会话标题：「{title}」）。"
        )];
        if !turns.is_empty() {
            lines.push(format!(
                "我已将原会话的完整对话记录（共 {} 条消息）导出到本地文件：{}",
                turns.len(),
                document_path
            ));
        } else if has_scrollback {
            lines.push(format!(
                "我已将切换前的终端上下文记录导出到本地文件：{}",
                document_path
            ));
        } else {
            lines.push(format!("会话上下文元信息已保存到本地文件：{}", document_path));
        }
        if let Some(raw_path) = resolved_source_path {
            if raw_path.is_file() {
                lines.push(format!("原始会话日志路径（如需回溯细节）：{}", raw_path.display()));
            }
        }
        if let Some(user_msg) = last_user {
            lines.push(format!("最近一次用户诉求摘录：{user_msg}"));
        }
        if let Some(assistant_msg) = last_assistant {
            lines.push(format!("最近一次助手进展摘录：{assistant_msg}"));
        }
        lines.push(
            "请先读取上述上下文文件恢复完整记忆，简要确认你已接手的目标与当前进度，然后等待我的下一步指令。"
                .into(),
        );
        lines.join("\n")
    } else {
        let reason_label = match request.reason.as_str() {
            "cross_agent" => format!("cross-agent resume from {source_name}"),
            "terminal_handoff" => {
                format!("taking over the current task from the {source_name} terminal")
            }
            "account_switch" => format!("account switch in {source_name}"),
            "model_switch" => format!("model switch in {source_name}"),
            _ => format!("continuing session from {source_name}"),
        };
        let mut lines = vec![format!(
            "Please take over the previous session context ({reason_label}; title: \"{title}\")."
        )];
        if !turns.is_empty() {
            lines.push(format!(
                "The exported conversation transcript ({} messages) is saved at: {}",
                turns.len(),
                document_path
            ));
        } else if has_scrollback {
            lines.push(format!(
                "The captured terminal scrollback prior to switching is saved at: {}",
                document_path
            ));
        } else {
            lines.push(format!("Session context metadata is saved at: {document_path}"));
        }
        if let Some(raw_path) = resolved_source_path {
            if raw_path.is_file() {
                lines.push(format!("Original native transcript path: {}", raw_path.display()));
            }
        }
        if let Some(user_msg) = last_user {
            lines.push(format!("Latest user request excerpt: {user_msg}"));
        }
        if let Some(assistant_msg) = last_assistant {
            lines.push(format!("Latest assistant progress excerpt: {assistant_msg}"));
        }
        lines.push(
            "Please read the exported context file first to restore full context, briefly confirm what you picked up and the current state, and wait for my next instruction."
                .into(),
        );
        lines.join("\n")
    }
}

fn extract_agent_turns(
    agent_type: &str,
    native_session_id: Option<&str>,
    transcript_path: Option<&str>,
    source_config_dir: Option<&Path>,
) -> (Vec<ConversationTurn>, Option<PathBuf>) {
    let session_id = native_session_id.map(str::trim).filter(|s| !s.is_empty());
    let explicit_path = transcript_path
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.starts_with("opencode://") && !s.starts_with("amp://"))
        .map(PathBuf::from)
        .filter(|p| p.is_file());

    match agent_type {
        "amp" => {
            let turns = session_id
                .and_then(|id| crate::agent::AmpAdapter::new().export_thread(id))
                .map(|thread| parse_amp_turns(&thread))
                .unwrap_or_default();
            (turns, None)
        }
        "claude" => {
            let path = explicit_path.or_else(|| {
                session_id.and_then(|id| locate_claude_transcript(id, source_config_dir))
            });
            let turns = path.as_deref().map(parse_claude_turns).unwrap_or_default();
            (turns, path)
        }
        "codex" => {
            let path = explicit_path.or_else(|| {
                session_id.and_then(|id| locate_codex_transcript(id, source_config_dir))
            });
            let turns = path.as_deref().map(parse_codex_turns).unwrap_or_default();
            (turns, path)
        }
        "antigravity" => {
            let path = explicit_path
                .or_else(|| session_id.and_then(locate_antigravity_transcript));
            let turns = path
                .as_deref()
                .map(parse_antigravity_turns)
                .unwrap_or_default();
            (turns, path)
        }
        "opencode" => {
            let db_path = locate_opencode_db(source_config_dir);
            let turns = match (db_path.as_deref(), session_id) {
                (Some(db), Some(id)) => parse_opencode_turns(db, id),
                _ => Vec::new(),
            };
            (turns, db_path)
        }
        "pi" => {
            let path = explicit_path
                .or_else(|| session_id.and_then(|id| locate_pi_transcript(id, source_config_dir)));
            let turns = path.as_deref().map(parse_pi_turns).unwrap_or_default();
            (turns, path)
        }
        "grok" => {
            let path = explicit_path.or_else(|| {
                session_id.and_then(|id| locate_grok_transcript(id, source_config_dir))
            });
            let turns = path.as_deref().map(parse_grok_turns).unwrap_or_default();
            (turns, path)
        }
        "kimi" => {
            let path = explicit_path.or_else(|| {
                session_id.and_then(|id| locate_kimi_transcript(id, source_config_dir))
            });
            let turns = path.as_deref().map(parse_kimi_turns).unwrap_or_default();
            (turns, path)
        }
        _ => (Vec::new(), explicit_path),
    }
}

// ── Transcript File Locators ──────────────────────────────────────────────────

fn locate_claude_transcript(session_id: &str, config_dir: Option<&Path>) -> Option<PathBuf> {
    let mut roots = Vec::new();
    if let Some(dir) = config_dir {
        roots.push(dir.join("projects"));
    }
    if let Some(env_dir) = env::var_os("CLAUDE_CONFIG_DIR") {
        roots.push(PathBuf::from(env_dir).join("projects"));
    }
    if let Some(home) = crate::platform::home_dir() {
        roots.push(home.join(".claude").join("projects"));
    }
    let target = format!("{session_id}.jsonl");
    for root in roots {
        if !root.is_dir() {
            continue;
        }
        if let Some(found) = find_file_recursive(&root, 3, |path| {
            path.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|name| name.eq_ignore_ascii_case(&target))
        }) {
            return Some(found);
        }
    }
    None
}

fn locate_codex_transcript(session_id: &str, config_dir: Option<&Path>) -> Option<PathBuf> {
    let mut roots = Vec::new();
    if let Some(dir) = config_dir {
        roots.push(dir.join("sessions"));
    }
    if let Some(env_dir) = env::var_os("CODEX_HOME") {
        roots.push(PathBuf::from(env_dir).join("sessions"));
    }
    if let Some(home) = crate::platform::home_dir() {
        roots.push(home.join(".codex").join("sessions"));
    }
    let needle = session_id.to_ascii_lowercase();
    for root in roots {
        if !root.is_dir() {
            continue;
        }
        if let Some(found) = find_file_recursive(&root, 5, |path| {
            path.extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("jsonl"))
                && path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|name| name.to_ascii_lowercase().contains(&needle))
        }) {
            return Some(found);
        }
    }
    None
}

fn locate_antigravity_transcript(session_id: &str) -> Option<PathBuf> {
    let home = crate::platform::home_dir()?;
    let brain = home
        .join(".gemini")
        .join("antigravity-cli")
        .join("brain")
        .join(session_id)
        .join(".system_generated")
        .join("logs");
    let full = brain.join("transcript_full.jsonl");
    if full.is_file() {
        return Some(full);
    }
    let compact = brain.join("transcript.jsonl");
    compact.is_file().then_some(compact)
}

fn locate_opencode_db(config_dir: Option<&Path>) -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Some(dir) = config_dir {
        candidates.push(dir.join("opencode").join("opencode.db"));
        candidates.push(dir.join("opencode.db"));
    }
    if let Some(xdg) = env::var_os("XDG_DATA_HOME") {
        candidates.push(PathBuf::from(xdg).join("opencode").join("opencode.db"));
    }
    if let Some(home) = crate::platform::home_dir() {
        candidates.push(home.join(".local").join("share").join("opencode").join("opencode.db"));
    }
    candidates.into_iter().find(|p| p.is_file())
}

fn locate_pi_transcript(session_id: &str, config_dir: Option<&Path>) -> Option<PathBuf> {
    let mut roots = Vec::new();
    if let Some(dir) = config_dir {
        roots.push(dir.join("sessions"));
    }
    if let Some(env_dir) = env::var_os("PI_CODING_AGENT_DIR") {
        roots.push(PathBuf::from(env_dir).join("sessions"));
    }
    if let Some(home) = crate::platform::home_dir() {
        roots.push(home.join(".pi").join("agent").join("sessions"));
    }
    let needle = session_id.to_ascii_lowercase();
    for root in roots {
        if !root.is_dir() {
            continue;
        }
        if let Some(found) = find_file_recursive(&root, 4, |path| {
            path.extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("jsonl"))
                && path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|name| name.to_ascii_lowercase().contains(&needle))
        }) {
            return Some(found);
        }
    }
    None
}

fn locate_kimi_transcript(session_id: &str, config_dir: Option<&Path>) -> Option<PathBuf> {
    let mut roots = Vec::new();
    if let Some(dir) = config_dir {
        roots.push(dir.join("sessions"));
    }
    if let Some(env_dir) = env::var_os("KIMI_CODE_HOME") {
        roots.push(PathBuf::from(env_dir).join("sessions"));
    }
    if let Some(home) = crate::platform::home_dir() {
        roots.push(home.join(".kimi-code").join("sessions"));
    }
    for root in roots {
        if !root.is_dir() {
            continue;
        }
        if let Ok(groups) = fs::read_dir(&root) {
            for group in groups.flatten() {
                let candidate = group
                    .path()
                    .join(session_id)
                    .join("agents")
                    .join("main")
                    .join("wire.jsonl");
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }
    None
}

fn parse_kimi_turns(path: &Path) -> Vec<ConversationTurn> {
    let Ok(file) = File::open(path) else {
        return Vec::new();
    };
    read_kimi_turns(BufReader::new(file))
}

fn read_kimi_turns(reader: impl BufRead) -> Vec<ConversationTurn> {
    let mut turns = Vec::new();
    for line in reader.lines().map_while(Result::ok) {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        let event_type = value.get("type").and_then(Value::as_str).unwrap_or_default();
        if event_type == "turn.prompt" {
            let text = extract_kimi_text(value.get("input"));
            if !text.is_empty() {
                turns.push(ConversationTurn {
                    role: "user",
                    text,
                    tools: Vec::new(),
                });
            }
        } else if event_type == "context.append_loop_event" {
            if let Some(inner) = value.get("event") {
                let text = extract_kimi_text(inner.get("text").or_else(|| inner.get("content")));
                if !text.is_empty() {
                    if let Some(last) = turns.last_mut().filter(|t| t.role == "assistant") {
                        last.text.push_str(&text);
                    } else {
                        turns.push(ConversationTurn {
                            role: "assistant",
                            text,
                            tools: Vec::new(),
                        });
                    }
                }
            }
        }
    }
    turns
}

fn extract_kimi_text(value: Option<&Value>) -> String {
    let Some(value) = value else {
        return String::new();
    };
    if let Some(text) = value.as_str() {
        return text.trim().to_owned();
    }
    if let Some(array) = value.as_array() {
        let parts: Vec<&str> = array
            .iter()
            .filter_map(|item| {
                item.as_str()
                    .or_else(|| item.get("text").and_then(Value::as_str))
            })
            .map(str::trim)
            .filter(|text| !text.is_empty())
            .collect();
        return parts.join("\n");
    }
    String::new()
}

fn locate_grok_transcript(session_id: &str, config_dir: Option<&Path>) -> Option<PathBuf> {
    let mut roots = Vec::new();
    if let Some(dir) = config_dir {
        roots.push(dir.join("sessions"));
    }
    if let Some(env_dir) = env::var_os("GROK_HOME") {
        roots.push(PathBuf::from(env_dir).join("sessions"));
    }
    if let Some(home) = crate::platform::home_dir() {
        roots.push(home.join(".grok").join("sessions"));
    }
    for root in roots {
        if !root.is_dir() {
            continue;
        }
        let Ok(groups) = fs::read_dir(&root) else {
            continue;
        };
        for group in groups.flatten() {
            let candidate = group.path().join(session_id).join("updates.jsonl");
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

fn find_file_recursive(
    dir: &Path,
    max_depth: usize,
    predicate: impl Fn(&Path) -> bool + Copy,
) -> Option<PathBuf> {
    let entries = fs::read_dir(dir).ok()?;
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_file() && predicate(&path) {
            return Some(path);
        }
        if ft.is_dir() && max_depth > 0 {
            if let Some(found) = find_file_recursive(&path, max_depth - 1, predicate) {
                return Some(found);
            }
        }
    }
    None
}

// ── Per-Agent Transcript Parsers ──────────────────────────────────────────────

fn parse_claude_turns(path: &Path) -> Vec<ConversationTurn> {
    let Ok(file) = File::open(path) else {
        return Vec::new();
    };
    read_claude_turns(BufReader::new(file))
}

fn read_claude_turns(reader: impl BufRead) -> Vec<ConversationTurn> {
    let mut turns: Vec<ConversationTurn> = Vec::new();
    let mut assistant_index_by_id: HashMap<String, usize> = HashMap::new();

    for line in reader.lines().map_while(Result::ok) {
        let Ok(value) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let kind = value.get("type").and_then(Value::as_str);
        if !matches!(kind, Some("user" | "assistant")) {
            continue;
        }
        if value.get("isMeta").and_then(Value::as_bool) == Some(true) {
            continue;
        }
        let Some(message) = value.get("message") else {
            continue;
        };
        let role = if kind == Some("user") {
            "user"
        } else {
            "assistant"
        };
        let (text, tools) = extract_anthropic_content(message.get("content"));
        if text.trim().is_empty() && tools.is_empty() {
            continue;
        }
        if role == "assistant" {
            if let Some(msg_id) = message.get("id").and_then(Value::as_str) {
                if let Some(&idx) = assistant_index_by_id.get(msg_id) {
                    if !text.trim().is_empty() && text.len() >= turns[idx].text.len() {
                        turns[idx].text = text;
                    }
                    for tool in tools {
                        if !turns[idx].tools.contains(&tool) {
                            turns[idx].tools.push(tool);
                        }
                    }
                    continue;
                }
                assistant_index_by_id.insert(msg_id.to_owned(), turns.len());
            }
        }
        turns.push(ConversationTurn { role, text, tools });
    }
    merge_adjacent_same_role(turns)
}

fn extract_anthropic_content(content: Option<&Value>) -> (String, Vec<String>) {
    let Some(content) = content else {
        return (String::new(), Vec::new());
    };
    if let Some(text) = content.as_str() {
        return (text.to_owned(), Vec::new());
    }
    let Some(blocks) = content.as_array() else {
        return (String::new(), Vec::new());
    };
    let mut texts = Vec::new();
    let mut tools = Vec::new();
    for block in blocks {
        match block.get("type").and_then(Value::as_str) {
            Some("text") => {
                if let Some(text) = block.get("text").and_then(Value::as_str) {
                    if !text.trim().is_empty() {
                        texts.push(text.trim().to_owned());
                    }
                }
            }
            Some("tool_use") => {
                if let Some(name) = block.get("name").and_then(Value::as_str) {
                    if !tools.iter().any(|existing| existing == name) {
                        tools.push(name.to_owned());
                    }
                }
            }
            _ => {}
        }
    }
    (texts.join("\n"), tools)
}

fn parse_codex_turns(path: &Path) -> Vec<ConversationTurn> {
    let Ok(file) = File::open(path) else {
        return Vec::new();
    };
    read_codex_turns(BufReader::new(file))
}

fn read_codex_turns(reader: impl BufRead) -> Vec<ConversationTurn> {
    let mut turns = Vec::new();
    let mut fallback_turns = Vec::new();

    for line in reader.lines().map_while(Result::ok) {
        let Ok(value) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        match value.get("type").and_then(Value::as_str) {
            Some("response_item") => {
                let Some(payload) = value.get("payload") else {
                    continue;
                };
                match payload.get("type").and_then(Value::as_str) {
                    Some("message") => {
                        let role = match payload.get("role").and_then(Value::as_str) {
                            Some("user") => "user",
                            Some("assistant") => "assistant",
                            _ => continue,
                        };
                        let text = payload
                            .get("content")
                            .and_then(Value::as_array)
                            .map(|items| {
                                items
                                    .iter()
                                    .filter_map(|item| {
                                        let kind = item.get("type").and_then(Value::as_str);
                                        if matches!(
                                            kind,
                                            Some("input_text" | "output_text" | "text")
                                        ) {
                                            item.get("text").and_then(Value::as_str)
                                        } else {
                                            None
                                        }
                                    })
                                    .map(str::trim)
                                    .filter(|s| !s.is_empty())
                                    .collect::<Vec<_>>()
                                    .join("\n")
                            })
                            .unwrap_or_default();
                        if !text.is_empty() && !is_codex_boilerplate(&text) {
                            turns.push(ConversationTurn {
                                role,
                                text,
                                tools: Vec::new(),
                            });
                        }
                    }
                    Some("function_call") => {
                        if let Some(name) = payload.get("name").and_then(Value::as_str) {
                            if let Some(last) = turns.last_mut().filter(|t| t.role == "assistant") {
                                if !last.tools.iter().any(|existing| existing == name) {
                                    last.tools.push(name.to_owned());
                                }
                            } else {
                                turns.push(ConversationTurn {
                                    role: "assistant",
                                    text: String::new(),
                                    tools: vec![name.to_owned()],
                                });
                            }
                        }
                    }
                    _ => {}
                }
            }
            Some("event_msg") => {
                let Some(payload) = value.get("payload") else {
                    continue;
                };
                match payload.get("type").and_then(Value::as_str) {
                    Some("user_message") => {
                        if let Some(msg) = payload
                            .get("message")
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                        {
                            fallback_turns.push(ConversationTurn {
                                role: "user",
                                text: msg.to_owned(),
                                tools: Vec::new(),
                            });
                        }
                    }
                    Some("agent_message") => {
                        if let Some(msg) = payload
                            .get("message")
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                        {
                            fallback_turns.push(ConversationTurn {
                                role: "assistant",
                                text: msg.to_owned(),
                                tools: Vec::new(),
                            });
                        }
                    }
                    _ => {}
                }
            }
            _ => {}
        }
    }

    let chosen = if !turns.is_empty() {
        turns
    } else {
        fallback_turns
    };
    merge_adjacent_same_role(chosen)
}

fn is_codex_boilerplate(text: &str) -> bool {
    let trimmed = text.trim();
    trimmed.starts_with("<environment_context>")
        || trimmed.starts_with("# AGENTS.md instructions")
        || trimmed.starts_with("<permissions instructions>")
}

fn parse_antigravity_turns(path: &Path) -> Vec<ConversationTurn> {
    let Ok(file) = File::open(path) else {
        return Vec::new();
    };
    read_antigravity_turns(BufReader::new(file))
}

fn read_antigravity_turns(reader: impl BufRead) -> Vec<ConversationTurn> {
    let mut turns = Vec::new();
    for line in reader.lines().map_while(Result::ok) {
        let Ok(value) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        match value.get("type").and_then(Value::as_str) {
            Some("USER_INPUT") => {
                let text = value
                    .get("content")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .unwrap_or_default();
                if !text.is_empty() {
                    turns.push(ConversationTurn {
                        role: "user",
                        text: text.to_owned(),
                        tools: Vec::new(),
                    });
                }
            }
            Some("PLANNER_RESPONSE") => {
                let text = value
                    .get("content")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .unwrap_or_default();
                let tools: Vec<String> = value
                    .get("tool_calls")
                    .and_then(Value::as_array)
                    .map(|calls| {
                        let mut seen = Vec::new();
                        for call in calls {
                            let name = call
                                .get("name")
                                .and_then(Value::as_str)
                                .or_else(|| call.pointer("/function/name").and_then(Value::as_str));
                            if let Some(name) = name {
                                if !seen.iter().any(|existing: &String| existing == name) {
                                    seen.push(name.to_owned());
                                }
                            }
                        }
                        seen
                    })
                    .unwrap_or_default();
                if !text.is_empty() || !tools.is_empty() {
                    turns.push(ConversationTurn {
                        role: "assistant",
                        text: text.to_owned(),
                        tools,
                    });
                }
            }
            _ => {}
        }
    }
    merge_adjacent_same_role(turns)
}

fn parse_opencode_turns(db_path: &Path, session_id: &str) -> Vec<ConversationTurn> {
    let Ok(conn) = Connection::open_with_flags(
        db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    ) else {
        return Vec::new();
    };
    let _ = conn.busy_timeout(std::time::Duration::from_millis(200));

    let Ok(mut msg_stmt) = conn.prepare(
        "SELECT id, data FROM message WHERE session_id = ?1 ORDER BY time_created ASC",
    ) else {
        return Vec::new();
    };
    let messages: Vec<(String, String)> = msg_stmt
        .query_map([session_id], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .ok()
        .map(|rows| rows.flatten().collect())
        .unwrap_or_default();

    let Ok(mut part_stmt) = conn.prepare(
        "SELECT message_id, data FROM part WHERE session_id = ?1 ORDER BY time_created ASC",
    ) else {
        return Vec::new();
    };
    let mut parts_by_msg: HashMap<String, Vec<Value>> = HashMap::new();
    if let Ok(rows) = part_stmt.query_map([session_id], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    }) {
        for (msg_id, raw) in rows.flatten() {
            if let Ok(val) = serde_json::from_str::<Value>(&raw) {
                parts_by_msg.entry(msg_id).or_default().push(val);
            }
        }
    }

    let mut turns = Vec::new();
    for (msg_id, raw_msg) in messages {
        let Ok(msg_json) = serde_json::from_str::<Value>(&raw_msg) else {
            continue;
        };
        let role = match msg_json.get("role").and_then(Value::as_str) {
            Some("user") => "user",
            Some("assistant") => "assistant",
            _ => continue,
        };
        let mut texts = Vec::new();
        let mut tools = Vec::new();
        if let Some(parts) = parts_by_msg.get(&msg_id) {
            for part in parts {
                match part.get("type").and_then(Value::as_str) {
                    Some("text") => {
                        if let Some(text) = part.get("text").and_then(Value::as_str) {
                            if !text.trim().is_empty() {
                                texts.push(text.trim().to_owned());
                            }
                        }
                    }
                    Some("tool") => {
                        if let Some(tool) = part.get("tool").and_then(Value::as_str) {
                            if !tools.iter().any(|existing| existing == tool) {
                                tools.push(tool.to_owned());
                            }
                        }
                    }
                    _ => {}
                }
            }
        }
        let text = texts.join("\n");
        if !text.is_empty() || !tools.is_empty() {
            turns.push(ConversationTurn { role, text, tools });
        }
    }
    merge_adjacent_same_role(turns)
}

/// Amp and Pi both represent messages as role + content blocks. Only public text and
/// tool names go into the handoff, never thinking blocks, tool arguments or tool results.
fn message_turn(message: &Value) -> Option<ConversationTurn> {
    let role = match message.get("role").and_then(Value::as_str) {
        Some("user") => "user",
        Some("assistant") => "assistant",
        _ => return None,
    };
    let (text, tools) = extract_anthropic_content(message.get("content"));
    (!text.trim().is_empty() || !tools.is_empty()).then_some(ConversationTurn { role, text, tools })
}

fn parse_amp_turns(thread: &Value) -> Vec<ConversationTurn> {
    let Some(messages) = thread.get("messages").and_then(Value::as_array) else {
        return Vec::new();
    };
    merge_adjacent_same_role(messages.iter().filter_map(message_turn).collect())
}

fn parse_pi_turns(path: &Path) -> Vec<ConversationTurn> {
    let Ok(file) = File::open(path) else {
        return Vec::new();
    };
    read_pi_turns(BufReader::new(file))
}

fn read_pi_turns(reader: impl BufRead) -> Vec<ConversationTurn> {
    let mut turns = Vec::new();
    for line in reader.lines().map_while(Result::ok) {
        let Ok(value) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        if value.get("type").and_then(Value::as_str) != Some("message") {
            continue;
        }
        let Some(message) = value.get("message") else {
            continue;
        };
        if let Some(turn) = message_turn(message) {
            turns.push(turn);
        }
    }
    merge_adjacent_same_role(turns)
}

fn parse_grok_turns(path: &Path) -> Vec<ConversationTurn> {
    let Ok(file) = File::open(path) else {
        return Vec::new();
    };
    read_grok_turns(BufReader::new(file))
}

fn read_grok_turns(reader: impl BufRead) -> Vec<ConversationTurn> {
    let mut turns: Vec<ConversationTurn> = Vec::new();
    for line in reader.lines().map_while(Result::ok) {
        let Ok(value) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let Some(update) = value.pointer("/params/update") else {
            continue;
        };
        let kind = update.get("sessionUpdate").and_then(Value::as_str);
        let role = match kind {
            Some("user_message_chunk") => "user",
            Some("agent_message_chunk") => "assistant",
            _ => continue,
        };
        let chunk = update
            .pointer("/content/text")
            .and_then(Value::as_str)
            .or_else(|| update.get("content").and_then(Value::as_str))
            .unwrap_or_default();
        if chunk.is_empty() {
            continue;
        }
        if let Some(last) = turns.last_mut().filter(|t| t.role == role) {
            last.text.push_str(chunk);
        } else {
            turns.push(ConversationTurn {
                role,
                text: chunk.to_owned(),
                tools: Vec::new(),
            });
        }
    }
    turns
        .into_iter()
        .filter(|t| !t.text.trim().is_empty())
        .collect()
}

fn merge_adjacent_same_role(turns: Vec<ConversationTurn>) -> Vec<ConversationTurn> {
    let mut merged: Vec<ConversationTurn> = Vec::new();
    for turn in turns {
        if let Some(last) = merged.last_mut().filter(|prev| prev.role == turn.role) {
            if !turn.text.trim().is_empty() {
                if !last.text.is_empty() {
                    last.text.push_str("\n\n");
                }
                last.text.push_str(turn.text.trim());
            }
            for tool in turn.tools {
                if !last.tools.contains(&tool) {
                    last.tools.push(tool);
                }
            }
        } else {
            merged.push(turn);
        }
    }
    merged
}

// ── Text & File Utilities ─────────────────────────────────────────────────────

fn clean_terminal_scrollback(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let bytes = raw.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == 0x1b {
            i += 1;
            if i >= bytes.len() {
                break;
            }
            match bytes[i] {
                b'[' => {
                    // CSI sequence: ESC [ ... final byte 0x40..=0x7E
                    i += 1;
                    while i < bytes.len() && !(0x40..=0x7e).contains(&bytes[i]) {
                        i += 1;
                    }
                    if i < bytes.len() {
                        i += 1;
                    }
                }
                b']' => {
                    // OSC sequence: ESC ] ... BEL or ST (ESC \)
                    i += 1;
                    while i < bytes.len() {
                        if bytes[i] == 0x07 {
                            i += 1;
                            break;
                        }
                        if bytes[i] == 0x1b && i + 1 < bytes.len() && bytes[i + 1] == b'\\' {
                            i += 2;
                            break;
                        }
                        i += 1;
                    }
                }
                _ => {
                    i += 1;
                }
            }
            continue;
        }
        let ch = raw[i..].chars().next().unwrap_or('\0');
        i += ch.len_utf8();
        if ch == '\r' {
            continue;
        }
        if ch == '\n' || ch == '\t' || !ch.is_control() {
            out.push(ch);
        }
    }
    // Collapse excess blank lines and strip trailing spaces per line.
    let mut cleaned_lines = Vec::new();
    let mut blank_run = 0;
    for line in out.lines() {
        let trimmed_end = line.trim_end();
        if trimmed_end.is_empty() {
            blank_run += 1;
            if blank_run <= 1 && !cleaned_lines.is_empty() {
                cleaned_lines.push("");
            }
        } else {
            blank_run = 0;
            cleaned_lines.push(trimmed_end);
        }
    }
    cleaned_lines.join("\n").trim().to_owned()
}

fn clamp_message_body(text: &str, max_bytes: usize) -> String {
    if text.len() <= max_bytes {
        return text.to_owned();
    }
    let head_budget = max_bytes * 65 / 100;
    let tail_budget = max_bytes * 28 / 100;
    let mut head_end = head_budget.min(text.len());
    while head_end > 0 && !text.is_char_boundary(head_end) {
        head_end -= 1;
    }
    let mut tail_start = text.len().saturating_sub(tail_budget);
    while tail_start < text.len() && !text.is_char_boundary(tail_start) {
        tail_start += 1;
    }
    if tail_start <= head_end {
        return text[..head_end].to_owned();
    }
    format!(
        "{}\n\n[... truncated middle ...]\n\n{}",
        text[..head_end].trim_end(),
        text[tail_start..].trim_start()
    )
}

fn tail_utf8(text: &str, max_bytes: usize) -> &str {
    if text.len() <= max_bytes {
        return text;
    }
    let mut start = text.len() - max_bytes;
    while start < text.len() && !text.is_char_boundary(start) {
        start += 1;
    }
    &text[start..]
}

fn compact_preview(text: &str, max_chars: usize) -> String {
    let single_line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut chars = single_line.chars();
    let excerpt: String = chars.by_ref().take(max_chars).collect();
    if chars.next().is_some() {
        format!("{excerpt}…")
    } else {
        excerpt
    }
}

fn sanitize_filename_segment(value: &str) -> String {
    let cleaned: String = value
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
        .take(16)
        .collect();
    if cleaned.is_empty() {
        "session".into()
    } else {
        cleaned
    }
}

fn prune_old_handoffs(dir: &Path) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut files: Vec<(PathBuf, SystemTime)> = entries
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("md") {
                return None;
            }
            let modified = entry.metadata().ok()?.modified().ok()?;
            Some((path, modified))
        })
        .collect();
    if files.len() <= MAX_RETAINED_HANDOFF_FILES {
        return;
    }
    files.sort_by_key(|(_, modified)| *modified);
    let remove_count = files.len() - MAX_RETAINED_HANDOFF_FILES;
    for (path, _) in files.into_iter().take(remove_count) {
        let _ = fs::remove_file(path);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn extracts_claude_transcript_and_writes_handoff_doc() {
        let dir = tempdir().unwrap();
        let claude_file = dir.path().join("sess-123.jsonl");
        fs::write(
            &claude_file,
            concat!(
                r#"{"type":"user","message":{"role":"user","content":"Implement floating HUD notifications"}}"#,
                "\n",
                r#"{"type":"assistant","message":{"id":"msg_1","role":"assistant","content":[{"type":"text","text":"Working on it"},{"type":"tool_use","name":"edit_file"}]}}"#,
                "\n",
                r#"{"type":"assistant","message":{"id":"msg_1","role":"assistant","content":[{"type":"text","text":"Working on it — finished wiring notifications."}]}}"#,
                "\n"
            ),
        )
        .unwrap();

        let request = SessionContextHandoffRequest {
            source_agent_type: "claude".into(),
            target_agent_type: "codex".into(),
            native_session_id: Some("sess-123".into()),
            transcript_path: Some(claude_file.to_string_lossy().into_owned()),
            source_account_profile_id: None,
            source_terminal_id: None,
            title: Some("Floating HUD".into()),
            project_path: Some("D:\\devlop\\Termexo".into()),
            branch: Some("main".into()),
            source_model: Some("claude-sonnet-4".into()),
            reason: "cross_agent".into(),
            language: Some("zh-CN".into()),
        };

        let handoff = build_handoff_in_dir(&request, None, None, dir.path()).unwrap();
        assert!(handoff.has_transcript);
        assert!(!handoff.has_scrollback);
        assert_eq!(handoff.message_count, 2);
        assert!(handoff.prompt.contains(&handoff.document_path));
        assert!(handoff.prompt.contains("Claude Code"));

        let written = fs::read_to_string(&handoff.document_path).unwrap();
        assert!(written.contains("Implement floating HUD notifications"));
        assert!(written.contains("finished wiring notifications."));
        assert!(written.contains("edit_file"));
    }

    #[test]
    fn amp_handoff_uses_only_the_visible_messages_and_tool_names() {
        let turns = parse_amp_turns(&serde_json::json!({
            "messages": [
                {"role":"system","content":"internal"},
                {"role":"user","content":[{"type":"text","text":"Review this"}]},
                {"role":"assistant","content":[
                    {"type":"thinking","thinking":"internal"},
                    {"type":"tool_use","name":"Read","input":{"path":"private"}},
                    {"type":"text","text":"Reviewed"}
                ]},
                {"role":"user","content":[{"type":"tool_result","content":"private"}]}
            ]
        }));
        assert_eq!(turns.len(), 2);
        assert_eq!(turns[0].text, "Review this");
        assert_eq!(turns[1].text, "Reviewed");
        assert_eq!(turns[1].tools, vec!["Read"]);
        assert!(parse_amp_turns(&Value::Null).is_empty());
    }

    #[test]
    fn extracts_codex_antigravity_pi_grok_and_opencode_transcripts() {
        let dir = tempdir().unwrap();

        // Codex
        let codex_file = dir.path().join("rollout-codex.jsonl");
        fs::write(
            &codex_file,
            concat!(
                r#"{"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"<environment_context>skip</environment_context>"}]}}"#,
                "\n",
                r#"{"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"Fix status bar"}]}}"#,
                "\n",
                r#"{"type":"response_item","payload":{"type":"function_call","name":"exec_command"}}"#,
                "\n",
                r#"{"type":"response_item","payload":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"Fixed the status bar."}]}}"#,
                "\n"
            ),
        )
        .unwrap();
        let codex_turns = parse_codex_turns(&codex_file);
        assert_eq!(codex_turns.len(), 2);
        assert_eq!(codex_turns[0].text, "Fix status bar");
        assert!(codex_turns[1].text.contains("Fixed the status bar."));
        assert_eq!(codex_turns[1].tools, vec!["exec_command"]);

        // Antigravity
        let agy_file = dir.path().join("transcript.jsonl");
        fs::write(
            &agy_file,
            concat!(
                r#"{"type":"USER_INPUT","content":"Redesign hero"}"#,
                "\n",
                r#"{"type":"PLANNER_RESPONSE","tool_calls":[{"name":"write_file"}]}"#,
                "\n",
                r#"{"type":"PLANNER_RESPONSE","content":"Hero redesigned cleanly."}"#,
                "\n"
            ),
        )
        .unwrap();
        let agy_turns = parse_antigravity_turns(&agy_file);
        assert_eq!(agy_turns.len(), 2);
        assert_eq!(agy_turns[0].text, "Redesign hero");
        assert_eq!(agy_turns[1].text, "Hero redesigned cleanly.");
        assert_eq!(agy_turns[1].tools, vec!["write_file"]);

        // Pi
        let pi_file = dir.path().join("pi-session.jsonl");
        fs::write(
            &pi_file,
            concat!(
                r#"{"type":"session","id":"pi-1","cwd":"D:\\repo"}"#,
                "\n",
                r#"{"type":"message","message":{"role":"user","content":"Check tests"}}"#,
                "\n",
                r#"{"type":"message","message":{"role":"assistant","content":[{"type":"text","text":"All green"}]}}"#,
                "\n"
            ),
        )
        .unwrap();
        let pi_turns = parse_pi_turns(&pi_file);
        assert_eq!(pi_turns.len(), 2);
        assert_eq!(pi_turns[1].text, "All green");

        // Grok
        let grok_file = dir.path().join("updates.jsonl");
        fs::write(
            &grok_file,
            concat!(
                r#"{"method":"session/update","params":{"update":{"sessionUpdate":"user_message_chunk","content":{"text":"Hello "}}}}"#,
                "\n",
                r#"{"method":"session/update","params":{"update":{"sessionUpdate":"user_message_chunk","content":{"text":"Grok"}}}}"#,
                "\n",
                r#"{"method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"text":"Ready to help"}}}}"#,
                "\n"
            ),
        )
        .unwrap();
        let grok_turns = parse_grok_turns(&grok_file);
        assert_eq!(grok_turns.len(), 2);
        assert_eq!(grok_turns[0].text, "Hello Grok");
        assert_eq!(grok_turns[1].text, "Ready to help");

        // OpenCode SQLite
        let db_file = dir.path().join("opencode.db");
        let conn = Connection::open(&db_file).unwrap();
        conn.execute_batch(
            "CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT);
             CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, data TEXT);
             INSERT INTO message VALUES ('m1', 'ses_1', 1, '{\"role\":\"user\"}');
             INSERT INTO message VALUES ('m2', 'ses_1', 2, '{\"role\":\"assistant\"}');
             INSERT INTO part VALUES ('p1', 'm1', 'ses_1', 1, '{\"type\":\"text\",\"text\":\"Audit hooks\"}');
             INSERT INTO part VALUES ('p2', 'm2', 'ses_1', 2, '{\"type\":\"tool\",\"tool\":\"bash\"}');
             INSERT INTO part VALUES ('p3', 'm2', 'ses_1', 3, '{\"type\":\"text\",\"text\":\"Hooks audited\"}');",
        )
        .unwrap();
        drop(conn);
        let oc_turns = parse_opencode_turns(&db_file, "ses_1");
        assert_eq!(oc_turns.len(), 2);
        assert_eq!(oc_turns[0].text, "Audit hooks");
        assert_eq!(oc_turns[1].text, "Hooks audited");
        assert_eq!(oc_turns[1].tools, vec!["bash"]);
    }

    #[test]
    fn falls_back_to_ansi_cleaned_scrollback_when_no_transcript_exists() {
        let dir = tempdir().unwrap();
        let raw_pty = "\x1b[32m> build project\x1b[0m\r\n\x1b]0;Termexo\x07Compiled successfully!\r\n";
        let cleaned = clean_terminal_scrollback(raw_pty);
        assert_eq!(cleaned, "> build project\nCompiled successfully!");

        let request = SessionContextHandoffRequest {
            source_agent_type: "claude".into(),
            target_agent_type: "claude".into(),
            native_session_id: None,
            transcript_path: None,
            source_account_profile_id: None,
            source_terminal_id: Some("term-1".into()),
            title: Some("Unsaved session".into()),
            project_path: None,
            branch: None,
            source_model: None,
            reason: "account_switch".into(),
            language: Some("en".into()),
        };

        let handoff = build_handoff_in_dir(&request, None, Some(&cleaned), dir.path()).unwrap();
        assert!(!handoff.has_transcript);
        assert!(handoff.has_scrollback);
        let written = fs::read_to_string(&handoff.document_path).unwrap();
        assert!(written.contains("Compiled successfully!"));
    }

    #[test]
    fn normalizes_cli_prompt_and_writes_manual_handoff_document() {
        assert_eq!(
            normalize_cli_prompt("Line one\r\n  Line   two\t\nLine three  "),
            "Line one Line   two Line three"
        );

        let dir = tempdir().unwrap();
        let result = build_manual_handoff_in_dir(
            &ManualHandoffDocumentRequest {
                title: Some("Fix IME\nSupport".into()),
                target_agent_type: "codex".into(),
                markdown: "# Handoff\n\n## Task\nFix IME\n".into(),
                language: Some("en-US".into()),
            },
            dir.path(),
        )
        .unwrap();
        assert!(Path::new(&result.document_path).is_file());
        assert!(!result.prompt.contains('\n'));
        assert!(result.prompt.contains(&result.document_path));
        assert!(result.prompt.contains("Fix IME Support"));
    }
}
