//! Codex CLI turns use the user's ChatGPT login and an empty working directory.
//! Local actions use the same per-agent Forge tools and approval flow as API turns.
use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::{Command, Stdio};

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, State};

use super::env::{apply_shell_env, find_cli};
use super::run::Watchdog;
use super::stream::{CcEvent, StreamState};
use super::ClaudeCodeState;
use crate::bridge::BridgeState;

#[derive(Serialize)]
pub struct CodexStatus {
    available: bool,
    signed_in: bool,
}

fn command(bin: &Path) -> Command {
    let mut cmd = Command::new(bin);
    apply_shell_env(&mut cmd);
    cmd.env_remove("OPENAI_API_KEY").env_remove("CODEX_API_KEY");
    cmd
}

fn uses_chatgpt(bin: &Path) -> bool {
    command(bin).args(["login", "status"]).output().is_ok_and(|out| {
        out.status.success()
            && [&out.stdout, &out.stderr]
                .iter()
                .any(|s| String::from_utf8_lossy(s).contains("Logged in using ChatGPT"))
    })
}

#[tauri::command]
pub async fn codex_cli_detect() -> Result<CodexStatus, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let bin = find_cli("codex");
        CodexStatus {
            available: bin.is_some(),
            signed_in: bin.as_deref().is_some_and(uses_chatgpt),
        }
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn codex_cli_run(
    app: AppHandle,
    state: State<ClaudeCodeState>,
    run_id: String,
    system: String,
    prompt: String,
    bridge_tools: Option<Vec<Value>>,
    web_search: Option<bool>,
) -> Result<(), String> {
    if run_id.len() != 10
        || !run_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err("Invalid conversation run ID.".into());
    }
    let bin = find_cli("codex").ok_or("Codex CLI is not installed. Install it and run `codex login`.")?;
    let dir = std::env::temp_dir().join(format!("forge-codex-{}-{run_id}", std::process::id()));
    std::fs::create_dir(&dir).map_err(|e| format!("Could not prepare Codex chat: {e}"))?;
    let mut cmd = command(&bin);
    cmd.current_dir(&dir).args([
        "exec",
        "--json",
        "--ephemeral",
        "--ignore-user-config",
        "--skip-git-repo-check",
        "--sandbox",
        "read-only",
        "-c",
        "approval_policy=\"never\"",
        "-c",
        "forced_login_method=\"chatgpt\"",
        "-c",
        if web_search.unwrap_or(false) {
            "web_search=\"live\""
        } else {
            "web_search=\"disabled\""
        },
        "--disable",
        "shell_tool",
        "--disable",
        "unified_exec",
        "--disable",
        "multi_agent",
        "--disable",
        "multi_agent_v2",
        "--disable",
        "apps",
        "--disable",
        "hooks",
    ]);
    let bridge = app.state::<BridgeState>();
    let tools = bridge_tools.unwrap_or_default();
    if !tools.is_empty() {
        if !bridge.available() {
            let _ = std::fs::remove_dir(&dir);
            return Err("Forge tool bridge is unavailable. Restart Forge and try again.".into());
        }
        // Forge supplies only the enabled client executors. No native Codex
        // shell is needed and every machine action uses Forge's approval path.
        cmd.args([
            "-c",
            "mcp_servers.forge.required=true",
            "-c",
            "mcp_servers.forge.tool_timeout_sec=1200",
        ]);
        let entry = bridge.register(&run_id, tools, false);
        let url = entry["url"].to_string();
        if let Some(token) = entry["headers"]["Authorization"]
            .as_str()
            .and_then(|header| header.strip_prefix("Bearer "))
        {
            cmd.env("FORGE_CODEX_BRIDGE_TOKEN", token);
            cmd.arg("-c").arg(format!("mcp_servers.forge.url={url}"));
            cmd.args([
                "-c",
                "mcp_servers.forge.bearer_token_env_var=\"FORGE_CODEX_BRIDGE_TOKEN\"",
            ]);
        }
    }
    cmd.arg("-")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    // Own process group, so `stop_child` signals this run and its children only.
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    let mut child = cmd.spawn().map_err(|e| {
        bridge.unregister(&run_id);
        let _ = std::fs::remove_dir_all(&dir);
        format!("Could not start Codex: {e}")
    })?;
    // A piped stdio handle is always present; if it somehow is not, kill the
    // already-spawned child and drop the temp dir rather than leaking both.
    let (Some(stdout), Some(stdin)) = (child.stdout.take(), child.stdin.take()) else {
        let _ = child.kill();
        let _ = child.wait();
        bridge.unregister(&run_id);
        let _ = std::fs::remove_dir_all(&dir);
        return Err("Codex stdio was unavailable.".into());
    };
    state.children.lock().unwrap().insert(run_id.clone(), child);
    let watchdog = Watchdog::spawn(app.clone(), run_id.clone());
    std::thread::spawn(move || {
        let mut stdin = stdin;
        let _ = write!(stdin, "{system}\n\n[Conversation]\n{prompt}");
    });
    std::thread::spawn(move || {
        let mut stream = StreamState::new(run_id.clone(), String::new());
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            watchdog.touch();
            if let Ok(event) = serde_json::from_str::<Value>(&line) {
                if event["type"] == "item.completed" && event["item"]["type"] == "web_search" {
                    // Surface the native search to the same trust check used by Claude Code.
                    let _ = app.emit(
                        "cc://event",
                        CcEvent::Tool {
                            run_id: run_id.clone(),
                            id: event["item"]["id"].as_str().unwrap_or("web_search").into(),
                            name: "WebSearch".into(),
                            input: event["item"].get("query").cloned(),
                            output: Some("Web search completed".into()),
                            status: "done".into(),
                        },
                    );
                }
                apply_event(&mut stream, &event);
            }
        }
        let child = app.state::<ClaudeCodeState>().children.lock().unwrap().remove(&run_id);
        let status = child.and_then(|mut c| c.wait().ok());
        if watchdog.finish() {
            stream.error = Some("Codex timed out and was stopped.".into());
        } else if stream.error.is_none() && (!status.is_some_and(|s| s.success()) || !stream.has_text()) {
            stream.error = Some("Codex couldn't finish this reply. Check your ChatGPT login in Settings.".into());
        }
        app.state::<BridgeState>().unregister(&run_id);
        let _ = std::fs::remove_dir_all(&dir);
        let _ = app.emit("cc://event", stream.into_done());
    });
    Ok(())
}

fn apply_event(stream: &mut StreamState, event: &Value) {
    match event["type"].as_str() {
        Some("item.completed") if event["item"]["type"] == "agent_message" => {
            if let Some(text) = event["item"]["text"].as_str() {
                stream.set_text(text);
            }
        }
        Some("turn.completed") => {
            // A reconnect can report a transient error before the turn succeeds.
            stream.error = None;
            stream.input_tokens = event["usage"]["input_tokens"].as_u64().unwrap_or_default();
            stream.output_tokens = event["usage"]["output_tokens"].as_u64().unwrap_or_default();
        }
        Some("turn.failed") | Some("error") => {
            if let Some(message) = event["error"]["message"].as_str().or_else(|| event["message"].as_str()) {
                stream.error = Some(message.to_string());
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_final_message_and_usage_from_codex_events() {
        let mut state = StreamState::new("test".into(), String::new());
        apply_event(
            &mut state,
            &json!({"type":"item.completed","item":{"type":"agent_message","text":"Checking"}}),
        );
        apply_event(
            &mut state,
            &json!({"type":"item.completed","item":{"type":"agent_message","text":"Final answer"}}),
        );
        apply_event(
            &mut state,
            &json!({"type":"turn.completed","usage":{"input_tokens":15,"output_tokens":3}}),
        );
        assert_eq!(
            (state.text.as_str(), state.input_tokens, state.output_tokens),
            ("Final answer", 15, 3)
        );
    }

    #[test]
    fn a_failed_turn_reports_its_reason() {
        for event in [
            json!({"type":"turn.failed","error":{"message":"context window exceeded"}}),
            json!({"type":"error","message":"rate limited"}),
        ] {
            let mut state = StreamState::new("t".into(), String::new());
            apply_event(&mut state, &event);
            assert!(state.error.is_some(), "no error from {event}");
        }
    }

    #[test]
    fn a_transient_error_before_the_turn_succeeds_is_cleared() {
        let mut state = StreamState::new("t".into(), String::new());
        apply_event(&mut state, &json!({"type":"error","message":"reconnecting"}));
        apply_event(
            &mut state,
            &json!({"type":"item.completed","item":{"type":"agent_message","text":"done"}}),
        );
        apply_event(&mut state, &json!({"type":"turn.completed","usage":{}}));
        assert_eq!(state.error, None);
    }

    #[test]
    fn an_unrecognised_event_changes_nothing() {
        let mut state = StreamState::new("t".into(), String::new());
        apply_event(&mut state, &json!({"type":"item.started","item":{"type":"reasoning"}}));
        apply_event(&mut state, &json!({}));
        assert!(state.text.is_empty() && state.error.is_none());
    }

    #[test]
    fn a_failed_turn_keeps_the_text_it_already_streamed() {
        let mut state = StreamState::new("t".into(), String::new());
        apply_event(
            &mut state,
            &json!({"type":"item.completed","item":{"type":"agent_message","text":"partial"}}),
        );
        apply_event(&mut state, &json!({"type":"turn.failed","error":{"message":"boom"}}));
        assert_eq!(state.text, "partial");
        assert!(state.error.is_some());
    }
}
