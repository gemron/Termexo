//! Optional, host-owned mail notifications. No mail credential goes into the
//! workspace database, the client-visible settings, a log or a delivery report.
mod events;
mod template;
#[cfg(test)]
mod tests;
mod transport;
mod worker;

use crate::{
    config::CredentialStore,
    database::WorkspaceDatabase,
    remote::{RemoteAccessManager, RemoteEventHub},
    runtime::AppHandle,
    third_party_notifications::{self, content::NotificationKind as Kind},
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    sync::Arc,
    time::{SystemTime, UNIX_EPOCH},
};
#[cfg(feature = "desktop")]
use tauri::Manager;
pub(crate) use worker::Observer;

const KEY: &str = "email-notifications.v1";
const STORAGE: &str = "storage_failed";
const CREDENTIAL: &str = "credential_unavailable";

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Security {
    Tls,
    Starttls,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Profile {
    email: String,
    #[serde(default)]
    recipient: String,
    #[serde(default)]
    username: String,
    host: String,
    port: u16,
    security: Security,
}

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields, rename_all = "camelCase")]
pub struct Preferences {
    enabled: bool,
    input: bool,
    approval: bool,
    errors: bool,
    completed: bool,
    include_link: bool,
    english: bool,
}

impl Default for Preferences {
    fn default() -> Self {
        Self {
            enabled: true,
            input: true,
            approval: true,
            errors: true,
            completed: false,
            include_link: true,
            english: false,
        }
    }
}
impl Preferences {
    fn validate(&self) -> Result<(), String> {
        if self.enabled && !(self.input || self.approval || self.errors || self.completed) {
            return Err("no_events".into());
        }
        Ok(())
    }
    fn accepts(self, kind: Kind) -> bool {
        self.enabled
            && match kind {
                Kind::Input => self.input,
                Kind::Approval => self.approval,
                Kind::Error => self.errors,
                Kind::Completed => self.completed,
            }
    }
}

#[derive(Clone, Serialize, Deserialize)]
struct Binding {
    profile: Profile,
    preferences: Preferences,
    id: String,
}
impl Binding {
    // Bind the private store entry to every delivery field. Replacing SMTP
    // endpoints or recipients in an imported DB cannot redirect a saved secret.
    fn key(&self) -> String {
        let mut hash = Sha256::new();
        hash.update(self.id.as_bytes());
        hash.update(serde_json::to_vec(&self.profile).expect("profile serializes"));
        format!("email-smtp-{:x}", hash.finalize())
    }
    fn read(database: &WorkspaceDatabase) -> Result<Option<Self>, String> {
        database
            .read_app_setting(KEY)
            .map_err(|_| STORAGE)?
            .map(|s| serde_json::from_str::<Option<Self>>(&s).map_err(|_| STORAGE.to_owned()))
            .transpose()
            .map(Option::flatten)
    }
    fn persist(database: &WorkspaceDatabase, value: Option<&Self>) -> Result<(), String> {
        database
            .write_app_setting(KEY, &serde_json::to_string(&value).map_err(|_| STORAGE)?)
            .map_err(|_| STORAGE.into())
    }
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    Read,
    Bind {
        profile: Profile,
        secret: String,
        preferences: Preferences,
    },
    Update {
        preferences: Preferences,
    },
    Test,
    Unbind,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Delivery {
    at: i64,
    error: Option<String>,
    test: bool,
    linked: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    profile: Option<Profile>,
    preferences: Preferences,
    master_enabled: bool,
    origin: Option<String>,
    last: Option<Delivery>,
}

async fn private<T: Send + 'static>(
    app: &AppHandle,
    f: impl FnOnce(&CredentialStore) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let handle = app.clone();
    tokio::task::spawn_blocking(move || f(&handle.state::<CredentialStore>()))
        .await
        .map_err(|_| CREDENTIAL.to_owned())?
}
async fn password(app: &AppHandle, binding: &Binding) -> Result<String, String> {
    let key = binding.key();
    private(app, move |store| {
        store.get(&key).map_err(|_| CREDENTIAL.into())
    })
    .await
}
async fn delete(app: &AppHandle, binding: &Binding) -> Result<(), String> {
    let key = binding.key();
    private(app, move |store| {
        store.delete(&key);
        if store.contains(&key).map_err(|_| CREDENTIAL.to_owned())? {
            return Err(CREDENTIAL.into());
        }
        Ok(())
    })
    .await
}

async fn test(profile: &Profile, secret: String, preferences: Preferences) -> Result<(), String> {
    transport::send(
        profile,
        secret,
        template::render(None, None, preferences.english, preferences.include_link),
    )
    .await
}

#[crate::runtime::command]
pub async fn email_notifications(app: AppHandle, request: Request) -> Result<Status, String> {
    let hub = app.state::<Arc<RemoteEventHub>>();
    let observer = &hub.email;
    let _guard = observer.edits.try_lock().map_err(|_| "busy")?;
    let database = app.state::<WorkspaceDatabase>();
    let remote = app.state::<Arc<RemoteAccessManager>>();
    let mut binding = Binding::read(&database)?;
    let master = || third_party_notifications::ensure_enabled(&database).map_err(|_| "paused");
    match request {
        Request::Read => {}
        Request::Bind {
            profile,
            secret,
            mut preferences,
        } => {
            master()?;
            let profile = transport::validate(profile)?;
            preferences.enabled = true;
            preferences.validate()?;
            if secret.trim().is_empty()
                || secret.len() > 1024
                || secret.chars().any(char::is_control)
            {
                return Err("invalid_secret".into());
            }
            // Test the supplied credentials first. A typo never replaces a working binding.
            test(&profile, secret.clone(), preferences).await?;
            master()?;
            let next = Binding {
                profile,
                preferences,
                id: crate::remote::token::generate_token().map_err(|_| STORAGE)?,
            };
            let key = next.key();
            private(&app, move |store| {
                store.set(&key, &secret).map_err(|_| CREDENTIAL.to_owned())
            })
            .await?;
            if let Err(e) = Binding::persist(&database, Some(&next)) {
                let _ = delete(&app, &next).await;
                return Err(e);
            }
            let previous = binding.replace(next);
            refresh(&app);
            observer.record(true, false, None);
            if let Some(old) = previous {
                if delete(&app, &old).await.is_err() {
                    tracing::warn!("unable to remove previous mail credential");
                }
            }
        }
        Request::Test => {
            master()?;
            let saved = binding.as_ref().ok_or("not_bound")?;
            let secret = password(&app, saved).await?;
            let result = test(&saved.profile, secret, saved.preferences).await;
            observer.record(true, false, result.as_ref().err().cloned());
            result?;
        }
        Request::Update { preferences } => {
            preferences.validate()?;
            let saved = binding.as_mut().ok_or("not_bound")?;
            let previous = saved.preferences;
            saved.preferences = preferences;
            Binding::persist(&database, Some(saved))?;
            // Editing event choices should not interrupt an open reply or
            // replay a backlog. Changes to access still tear down all leases.
            if !preferences.enabled
                || !previous.enabled
                || preferences.include_link != previous.include_link
                || master().is_err()
                || !observer.update_preferences(preferences)
            {
                refresh(&app);
            }
        }
        Request::Unbind => {
            if let Some(old) = binding.as_mut() {
                old.preferences.enabled = false;
                Binding::persist(&database, Some(old))?;
                refresh(&app);
                delete(&app, old).await?;
                Binding::persist(&database, None)?;
                binding = None;
                observer.clear_report();
            }
        }
    }
    Ok(Status {
        preferences: binding.as_ref().map(|b| b.preferences).unwrap_or_default(),
        profile: binding.map(|b| b.profile),
        master_enabled: master().is_ok(),
        origin: remote.mail_origin().await,
        last: observer.report(),
    })
}

pub(crate) fn refresh(app: &AppHandle) {
    let hub = app.state::<Arc<RemoteEventHub>>();
    let database = app.state::<WorkspaceDatabase>();
    hub.email.stop();
    app.state::<Arc<RemoteAccessManager>>().revoke_mail_links();
    if third_party_notifications::ensure_enabled(&database).is_err() {
        return;
    }
    match Binding::read(&database) {
        Ok(Some(binding)) if binding.preferences.enabled => {
            if hub.email.start(app, binding).is_err() {
                hub.email.record(false, false, Some(STORAGE.into()));
            }
        }
        _ => {}
    }
}
