//! Native HTTP fetch. Lets tools and connectors call third-party APIs without
//! the browser CORS wall (Slack, GitHub, etc. block direct browser calls).
//! Runs blocking on a worker thread via the Tauri async runtime.

use std::collections::HashMap;
use std::io::Read;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Serialize;

/// One approval token is good for one command or request, for ten minutes:
/// long enough for a human to click Approve, short enough that a token left in
/// memory cannot be replayed a day later.
const APPROVAL_TTL: Duration = Duration::from_secs(10 * 60);
const MAX_PENDING_APPROVALS: usize = 256;

struct Approvals(Mutex<HashMap<String, Instant>>);

fn approvals() -> &'static Approvals {
    static APPROVALS: std::sync::OnceLock<Approvals> = std::sync::OnceLock::new();
    APPROVALS.get_or_init(|| Approvals(Mutex::new(HashMap::new())))
}

/// The frontend's approval dialog, armed with a token it will hand back on
/// execute. Without this handshake the native command cannot tell an approved
/// call from one a compromised page made up: the token is minted here, travels
/// to the dialog only, and is spent by the execution it authorises.
#[tauri::command]
pub fn approval_token() -> String {
    let token = uuid_like();
    let mut map = approvals().0.lock().unwrap();
    let now = Instant::now();
    map.retain(|_, at| now.duration_since(*at) < APPROVAL_TTL);
    if map.len() >= MAX_PENDING_APPROVALS {
        map.clear();
    }
    map.insert(token.clone(), now);
    token
}

/// True and spent if `token` was minted and is still fresh; false otherwise.
pub fn execution_allowed(token: Option<&str>) -> bool {
    let Some(token) = token else {
        return false;
    };
    let mut map = approvals().0.lock().unwrap();
    let spent = map.remove(token);
    spent.is_some_and(|at| at.elapsed() < APPROVAL_TTL)
}

fn uuid_like() -> String {
    // No uuid crate: a high-resolution clock read plus a process-local counter
    // is enough for a value that only has to be unguessable to the page itself.
    use std::sync::atomic::{AtomicU64, Ordering};
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0);
    let seq = SEQ.fetch_add(1, Ordering::Relaxed);
    format!("{now:016x}{seq:016x}")
}

/// Loopback and private ranges. An agent has no business reaching a router's
/// admin page, a local dev server or cloud metadata through `http_request`.
fn is_private_host(host: &str) -> bool {
    let host = host.trim_start_matches('[').trim_end_matches(']').to_ascii_lowercase();
    if host == "localhost" || host.ends_with(".localhost") || host.ends_with(".local") {
        return true;
    }
    let Ok(ip) = host.parse::<std::net::IpAddr>() else {
        return false;
    };
    match ip {
        std::net::IpAddr::V4(v4) => {
            let [a, b, ..] = v4.octets();
            v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_broadcast()
                || a == 0
                || (a == 100 && (64..128).contains(&b))
        }
        std::net::IpAddr::V6(v6) => {
            v6.is_loopback()
                || v6.is_unspecified()
                || (v6.segments()[0] & 0xfe00) == 0xfc00
                || (v6.segments()[0] & 0xffc0) == 0xfe80
        }
    }
}

/// The destination policy: a public http(s) URL only.
fn check_destination(url: &str) -> Result<(), String> {
    let Some((scheme, rest)) = url.split_once("://") else {
        return Err("Only absolute http(s) URLs are allowed.".into());
    };
    if !matches!(scheme.to_ascii_lowercase().as_str(), "http" | "https") {
        return Err(format!("Blocked scheme `{scheme}`: only http and https are allowed."));
    }
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    let host = authority.rsplit('@').next().unwrap_or(authority);
    let host = match host.rfind(':') {
        Some(i) if !host[i..].contains(']') => &host[..i],
        _ => host,
    };
    if host.is_empty() {
        return Err("The URL has no host.".into());
    }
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
        let token = super::approval_token();
        assert!(execution_allowed(Some(&token)));
        assert!(!execution_allowed(Some(&token)), "replay must fail");
        assert!(!execution_allowed(None));
        assert!(!execution_allowed(Some("made-up")));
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
    if !matches!(method.as_str(), "GET" | "HEAD") && !execution_allowed(approval.as_deref()) {
        return Err(format!(
            "A {method} request needs approval: it changes something at {url}."
        ));
    }
    tauri::async_runtime::spawn_blocking(move || {
        let mut builder = ureq::AgentBuilder::new().timeout(std::time::Duration::from_secs(45));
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
