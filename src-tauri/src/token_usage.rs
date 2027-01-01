//! Real-time token consumption telemetry across all six supported coding agents.
//!
//! Each agent stores authoritative usage figures locally (JSONL transcripts, SQLite message
//! records, per-session usage JSON, or live status-line snapshots). This collector reads only
//! for currently open agent terminals, caches parsed files by `(mtime, length)` so idle
//! sessions cost near-zero I/O, and computes a smoothed sliding-window burn rate (`tokens/sec`).
//!
//! When a terminal has not yet produced a token reading, `available` stays `false` and no
//! number is ever guessed or fabricated.

use std::collections::{HashMap, HashSet, VecDeque};
use std::env;
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use crate::runtime::AppHandle;
use rusqlite::{Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use serde_json::Value;
#[cfg(feature = "desktop")]
use tauri::Manager;

use crate::database::WorkspaceDatabase;
use crate::platform::paths_equal;
use crate::storage::DataDirectories;

/// Sliding window for calculating live `tokens/sec` burn rate.
const BURN_RATE_WINDOW_MS: u64 = 16_000;
/// After this long with no token growth (and when not actively running), burn rate settles to 0.
const BURN_RATE_STALE_MS: u64 = 12_000;
/// Tail read window for Codex rollout JSONL so large multi-megabyte rollouts parse in < 1 ms.
const CODEX_TAIL_BYTES: u64 = 512 * 1024;
/// Cooldown before re-walking agent session trees when a terminal's transcript file is not on disk yet.
const PATH_MISS_COOLDOWN_MS: u64 = 15_000;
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
    #[serde(default)]
    pub account_profile_id: Option<String>,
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

#[derive(Debug, Clone)]
enum CachedPathState {
    Found(PathBuf),
    Missing { checked_at_ms: u64 },
}

#[derive(Debug, Clone)]
struct CachedPathLookup {
    lookup_key: String,
    state: CachedPathState,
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
    path_cache: Mutex<HashMap<String, CachedPathLookup>>,
    rate_history: Mutex<HashMap<String, TerminalRateHistory>>,
}

impl TokenUsageTracker {
    pub fn sample(
        &self,
        data_dir: &Path,
        queries: &[LiveTerminalQuery],
        account_dirs: &HashMap<String, PathBuf>,
        now_ms: u64,
    ) -> LiveTokenTelemetry {
        let mut results = Vec::with_capacity(queries.len());
        let mut total_tokens = 0u64;
        let mut total_tps = 0.0f64;

        let mut cache = self.file_cache.lock().unwrap_or_else(|e| e.into_inner());
        let mut path_cache = self.path_cache.lock().unwrap_or_else(|e| e.into_inner());
        let mut history_map = self.rate_history.lock().unwrap_or_else(|e| e.into_inner());

        for query in queries {
            if query.agent_type == "shell" {
                continue;
            }
            let raw = read_agent_tokens(query, data_dir, account_dirs, &mut cache, &mut path_cache, now_ms);
            let is_working = is_working_status(&query.status);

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
        let active_ids: HashSet<&str> =
            queries.iter().map(|q| q.terminal_id.as_str()).collect();
        history_map.retain(|id, _| active_ids.contains(id.as_str()));
        cache.retain(|id, _| active_ids.contains(id.as_str()));
        path_cache.retain(|id, _| active_ids.contains(id.as_str()));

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

fn is_working_status(status: &str) -> bool {
    matches!(status, "RUNNING" | "THINKING")
}

fn resolve_cached_path<V, F>(
    path_cache: &mut HashMap<String, CachedPathLookup>,
    terminal_id: &str,
    lookup_key: String,
    now_ms: u64,
    is_still_valid: V,
    find: F,
) -> Option<PathBuf>
where
    V: Fn(&Path) -> bool,
    F: FnOnce() -> Option<PathBuf>,
{
    if let Some(entry) = path_cache.get(terminal_id) {
        if entry.lookup_key == lookup_key {
            match &entry.state {
                CachedPathState::Found(path) if is_still_valid(path) => {
                    return Some(path.clone());
                }
                CachedPathState::Missing { checked_at_ms }
                    if now_ms.saturating_sub(*checked_at_ms) < PATH_MISS_COOLDOWN_MS =>
                {
                    return None;
                }
                _ => {}
            }
        }
    }
    match find() {
        Some(path) => {
            path_cache.insert(
                terminal_id.to_owned(),
                CachedPathLookup {
                    lookup_key,
                    state: CachedPathState::Found(path.clone()),
                },
            );
            Some(path)
        }
        None => {
            path_cache.insert(
                terminal_id.to_owned(),
                CachedPathLookup {
                    lookup_key,
                    state: CachedPathState::Missing {
                        checked_at_ms: now_ms,
                    },
                },
            );
            None
        }
    }
}

fn read_agent_tokens(
    query: &LiveTerminalQuery,
    data_dir: &Path,
    account_dirs: &HashMap<String, PathBuf>,
    cache: &mut HashMap<String, CachedFileReading>,
    path_cache: &mut HashMap<String, CachedPathLookup>,
    now_ms: u64,
) -> Option<RawTokenCount> {
    match query.agent_type.as_str() {
        "antigravity" => read_antigravity_tokens(data_dir, &query.terminal_id, cache),
        "claude" => read_claude_tokens(query, cache, path_cache, now_ms),
        "codex" => read_codex_tokens(query, cache, path_cache, now_ms),
        "opencode" => read_opencode_tokens(query, account_dirs),
        "pi" => read_pi_tokens(query, cache, path_cache, now_ms),
        "grok" => read_grok_tokens(query, account_dirs, cache, path_cache, now_ms),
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
    path_cache: &mut HashMap<String, CachedPathLookup>,
    now_ms: u64,
) -> Option<RawTokenCount> {
    let session_id = query.native_session_id.as_deref()?.trim();
    if session_id.is_empty() {
        return None;
    }
    let path = resolve_cached_path(
        path_cache,
        &query.terminal_id,
        format!("claude:{session_id}"),
        now_ms,
        |p| {
            p.file_stem()
                .and_then(|s| s.to_str())
                .is_some_and(|s| s == session_id)
                && p.is_file()
        },
        || find_claude_session_file(session_id),
    )?;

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
    path_cache: &mut HashMap<String, CachedPathLookup>,
    now_ms: u64,
) -> Option<RawTokenCount> {
    let session_id = query.native_session_id.as_deref()?.trim();
    if session_id.is_empty() {
        return None;
    }
    let suffix = format!("{session_id}.jsonl");
    let path = resolve_cached_path(
        path_cache,
        &query.terminal_id,
        format!("codex:{session_id}"),
        now_ms,
        |p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.ends_with(&suffix))
                && p.is_file()
        },
        || find_codex_rollout(session_id),
    )?;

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

fn opencode_db_candidates(
    account_profile_id: Option<&str>,
    account_dirs: &HashMap<String, PathBuf>,
) -> Vec<PathBuf> {
    let mut paths = Vec::new();
    if let Some(config_dir) = account_profile_id.and_then(|id| account_dirs.get(id)) {
        let isolated = config_dir.join("opencode").join("opencode.db");
        if isolated.is_file() {
            paths.push(isolated);
        }
    }
    if let Some(default_db) = opencode_db_path() {
        if !paths.iter().any(|existing| paths_equal(&existing.to_string_lossy(), &default_db.to_string_lossy())) {
            paths.push(default_db);
        }
    }
    paths
}

fn read_opencode_tokens(
    query: &LiveTerminalQuery,
    account_dirs: &HashMap<String, PathBuf>,
) -> Option<RawTokenCount> {
    let session_id = query.native_session_id.as_deref()?.trim();
    if session_id.is_empty() {
        return None;
    }
    // Query SQLite directly instead of gating on `-wal` mtime/len: on Windows NTFS, pre-allocated
    // WAL files can receive new frames without changing metadata immediately, while primary-key
    // lookups on `session_v2`/`session` complete in <0.1ms.
    for db_path in opencode_db_candidates(query.account_profile_id.as_deref(), account_dirs) {
        if let Some(reading) = query_opencode_sqlite_tokens(&db_path, session_id) {
            return Some(reading);
        }
    }
    None
}

fn query_opencode_sqlite_tokens(db_path: &Path, session_id: &str) -> Option<RawTokenCount> {
    let conn = Connection::open_with_flags(
        db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .ok()?;
    let _ = conn.busy_timeout(std::time::Duration::from_millis(120));

    // OpenCode v2 stores pre-aggregated session totals on `session_v2` and per-turn assistant
    // payloads in `session_message`. Fall back to v1 `session` / `message` for older sessions.
    query_opencode_session_table_tokens(
        &conn,
        "SELECT COALESCE(tokens_input, 0), COALESCE(tokens_output, 0), COALESCE(tokens_reasoning, 0), COALESCE(tokens_cache_read, 0), COALESCE(tokens_cache_write, 0) FROM session_v2 WHERE id = ?1",
        session_id,
    )
    .or_else(|| {
        query_opencode_message_table_tokens(
            &conn,
            "SELECT data FROM session_message WHERE session_id = ?1 AND type = 'assistant'",
            session_id,
        )
    })
    .or_else(|| {
        query_opencode_session_table_tokens(
            &conn,
            "SELECT COALESCE(tokens_input, 0), COALESCE(tokens_output, 0), COALESCE(tokens_reasoning, 0), COALESCE(tokens_cache_read, 0), COALESCE(tokens_cache_write, 0) FROM session WHERE id = ?1",
            session_id,
        )
    })
    .or_else(|| {
        query_opencode_message_table_tokens(
            &conn,
            "SELECT data FROM message WHERE session_id = ?1",
            session_id,
        )
    })
}

fn query_opencode_session_table_tokens(
    conn: &Connection,
    sql: &str,
    session_id: &str,
) -> Option<RawTokenCount> {
    let mut stmt = conn.prepare(sql).ok()?;
    let (input, output, reasoning, cache_read, cache_write) = stmt
        .query_row([session_id], |row| {
            Ok((
                row.get::<_, i64>(0)?.max(0) as u64,
                row.get::<_, i64>(1)?.max(0) as u64,
                row.get::<_, i64>(2)?.max(0) as u64,
                row.get::<_, i64>(3)?.max(0) as u64,
                row.get::<_, i64>(4)?.max(0) as u64,
            ))
        })
        .ok()?;
    let cached_tokens = cache_read.saturating_add(cache_write);
    let output_tokens = output.saturating_add(reasoning);
    let total_tokens = input
        .saturating_add(output_tokens)
        .saturating_add(cached_tokens);
    (total_tokens > 0).then_some(RawTokenCount {
        input_tokens: input,
        output_tokens,
        cached_tokens,
        total_tokens,
        context_used_percent: None,
    })
}

fn query_opencode_message_table_tokens(
    conn: &Connection,
    sql: &str,
    session_id: &str,
) -> Option<RawTokenCount> {
    let mut stmt = conn.prepare(sql).ok()?;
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
    path_cache: &mut HashMap<String, CachedPathLookup>,
    now_ms: u64,
) -> Option<RawTokenCount> {
    let session_id = query.native_session_id.as_deref()?.trim();
    if session_id.is_empty() {
        return None;
    }
    let path = resolve_cached_path(
        path_cache,
        &query.terminal_id,
        format!("pi:{session_id}"),
        now_ms,
        |p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.contains(session_id))
                && p.is_file()
        },
        || find_pi_session_file(session_id),
    )?;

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

fn grok_sessions_dirs(
    account_profile_id: Option<&str>,
    account_dirs: &HashMap<String, PathBuf>,
) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    let mut push_unique = |path: PathBuf| {
        if !dirs.iter().any(|existing| existing == &path) {
            dirs.push(path);
        }
    };
    if let Some(config_dir) = account_profile_id.and_then(|id| account_dirs.get(id)) {
        push_unique(config_dir.join("sessions"));
    }
    if let Some(home) = env::var_os("GROK_HOME").filter(|v| !v.is_empty()) {
        push_unique(PathBuf::from(home).join("sessions"));
    }
    if let Some(home) = crate::platform::home_dir() {
        push_unique(home.join(".grok").join("sessions"));
    }
    dirs
}

fn has_grok_telemetry_file(session_dir: &Path) -> bool {
    session_dir.join("usage.json").is_file() || session_dir.join("updates.jsonl").is_file()
}

fn grok_session_latest_mtime(session_dir: &Path) -> u64 {
    ["updates.jsonl", "usage.json", "summary.json"]
        .iter()
        .filter_map(|name| file_stamp(&session_dir.join(name)).map(|s| s.modified_ms))
        .max()
        .unwrap_or(0)
}

fn grok_session_stamp(session_dir: &Path) -> Option<FileStamp> {
    let mut modified_ms = 0u64;
    let mut len = 0u64;
    let mut found = false;
    for name in ["usage.json", "updates.jsonl", "signals.json"] {
        if let Some(stamp) = file_stamp(&session_dir.join(name)) {
            found = true;
            modified_ms = modified_ms.max(stamp.modified_ms);
            len = len.saturating_add(stamp.len);
        }
    }
    found.then_some(FileStamp { modified_ms, len })
}

fn find_grok_session_dir_in_roots(
    roots: &[PathBuf],
    session_id: Option<&str>,
    working_directory: &str,
) -> Option<PathBuf> {
    if let Some(id) = session_id.filter(|id| !id.trim().is_empty()) {
        for root in roots {
            let Ok(groups) = fs::read_dir(root) else {
                continue;
            };
            for group in groups.flatten() {
                let candidate = group.path().join(id);
                if candidate.is_dir() && has_grok_telemetry_file(&candidate) {
                    return Some(candidate);
                }
            }
        }
    }
    // Fallback: match the most recently active Grok session for this workspace directory.
    // On turn 1 `usage.json` does not exist until the turn finishes, so `updates.jsonl` alone
    // is sufficient to locate the live session directory.
    let mut best: Option<(u64, PathBuf)> = None;
    for root in roots {
        let Ok(groups) = fs::read_dir(root) else {
            continue;
        };
        for group in groups.flatten() {
            if !group.path().is_dir() {
                continue;
            }
            let Ok(entries) = fs::read_dir(group.path()) else {
                continue;
            };
            for entry in entries.flatten() {
                let session_dir = entry.path();
                if !session_dir.is_dir() || !has_grok_telemetry_file(&session_dir) {
                    continue;
                }
                let summary_path = session_dir.join("summary.json");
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
                let mtime = grok_session_latest_mtime(&session_dir);
                if best.as_ref().is_none_or(|(best_t, _)| mtime > *best_t) {
                    best = Some((mtime, session_dir));
                }
            }
        }
    }
    best.map(|(_, dir)| dir)
}

fn read_grok_tokens(
    query: &LiveTerminalQuery,
    account_dirs: &HashMap<String, PathBuf>,
    cache: &mut HashMap<String, CachedFileReading>,
    path_cache: &mut HashMap<String, CachedPathLookup>,
    now_ms: u64,
) -> Option<RawTokenCount> {
    let lookup_key = format!(
        "grok:{}:{}:{}",
        query.native_session_id.as_deref().unwrap_or(""),
        query.working_directory,
        query.account_profile_id.as_deref().unwrap_or("")
    );
    let session_dir = resolve_cached_path(
        path_cache,
        &query.terminal_id,
        lookup_key,
        now_ms,
        |dir| {
            query
                .native_session_id
                .as_deref()
                .is_none_or(|id| dir.file_name().and_then(|n| n.to_str()) == Some(id))
                && dir.is_dir()
                && has_grok_telemetry_file(dir)
        },
        || {
            let roots = grok_sessions_dirs(query.account_profile_id.as_deref(), account_dirs);
            find_grok_session_dir_in_roots(
                &roots,
                query.native_session_id.as_deref(),
                &query.working_directory,
            )
        },
    )?;

    let stamp = grok_session_stamp(&session_dir)?;
    // Bypass metadata caching while Grok is actively streaming: Windows NTFS can defer
    // mtime/size updates on open append-only files (`updates.jsonl`) until flushed/closed.
    if !is_working_status(&query.status) {
        if let Some(existing) = cache.get(&query.terminal_id) {
            if existing.path == session_dir
                && existing.stamp.modified_ms == stamp.modified_ms
                && existing.stamp.len == stamp.len
            {
                return Some(existing.reading.clone());
            }
        }
    }

    let reading = parse_grok_session_dir(&session_dir)?;
    cache.insert(
        query.terminal_id.clone(),
        CachedFileReading {
            path: session_dir,
            stamp,
            reading: reading.clone(),
        },
    );
    Some(reading)
}

#[derive(Default)]
struct GrokUpdatesSummary {
    completed: RawTokenCount,
    inflight_tokens: u64,
}

fn parse_grok_usage_object(obj: &serde_json::Map<String, Value>) -> Option<RawTokenCount> {
    let input_tokens = obj.get("inputTokens").and_then(Value::as_u64).unwrap_or(0);
    let output_tokens = obj.get("outputTokens").and_then(Value::as_u64).unwrap_or(0);
    let cached_tokens = obj
        .get("cachedReadTokens")
        .and_then(Value::as_u64)
        .unwrap_or(0)
        .saturating_add(
            obj.get("cacheCreationTokens")
                .and_then(Value::as_u64)
                .unwrap_or(0),
        );
    let total_tokens = obj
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

fn parse_grok_usage_json(path: &Path) -> Option<RawTokenCount> {
    let bytes = fs::read(path).ok()?;
    let value: Value = serde_json::from_slice(&bytes).ok()?;
    let session = value.get("session")?.as_object()?;
    parse_grok_usage_object(session)
}

/// Parses Grok Build's live `updates.jsonl` stream.
///
/// Grok CLI only flushes `usage.json` once a turn completes, leaving multi-minute active turns
/// invisible (turn 1) or frozen (turn 2+). `updates.jsonl` streams both per-chunk `_meta.totalTokens`
/// (grouped by `promptId` + `streamStartMs` for each model call) and authoritative `turn_completed`
/// totals when each turn finishes.
fn parse_grok_updates_jsonl(path: &Path) -> Option<GrokUpdatesSummary> {
    let file = File::open(path).ok()?;
    let reader = BufReader::new(file);

    let mut completed_prompts: HashSet<String> = HashSet::new();
    let mut completed_by_key: HashMap<String, RawTokenCount> = HashMap::new();
    let mut stream_max_by_prompt: HashMap<String, HashMap<u64, u64>> = HashMap::new();
    let mut unnamed_turn_index = 0usize;

    for line in reader.lines().map_while(Result::ok) {
        if !line.contains("turn_completed") && !line.contains("totalTokens") {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let Some(params) = value.get("params") else {
            continue;
        };

        if let Some(update) = params.get("update") {
            if update.get("sessionUpdate").and_then(Value::as_str) == Some("turn_completed") {
                if let Some(usage_obj) = update.get("usage").and_then(Value::as_object) {
                    if let Some(parsed) = parse_grok_usage_object(usage_obj) {
                        let prompt_id = update
                            .get("prompt_id")
                            .and_then(Value::as_str)
                            .unwrap_or("");
                        if !prompt_id.is_empty() {
                            completed_prompts.insert(prompt_id.to_owned());
                            completed_by_key.insert(prompt_id.to_owned(), parsed);
                        } else {
                            unnamed_turn_index += 1;
                            completed_by_key.insert(format!("#unnamed-{unnamed_turn_index}"), parsed);
                        }
                    }
                }
            }
        }

        if let Some(meta) = params.get("_meta") {
            if let Some(total) = meta.get("totalTokens").and_then(Value::as_u64) {
                if total > 0 {
                    let prompt_id = meta
                        .get("promptId")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_owned();
                    let stream_id = meta
                        .get("streamStartMs")
                        .and_then(Value::as_u64)
                        .unwrap_or(0);
                    let streams = stream_max_by_prompt.entry(prompt_id).or_default();
                    let peak = streams.entry(stream_id).or_insert(0);
                    if total > *peak {
                        *peak = total;
                    }
                }
            }
        }
    }

    let mut completed = RawTokenCount::default();
    for turn in completed_by_key.values() {
        completed.input_tokens = completed.input_tokens.saturating_add(turn.input_tokens);
        completed.output_tokens = completed.output_tokens.saturating_add(turn.output_tokens);
        completed.cached_tokens = completed.cached_tokens.saturating_add(turn.cached_tokens);
        completed.total_tokens = completed.total_tokens.saturating_add(turn.total_tokens);
    }

    let mut inflight_tokens = 0u64;
    for (prompt_id, streams) in &stream_max_by_prompt {
        if !prompt_id.is_empty() && completed_prompts.contains(prompt_id) {
            continue;
        }
        for &peak in streams.values() {
            inflight_tokens = inflight_tokens.saturating_add(peak);
        }
    }

    if completed.total_tokens == 0 && inflight_tokens == 0 {
        return None;
    }

    Some(GrokUpdatesSummary {
        completed,
        inflight_tokens,
    })
}

fn parse_grok_signals_context_percent(path: &Path) -> Option<f64> {
    let bytes = fs::read(path).ok()?;
    let value: Value = serde_json::from_slice(&bytes).ok()?;
    if let (Some(used), Some(window)) = (
        value.get("contextTokensUsed").and_then(Value::as_f64),
        value.get("contextWindowTokens").and_then(Value::as_f64),
    ) {
        if used > 0.0 && window > 0.0 {
            return Some(((used / window) * 100.0).clamp(0.0, 100.0));
        }
    }
    value
        .get("contextWindowUsage")
        .and_then(Value::as_f64)
        .filter(|&pct| pct > 0.0)
        .map(|pct| pct.clamp(0.0, 100.0))
}

fn parse_grok_session_dir(session_dir: &Path) -> Option<RawTokenCount> {
    let usage = parse_grok_usage_json(&session_dir.join("usage.json"));
    let updates = parse_grok_updates_jsonl(&session_dir.join("updates.jsonl"));

    let mut combined = match (usage, updates) {
        (Some(u), Some(up)) => {
            let mut base = if up.completed.total_tokens > u.total_tokens {
                up.completed
            } else {
                u
            };
            base.total_tokens = base.total_tokens.saturating_add(up.inflight_tokens);
            base
        }
        (Some(u), None) => u,
        (None, Some(up)) => {
            let mut base = up.completed;
            base.total_tokens = base.total_tokens.saturating_add(up.inflight_tokens);
            base
        }
        (None, None) => return None,
    };

    if combined.total_tokens == 0 && combined.input_tokens == 0 && combined.output_tokens == 0 {
        return None;
    }

    combined.context_used_percent =
        parse_grok_signals_context_percent(&session_dir.join("signals.json"));
    Some(combined)
}

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[crate::runtime::command]
pub async fn read_live_token_usage(
    terminals: Vec<LiveTerminalQuery>,
    app: AppHandle,
) -> Result<LiveTokenTelemetry, String> {
    crate::runtime::async_runtime::spawn_blocking(move || {
        let database = app.state::<WorkspaceDatabase>();
        let directories = app.state::<DataDirectories>();
        let tracker = app.state::<TokenUsageTracker>();
        let mut account_dirs = HashMap::new();
        if terminals.iter().any(|t| {
            matches!(t.agent_type.as_str(), "opencode" | "grok") && t.account_profile_id.is_some()
        }) {
            if let Ok(accounts) = database.list_account_profiles() {
                for account in accounts {
                    if matches!(account.agent_type.as_str(), "opencode" | "grok") {
                        if let Some(dir) = account.config_dir {
                            account_dirs.insert(account.id, PathBuf::from(dir));
                        }
                    }
                }
            }
        }
        Ok(tracker.sample(&directories.active, &terminals, &account_dirs, now_millis()))
    })
    .await
    .map_err(|error| error.to_string())?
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
    fn path_lookup_cache_throttles_misses_and_invalidates_when_key_changes() {
        let mut cache = HashMap::new();
        let mut scans = 0usize;

        assert!(resolve_cached_path(
            &mut cache,
            "term-1",
            "codex:s1".to_owned(),
            1_000,
            |_| true,
            || {
                scans += 1;
                None
            }
        )
        .is_none());
        assert_eq!(scans, 1);

        // Within cooldown: does not re-scan the filesystem.
        assert!(resolve_cached_path(
            &mut cache,
            "term-1",
            "codex:s1".to_owned(),
            5_000,
            |_| true,
            || {
                scans += 1;
                Some(PathBuf::from("late.jsonl"))
            }
        )
        .is_none());
        assert_eq!(scans, 1);

        // Key changes (new native_session_id): immediately bypasses miss cooldown.
        let found = resolve_cached_path(
            &mut cache,
            "term-1",
            "codex:s2".to_owned(),
            5_500,
            |_| true,
            || {
                scans += 1;
                Some(PathBuf::from("s2.jsonl"))
            },
        );
        assert_eq!(found, Some(PathBuf::from("s2.jsonl")));
        assert_eq!(scans, 2);

        // Valid cached hit skips scanning.
        let cached = resolve_cached_path(
            &mut cache,
            "term-1",
            "codex:s2".to_owned(),
            6_000,
            |_| true,
            || {
                scans += 1;
                None
            },
        );
        assert_eq!(cached, Some(PathBuf::from("s2.jsonl")));
        assert_eq!(scans, 2);

        // After miss cooldown expires, re-scans and discovers newly written file.
        let _ = resolve_cached_path(
            &mut cache,
            "term-2",
            "claude:s3".to_owned(),
            1_000,
            |_| true,
            || {
                scans += 1;
                None
            },
        );
        assert_eq!(scans, 3);
        let rediscovered = resolve_cached_path(
            &mut cache,
            "term-2",
            "claude:s3".to_owned(),
            1_000 + PATH_MISS_COOLDOWN_MS,
            |_| true,
            || {
                scans += 1;
                Some(PathBuf::from("s3.jsonl"))
            },
        );
        assert_eq!(rediscovered, Some(PathBuf::from("s3.jsonl")));
        assert_eq!(scans, 4);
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

    #[test]
    fn opencode_reader_supports_v2_session_totals_v2_messages_and_legacy_v1_messages() {
        let path = temp_file("opencode.db");
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch(
            "
            CREATE TABLE session_v2 (
                id TEXT PRIMARY KEY,
                tokens_input INTEGER,
                tokens_output INTEGER,
                tokens_reasoning INTEGER,
                tokens_cache_read INTEGER,
                tokens_cache_write INTEGER
            );
            CREATE TABLE session_message (
                id TEXT PRIMARY KEY,
                session_id TEXT,
                type TEXT,
                data TEXT
            );
            CREATE TABLE message (
                id TEXT PRIMARY KEY,
                session_id TEXT,
                data TEXT
            );
            ",
        )
        .unwrap();

        conn.execute(
            "INSERT INTO session_v2 VALUES ('ses_v2_agg', 1000, 200, 300, 4000, 50)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO session_v2 VALUES ('ses_v2_msg', 0, 0, 0, 0, 0)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO session_message VALUES ('m1', 'ses_v2_msg', 'assistant', ?1)",
            [json!({"tokens":{"input":170,"output":69,"reasoning":201,"cache":{"read":1000,"write":10}}}).to_string()],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO message VALUES ('m2', 'ses_v1', ?1)",
            [json!({"tokens":{"total":900,"input":600,"output":100,"reasoning":50,"cache":{"read":150,"write":0}}}).to_string()],
        )
        .unwrap();
        drop(conn);

        let v2_agg = query_opencode_sqlite_tokens(&path, "ses_v2_agg").unwrap();
        assert_eq!(v2_agg.input_tokens, 1000);
        assert_eq!(v2_agg.output_tokens, 500);
        assert_eq!(v2_agg.cached_tokens, 4050);
        assert_eq!(v2_agg.total_tokens, 5550);

        let v2_msg = query_opencode_sqlite_tokens(&path, "ses_v2_msg").unwrap();
        assert_eq!(v2_msg.input_tokens, 170);
        assert_eq!(v2_msg.output_tokens, 270);
        assert_eq!(v2_msg.cached_tokens, 1010);
        assert_eq!(v2_msg.total_tokens, 1450);

        let v1 = query_opencode_sqlite_tokens(&path, "ses_v1").unwrap();
        assert_eq!(v1.total_tokens, 900);
        assert_eq!(v1.cached_tokens, 150);

        assert!(query_opencode_sqlite_tokens(&path, "ses_missing").is_none());
        let _ = fs::remove_file(path);
    }

    #[test]
    fn grok_session_reader_tracks_live_inflight_turns_and_avoids_double_counting() {
        let root = temp_file("grok-live");
        let session_dir = root.join("D%3A%5Cproj").join("sess-live-1");
        fs::create_dir_all(&session_dir).unwrap();

        // Turn 1 in progress: no usage.json yet, only summary.json + streaming updates.jsonl.
        fs::write(
            session_dir.join("summary.json"),
            json!({"info": {"id": "sess-live-1", "cwd": "D:\\proj"}}).to_string(),
        )
        .unwrap();
        let turn1_stream = [
            json!({"method":"session/update","params":{"_meta":{"promptId":"p1","streamStartMs":1000,"totalTokens":12000}}}).to_string(),
            json!({"method":"session/update","params":{"_meta":{"promptId":"p1","streamStartMs":1000,"totalTokens":18500}}}).to_string(),
            json!({"method":"session/update","params":{"_meta":{"promptId":"p1","streamStartMs":2000,"totalTokens":24000}}}).to_string(),
        ]
        .join("\n");
        fs::write(session_dir.join("updates.jsonl"), &turn1_stream).unwrap();

        // Discovery must succeed even before usage.json exists (both by session_id and by cwd).
        let found_by_id =
            find_grok_session_dir_in_roots(std::slice::from_ref(&root), Some("sess-live-1"), "D:\\other");
        assert_eq!(found_by_id.as_deref(), Some(session_dir.as_path()));
        let found_by_cwd =
            find_grok_session_dir_in_roots(std::slice::from_ref(&root), None, "D:\\proj");
        assert_eq!(found_by_cwd.as_deref(), Some(session_dir.as_path()));

        // Turn 1 mid-turn total = max(stream 1000) + max(stream 2000) = 18500 + 24000 = 42500.
        let live_t1 = parse_grok_session_dir(&session_dir).unwrap();
        assert_eq!(live_t1.total_tokens, 42_500);

        // Turn 1 completes (usage.json written + turn_completed emitted) and Turn 2 starts streaming.
        fs::write(
            session_dir.join("usage.json"),
            json!({"session":{"inputTokens":40000,"outputTokens":1000,"cachedReadTokens":5000,"cacheCreationTokens":0,"totalTokens":41000}}).to_string(),
        )
        .unwrap();
        fs::write(
            session_dir.join("signals.json"),
            json!({"contextTokensUsed":64000,"contextWindowTokens":256000,"contextWindowUsage":25}).to_string(),
        )
        .unwrap();
        let turn1_done_and_turn2_stream = [
            turn1_stream,
            json!({"method":"_x.ai/session/update","params":{"update":{"sessionUpdate":"turn_completed","prompt_id":"p1","usage":{"inputTokens":40000,"outputTokens":1000,"cachedReadTokens":5000,"cacheCreationTokens":0,"totalTokens":41000}}}}).to_string(),
            json!({"method":"session/update","params":{"_meta":{"promptId":"p2","streamStartMs":3000,"totalTokens":55000}}}).to_string(),
            json!({"method":"session/update","params":{"_meta":{"promptId":"p2","streamStartMs":3000,"totalTokens":62000}}}).to_string(),
        ]
        .join("\n");
        fs::write(session_dir.join("updates.jsonl"), turn1_done_and_turn2_stream).unwrap();

        // Completed Turn 1 (41000) is NOT double-counted; in-flight Turn 2 adds 62000 -> 103000.
        let live_t2 = parse_grok_session_dir(&session_dir).unwrap();
        assert_eq!(live_t2.input_tokens, 40_000);
        assert_eq!(live_t2.output_tokens, 1_000);
        assert_eq!(live_t2.cached_tokens, 5_000);
        assert_eq!(live_t2.total_tokens, 103_000);
        assert_eq!(live_t2.context_used_percent, Some(25.0));

        // Custom GROK_HOME account config_dir is prioritized when resolving session roots.
        let mut account_dirs = HashMap::new();
        account_dirs.insert("grok-custom".to_owned(), root.clone());
        let roots = grok_sessions_dirs(Some("grok-custom"), &account_dirs);
        assert_eq!(roots.first().map(PathBuf::as_path), Some(root.join("sessions").as_path()));

        let _ = fs::remove_dir_all(root);
    }
}
