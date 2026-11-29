//! Native HTTP fetch. Lets tools and connectors call third-party APIs without
//! the browser CORS wall (Slack, GitHub, etc. block direct browser calls).
//! Runs blocking on a worker thread via the Tauri async runtime.

use std::collections::HashMap;
use std::io::Read;

use serde::Serialize;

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
) -> Result<HttpResponse, String> {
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
