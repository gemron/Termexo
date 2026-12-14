//! Collect transitions at their source, independently of the number of connected
//! workbenches. A saved status and its hook normally describe the same prompt.
use crate::database::{TerminalSession, Workspace};
use crate::hooks::AgentEvent;
use crate::third_party_notifications::content::NotificationKind as Kind;
use serde_json::Value;
use std::collections::{HashMap, HashSet, VecDeque};
use std::time::{Duration, Instant};

#[derive(Clone)]
pub(crate) struct Notice {
    pub kind: Kind,
    pub workspace: String,
    pub name: String,
    pub agent: String,
    pub terminal_id: Option<String>,
}

struct Terminal {
    workspace_id: String,
    workspace: String,
    name: String,
    agent: String,
    status: String,
    last: Option<(Kind, Source, Instant)>,
}
#[derive(PartialEq, Eq, Clone, Copy)]
enum Source {
    Hook,
    Status,
    Exit,
    Task,
}

impl Terminal {
    fn report(&mut self, id: &str, kind: Kind, source: Source) -> Option<Notice> {
        if let Some((last, from, at)) = self.last {
            if last == kind
                && at.elapsed() < Duration::from_secs(30)
                && (from != source || source != Source::Hook)
            {
                // After the saved status and hook have met, two distinct hook
                // identities must still be able to represent successive requests.
                if source == Source::Hook {
                    self.last = Some((kind, source, at));
                }
                return None;
            }
        }
        self.last = Some((kind, source, Instant::now()));
        Some(Notice {
            kind,
            workspace: self.workspace.clone(),
            name: self.name.clone(),
            agent: self.agent.clone(),
            terminal_id: Some(id.to_string()),
        })
    }
}

#[derive(Default)]
pub(crate) struct Tracker {
    since: i64,
    workspaces: HashMap<String, String>,
    terminals: HashMap<String, Terminal>,
    tasks: HashMap<(String, String), String>,
    seen: VecDeque<String>,
}

fn eligible(t: &TerminalSession) -> bool {
    !t.account_login && t.common_action_id.is_none() && t.agent_type != "shell"
}
fn status_kind(value: &str) -> Option<Kind> {
    Some(match value {
        "WAITING_INPUT" => Kind::Input,
        "WAITING_APPROVAL" => Kind::Approval,
        "FAILED" | "RATE_LIMITED" => Kind::Error,
        "COMPLETED" => Kind::Completed,
        _ => return None,
    })
}
fn hook_kind(value: &str) -> Option<Kind> {
    Some(match value {
        "user.input.required" | "agent.timeout" => Kind::Input,
        "approval.required" => Kind::Approval,
        "agent.failed" | "tool.failed" | "agent.rate_limited" => Kind::Error,
        "task.completed" => Kind::Completed,
        _ => return None,
    })
}

impl Tracker {
    pub fn baseline(workspaces: &[Workspace], snapshots: &[Value], since: i64) -> Self {
        let mut tracker = Self {
            since,
            ..Self::default()
        };
        for workspace in workspaces {
            tracker.workspace(workspace);
        }
        for snapshot in snapshots {
            tracker.tasks(snapshot);
        }
        tracker
    }

    pub fn remove(&mut self, workspace_id: &str) {
        self.workspaces.remove(workspace_id);
        self.terminals.retain(|_, t| t.workspace_id != workspace_id);
        self.tasks.retain(|(w, _), _| w != workspace_id);
    }

    pub fn workspace(&mut self, w: &Workspace) -> Vec<Notice> {
        self.workspaces.insert(w.id.clone(), w.name.clone());
        let mut notices = Vec::new();
        let ids: HashSet<&str> = w
            .terminals
            .iter()
            .filter(|t| eligible(t))
            .map(|t| t.id.as_str())
            .collect();
        self.terminals
            .retain(|id, t| t.workspace_id != w.id || ids.contains(id.as_str()));
        for t in w.terminals.iter().filter(|t| eligible(t)) {
            let entry = self
                .terminals
                .entry(t.id.clone())
                .or_insert_with(|| Terminal {
                    workspace_id: w.id.clone(),
                    workspace: w.name.clone(),
                    name: t.name.clone(),
                    agent: t.agent_type.clone(),
                    status: t.status.clone(),
                    last: None,
                });
            entry.workspace.clone_from(&w.name);
            entry.name.clone_from(&t.name);
            if entry.workspace_id != w.id || entry.agent != t.agent_type {
                entry.workspace_id.clone_from(&w.id);
                entry.agent.clone_from(&t.agent_type);
                entry.last = None;
                entry.status.clone_from(&t.status);
            }
            if entry.status == t.status {
                continue;
            }
            entry.status.clone_from(&t.status);
            if let Some(kind) = status_kind(&t.status) {
                notices.extend(entry.report(&t.id, kind, Source::Status));
            } else {
                entry.last = None;
            }
        }
        notices
    }

    pub fn hooks(&mut self, events: &[AgentEvent]) -> Vec<Notice> {
        let mut notices = Vec::new();
        for event in events {
            if event.created_at < self.since {
                continue;
            }
            let Some(entry) = self.terminals.get_mut(&event.terminal_id) else {
                continue;
            };
            if event.agent_type != entry.agent {
                continue;
            }
            let Some(kind) = hook_kind(&event.event_type) else {
                continue;
            };
            let request = event
                .detail
                .get("request_id")
                .or_else(|| event.detail.get("tool_use_id"))
                .and_then(Value::as_str);
            let key = match (kind, request) {
                (Kind::Approval, Some(id)) if !id.is_empty() => {
                    format!("approval:{}:{id}", event.terminal_id)
                }
                _ => format!("event:{}", event.event_key),
            };
            if self.seen.contains(&key) {
                continue;
            }
            if self.seen.len() >= 1024 {
                self.seen.pop_front();
            }
            self.seen.push_back(key);
            notices.extend(entry.report(&event.terminal_id, kind, Source::Hook));
        }
        notices
    }

    pub fn exit(&mut self, id: &str, success: bool) -> Vec<Notice> {
        self.terminals
            .get_mut(id)
            .and_then(|t| {
                t.report(
                    id,
                    if success {
                        Kind::Completed
                    } else {
                        Kind::Error
                    },
                    Source::Exit,
                )
            })
            .into_iter()
            .collect()
    }

    pub fn tasks(&mut self, snapshot: &Value) -> Vec<Notice> {
        let mut notices = Vec::new();
        let Some(workspace_id) = snapshot["workspaceId"].as_str() else {
            return notices;
        };
        let Some(workspace) = self.workspaces.get(workspace_id) else {
            return notices;
        };
        let Some(tasks) = snapshot["tasks"].as_array() else {
            return notices;
        };
        let ids: HashSet<&str> = tasks
            .iter()
            .filter_map(|task| task["id"].as_str())
            .collect();
        self.tasks
            .retain(|(w, id), _| w != workspace_id || ids.contains(id.as_str()));
        for task in tasks {
            let Some(id) = task["id"].as_str() else {
                continue;
            };
            let key = format!(
                "{}:{}:{}:{}",
                task["attempts"], task["runCount"], task["executionState"], task["stage"]
            );
            let old = self
                .tasks
                .insert((workspace_id.into(), id.to_string()), key.clone());
            if old.is_none_or(|old| old == key) {
                continue;
            }
            let kind = if task["executionState"] == "failed" {
                Kind::Error
            } else if task["stage"] == "completed" {
                Kind::Completed
            } else {
                continue;
            };
            if let Some((terminal, id)) = task["terminalId"]
                .as_str()
                .and_then(|id| self.terminals.get_mut(id).map(|t| (t, id)))
            {
                if terminal.workspace_id == workspace_id {
                    notices.extend(terminal.report(id, kind, Source::Task));
                }
            } else {
                notices.push(Notice {
                    kind,
                    workspace: workspace.clone(),
                    name: task["title"].as_str().unwrap_or("Task").into(),
                    agent: String::new(),
                    terminal_id: None,
                });
            }
        }
        notices
    }
}
