//! Async Codex questions are acknowledged before the user answers. Keep tool activity
//! visible while waiting for each answer, without forwarding question or reply text.
use std::collections::{HashMap, HashSet};

use serde_json::Value;

use super::AgentEvent;

const ASYNC: &str = "request_user_input_async";
const SYNC: &str = "request_user_input";

fn accepted(response: &Value) -> bool {
    response["accepted"] == true
        || response
            .as_str()
            .and_then(|s| serde_json::from_str::<Value>(s).ok())
            .is_some_and(|value| value["accepted"] == true)
}

fn question_count(input: &Value) -> usize {
    let parsed = input
        .as_str()
        .and_then(|s| serde_json::from_str::<Value>(s).ok());
    let questions = &parsed.as_ref().unwrap_or(input)["questions"];
    questions.as_array().map_or(1, |q| q.len().max(1))
}

fn replies(prompt: &str) -> Vec<(String, usize)> {
    let Some(body) = prompt
        .trim()
        .strip_prefix("<send_user_message_question_reply>")
        .and_then(|body| body.strip_suffix("</send_user_message_question_reply>"))
    else {
        return Vec::new();
    };
    let Ok(items) = serde_json::from_str::<Vec<Value>>(body) else {
        return Vec::new();
    };
    items
        .iter()
        .filter_map(|item| {
            let key = item.get("questionItemId")?.as_str()?;
            let (tool, call, index) = serde_json::from_str::<(String, String, usize)>(key).ok()?;
            (tool == ASYNC && !call.is_empty()).then_some((call, index))
        })
        .collect()
}

/// Extract only the identifiers needed while reducing a batch. None of these are
/// included in the event sent to the database or remote clients.
pub(super) enum Signal {
    Asked {
        call: String,
        count: usize,
        turn: Option<String>,
    },
    Submitted {
        answers: Vec<(String, usize)>,
        turn: Option<String>,
    },
    Returned(String),
    Child,
}

impl Signal {
    pub fn from_payload(payload: &Value) -> Option<Self> {
        if payload["agent_id"]
            .as_str()
            .is_some_and(|id| !id.is_empty())
        {
            return Some(Self::Child);
        }
        let call = || {
            payload["tool_use_id"]
                .as_str()
                .unwrap_or_default()
                .to_owned()
        };
        let turn = || payload["turn_id"].as_str().map(str::to_owned);
        let tool = payload["tool_name"].as_str();
        match (payload["hook_event_name"].as_str()?, tool) {
            ("PreToolUse", Some(SYNC)) => Some(Self::Asked {
                call: call(),
                count: 1,
                turn: turn(),
            }),
            ("PostToolUse", Some(SYNC)) => Some(Self::Returned(call())),
            ("PostToolUse", Some(ASYNC)) if accepted(&payload["tool_response"]) => {
                let count = question_count(&payload["tool_input"]);
                Some(Self::Asked {
                    call: call(),
                    count,
                    turn: turn(),
                })
            }
            ("UserPromptSubmit", _) => Some(Self::Submitted {
                answers: replies(payload["prompt"].as_str().unwrap_or_default()),
                turn: turn(),
            }),
            _ => None,
        }
    }
}

enum Request {
    Sync,
    Async(usize),
}

/// Fallback for a resumed main thread whose lifecycle hooks are unavailable.
/// A function output does not repeat the tool name, so pair it with its call.
#[derive(Default)]
pub(super) struct RolloutQuestions(HashMap<String, Request>);

impl RolloutQuestions {
    pub fn observe(&mut self, payload: &Value) -> Option<Signal> {
        match payload["type"].as_str()? {
            "function_call" => {
                let call = payload["call_id"].as_str()?;
                match payload["name"].as_str()? {
                    SYNC => {
                        self.0.insert(call.into(), Request::Sync);
                        Some(Signal::Asked {
                            call: call.into(),
                            count: 1,
                            turn: None,
                        })
                    }
                    ASYNC => {
                        let count = question_count(&payload["arguments"]);
                        self.0.insert(call.into(), Request::Async(count));
                        None
                    }
                    _ => None,
                }
            }
            "function_call_output" => {
                let call = payload["call_id"].as_str()?;
                match self.0.remove(call)? {
                    Request::Sync => Some(Signal::Returned(call.into())),
                    Request::Async(count) if accepted(&payload["output"]) => Some(Signal::Asked {
                        call: call.into(),
                        count,
                        turn: None,
                    }),
                    _ => None,
                }
            }
            "message" if payload["role"] == "user" => {
                let answers: Vec<_> = payload["content"]
                    .as_array()?
                    .iter()
                    .filter(|part| part["type"] == "input_text")
                    .filter_map(|part| part["text"].as_str())
                    .flat_map(replies)
                    .collect();
                (!answers.is_empty()).then_some(Signal::Submitted {
                    answers,
                    turn: None,
                })
            }
            _ => None,
        }
    }
}

#[derive(Default)]
struct Pending {
    session: Option<String>,
    revision: Option<u64>,
    turn: Option<String>,
    since: i64,
    calls: HashMap<String, HashSet<usize>>,
}

impl Pending {
    fn answer(&mut self, call: &str, index: usize) {
        // Some older hooks don't include a tool_use_id.
        let key = if self.calls.contains_key(call) {
            call
        } else {
            ""
        };
        if let Some(remaining) = self.calls.get_mut(key) {
            remaining.remove(&index);
            if remaining.is_empty() {
                self.calls.remove(key);
            }
        }
    }

    fn update(&mut self, event: &mut AgentEvent, signal: Option<Signal>) {
        let revision = event.detail["runtime_revision"].as_u64();
        if let (Some(old), Some(new)) = (self.revision, revision) {
            if new < old {
                return;
            }
            if new > old {
                *self = Self::default();
            }
        }
        if event.created_at < self.since {
            return;
        }
        let ends_turn = matches!(
            event.event_type.as_str(),
            "task.completed" | "agent.interrupted" | "session.ended" | "agent.failed"
        );
        let foreign = matches!(signal, Some(Signal::Child))
            || self
                .session
                .as_ref()
                .zip(event.native_session_id.as_ref())
                .is_some_and(|(a, b)| a != b);
        if foreign {
            // A side thread must not change the main session's resume target or settle its turn.
            event.native_session_id = None;
            if ends_turn {
                event.event_type = "agent.notification".into();
            }
            return;
        }
        let rollout_started = signal.is_none()
            && event.event_type == "agent.thinking"
            && event.detail["source"] == "codex-rollout";
        if ends_turn || rollout_started {
            self.calls.clear();
            return;
        }

        match signal {
            Some(Signal::Asked { call, count, turn }) => {
                if self.turn.is_some() && turn.is_some() && self.turn != turn {
                    self.calls.clear();
                }
                self.session = event.native_session_id.clone();
                self.revision = revision;
                self.turn = turn;
                self.since = event.created_at;
                if let std::collections::hash_map::Entry::Vacant(entry) = self.calls.entry(call) {
                    entry.insert((0..count).collect());
                    event.event_type = "user.input.required".into();
                }
            }
            Some(Signal::Submitted { answers, turn }) => {
                // Steering the running turn is not the same as answering a question.
                if answers.is_empty() && (turn.is_none() || turn != self.turn) {
                    self.calls.clear();
                }
                for (call, index) in answers {
                    self.answer(&call, index);
                }
            }
            Some(Signal::Returned(call)) => self.answer(&call, 0),
            _ => {}
        }
    }
}

fn is_progress(event: &AgentEvent) -> bool {
    matches!(
        event.event_type.as_str(),
        "tool.started" | "tool.completed" | "tool.failed" | "agent.thinking"
    )
}

#[derive(Default)]
pub(super) struct Questions(HashMap<String, Pending>);

impl Questions {
    pub fn forget(&mut self, terminal: &str) {
        self.0.remove(terminal);
    }

    pub fn observe(&mut self, event: &mut AgentEvent, signal: Option<Signal>) {
        if event.agent_type != "codex" {
            return;
        }
        let signal = signal
            .filter(|s| event.event_type != "tool.failed" || !matches!(s, Signal::Asked { .. }));
        let id = &event.terminal_id;
        let pending = if matches!(signal, Some(Signal::Asked { .. })) {
            self.0.entry(id.clone()).or_default()
        } else if let Some(pending) = self.0.get_mut(id) {
            pending
        } else {
            return;
        };

        pending.update(event, signal);
        if pending.calls.is_empty() {
            self.0.remove(&event.terminal_id);
        } else if is_progress(event) {
            event.detail["input_pending"] = true.into();
        }
    }
}

#[cfg(test)]
mod tests {
    use std::fs::OpenOptions;
    use std::io::Write;

    use serde_json::json;

    use super::super::{HookEventStore, StoredHookEvent};
    use super::*;

    fn append(store: &HookEventStore, at: i64, terminal: &str, payload: Value) {
        let event = StoredHookEvent {
            event_key: format!("e-{at}"),
            agent_type: Some("codex".into()),
            terminal_id: terminal.into(),
            received_at: at,
            payload,
        };
        let mut file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&store.event_file)
            .unwrap();
        writeln!(file, "{}", serde_json::to_string(&event).unwrap()).unwrap();
    }

    fn ask(call: &str, count: usize) -> Value {
        json!({
            "hook_event_name": "PostToolUse", "session_id": "main", "turn_id": "turn",
            "tool_name": ASYNC, "tool_use_id": call, "runtime_revision": 3,
            "tool_input": {"questions": vec![json!({"title":"private question"}); count]},
            "tool_response": "{\"accepted\":true}"
        })
    }

    fn reply(call: &str, index: usize) -> Value {
        let body = json!([{
            "questionItemId": json!([ASYNC, call, index]).to_string(),
            "answer": "private answer"
        }]);
        json!({
            "hook_event_name": "UserPromptSubmit", "session_id": "main", "turn_id": "turn",
            "prompt": format!("<send_user_message_question_reply>\n{body}\n</send_user_message_question_reply>")
        })
    }

    fn tool() -> Value {
        json!({"hook_event_name":"PreToolUse","tool_name":"Bash","session_id":"main"})
    }

    #[test]
    fn follows_each_async_question_across_polls_and_keeps_background_activity() {
        let dir = tempfile::tempdir().unwrap();
        let store = HookEventStore::new(dir.path()).unwrap();
        append(
            &store,
            1,
            "a",
            json!({"hook_event_name":"PreToolUse","tool_name":ASYNC}),
        );
        // Independent hook processes can append in the opposite order to delivery.
        append(&store, 3, "a", tool());
        append(&store, 2, "a", ask("call1", 2));
        append(&store, 4, "b", tool());
        let events = store.read_new_events().unwrap();
        assert_eq!(events[0].event_type, "tool.started");
        assert_eq!(events[1].event_type, "user.input.required");
        assert_eq!(
            events[1].detail,
            json!({
                "hook_event_name":"PostToolUse","tool_name":ASYNC,"runtime_revision":3
            })
        );
        assert_eq!(events[2].event_type, "tool.started");
        assert_eq!(events[2].detail["input_pending"], true);
        assert!(events[3].detail.get("input_pending").is_none());
        assert!(store.read_new_events().unwrap().is_empty());

        append(&store, 5, "a", reply("call1", 0));
        append(&store, 6, "a", reply("call1", 0));
        append(&store, 7, "a", reply("other", 1));
        append(
            &store,
            8,
            "a",
            json!({"hook_event_name":"UserPromptSubmit","turn_id":"turn","prompt":"please continue"}),
        );
        append(
            &store,
            9,
            "a",
            json!({"hook_event_name":"SessionStart","source":"compact"}),
        );
        let events = store.read_new_events().unwrap();
        assert!(events.iter().all(|e| e.detail["input_pending"] == true));
        assert_eq!(
            events[0].detail,
            json!({"hook_event_name":"UserPromptSubmit","input_pending":true})
        );

        let mut second = ask("call2", 1);
        second["tool_response"] = json!({"accepted":true});
        append(&store, 10, "a", second);
        append(&store, 11, "a", reply("call1", 1));
        append(&store, 12, "a", reply("call2", 0));
        append(&store, 13, "a", tool());
        let events = store.read_new_events().unwrap();
        assert_eq!(events[0].event_type, "user.input.required");
        assert_eq!(events[1].detail["input_pending"], true);
        assert_eq!(events[2].event_type, "agent.thinking");
        assert_eq!(
            events[2].detail,
            json!({"hook_event_name":"UserPromptSubmit"})
        );
        assert!(events[3].detail.get("input_pending").is_none());
    }

    #[test]
    fn distinguishes_sync_questions_from_approvals_and_failed_async_requests() {
        let dir = tempfile::tempdir().unwrap();
        let store = HookEventStore::new(dir.path()).unwrap();
        for (i, response) in [
            json!({"accepted":false}),
            json!("failed"),
            json!({"accepted":true,"is_error":true}),
        ]
        .into_iter()
        .enumerate()
        {
            let mut failed = ask("bad", 1);
            failed["tool_response"] = response;
            append(&store, i as i64, "t", failed);
        }
        let mut child = ask("child", 1);
        child["agent_id"] = "subagent".into();
        append(&store, 3, "t", child);
        append(
            &store,
            4,
            "t",
            json!({"hook_event_name":"PermissionRequest","tool_name":"Bash"}),
        );
        append(
            &store,
            5,
            "t",
            json!({"hook_event_name":"PreToolUse","tool_name":SYNC}),
        );
        append(&store, 6, "t", tool());
        append(
            &store,
            7,
            "t",
            json!({"hook_event_name":"PostToolUse","tool_name":SYNC}),
        );
        let events = store.read_new_events().unwrap();
        assert_eq!(
            events
                .iter()
                .map(|event| event.event_type.as_str())
                .collect::<Vec<_>>(),
            [
                "tool.completed",
                "tool.completed",
                "tool.failed",
                "tool.completed",
                "approval.required",
                "user.input.required",
                "tool.started",
                "tool.completed"
            ]
        );
        assert_eq!(events[6].detail["input_pending"], true);
        assert!(events[7].detail.get("input_pending").is_none());
    }

    #[test]
    fn follows_new_rollout_questions_only_when_hooks_are_missing() {
        let dir = tempfile::tempdir().unwrap();
        let store = HookEventStore::new(dir.path()).unwrap();
        let path = dir.path().join("main.jsonl");
        let mut file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&path)
            .unwrap();
        let mut record = |payload: Value| {
            writeln!(file,"{}",json!({"type":"response_item","timestamp":"2026-12-10T12:00:00.000Z","payload":payload})).unwrap();
        };
        let call = json!({"type":"function_call","name":ASYNC,"call_id":"req",
            "arguments":json!({"questions":[{},{}]}).to_string()});
        let output =
            json!({"type":"function_call_output","call_id":"req","output":"{\"accepted\":true}"});
        let answer = |index| {
            json!({"type":"message","role":"user",
            "content":[{"type":"input_text","text":reply("req",index)["prompt"]}]})
        };
        record(call.clone());
        record(output.clone());
        store
            .watch_codex_rollout("t", "main", path.clone())
            .unwrap();
        assert!(store.read_new_events().unwrap().is_empty());
        record(call.clone());
        assert!(store.read_new_events().unwrap().is_empty());
        record(output.clone());
        record(answer(0));
        record(answer(1));
        let events = store.read_new_events().unwrap();
        assert_eq!(events.len(), 3);
        assert_eq!(events[0].event_type, "user.input.required");
        assert_eq!(events[0].detail, json!({"source":"codex-rollout"}));
        assert_eq!(events[1].detail["input_pending"], true);
        assert_eq!(events[2].event_type, "agent.thinking");
        assert!(events[2].detail.get("input_pending").is_none());
        assert_ne!(events[1].event_key, events[2].event_key);
        record(json!({"type":"function_call","name":SYNC,"call_id":"sync"}));
        record(json!({"type":"function_call_output","call_id":"sync","output":"private answer"}));
        let events = store.read_new_events().unwrap();
        assert_eq!(events[0].event_type, "user.input.required");
        assert_eq!(events[1].event_type, "agent.thinking");
        append(&store, 1, "t", ask("req", 2));
        record(call);
        record(output);
        let events = store.read_new_events().unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].detail["hook_event_name"], "PostToolUse");
    }

    #[test]
    fn ignores_a_side_thread_answer_and_a_late_stop_from_an_earlier_poll() {
        let dir = tempfile::tempdir().unwrap();
        let store = HookEventStore::new(dir.path()).unwrap();
        append(&store, 10, "t", ask("call", 1));
        assert_eq!(
            store.read_new_events().unwrap()[0].event_type,
            "user.input.required"
        );
        let mut other = reply("call", 0);
        other["session_id"] = "side".into();
        append(
            &store,
            9,
            "t",
            json!({"hook_event_name":"Stop","session_id":"main"}),
        );
        append(&store, 11, "t", other);
        append(
            &store,
            12,
            "t",
            json!({"hook_event_name":"Interrupt","agent_id":"child","session_id":"main"}),
        );
        append(&store, 13, "t", ask("call", 1));
        append(&store, 14, "t", tool());
        append(
            &store,
            15,
            "t",
            json!({"hook_event_name":"PermissionRequest","agent_id":"child","tool_name":"Bash"}),
        );
        append(&store, 16, "t", reply("call", 0));
        let events = store.read_new_events().unwrap();
        assert!(events[1].native_session_id.is_none());
        assert_eq!(events[1].detail["input_pending"], true);
        assert_eq!(events[2].event_type, "agent.notification");
        assert_ne!(events[3].event_type, "user.input.required");
        assert_eq!(events[4].detail["input_pending"], true);
        assert_eq!(events[5].event_type, "approval.required");
        assert!(events[6].detail.get("input_pending").is_none());
    }

    #[test]
    fn clears_pending_questions_when_a_turn_or_launch_ends() {
        let dir = tempfile::tempdir().unwrap();
        let store = HookEventStore::new(dir.path()).unwrap();
        for boundary in [
            json!({"hook_event_name":"Stop"}),
            json!({"hook_event_name":"Interrupt"}),
            json!({"hook_event_name":"SessionEnd"}),
            json!({"hook_event_name":"UserPromptSubmit","turn_id":"another"}),
            json!({"hook_event_name":"SessionStart","runtime_revision":4}),
        ] {
            append(&store, 1, "t", ask("call", 1));
            append(&store, 2, "t", boundary);
            append(&store, 3, "t", tool());
            assert!(store.read_new_events().unwrap()[2]
                .detail
                .get("input_pending")
                .is_none());
        }
        append(&store, 4, "t", ask("call", 1));
        append(
            &store,
            5,
            "t",
            json!({"hook_event_name":"Interrupt","runtime_revision":2}),
        );
        append(&store, 6, "t", tool());
        assert_eq!(
            store.read_new_events().unwrap()[2].detail["input_pending"],
            true
        );
        store.forget_codex_rollout("t");
        append(&store, 7, "t", tool());
        assert!(store.read_new_events().unwrap()[0]
            .detail
            .get("input_pending")
            .is_none());
    }
}
