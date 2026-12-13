//! Native HTTP fetch. Lets tools and connectors call third-party APIs without
//! the browser CORS wall (Slack, GitHub, etc. block direct browser calls).
//! Runs blocking on a worker thread via the Tauri async runtime.

use std::collections::HashMap;
use std::io::Read;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Serialize;

/// One use, for exactly the operation the renderer approved. This prevents
/// accidental replay and mix-ups. The renderer is still a trusted component.
#[derive(serde::Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Action {
    Shell {
        command: String,
        cwd: Option<String>,
    },
    Http {
        method: String,
        url: String,
        body: Option<String>,
    },
}

const APPROVAL_TTL: Duration = Duration::from_secs(60);
const MAX_PENDING_APPROVALS: usize = 256;
type Approvals = Mutex<HashMap<String, (Instant, Action)>>;
fn approvals() -> &'static Approvals {
    static APPROVALS: std::sync::OnceLock<Approvals> = std::sync::OnceLock::new();
    APPROVALS.get_or_init(|| Mutex::new(HashMap::new()))
}

#[tauri::command]
pub fn approval_token(action: Action) -> Result<String, String> {
    let mut random = [0u8; 32];
    getrandom::fill(&mut random).map_err(|_| "Cannot create approval token.")?;
    use base64::Engine;
    let token = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(random);
    let mut map = approvals().lock().map_err(|_| "Approvals unavailable.")?;
    map.retain(|_, (at, _)| at.elapsed() < APPROVAL_TTL);
    if map.len() >= MAX_PENDING_APPROVALS {
        return Err("Too many pending approvals.".into());
    }
    map.insert(token.clone(), (Instant::now(), action));
    Ok(token)
}

pub fn execution_allowed(token: Option<&str>, action: Action) -> bool {
    token
        .and_then(|key| approvals().lock().ok()?.remove(key))
        .is_some_and(|(at, approved)| at.elapsed() < APPROVAL_TTL && approved == action)
}

/// Loopback and private ranges. An agent has no business reaching a router's
/// admin page, a local dev server or cloud metadata through `http_request`.
fn is_private_host(host: &str) -> bool {
    let host = host
        .trim_end_matches('.')
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_ascii_lowercase();
    if host == "localhost" || host.ends_with(".localhost") || host.ends_with(".local") {
        return true;
    }
    let Ok(ip) = host.parse::<std::net::IpAddr>() else {
        return false;
    };
    match ip {
        std::net::IpAddr::V4(v4) => {
            let [a, b, ..] = v4.octets();
            v4.is_multicast()
                || v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_broadcast()
                || a == 0
                || (a == 100 && (64..128).contains(&b))
        }
        std::net::IpAddr::V6(v6) => {
            v6.to_ipv4_mapped().is_some_and(|v| is_private_host(&v.to_string()))
                || v6.is_loopback()
                || v6.is_multicast()
                || v6.is_unspecified()
                || (v6.segments()[0] & 0xfe00) == 0xfc00
                || (v6.segments()[0] & 0xffc0) == 0xfe80
        }
    }
}

/// The destination policy: a public http(s) URL only.
fn check_destination(url: &str) -> Result<(), String> {
    let parsed = tauri::Url::parse(url).map_err(|_| "Only absolute http(s) URLs are allowed.")?;
    if !matches!(parsed.scheme(), "http" | "https") || !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("Only http(s) URLs without embedded credentials are allowed.".into());
    }
    let host = parsed.host_str().ok_or("The URL has no host.")?;
    if is_private_host(host) {
        return Err(format!(
            "Blocked: {host} is a local or private address. The agent may only reach public hosts."
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refuses_private_and_loopback_destinations() {
        for url in [
            "http://localhost:3000/x",
            "http://127.0.0.1/",
            "http://10.1.2.3/admin",
            "http://192.168.0.1/",
            "http://169.254.169.254/latest/meta-data/",
            "http://[::1]/",
            "http://printer.local/",
        ] {
            assert!(check_destination(url).is_err(), "{url} should be blocked");
        }
    }

    #[test]
    fn allows_public_https_and_refuses_other_schemes() {
        assert!(check_destination("https://api.github.com/repos").is_ok());
        assert!(check_destination("http://example.com:8080/a?b=1").is_ok());
        assert!(check_destination("file:///etc/passwd").is_err());
        assert!(check_destination("ftp://example.com/x").is_err());
        assert!(check_destination("/relative/path").is_err());
    }

    #[test]
    fn an_approval_token_is_spent_once_and_only_once() {
        let action = || Action::Shell {
            command: "example".into(),
            cwd: None,
        };
        let token = approval_token(action()).unwrap();
        assert!(execution_allowed(Some(&token), action()));
        assert!(!execution_allowed(Some(&token), action()));
        assert!(!execution_allowed(None, action()));
        let token = approval_token(action()).unwrap();
        assert!(!execution_allowed(
            Some(&token),
            Action::Http {
                method: "POST".into(),
                url: "https://example.org".into(),
                body: None
            }
        ));
        assert!(!execution_allowed(Some(&token), action()));
    }
}

#[derive(Serialize)]
pub struct HttpResponse {
    pub status: u16,
    pub ok: bool,
    pub body: String,
}

#[tauri::command]
pub async fn http_fetch(
    method: String,
    url: String,
    headers: HashMap<String, String>,
    body: Option<String>,
    follow_redirects: Option<bool>,
    approval: Option<String>,
) -> Result<HttpResponse, String> {
    // Two independent checks, both native: the URL must be a public host, and a
    // state-changing method must carry a token the approval dialog minted.
    check_destination(&url)?;
    let method = method.to_ascii_uppercase();
    if !matches!(method.as_str(), "GET" | "HEAD")
        && !execution_allowed(
            approval.as_deref(),
            Action::Http {
                method: method.clone(),
                url: url.clone(),
                body: body.clone(),
            },
        )
    {
        return Err(format!(
            "A {method} request needs approval: it changes something at {url}."
        ));
    }
    tauri::async_runtime::spawn_blocking(move || {
        let mut builder = ureq::AgentBuilder::new()
            .timeout(Duration::from_secs(45))
            .resolver(|address: &str| {
                use std::net::ToSocketAddrs;
                let public: Vec<_> = address
                    .to_socket_addrs()?
                    .filter(|a| !is_private_host(&a.ip().to_string()))
                    .collect();
                if public.is_empty() {
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::PermissionDenied,
                        "Only public hosts are allowed.",
                    ));
                }
                Ok(public)
            });
        if follow_redirects == Some(false) {
            builder = builder.redirects(0);
        }
        let agent = builder.build();
        let mut req = agent.request(&method, &url);
        for (k, v) in &headers {
            req = req.set(k, v);
        }
        let result = match body {
            Some(b) if !b.is_empty() => req.send_string(&b),
            _ => req.call(),
        };

        // ureq returns Err for non-2xx; capture the response either way.
        let (status, reader) = match result {
            Ok(resp) => (resp.status(), resp.into_reader()),
            Err(ureq::Error::Status(code, resp)) => (code, resp.into_reader()),
            Err(e) => return Err(format!("request failed: {e}")),
        };
        // Bytes, then lossy decode: read_to_string fails outright on one
        // invalid UTF-8 byte, which used to return an empty body as success.
        let mut bytes = Vec::new();
        reader
            .take(2_000_000)
            .read_to_end(&mut bytes)
            .map_err(|e| format!("reading response failed: {e}"))?;
        Ok(HttpResponse {
            status,
            ok: (200..300).contains(&status),
            body: String::from_utf8_lossy(&bytes).into_owned(),
        })
    })
    .await
    .map_err(|e| e.to_string())?
}
