use super::{
    events::{Notice, Tracker},
    now, password, template, transport, Binding, Delivery, Preferences,
};
use crate::{
    commands::hooks::sync_agent_events,
    database::WorkspaceDatabase,
    pty::{mail::MailTerminal, PtyManager},
    remote::{mail_links::Target, RemoteAccessManager, RemoteEventHub},
    runtime::{async_runtime, AppHandle},
    third_party_notifications::ensure_enabled,
};
use std::{
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
#[cfg(feature = "desktop")]
use tauri::Manager;
use tokio::sync::{mpsc, oneshot};

struct Job {
    notice: Notice,
    terminal: Option<MailTerminal>,
    queued: Instant,
}
struct Active {
    tracker: Tracker,
    preferences: Preferences,
    jobs: mpsc::Sender<Job>,
    // Dropping this sender stops the spool reader and the delivery queue.
    _stop: oneshot::Sender<()>,
}

#[derive(Default)]
pub(crate) struct Observer {
    pub(super) edits: tokio::sync::Mutex<()>,
    active: Mutex<Option<Active>>,
    last: Mutex<Option<Delivery>>,
}

impl Observer {
    pub(super) fn report(&self) -> Option<Delivery> {
        self.last.lock().ok()?.clone()
    }
    pub(super) fn clear_report(&self) {
        if let Ok(mut last) = self.last.lock() {
            *last = None;
        }
    }
    pub(super) fn record(&self, test: bool, linked: bool, error: Option<String>) {
        if let Ok(mut last) = self.last.lock() {
            *last = Some(Delivery {
                at: now(),
                test,
                linked,
                error,
            });
        }
    }
    pub(super) fn update_preferences(&self, preferences: Preferences) -> bool {
        let Ok(mut active) = self.active.lock() else {
            return false;
        };
        let Some(active) = active.as_mut() else {
            return false;
        };
        active.preferences = preferences;
        true
    }
    fn preferences(&self) -> Option<Preferences> {
        self.active
            .lock()
            .ok()?
            .as_ref()
            .map(|active| active.preferences)
    }
    pub(crate) fn stop(&self) {
        self.active.lock().unwrap_or_else(|e| e.into_inner()).take();
    }
    pub(super) fn start(&self, app: &AppHandle, binding: Binding) -> Result<(), ()> {
        let mut active = self.active.lock().map_err(|_| ())?;
        let database = app.state::<WorkspaceDatabase>();
        let since = now();
        let tracker = Tracker::baseline(
            &database.list().map_err(|_| ())?,
            &database.list_todo_snapshots().map_err(|_| ())?,
            since,
        );
        let (jobs, receiver) = mpsc::channel(64);
        let (stop, cancelled) = oneshot::channel();
        *active = Some(Active {
            tracker,
            preferences: binding.preferences,
            jobs,
            _stop: stop,
        });
        let app = app.clone();
        async_runtime::spawn(async move {
            tokio::select! {
                biased;
                _ = cancelled => {},
                _ = pump(&app) => {},
                _ = deliver(&app,binding,receiver) => {},
            }
        });
        Ok(())
    }

    pub(crate) fn observe(
        &self,
        app: Option<&AppHandle>,
        collect: impl FnOnce(&mut Tracker) -> Vec<Notice>,
    ) {
        let Ok(mut active) = self.active.lock() else {
            return;
        };
        let Some(active) = active.as_mut() else {
            return;
        };
        for notice in collect(&mut active.tracker) {
            if !active.preferences.accepts(notice.kind) {
                continue;
            }
            let terminal = if active.preferences.include_link {
                app.and_then(|app| {
                    notice
                        .terminal_id
                        .as_deref()
                        .and_then(|id| app.state::<PtyManager>().mail_terminal(id))
                })
            } else {
                None
            };
            if active
                .jobs
                .try_send(Job {
                    notice,
                    terminal,
                    queued: Instant::now(),
                })
                .is_err()
            {
                self.record(false, false, Some("queue_full".into()));
            }
        }
    }
}

/// Hooks write to a local spool even when no workbench is open. Use the very
/// same cursor, persistence and broadcast path as the desktop/browser poller.
async fn pump(app: &AppHandle) {
    loop {
        tokio::time::sleep(Duration::from_millis(1600)).await;
        let handle = app.clone();
        let result = tokio::task::spawn_blocking(move || {
            sync_agent_events(
                handle.clone(),
                handle.state(),
                handle.state(),
                handle.state(),
            )
        })
        .await;
        if !matches!(result, Ok(Ok(_))) {
            app.state::<Arc<RemoteEventHub>>().email.record(
                false,
                false,
                Some("events_failed".into()),
            );
        }
    }
}

async fn deliver(app: &AppHandle, binding: Binding, mut receiver: mpsc::Receiver<Job>) {
    while let Some(job) = receiver.recv().await {
        if receiver.is_closed() {
            break;
        }
        let remote = app.state::<Arc<RemoteAccessManager>>();
        let hub = app.state::<Arc<RemoteEventHub>>();
        if job.queued.elapsed() > Duration::from_secs(120) {
            hub.email.record(false, false, Some("queue_full".into()));
            continue;
        }
        let secret = match password(app, &binding).await {
            Ok(secret) => secret,
            Err(e) => {
                hub.email.record(false, false, Some(e));
                continue;
            }
        };
        if ensure_enabled(&app.state::<WorkspaceDatabase>()).is_err() {
            continue;
        }
        let Some(preferences) = hub.email.preferences() else {
            break;
        };
        if receiver.is_closed() {
            break;
        }
        let notice = job.notice;
        if !preferences.accepts(notice.kind) {
            continue;
        }
        let link = match job.terminal {
            Some(terminal) => {
                remote
                    .mail_link(Target {
                        terminal,
                        workspace: template::label(&notice.workspace),
                        name: template::label(&notice.name),
                        agent: template::label(&notice.agent),
                    })
                    .await
            }
            None => None,
        };
        // Cancellation and issuing the link run on different worker threads.
        // If pause or rebind won the race, make sure a just-issued link also dies.
        if receiver.is_closed() {
            if let Some(link) = &link {
                remote.revoke_mail_link(link);
            }
            break;
        }
        let content = template::render(
            Some(&notice),
            link.as_ref(),
            preferences.english,
            preferences.include_link,
        );
        // A lost response after DATA might mean the server already accepted the
        // message. Report the failure instead of retrying and sending duplicates.
        let result = transport::send(&binding.profile, secret, content).await;
        if let (Err(_), Some(link)) = (&result, &link) {
            remote.revoke_mail_link(link);
        }
        if !receiver.is_closed() {
            hub.email
                .record(false, result.is_ok() && link.is_some(), result.err());
        }
    }
}
