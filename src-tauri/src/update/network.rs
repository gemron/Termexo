use std::collections::HashMap;

use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine as _};
use reqwest::{header::HeaderValue, ClientBuilder, NoProxy, Proxy};
use url::Url;

use crate::config::NetworkProfile;

/// Update requests reuse the enabled global profile without changing the process environment.
#[derive(Clone, Default)]
pub(crate) struct UpdateNetwork {
    pub npm_registry: Option<String>,
    environment: HashMap<String, String>,
    proxy_username: Option<String>,
    proxy_password: Option<String>,
}

impl UpdateNetwork {
    pub fn from_profile(
        profile: Option<&NetworkProfile>,
        password: Option<&str>,
        use_registry: bool,
    ) -> Result<Self, String> {
        let environment = profile
            .map(|profile| crate::network::profile_environment(profile, password))
            .transpose()?
            .unwrap_or_default();
        let npm_registry = environment
            .get("NPM_CONFIG_REGISTRY")
            .filter(|_| use_registry)
            .map(|registry| package_endpoint(registry))
            .transpose()?;
        let enabled = profile.is_some_and(|profile| profile.enabled);
        let proxy_username = enabled
            .then(|| {
                profile
                    .and_then(|profile| profile.proxy_username.as_deref())
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .map(str::to_owned)
            })
            .flatten();
        let proxy_password = enabled
            .then(|| {
                password
                    .filter(|value| !value.is_empty())
                    .map(str::to_owned)
            })
            .flatten();
        Ok(Self {
            npm_registry,
            environment,
            proxy_username,
            proxy_password,
        })
    }

    /// Only fall back to a proxy that the user explicitly set for the same scheme.
    pub fn npm_proxy_fallback(&self) -> Option<Self> {
        let npm_http = self.environment.get("NPM_CONFIG_PROXY");
        let npm_https = self.environment.get("NPM_CONFIG_HTTPS_PROXY").or(npm_http);
        let mut fallback = self.clone();
        let mut changed = false;
        for (key, npm_proxy, general_key) in [
            ("NPM_CONFIG_PROXY", npm_http, "HTTP_PROXY"),
            ("NPM_CONFIG_HTTPS_PROXY", npm_https, "HTTPS_PROXY"),
        ] {
            if let Some(npm_proxy) = npm_proxy {
                let general_proxy = self
                    .environment
                    .get(general_key)
                    .or_else(|| self.environment.get("ALL_PROXY"))
                    .unwrap_or(npm_proxy);
                changed |= general_proxy != npm_proxy;
                // Keep the original HTTPS route if it inherited npm's HTTP proxy and no
                // general HTTPS proxy is configured.
                fallback
                    .environment
                    .insert(key.into(), general_proxy.clone());
            }
        }
        changed.then_some(fallback)
    }

    pub fn configure(
        &self,
        mut builder: ClientBuilder,
        npm: bool,
    ) -> Result<ClientBuilder, String> {
        let bypass = self
            .environment
            .get("NPM_CONFIG_NOPROXY")
            .or_else(|| self.environment.get("NO_PROXY"));
        let bypass = bypass
            .and_then(|value| NoProxy::from_string(value))
            .or_else(NoProxy::from_env);
        let http_auth_header = self.proxy_username.as_deref().and_then(|username| {
            let credentials = format!(
                "{username}:{}",
                self.proxy_password.as_deref().unwrap_or_default()
            );
            let encoded = format!("Basic {}", BASE64_STANDARD.encode(credentials.as_bytes()));
            HeaderValue::from_str(&encoded).ok()
        });
        for (https, keys) in [
            (false, ["NPM_CONFIG_PROXY", "HTTP_PROXY", "ALL_PROXY"]),
            (true, ["NPM_CONFIG_HTTPS_PROXY", "HTTPS_PROXY", "ALL_PROXY"]),
        ] {
            let npm_fallback = (npm && https)
                .then(|| self.environment.get("NPM_CONFIG_PROXY"))
                .flatten();
            let value = npm
                .then(|| self.environment.get(keys[0]))
                .flatten()
                .or(npm_fallback)
                .or_else(|| self.environment.get(keys[1]))
                .or_else(|| self.environment.get(keys[2]));
            if let Some(value) = value {
                let proxy = build_proxy(value, https, http_auth_header.as_ref())?;
                builder = builder.proxy(proxy.no_proxy(bypass.clone()));
            }
        }
        // Enterprise CA bundles apply to corporate MITM proxies for both GitHub and npm traffic.
        if let Some(path) = self.environment.get("NPM_CONFIG_CAFILE") {
            let pem = std::fs::read(path)
                .map_err(|_| "无法读取代理配置中的 npm CA 证书文件。".to_owned())?;
            let certificates = reqwest::Certificate::from_pem_bundle(&pem)
                .map_err(|_| "代理配置中的 npm CA 证书格式无效。".to_owned())?;
            builder = builder.tls_certs_merge(certificates);
        }
        if npm {
            // Allow HTTP only when the user explicitly configured a private npm registry
            // (private registries behind reverse proxies often emit http:// tarball URLs).
            let allow_http = self.npm_registry.is_some();
            builder = builder.https_only(!allow_http);
            if self
                .environment
                .get("NPM_CONFIG_STRICT_SSL")
                .map(String::as_str)
                == Some("false")
            {
                builder = builder.tls_danger_accept_invalid_certs(true);
            }
        }
        Ok(builder)
    }
}

fn build_proxy(
    value: &str,
    https: bool,
    http_auth_header: Option<&HeaderValue>,
) -> Result<Proxy, String> {
    let mut parsed = Url::parse(value).map_err(|_| "更新代理地址无效。".to_owned())?;
    let is_http_proxy = matches!(parsed.scheme(), "http" | "https");
    // For HTTP(S) proxies, strip embedded userinfo from the URI and supply Proxy-Authorization
    // directly so special characters in passwords never fail http::Uri authority parsing.
    let target = if is_http_proxy && http_auth_header.is_some() {
        let _ = parsed.set_username("");
        let _ = parsed.set_password(None);
        parsed.to_string()
    } else {
        value.to_owned()
    };
    let mut proxy = if https {
        Proxy::https(target)
    } else {
        Proxy::http(target)
    }
    .map_err(|_| "更新代理地址无效。".to_owned())?;
    if is_http_proxy {
        if let Some(auth) = http_auth_header {
            proxy = proxy.custom_http_auth(auth.clone());
        }
    }
    Ok(proxy)
}

fn package_endpoint(registry: &str) -> Result<String, String> {
    let mut url = Url::parse(registry).map_err(|_| "npm 镜像源地址无效。".to_owned())?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("npm 镜像源必须是没有账号密码、查询参数或片段的 HTTP(S) 地址。".into());
    }
    url.path_segments_mut()
        .map_err(|_| "npm 镜像源路径无效。".to_owned())?
        .pop_if_empty()
        .push("termexo");
    Ok(url.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn registry_preserves_private_repository_paths() {
        for registry in [
            "https://packages.example/repository/npm",
            "https://packages.example/repository/npm/",
        ] {
            assert_eq!(
                package_endpoint(registry).unwrap(),
                "https://packages.example/repository/npm/termexo"
            );
        }
        assert!(package_endpoint("https://user:secret@packages.example").is_err());
        assert!(package_endpoint("https://packages.example/?query=1").is_err());
        assert!(package_endpoint("file:///registry").is_err());
    }

    fn profile(registry: &str) -> NetworkProfile {
        serde_json::from_value(serde_json::json!({
            "id": "updates", "name": "Updates", "scope": "global",
            "enabled": true, "isDefault": true, "npmRegistry": registry,
            "npmStrictSsl": true, "hasCredential": false
        }))
        .unwrap()
    }

    #[test]
    fn disabled_profiles_and_official_source_do_not_override_the_registry() {
        let mut profile = profile("https://packages.example/");
        let network = UpdateNetwork::from_profile(Some(&profile), None, false).unwrap();
        assert!(network.npm_registry.is_none());
        profile.enabled = false;
        let network = UpdateNetwork::from_profile(Some(&profile), None, true).unwrap();
        assert!(network.npm_registry.is_none());
        assert!(network.environment.is_empty());
    }

    #[test]
    fn npm_fallback_retains_the_proxy_for_schemes_without_a_general_proxy() {
        let mut profile = profile("https://packages.example/");
        profile.npm_proxy = Some("http://npm-proxy.example:8080".into());
        let network = UpdateNetwork::from_profile(Some(&profile), None, true).unwrap();
        assert!(network.npm_proxy_fallback().is_none());

        profile.http_proxy = Some("http://general-proxy.example:8080".into());
        let network = UpdateNetwork::from_profile(Some(&profile), None, true).unwrap();
        let fallback = network.npm_proxy_fallback().unwrap();
        assert_eq!(
            fallback.environment["NPM_CONFIG_PROXY"],
            network.environment["HTTP_PROXY"]
        );
        assert_eq!(
            fallback.environment["NPM_CONFIG_HTTPS_PROXY"],
            network.environment["NPM_CONFIG_PROXY"]
        );
    }

    #[tokio::test]
    async fn npm_requests_use_the_npm_proxy_and_securely_loaded_password() {
        use axum::{http::HeaderMap, Router};

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let app = Router::new().fallback(|headers: HeaderMap| async move {
            assert_eq!(headers["proxy-authorization"], "Basic dXBkYXRlczpzZWNyZXQ=");
            "npm proxy reached"
        });
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let mut profile = profile("http://registry.invalid/");
        profile.http_proxy = Some("http://127.0.0.1:1".into());
        profile.npm_proxy = Some(format!("http://{address}"));
        profile.proxy_username = Some("updates".into());
        let network = UpdateNetwork::from_profile(Some(&profile), Some("secret"), true).unwrap();
        let client = network
            .configure(reqwest::Client::builder(), true)
            .unwrap()
            .build()
            .unwrap();
        let response = client
            .get("http://registry.invalid/termexo/latest")
            .send()
            .await
            .unwrap();
        assert_eq!(response.text().await.unwrap(), "npm proxy reached");
        server.abort();
    }

    #[tokio::test]
    async fn https_npm_requests_send_title_case_proxy_auth_for_special_passwords() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let expected_auth = format!(
            "Proxy-Authorization: Basic {}",
            BASE64_STANDARD.encode(b"updates:p@ss:w/rd#1")
        );
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut buffer = [0u8; 1024];
            let read = socket.read(&mut buffer).await.unwrap();
            let request = String::from_utf8_lossy(&buffer[..read]).into_owned();
            let _ = socket
                .write_all(b"HTTP/1.1 407 Proxy Authentication Required\r\n\r\n")
                .await;
            request
        });
        let mut profile = profile("https://registry.invalid/");
        profile.npm_https_proxy = Some(format!("http://{address}"));
        profile.proxy_username = Some("updates".into());
        let network =
            UpdateNetwork::from_profile(Some(&profile), Some("p@ss:w/rd#1"), true).unwrap();
        let client = network
            .configure(reqwest::Client::builder(), true)
            .unwrap()
            .build()
            .unwrap();
        let error = client
            .get("https://registry.invalid/termexo/latest")
            .header(reqwest::header::USER_AGENT, "Termexo-Updater")
            .send()
            .await
            .unwrap_err();
        assert!(error.is_connect() || error.is_request());
        let connect_request = server.await.unwrap();
        assert!(
            connect_request.contains(&expected_auth),
            "expected {expected_auth:?} in CONNECT request:\n{connect_request}"
        );
    }
}
