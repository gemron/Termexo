//! Real-time token consumption telemetry across all six supported coding agents.
//!
//! Each agent stores authoritative usage figures locally (JSONL transcripts, SQLite message
//! records, per-session usage JSON, or live status-line snapshots). This collector reads only
//! for currently open agent terminals, caches parsed files by `(mtime, length)` so idle
//! sessions cost near-zero I/O, and computes a smoothed sliding-window burn rate (`tokens/sec`).
//!
//! When a terminal has not yet produced a token reading, `available` stays `false` and no
//! number is ever guessed or fabricated.

use std::collections::{HashMap, VecDeque};
use std::env;
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::State;

use crate::platform::paths_equal;
use crate::storage::DataDirectories;

/// Sliding window for calculating live `tokens/sec` burn rate.
const BURN_RATE_WINDOW_MS: u64 = 16_000;
/// After this long with no token growth (and when not actively running), burn rate settles to 0.
const BURN_RATE_STALE_MS: u64 = 12_000;
/// Tail read window for Codex rollout JSONL so large multi-megabyte rollouts parse in < 1 ms.
const CODEX_TAIL_BYTES: u64 = 512 * 1024;
/// Prefix matching `hooks::mod` for Antigravity live token snapshots.
pub const ANTIGRAVITY_TOKENS_PREFIX: &str = "antigravity-tokens-";

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveTerminalQuery {
    pub terminal_id: String,
    pub agent_type: String,
    pub native_session_id: Option<String>,
    pub working_directory: String,
    pub status: String,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TerminalTokenUsage {
    pub terminal_id: String,
    pub available: bool,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cached_tokens: u64,
    pub total_tokens: u64,
    pub tokens_per_sec: f64,
    pub context_used_percent: Option<f64>,
    pub updated_at: u64,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveTokenTelemetry {
    pub updated_at: u64,
    pub total_tokens: u64,
    pub total_tokens_per_sec: f64,
    pub terminals: Vec<TerminalTokenUsage>,
}

#[derive(Debug, Clone, Default)]
struct RawTokenCount {
    input_tokens: u64,
    output_tokens: u64,
    cached_tokens: u64,
    total_tokens: u64,
    context_used_percent: Option<f64>,
}

#[derive(Debug, Clone)]
struct FileStamp {
    modified_ms: u64,
    len: u64,
}

#[derive(Debug, Clone)]
struct CachedFileReading {
    path: PathBuf,
    stamp: FileStamp,
    reading: RawTokenCount,
}

#[derive(Debug, Default)]
struct TerminalRateHistory {
    samples: VecDeque<(u64, u64)>,
    last_growth_at: u64,
    last_total: u64,
}

#[derive(Default)]
pub struct TokenUsageTracker {
    file_cache: Mutex<HashMap<String, CachedFileReading>>,
    rate_history: Mutex<HashMap<String, TerminalRateHistory>>,
}

impl TokenUsageTracker {
    pub fn sample(
        &self,
        data_dir: &Path,
        queries: &[LiveTerminalQuery],
        now_ms: u64,
    ) -> LiveTokenTelemetry {
        let mut results = Vec::with_capacity(queries.len());
        let mut total_tokens = 0u64;
        let mut total_tps = 0.0f64;

        let mut cache = self.file_cache.lock().unwrap_or_else(|e| e.into_inner());
        let mut history_map = self.rate_history.lock().unwrap_or_else(|e| e.into_inner());

        for query in queries {
            if query.agent_type == "shell" {
                continue;
            }
            let raw = read_agent_tokens(query, data_dir, &mut cache);
            let is_working = matches!(query.status.as_str(), "RUNNING" | "THINKING");

            let usage = match raw {
                Some(raw) => {
                    let history = history_map.entry(query.terminal_id.clone()).or_default();
                    let tps = update_burn_rate(history, raw.total_tokens, now_ms, is_working);
                    total_tokens = total_tokens.saturating_add(raw.total_tokens);
                    total_tps += tps;
                    TerminalTokenUsage {
                        terminal_id: query.terminal_id.clone(),
                        available: true,
                        input_tokens: raw.input_tokens,
                        output_tokens: raw.output_tokens,
                        cached_tokens: raw.cached_tokens,
                        total_tokens: raw.total_tokens,
                        tokens_per_sec: (tps * 10.0).round() / 10.0,
                        context_used_percent: raw.context_used_percent,
                        updated_at: now_ms,
                    }
                }
                None => TerminalTokenUsage {
                    terminal_id: query.terminal_id.clone(),
                    available: false,
                    updated_at: now_ms,
                    ..Default::default()
                },
            };
            results.push(usage);
        }

        // Drop history entries for closed terminals so memory stays bounded.
        let active_ids: std::collections::HashSet<&str> =
            queries.iter().map(|q| q.terminal_id.as_str()).collect();
        history_map.retain(|id, _| active_ids.contains(id.as_str()));
        cache.retain(|id, _| active_ids.contains(id.as_str()));

        LiveTokenTelemetry {
            updated_at: now_ms,
            total_tokens,
            total_tokens_per_sec: (total_tps * 10.0).round() / 10.0,
            terminals: results,
        }
    }
}

fn update_burn_rate(
    history: &mut TerminalRateHistory,
    total_tokens: u64,
    now_ms: u64,
    is_working: bool,
) -> f64 {
    if history.samples.is_empty() {
        history.samples.push_back((now_ms, total_tokens));
        history.last_total = total_tokens;
        return 0.0;
    }

    // Session restarted or switched to a smaller transcript: reset baseline instead of spiking.
    if total_tokens < history.last_total {
        history.samples.clear();
        history.samples.push_back((now_ms, total_tokens));
        history.last_total = total_tokens;
        history.last_growth_at = 0;
        return 0.0;
    }

    if total_tokens > history.last_total {
        history.last_growth_at = now_ms;
        history.last_total = total_tokens;
    }

    // Avoid duplicate timestamps.
    if history
        .samples
        .back()
        .is_none_or(|(ts, _)| now_ms.saturating_sub(*ts) >= 500)
    {
        history.samples.push_back((now_ms, total_tokens));
    }

    while history
        .samples
        .front()
        .is_some_and(|(ts, _)| now_ms.saturating_sub(*ts) > BURN_RATE_WINDOW_MS)
    {
        history.samples.pop_front();
    }

    if history.last_growth_at == 0 {
        return 0.0;
    }
    let since_growth = now_ms.saturating_sub(history.last_growth_at);
    if since_growth > BURN_RATE_STALE_MS && !is_working {
        return 0.0;
    }
    if since_growth > BURN_RATE_WINDOW_MS {
        return 0.0;
    }

    let Some(&(oldest_ts, oldest_tokens)) = history.samples.front() else {
        return 0.0;
    };
    let delta_tokens = total_tokens.saturating_sub(oldest_tokens);
    if delta_tokens == 0 {
        return 0.0;
    }
    let elapsed_secs = (now_ms.saturating_sub(oldest_ts) as f64 / 1000.0).max(1.5);
    let raw_tps = delta_tokens as f64 / elapsed_secs;

    // Gentle decay when a turn pauses between bursts so the rotor responds organically.
    let freshness = if since_growth <= 4_000 {
        1.0
    } else {
        let decay_window = (BURN_RATE_WINDOW_MS - 4_000) as f64;
        (1.0 - (since_growth - 4_000) as f64 / decay_window).clamp(0.0, 1.0)
    };
    raw_tps * freshness
}

fn read_agent_tokens(
    query: &LiveTerminalQuery,
    data_dir: &Path,
    cache: &mut HashMap<String, CachedFileReading>,
) -> Option<RawTokenCount> {
    match query.agent_type.as_str() {
        "antigravity" => read_antigravity_tokens(data_dir, &query.terminal_id, cache),
        "claude" => read_claude_tokens(query, cache),
        "codex" => read_codex_tokens(query, cache),
        "opencode" => read_opencode_tokens(query, cache),
        "pi" => read_pi_tokens(query, cache),
        "grok" => read_grok_tokens(query, cache),
        _ => None,
    }
}

fn file_stamp(path: &Path) -> Option<FileStamp> {
    let meta = fs::metadata(path).ok()?;
    let modified_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    Some(FileStamp {
        modified_ms,
        len: meta.len(),
    })
}

fn read_cached_file<F>(
    cache: &mut HashMap<String, CachedFileReading>,
    key: &str,
    path: PathBuf,
    parser: F,
) -> Option<RawTokenCount>
where
    F: FnOnce(&Path) -> Option<RawTokenCount>,
{
    let stamp = file_stamp(&path)?;
    if let Some(existing) = cache.get(key) {
        if existing.path == path
            && existing.stamp.modified_ms == stamp.modified_ms
            && existing.stamp.len == stamp.len
        {
            return Some(existing.reading.clone());
        }
    }
    let reading = parser(&path)?;
    cache.insert(
        key.to_owned(),
        CachedFileReading {
            path,
            stamp,
            reading: reading.clone(),
        },
    );
    Some(reading)
}

/// Safe filename stem matching `hooks::antigravity_status_memory_file`.
pub fn antigravity_token_file(data_dir: &Path, terminal_id: &str) -> PathBuf {
    let safe_id: String = terminal_id
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_') {
                ch
            } else {
                '_'
            }
        })
        .collect();
    data_dir.join(format!("{ANTIGRAVITY_TOKENS_PREFIX}{safe_id}.json"))
}

fn read_antigravity_tokens(
    data_dir: &Path,
    terminal_id: &str,
    cache: &mut HashMap<String, CachedFileReading>,
) -> Option<RawTokenCount> {
    let path = antigravity_token_file(data_dir, terminal_id);
    if !path.is_file() {
        return None;
    }
    read_cached_file(cache, terminal_id, path, parse_antigravity_token_file)
}

fn parse_antigravity_token_file(path: &Path) -> Option<RawTokenCount> {
    let bytes = fs::read(path).ok()?;
    let value: Value = serde_json::from_slice(&bytes).ok()?;
    let input_tokens = value.get("inputTokens").and_then(Value::as_u64).unwrap_or(0);
    let output_tokens = value
        .get("outputTokens")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let cached_tokens = value
        .get("cachedTokens")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let total_tokens = value
        .get("totalTokens")
        .and_then(Value::as_u64)
        .unwrap_or_else(|| input_tokens.saturating_add(output_tokens));
    let context_used_percent = value.get("usedPercentage").and_then(Value::as_f64);
    if total_tokens == 0 && context_used_percent.is_none() {
        return None;
    }
    Some(RawTokenCount {
        input_tokens,
        output_tokens,
        cached_tokens,
        total_tokens,
        context_used_percent,
    })
}

fn claude_projects_dir() -> Option<PathBuf> {
    if let Some(dir) = env::var_os("CLAUDE_CONFIG_DIR").filter(|v| !v.is_empty()) {
        return Some(PathBuf::from(dir).join("projects"));
    }
    crate::platform::home_dir().map(|h| h.join(".claude").join("projects"))
}

fn find_claude_session_file(session_id: &str) -> Option<PathBuf> {
    let root = claude_projects_dir()?;
    if !root.is_dir() {
        return None;
    }
    let file_name = format!("{session_id}.jsonl");
    for entry in fs::read_dir(root).ok()?.flatten() {
        let candidate = entry.path().join(&file_name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

fn read_claude_tokens(
    query: &LiveTerminalQuery,
    cache: &mut HashMap<String, CachedFileReading>,
) -> Option<RawTokenCount> {
    let session_id = query.native_session_id.as_deref()?.trim();
    if session_id.is_empty() {
        return None;
    }
    // Reuse previously resolved path if it still exists on disk.
    let path = cache
        .get(&query.terminal_id)
        .map(|entry| entry.path.clone())
        .filter(|p| {
            p.file_stem()
                .and_then(|s| s.to_str())
                .is_some_and(|s| s == session_id)
                && p.is_file()
        })
        .or_else(|| find_claude_session_file(session_id))?;

    read_cached_file(cache, &query.terminal_id, path, parse_claude_jsonl_tokens)
}

fn parse_claude_jsonl_tokens(path: &Path) -> Option<RawTokenCount> {
    let file = File::open(path).ok()?;
    let reader = BufReader::new(file);
    // Claude Code appends multiple partial JSONL lines per assistant message ID; keep the
    // highest usage record per message ID so tokens are never double-counted.
    let mut by_message: HashMap<String, (u64, u64, u64)> = HashMap::new();
    let mut anonymous_index = 0usize;

    for line in reader.lines().map_while(Result::ok) {
        if !line.contains("\"usage\"") {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let Some(message) = value.get("message") else {
            continue;
        };
        let Some(usage) = message.get("usage").and_then(Value::as_object) else {
            continue;
        };
        let input = usage
            .get("input_tokens")
            .and_then(Value::as_u64)
            .unwrap_or(0);
        let output = usage
            .get("output_tokens")
            .and_then(Value::as_u64)
            .unwrap_or(0);
        let cache_read = usage
            .get("cache_read_input_tokens")
            .and_then(Value::as_u64)
            .unwrap_or(0);
        let cache_create = usage
            .get("cache_creation_input_tokens")
            .and_then(Value::as_u64)
            .unwrap_or(0);
        let cached = cache_read.saturating_add(cache_create);
        if input == 0 && output == 0 && cached == 0 {
            continue;
        }
        let msg_key = message
            .get("id")
            .and_then(Value::as_str)
            .map(str::to_owned)
            .unwrap_or_else(|| {
                anonymous_index += 1;
                format!("anon-{anonymous_index}")
            });
        let entry = by_message.entry(msg_key).or_insert((0, 0, 0));
        entry.0 = entry.0.max(input);
        entry.1 = entry.1.max(output);
        entry.2 = entry.2.max(cached);
    }

    if by_message.is_empty() {
        return None;
    }
    let mut input_tokens = 0u64;
    let mut output_tokens = 0u64;
    let mut cached_tokens = 0u64;
    for (i, o, c) in by_message.values() {
        input_tokens = input_tokens.saturating_add(*i);
        output_tokens = output_tokens.saturating_add(*o);
        cached_tokens = cached_tokens.saturating_add(*c);
    }
    let total_tokens = input_tokens
        .saturating_add(output_tokens)
        .saturating_add(cached_tokens);
    Some(RawTokenCount {
        input_tokens,
        output_tokens,
        cached_tokens,
        total_tokens,
        context_used_percent: None,
    })
}

fn codex_sessions_dir() -> Option<PathBuf> {
    if let Some(home) = env::var_os("CODEX_HOME").filter(|v| !v.is_empty()) {
        return Some(PathBuf::from(home).join("sessions"));
    }
    crate::platform::home_dir().map(|h| h.join(".codex").join("sessions"))
}

fn find_codex_rollout(session_id: &str) -> Option<PathBuf> {
    let root = codex_sessions_dir()?;
    if !root.is_dir() {
        return None;
    }
    let suffix = format!("{session_id}.jsonl");
    let mut stack = vec![root];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = fs::read_dir(dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if kind.is_dir() {
                stack.push(path);
            } else if kind.is_file()
                && path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| n.ends_with(&suffix))
            {
                return Some(path);
            }
        }
    }
    None
}

fn read_codex_tokens(
    query: &LiveTerminalQuery,
    cache: &mut HashMap<String, CachedFileReading>,
) -> Option<RawTokenCount> {
    let session_id = query.native_session_id.as_deref()?.trim();
    if session_id.is_empty() {
        return None;
    }
    let path = cache
        .get(&query.terminal_id)
        .map(|entry| entry.path.clone())
        .filter(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.ends_with(&format!("{session_id}.jsonl")))
                && p.is_file()
        })
        .or_else(|| find_codex_rollout(session_id))?;

    read_cached_file(cache, &query.terminal_id, path, parse_codex_rollout_tokens)
}

fn parse_codex_rollout_tokens(path: &Path) -> Option<RawTokenCount> {
    let mut file = File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    let start = len.saturating_sub(CODEX_TAIL_BYTES);
    file.seek(SeekFrom::Start(start)).ok()?;

    let mut reader = BufReader::new(file);
    if start > 0 {
        let mut discard = String::new();
        let _ = reader.read_line(&mut discard);
    }

    let mut latest: Option<RawTokenCount> = None;
    for line in reader.lines().map_while(Result::ok) {
        if !line.contains("\"token_count\"") {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let Some(payload) = value.get("payload") else {
            continue;
        };
        if payload.get("type").and_then(Value::as_str) != Some("token_count") {
            continue;
        }
        let Some(info) = payload.get("info") else {
            continue;
        };
        let Some(total_usage) = info.get("total_token_usage").and_then(Value::as_object) else {
            continue;
        };
        let input_tokens = total_usage
            .get("input_tokens")
            .and_then(Value::as_u64)
            .unwrap_or(0);
        let cached_tokens = total_usage
            .get("cached_input_tokens")
            .and_then(Value::as_u64)
            .unwrap_or(0);
        let output_tokens = total_usage
            .get("output_tokens")
            .and_then(Value::as_u64)
            .unwrap_or(0);
        let total_tokens = total_usage
            .get("total_tokens")
            .and_then(Value::as_u64)
            .unwrap_or_else(|| input_tokens.saturating_add(output_tokens));

        let context_used_percent = info
            .get("model_context_window")
            .and_then(Value::as_f64)
            .filter(|window| *window > 0.0)
            .and_then(|window| {
                info.get("last_token_usage")
                    .and_then(|u| u.get("total_tokens"))
                    .and_then(Value::as_f64)
                    .map(|used| (used / window * 100.0).clamp(0.0, 100.0))
            });

        latest = Some(RawTokenCount {
            input_tokens,
            output_tokens,
            cached_tokens,
            total_tokens,
            context_used_percent,
        });
    }
    latest
}

fn opencode_db_path() -> Option<PathBuf> {
    if let Some(xdg) = env::var_os("XDG_DATA_HOME").filter(|v| !v.is_empty()) {
        let p = PathBuf::from(xdg).join("opencode").join("opencode.db");
        if p.is_file() {
            return Some(p);
        }
    }
    let home = crate::platform::home_dir()?;
    let share = home
        .join(".local")
        .join("share")
        .join("opencode")
        .join("opencode.db");
    if share.is_file() {
        return Some(share);
    }
    #[cfg(windows)]
    if let Some(local) = env::var_os("LOCALAPPDATA") {
        let p = PathBuf::from(local).join("opencode").join("opencode.db");
        if p.is_file() {
            return Some(p);
        }
    }
    None
}

fn read_opencode_tokens(
    query: &LiveTerminalQuery,
    cache: &mut HashMap<String, CachedFileReading>,
) -> Option<RawTokenCount> {
    let session_id = query.native_session_id.as_deref()?.trim();
    if session_id.is_empty() {
        return None;
    }
    let db_path = opencode_db_path()?;
    // Include WAL mtime/len when present since OpenCode uses SQLite WAL mode.
    let wal_path = PathBuf::from(format!("{}-wal", db_path.display()));
    let stamp_path = if wal_path.is_file() {
        wal_path
    } else {
        db_path.clone()
    };
    let stamp = file_stamp(&stamp_path)?;
    if let Some(existing) = cache.get(&query.terminal_id) {
        if existing.path == stamp_path
            && existing.stamp.modified_ms == stamp.modified_ms
            && existing.stamp.len == stamp.len
        {
            return Some(existing.reading.clone());
        }
    }

    let reading = query_opencode_sqlite_tokens(&db_path, session_id)?;
    cache.insert(
        query.terminal_id.clone(),
        CachedFileReading {
            path: stamp_path,
            stamp,
            reading: reading.clone(),
        },
    );
    Some(reading)
}

fn query_opencode_sqlite_tokens(db_path: &Path, session_id: &str) -> Option<RawTokenCount> {
    let conn = Connection::open_with_flags(
        db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .ok()?;
    let _ = conn.busy_timeout(std::time::Duration::from_millis(120));

    let mut stmt = conn
        .prepare("SELECT data FROM message WHERE session_id = ?1")
        .ok()?;
    let rows = stmt
        .query_map([session_id], |row| row.get::<_, String>(0))
        .ok()?;

    let mut input_tokens = 0u64;
    let mut output_tokens = 0u64;
    let mut cached_tokens = 0u64;
    let mut total_tokens = 0u64;
    let mut found = false;

    for raw in rows.flatten() {
        let Ok(value) = serde_json::from_str::<Value>(&raw) else {
            continue;
        };
        let Some(tokens) = value.get("tokens").and_then(Value::as_object) else {
            continue;
        };
        let input = tokens.get("input").and_then(Value::as_u64).unwrap_or(0);
        let output = tokens.get("output").and_then(Value::as_u64).unwrap_or(0);
        let reasoning = tokens.get("reasoning").and_then(Value::as_u64).unwrap_or(0);
        let cache_read = tokens
            .get("cache")
            .and_then(|c| c.get("read"))
            .and_then(Value::as_u64)
            .unwrap_or(0);
        let cache_write = tokens
            .get("cache")
            .and_then(|c| c.get("write"))
            .and_then(Value::as_u64)
            .unwrap_or(0);
        let cached = cache_read.saturating_add(cache_write);
        let total = tokens
            .get("total")
            .and_then(Value::as_u64)
            .unwrap_or_else(|| {
                input
                    .saturating_add(output)
                    .saturating_add(reasoning)
                    .saturating_add(cached)
            });
        if total == 0 && input == 0 && output == 0 {
            continue;
        }
        found = true;
        input_tokens = input_tokens.saturating_add(input);
        output_tokens = output_tokens
            .saturating_add(output)
            .saturating_add(reasoning);
        cached_tokens = cached_tokens.saturating_add(cached);
        total_tokens = total_tokens.saturating_add(total);
    }

    found.then_some(RawTokenCount {
        input_tokens,
        output_tokens,
        cached_tokens,
        total_tokens,
        context_used_percent: None,
    })
}

fn pi_sessions_dir() -> Option<PathBuf> {
    if let Some(dir) = env::var_os("PI_CODING_AGENT_SESSION_DIR").filter(|v| !v.is_empty()) {
        return Some(PathBuf::from(dir));
    }
    if let Some(dir) = env::var_os("PI_CODING_AGENT_DIR").filter(|v| !v.is_empty()) {
        return Some(PathBuf::from(dir).join("sessions"));
    }
    crate::platform::home_dir().map(|h| h.join(".pi").join("agent").join("sessions"))
}

fn find_pi_session_file(session_id: &str) -> Option<PathBuf> {
    let root = pi_sessions_dir()?;
    if !root.is_dir() {
        return None;
    }
    let mut stack = vec![root];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = fs::read_dir(dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if kind.is_dir() {
                stack.push(path);
            } else if kind.is_file()
                && path.extension().is_some_and(|e| e == "jsonl")
                && path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| n.contains(session_id))
            {
                return Some(path);
            }
        }
    }
    None
}

fn read_pi_tokens(
    query: &LiveTerminalQuery,
    cache: &mut HashMap<String, CachedFileReading>,
) -> Option<RawTokenCount> {
    let session_id = query.native_session_id.as_deref()?.trim();
    if session_id.is_empty() {
        return None;
    }
    let path = cache
        .get(&query.terminal_id)
        .map(|entry| entry.path.clone())
        .filter(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.contains(session_id))
                && p.is_file()
        })
        .or_else(|| find_pi_session_file(session_id))?;

    read_cached_file(cache, &query.terminal_id, path, parse_pi_jsonl_tokens)
}

fn parse_pi_jsonl_tokens(path: &Path) -> Option<RawTokenCount> {
    let file = File::open(path).ok()?;
    let reader = BufReader::new(file);
    let mut input_tokens = 0u64;
    let mut output_tokens = 0u64;
    let mut cached_tokens = 0u64;
    let mut total_tokens = 0u64;
    let mut found = false;

    for line in reader.lines().map_while(Result::ok) {
        if !line.contains("\"usage\"") {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let usage = value
            .pointer("/message/usage")
            .or_else(|| value.get("usage"))
            .and_then(Value::as_object);
        let Some(usage) = usage else {
            continue;
        };
        let input = usage.get("input").and_then(Value::as_u64).unwrap_or(0);
        let output = usage.get("output").and_then(Value::as_u64).unwrap_or(0);
        let reasoning = usage.get("reasoning").and_then(Value::as_u64).unwrap_or(0);
        let cache_read = usage.get("cacheRead").and_then(Value::as_u64).unwrap_or(0);
        let cache_write = usage
            .get("cacheWrite")
            .and_then(Value::as_u64)
            .unwrap_or(0);
        let cached = cache_read.saturating_add(cache_write);
        let total = usage
            .get("totalTokens")
            .and_then(Value::as_u64)
            .unwrap_or_else(|| {
                input
                    .saturating_add(output)
                    .saturating_add(reasoning)
                    .saturating_add(cached)
            });
        if total == 0 && input == 0 && output == 0 {
            continue;
        }
        found = true;
        input_tokens = input_tokens.saturating_add(input);
        output_tokens = output_tokens
            .saturating_add(output)
            .saturating_add(reasoning);
        cached_tokens = cached_tokens.saturating_add(cached);
        total_tokens = total_tokens.saturating_add(total);
    }

    found.then_some(RawTokenCount {
        input_tokens,
        output_tokens,
        cached_tokens,
        total_tokens,
        context_used_percent: None,
    })
}

fn grok_sessions_dir() -> Option<PathBuf> {
    if let Some(home) = env::var_os("GROK_HOME").filter(|v| !v.is_empty()) {
        return Some(PathBuf::from(home).join("sessions"));
    }
    crate::platform::home_dir().map(|h| h.join(".grok").join("sessions"))
}

fn find_grok_usage_file(session_id: Option<&str>, working_directory: &str) -> Option<PathBuf> {
    let root = grok_sessions_dir()?;
    if !root.is_dir() {
        return None;
    }
    if let Some(id) = session_id.filter(|id| !id.trim().is_empty()) {
        for group in fs::read_dir(&root).ok()?.flatten() {
            let candidate = group.path().join(id).join("usage.json");
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    // Fallback: match the most recently modified Grok session for this workspace directory.
    let mut best: Option<(u64, PathBuf)> = None;
    for group in fs::read_dir(&root).ok()?.flatten() {
        if !group.path().is_dir() {
            continue;
        }
        for entry in fs::read_dir(group.path()).ok()?.flatten() {
            let usage_path = entry.path().join("usage.json");
            let summary_path = entry.path().join("summary.json");
            if !usage_path.is_file() || !summary_path.is_file() {
                continue;
            }
            let Ok(summary_bytes) = fs::read(&summary_path) else {
                continue;
            };
            let Ok(summary) = serde_json::from_slice::<Value>(&summary_bytes) else {
                continue;
            };
            let cwd = summary
                .pointer("/info/cwd")
                .or_else(|| summary.pointer("/info/working_directory"))
                .or_else(|| summary.get("cwd"))
                .and_then(Value::as_str);
            if !cwd.is_some_and(|actual| paths_equal(actual, working_directory)) {
                continue;
            }
            let mtime = file_stamp(&usage_path).map(|s| s.modified_ms).unwrap_or(0);
            if best.as_ref().is_none_or(|(best_t, _)| mtime > *best_t) {
                best = Some((mtime, usage_path));
            }
        }
    }
    best.map(|(_, path)| path)
}

fn read_grok_tokens(
    query: &LiveTerminalQuery,
    cache: &mut HashMap<String, CachedFileReading>,
) -> Option<RawTokenCount> {
    let path = cache
        .get(&query.terminal_id)
        .map(|entry| entry.path.clone())
        .filter(|p| {
            query.native_session_id.as_deref().is_none_or(|id| {
                p.parent()
                    .and_then(|parent| parent.file_name())
                    .and_then(|n| n.to_str())
                    == Some(id)
            }) && p.is_file()
        })
        .or_else(|| {
            find_grok_usage_file(
                query.native_session_id.as_deref(),
                &query.working_directory,
            )
        })?;

    read_cached_file(cache, &query.terminal_id, path, parse_grok_usage_json)
}

fn parse_grok_usage_json(path: &Path) -> Option<RawTokenCount> {
    let bytes = fs::read(path).ok()?;
    let value: Value = serde_json::from_slice(&bytes).ok()?;
    let session = value.get("session")?.as_object()?;
    let input_tokens = session
        .get("inputTokens")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let output_tokens = session
        .get("outputTokens")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let cached_tokens = session
        .get("cachedReadTokens")
        .and_then(Value::as_u64)
        .unwrap_or(0)
        .saturating_add(
            session
                .get("cacheCreationTokens")
                .and_then(Value::as_u64)
                .unwrap_or(0),
        );
    let total_tokens = session
        .get("totalTokens")
        .and_then(Value::as_u64)
        .unwrap_or_else(|| input_tokens.saturating_add(output_tokens));
    if total_tokens == 0 && input_tokens == 0 && output_tokens == 0 {
        return None;
    }
    Some(RawTokenCount {
        input_tokens,
        output_tokens,
        cached_tokens,
        total_tokens,
        context_used_percent: None,
    })
}

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[tauri::command(async)]
pub fn read_live_token_usage(
    terminals: Vec<LiveTerminalQuery>,
    directories: State<'_, DataDirectories>,
    tracker: State<'_, TokenUsageTracker>,
) -> Result<LiveTokenTelemetry, String> {
    Ok(tracker.sample(&directories.active, &terminals, now_millis()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn temp_file(name: &str) -> PathBuf {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        std::env::temp_dir().join(format!("termexo-tokens-{name}-{}-{nonce}", std::process::id()))
    }

    #[test]
    fn claude_parser_deduplicates_streaming_message_updates() {
        let path = temp_file("claude.jsonl");
        let lines = [
            json!({"type":"assistant","message":{"id":"m1","usage":{"input_tokens":1000,"output_tokens":40,"cache_read_input_tokens":500}}}).to_string(),
            json!({"type":"assistant","message":{"id":"m1","usage":{"input_tokens":1000,"output_tokens":180,"cache_read_input_tokens":500}}}).to_string(),
            json!({"type":"assistant","message":{"id":"m2","usage":{"input_tokens":200,"output_tokens":90,"cache_creation_input_tokens":300}}}).to_string(),
        ]
        .join("\n");
        fs::write(&path, lines).unwrap();

        let parsed = parse_claude_jsonl_tokens(&path).unwrap();
        assert_eq!(parsed.input_tokens, 1200);
        assert_eq!(parsed.output_tokens, 270);
        assert_eq!(parsed.cached_tokens, 800);
        assert_eq!(parsed.total_tokens, 2270);
        let _ = fs::remove_file(path);
    }

    #[test]
    fn codex_parser_reads_latest_cumulative_token_count() {
        let path = temp_file("codex.jsonl");
        let lines = [
            json!({"type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":1000,"cached_input_tokens":500,"output_tokens":50,"total_tokens":1050}}}}).to_string(),
            json!({"type":"event_msg","payload":{"type":"token_count","info":{"model_context_window":200000,"last_token_usage":{"total_tokens":50000},"total_token_usage":{"input_tokens":5000,"cached_input_tokens":2500,"output_tokens":320,"total_tokens":5320}}}}).to_string(),
        ]
        .join("\n");
        fs::write(&path, lines).unwrap();

        let parsed = parse_codex_rollout_tokens(&path).unwrap();
        assert_eq!(parsed.total_tokens, 5320);
        assert_eq!(parsed.output_tokens, 320);
        assert_eq!(parsed.cached_tokens, 2500);
        assert_eq!(parsed.context_used_percent, Some(25.0));
        let _ = fs::remove_file(path);
    }

    #[test]
    fn grok_and_pi_and_antigravity_parsers_extract_usage() {
        let grok = temp_file("grok-usage.json");
        fs::write(
            &grok,
            json!({"session":{"inputTokens":12000,"outputTokens":450,"cachedReadTokens":3000,"cacheCreationTokens":200,"totalTokens":12450}}).to_string(),
        )
        .unwrap();
        let g = parse_grok_usage_json(&grok).unwrap();
        assert_eq!(g.total_tokens, 12450);
        assert_eq!(g.cached_tokens, 3200);
        let _ = fs::remove_file(grok);

        let pi = temp_file("pi.jsonl");
        fs::write(
            &pi,
            json!({"type":"message","message":{"role":"assistant","usage":{"input":145,"output":14,"cacheRead":2048,"totalTokens":2207}}}).to_string(),
        )
        .unwrap();
        let p = parse_pi_jsonl_tokens(&pi).unwrap();
        assert_eq!(p.total_tokens, 2207);
        assert_eq!(p.cached_tokens, 2048);
        let _ = fs::remove_file(pi);

        let agy = temp_file("agy.json");
        fs::write(
            &agy,
            json!({"inputTokens":292589,"outputTokens":242830,"totalTokens":535419,"usedPercentage":27.9}).to_string(),
        )
        .unwrap();
        let a = parse_antigravity_token_file(&agy).unwrap();
        assert_eq!(a.total_tokens, 535419);
        assert_eq!(a.context_used_percent, Some(27.9));
        let _ = fs::remove_file(agy);
    }

    #[test]
    fn burn_rate_climbs_on_token_growth_and_decays_to_zero_when_idle() {
        let mut history = TerminalRateHistory::default();
        assert_eq!(update_burn_rate(&mut history, 1000, 1_000, true), 0.0);
        let rate = update_burn_rate(&mut history, 1500, 3_000, true);
        assert!(rate > 200.0 && rate <= 260.0, "unexpected rate: {rate}");
        // Idle after stale window drops burn rate cleanly to 0.
        assert_eq!(update_burn_rate(&mut history, 1500, 20_000, false), 0.0);
    }
}
