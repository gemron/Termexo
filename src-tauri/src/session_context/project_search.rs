//! Explicit, local-only transcript search. The renderer sends IDs, never filesystem paths.
//! Reuse the handoff readers so thinking blocks, tool arguments and results are excluded.
use super::*;
use crate::agent::AgentSession;
use crate::database::project_documents::ProjectScope;
use std::io::{Read, Seek, SeekFrom};

const MAX_FILE: u64 = 12 * 1024 * 1024;
const MAX_BYTES: u64 = 36 * 1024 * 1024;
const MAX_SESSIONS: usize = 20;
const MAX_HITS: usize = 60;
const EXCERPT: usize = 720;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchRequest {
    pub session_ids: Vec<String>,
    pub query: String,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Hit {
    session_id: String,
    role: &'static str,
    text: String,
}

#[derive(Serialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Results {
    hits: Vec<Hit>,
    scanned: usize,
    unavailable: usize,
    partial: bool,
}

fn path_key(value: &str) -> String {
    if cfg!(windows) || value.as_bytes().get(1) == Some(&b':') {
        value
            .replace('\\', "/")
            .trim_end_matches('/')
            .to_lowercase()
    } else {
        value.trim_end_matches('/').to_string()
    }
}

fn excerpt(text: &str, words: &[String]) -> Option<String> {
    let text = text.trim();
    if text.is_empty() {
        return None;
    }
    let lower = text.to_lowercase();
    let mut first = usize::MAX;
    for word in words {
        first = first.min(lower.find(word)?);
    }
    let start = if first == usize::MAX {
        0
    } else {
        lower[..first].chars().count().saturating_sub(160)
    };
    let mut chars = text.chars().skip(start);
    let mut result = chars.by_ref().take(EXCERPT).collect::<String>();
    if start > 0 {
        result.insert(0, '…');
    }
    if chars.next().is_some() {
        result.push('…');
    }
    Some(result)
}

fn read_local(
    session: &AgentSession,
    remaining: &mut u64,
    partial: &mut bool,
) -> Option<Vec<ConversationTurn>> {
    let mut path = PathBuf::from(&session.transcript_path);
    if !path.is_absolute() || path.extension()?.to_str()? != "jsonl" {
        return None;
    }
    if session.agent_type == "antigravity" && path.file_name()?.to_str()? == "transcript.jsonl" {
        let full = path.with_file_name("transcript_full.jsonl");
        if full.is_file() {
            path = full;
        }
    }
    if !path.symlink_metadata().ok()?.is_file() {
        return None;
    }
    let cap = MAX_FILE.min(*remaining);
    if cap == 0 {
        *partial = true;
        return None;
    }
    let mut file = File::open(path).ok()?;
    let size = file.metadata().ok()?.len();
    let limit = size.min(cap);
    *remaining = remaining.saturating_sub(limit);
    if size > limit {
        file.seek(SeekFrom::Start(size - limit)).ok()?;
        *partial = true;
    }
    let mut reader = BufReader::new(file.take(limit));
    if size > limit {
        reader.skip_until(b'\n').ok()?;
    }
    Some(match session.agent_type.as_str() {
        "claude" => read_claude_turns(reader),
        "codex" => read_codex_turns(reader),
        "kimi" => read_kimi_turns(reader),
        "pi" => read_pi_turns(reader),
        "grok" => read_grok_turns(reader),
        "antigravity" => read_antigravity_turns(reader),
        _ => return None,
    })
}

fn search(
    database: &WorkspaceDatabase,
    scope: &ProjectScope,
    request: SearchRequest,
) -> Result<Results, String> {
    database.check_project_scope(scope)?;
    if request.session_ids.is_empty()
        || request.session_ids.len() > MAX_SESSIONS
        || request.session_ids.iter().any(|id| id.len() > 1024)
        || request.query.chars().count() > 200
    {
        return Err("project.invalidSearch".into());
    }
    let words = request
        .query
        .split_whitespace()
        .map(str::to_lowercase)
        .collect::<Vec<_>>();
    if words.is_empty() && request.session_ids.len() != 1 {
        return Err("project.invalidSearch".into());
    }
    let key = path_key(&scope.project_path);
    let sessions = database
        .list_agent_sessions()
        .map_err(|_| "project.storageFailed")?
        .into_iter()
        .filter(|s| {
            s.project_path
                .as_deref()
                .is_some_and(|path| !path.is_empty() && path_key(path) == key)
        })
        .map(|s| (s.id.clone(), s))
        .collect::<HashMap<_, _>>();
    let mut remaining = MAX_BYTES;
    let mut result = Results::default();
    let mut opencode_profiles: Option<Vec<crate::config::AccountProfile>> = None;
    for id in request.session_ids {
        if remaining == 0 || result.hits.len() >= MAX_HITS {
            result.partial = true;
            break;
        }
        result.scanned += 1;
        let Some(s) = sessions.get(&id) else {
            result.unavailable += 1;
            continue;
        };
        // Amp's export command may contact its provider. Local search must never run it.
        let turns = match s.agent_type.as_str() {
            "amp" => None,
            "opencode" => {
                if opencode_profiles.is_none() {
                    opencode_profiles = Some(
                        database
                            .list_account_profiles()
                            .map_err(|_| "project.storageFailed")?,
                    );
                }
                let profile = opencode_profiles.as_deref().unwrap_or(&[]).iter().find(|p| {
                    p.agent_type == "opencode"
                        && format!("opencode:{}:{}", p.id, s.native_session_id) == s.id
                });
                let file = profile.and_then(|p| match p.config_dir.as_deref() {
                    Some(dir) => Some(PathBuf::from(dir).join("opencode").join("opencode.db")),
                    None => locate_opencode_db(None),
                });
                file.filter(|p| p.is_file())
                    .map(|path| parse_opencode_turns(&path, &s.native_session_id))
            }
            _ => read_local(s, &mut remaining, &mut result.partial),
        };
        let Some(turns) = turns.filter(|turns| !turns.is_empty()) else {
            result.unavailable += 1;
            continue;
        };
        for turn in turns.iter().rev() {
            if let Some(text) = excerpt(&turn.text, &words) {
                if result.hits.len() >= MAX_HITS {
                    result.partial = true;
                    break;
                }
                result.hits.push(Hit {
                    session_id: id.clone(),
                    role: turn.role,
                    text,
                });
            }
        }
    }
    database.check_project_scope(scope)?;
    Ok(result)
}

#[crate::runtime::command(async)]
pub fn search_project_sessions(
    database: State<'_, WorkspaceDatabase>,
    scope: ProjectScope,
    request: SearchRequest,
) -> Result<Results, String> {
    search(&database, &scope, request)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn one(id: &str, kind: &str, path: &Path, project: &str) -> AgentSession {
        AgentSession {
            id: id.into(),
            agent_type: kind.into(),
            native_session_id: id.into(),
            account_profile_id: None,
            project_path: Some(project.into()),
            model_name: None,
            title: "test".into(),
            summary: None,
            branch: None,
            status: "ended".into(),
            message_count: 2,
            transcript_path: path.to_string_lossy().into_owned(),
            created_at: 1,
            last_used_at: 2,
            codex_subagent: None,
        }
    }
    #[test]
    fn session_search_reads_only_catalogued_project_text_and_never_calls_amp() {
        let tmp = tempfile::tempdir().unwrap();
        let db = WorkspaceDatabase::open(tmp.path().join("test.sqlite")).unwrap();
        let scope = ProjectScope {
            workspace_id: "ws".into(),
            project_path: "D:\\Dev\\Repo".into(),
        };
        let workspace = serde_json::from_value(json!({
            "id":"ws","name":"Repo","projectPath":scope.project_path,"projectType":"Local",
            "activeBranch":"main","favorite":false,"lastOpenedAt":2,"layout":"single","terminals":[]
        }))
        .unwrap();
        db.save(&workspace).unwrap();
        let file = tmp.path().join("test.jsonl");
        let codex = tmp.path().join("codex.jsonl");
        fs::write(&file,json!({"type":"assistant","message":{"content":[{"type":"text","text":"决定只发 Beta"},{"type":"thinking","text":"private"},{"type":"tool_use","name":"run","input":{"key":"private"}}]}}).to_string()).unwrap();
        fs::write(&codex,json!({"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"我决定用 BETA"}]}}).to_string()).unwrap();
        db.save_agent_sessions(&[
            one("a", "claude", &file, "d:/dev/repo/"),
            one("b", "codex", &codex, "d:/dev/repo"),
            one("c", "claude", &file, "d:/dev/repo-old"),
            one("d", "amp", &file, "d:/dev/repo"),
        ])
        .unwrap();
        let request = |query: &str| SearchRequest {
            session_ids: vec![
                "a".into(),
                "b".into(),
                "c".into(),
                "d".into(),
                file.to_string_lossy().into_owned(),
            ],
            query: query.into(),
        };
        let out = search(&db, &scope, request("beta 决定")).unwrap();
        assert_eq!((out.scanned, out.unavailable, out.hits.len()), (5, 3, 2));
        assert_eq!(out.hits[0].text, "决定只发 Beta");
        assert_eq!(out.hits[1].role, "user");
        assert!(search(&db, &scope, request("private"))
            .unwrap()
            .hits
            .is_empty());
        assert!(search(&db, &scope, request("")).is_err());
        db.delete_workspace("ws").unwrap();
        assert!(search(&db, &scope, request("beta")).is_err());
    }
    #[test]
    fn long_message_keeps_the_term_and_utf8_boundaries() {
        let hit = excerpt(
            &format!("{}多机验收{}", "中".repeat(900), "文".repeat(800)),
            &["验收".into()],
        )
        .unwrap();
        assert!(
            hit.contains("多机验收")
                && hit.starts_with('…')
                && hit.ends_with('…')
                && hit.chars().count() <= 722
        );
    }

    #[test]
    fn marks_partial_when_hit_limit_stops_remaining_sessions() {
        let tmp = tempfile::tempdir().unwrap();
        let db = WorkspaceDatabase::open(tmp.path().join("test.sqlite")).unwrap();
        let scope = ProjectScope {
            workspace_id: "ws".into(),
            project_path: "D:\\Dev\\Repo".into(),
        };
        let workspace = serde_json::from_value(json!({
            "id":"ws","name":"Repo","projectPath":scope.project_path,"projectType":"Local",
            "activeBranch":"main","favorite":false,"lastOpenedAt":2,"layout":"single","terminals":[]
        }))
        .unwrap();
        db.save(&workspace).unwrap();
        let first = tmp.path().join("first.jsonl");
        let second = tmp.path().join("second.jsonl");
        let user_line = json!({"type":"user","message":{"content":"beta question"}}).to_string();
        let assistant_line = json!({"type":"assistant","message":{"content":[{"type":"text","text":"beta decision"}]}}).to_string();
        let lines: Vec<&str> = (0..MAX_HITS)
            .map(|i| if i % 2 == 0 { user_line.as_str() } else { assistant_line.as_str() })
            .collect();
        fs::write(&first, lines.join("\n")).unwrap();
        fs::write(&second, &assistant_line).unwrap();
        db.save_agent_sessions(&[
            one("s1", "claude", &first, "d:/dev/repo"),
            one("s2", "claude", &second, "d:/dev/repo"),
        ])
        .unwrap();
        let out = search(
            &db,
            &scope,
            SearchRequest {
                session_ids: vec!["s1".into(), "s2".into()],
                query: "beta".into(),
            },
        )
        .unwrap();
        assert_eq!(out.hits.len(), MAX_HITS);
        assert_eq!(out.scanned, 1);
        assert!(out.partial);
    }
}
