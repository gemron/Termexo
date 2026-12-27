//! Explicit public Issue import. This reader has no credentials, upload path,
//! arbitrary URL support or access to desktop MCP or remote clients.
use reqwest::{Client, StatusCode};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use std::time::Duration;

const BAD_URL: &str = "delivery.badUrl";
const BAD_DATA: &str = "delivery.invalid";
const NETWORK: &str = "delivery.network";
const LIMIT: usize = 2 * 1024 * 1024;

fn issue_path(input: &str) -> Result<String, &'static str> {
    let address = input
        .trim()
        .strip_prefix("https://github.com/")
        .ok_or(BAD_URL)?;
    let parts: Vec<_> = address.trim_end_matches('/').split('/').collect();
    let [owner, repo, "issues", number] = parts.as_slice() else {
        return Err(BAD_URL);
    };
    if ![owner, repo].iter().all(|s| {
        !s.is_empty()
            && s.len() <= 100
            && !matches!(**s, "." | "..")
            && s.bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'-' | b'_'))
    }) || owner.contains(['.', '_'])
        || number.starts_with('0')
        || !number.bytes().all(|c| c.is_ascii_digit())
        || number.parse::<u32>().is_err()
    {
        return Err(BAD_URL);
    }
    Ok(format!("{owner}/{repo}/issues/{number}"))
}

#[derive(Deserialize)]
struct Issue {
    title: String,
    body: Option<String>,
    state: String,
    updated_at: String,
    comments: u32,
    pull_request: Option<serde_json::Value>,
}
#[derive(Deserialize)]
struct Comment {
    id: u64,
    body: Option<String>,
    updated_at: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    url: String,
    title: String,
    body: String,
    state: String,
    updated_at: String,
    comments: Vec<Note>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Note {
    id: String,
    body: String,
    updated_at: String,
}

async fn get<T: DeserializeOwned>(
    client: &Client,
    url: String,
    budget: &mut usize,
) -> Result<T, &'static str> {
    let mut response = client
        .get(url)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|_| NETWORK)?;
    match response.status() {
        StatusCode::OK => {}
        StatusCode::NOT_FOUND => return Err("delivery.notFound"),
        StatusCode::FORBIDDEN | StatusCode::TOO_MANY_REQUESTS => return Err("delivery.limited"),
        _ => return Err(NETWORK),
    }
    if response
        .content_length()
        .is_some_and(|len| len > *budget as u64)
    {
        return Err("delivery.tooLarge");
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| NETWORK)? {
        *budget = budget.checked_sub(chunk.len()).ok_or("delivery.tooLarge")?;
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| BAD_DATA)
}

fn assemble(path: String, issue: Issue, comments: Vec<Comment>) -> Result<Snapshot, &'static str> {
    let mut ids = std::collections::HashSet::new();
    if issue.pull_request.is_some() {
        return Err(BAD_URL);
    }
    if issue.comments as usize != comments.len() || comments.iter().any(|c| !ids.insert(c.id)) {
        return Err("delivery.incomplete");
    }
    Ok(Snapshot {
        url: format!("https://github.com/{path}"),
        title: issue.title,
        body: issue.body.unwrap_or_default(),
        state: issue.state,
        updated_at: issue.updated_at,
        comments: comments
            .into_iter()
            .map(|c| Note {
                id: c.id.to_string(),
                body: c.body.unwrap_or_default(),
                updated_at: c.updated_at,
            })
            .collect(),
    })
}

#[tauri::command]
pub async fn read_public_issue(url: String) -> Result<Snapshot, String> {
    async fn load(url: String) -> Result<Snapshot, &'static str> {
        let path = issue_path(&url)?;
        let base = format!("https://api.github.com/repos/{path}");
        let client = Client::builder()
            .user_agent(concat!("Termexo/", env!("CARGO_PKG_VERSION")))
            .https_only(true)
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(6))
            .timeout(Duration::from_secs(12))
            .build()
            .map_err(|_| NETWORK)?;
        let mut budget = LIMIT;
        let issue: Issue = get(&client, base.clone(), &mut budget).await?;
        if issue.pull_request.is_some() {
            return Err(BAD_URL);
        }
        if issue.comments > 300 {
            return Err("delivery.tooLarge");
        }
        let mut comments = Vec::new();
        for page in 1..=issue.comments.div_ceil(100) {
            let mut next: Vec<Comment> = get(
                &client,
                format!("{base}/comments?per_page=100&page={page}"),
                &mut budget,
            )
            .await?;
            comments.append(&mut next);
        }
        assemble(path, issue, comments)
    }
    tokio::time::timeout(Duration::from_secs(35), load(url))
        .await
        .unwrap_or(Err(NETWORK))
        .map_err(str::to_owned)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn accepts_only_direct_public_issue_links() {
        assert_eq!(
            issue_path("https://github.com/gemron/Termexo/issues/68/").unwrap(),
            "gemron/Termexo/issues/68"
        );
        for bad in [
            "http://github.com/a/b/issues/1",
            "https://github.com@localhost/a/b/issues/1",
            "https://github.com/a/../issues/1",
            "https://github.com/a/b/issues/0",
            "https://github.com/a/b/issues/+1",
            "https://github.com/a/b/issues/1?other=2",
            "https://github.com/a/%2Fetc/issues/1",
            "https://github.com/a/b/pull/1",
            "https://github.com/a/b/issues/1#issuecomment-2",
        ] {
            assert!(issue_path(bad).is_err(), "{bad}");
        }
    }
    #[test]
    fn rejects_partial_duplicate_or_pull_request_snapshots() {
        let issue = || Issue {
            title: "Check".into(),
            state: "open".into(),
            body: None,
            comments: 2,
            updated_at: "now".into(),
            pull_request: None,
        };
        let note = |id| Comment {
            id,
            body: None,
            updated_at: "later".into(),
        };
        assert!(assemble("x".into(), issue(), vec![note(1)]).is_err());
        assert!(assemble("x".into(), issue(), vec![note(1), note(1)]).is_err());
        let mut pr = issue();
        pr.pull_request = Some(serde_json::json!({}));
        assert!(assemble("x".into(), pr, vec![note(1), note(2)]).is_err());
        let s = assemble("x".into(), issue(), vec![note(1), note(8_090_086_607)]).unwrap();
        assert_eq!(s.comments[1].id, "8090086607");
    }
}
