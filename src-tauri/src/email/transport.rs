use super::Profile;
use lettre::{
    message::{Mailbox, MultiPart},
    transport::smtp::{authentication::Credentials, Error},
    Address, AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor,
};
use std::time::Duration;

pub(super) struct Content {
    pub subject: String,
    pub plain: String,
    pub html: String,
}

pub(super) fn validate(mut profile: Profile) -> Result<Profile, String> {
    profile.email = profile.email.trim().to_string();
    profile.host = profile.host.trim().to_ascii_lowercase();
    profile.username = profile.username.trim().to_string();
    if profile.username.is_empty() {
        profile.username.clone_from(&profile.email);
    }
    profile.recipient = profile.recipient.trim().to_string();
    if profile.recipient.is_empty() {
        profile.recipient.clone_from(&profile.email);
    }
    for mail in [&profile.email, &profile.recipient] {
        if mail.len() > 254
            || mail.chars().any(char::is_control)
            || mail.parse::<Address>().is_err()
        {
            return Err("invalid_email".into());
        }
    }
    if profile.port == 0
        || profile.host.len() > 253
        || profile.host.split('.').any(|s| {
            s.is_empty()
                || s.len() > 63
                || s.starts_with('-')
                || s.ends_with('-')
                || !s.bytes().all(|b| b == b'-' || b.is_ascii_alphanumeric())
        })
        || profile.username.len() > 254
        || profile.username.chars().any(char::is_control)
    {
        return Err("invalid_smtp".into());
    }
    Ok(profile)
}

pub(super) fn message(profile: &Profile, content: Content) -> Result<Message, String> {
    Message::builder()
        .from(Mailbox::new(
            Some("Termexo".to_owned()),
            profile.email.parse().map_err(|_| "invalid_email")?,
        ))
        .to(Mailbox::new(
            None,
            profile.recipient.parse().map_err(|_| "invalid_email")?,
        ))
        .subject(content.subject)
        .multipart(MultiPart::alternative_plain_html(
            content.plain,
            content.html,
        ))
        .map_err(|_| "message_failed".into())
}

// SMTP responses sometimes repeat addresses, server policy details or credentials.
// Expose only actionable categories, never server text or the transport's Debug value.
fn reason(error: Error) -> String {
    let code = error.status().map(|c| c.to_string()).unwrap_or_default();
    if error.is_timeout() {
        "timeout"
    } else if error.is_tls() {
        "tls_failed"
    } else if matches!(code.as_str(), "530" | "534" | "535" | "538") {
        "auth_failed"
    } else if error.is_transient() {
        "smtp_busy"
    } else if error.is_permanent() {
        "smtp_refused"
    } else {
        "connection_failed"
    }
    .into()
}

pub(super) async fn send(
    profile: &Profile,
    secret: String,
    content: Content,
) -> Result<(), String> {
    let message = message(profile, content)?;
    let builder = match profile.security {
        super::Security::Tls => AsyncSmtpTransport::<Tokio1Executor>::relay(&profile.host),
        super::Security::Starttls => {
            AsyncSmtpTransport::<Tokio1Executor>::starttls_relay(&profile.host)
        }
    }
    .map_err(|_| "invalid_smtp")?;
    #[cfg(test)]
    let builder = match super::tests::local_tls(profile) {
        Some(tls) => builder.tls(tls),
        None => builder,
    };
    let smtp = builder
        .port(profile.port)
        .credentials(Credentials::new(profile.username.clone(), secret))
        .timeout(Some(Duration::from_secs(12)))
        .build();
    deliver(smtp, message).await
}

async fn deliver(smtp: AsyncSmtpTransport<Tokio1Executor>, message: Message) -> Result<(), String> {
    tokio::time::timeout(Duration::from_secs(25), smtp.send(message))
        .await
        .map_err(|_| "timeout")?
        .map_err(reason)?;
    Ok(())
}
