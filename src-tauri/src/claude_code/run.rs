//! One Claude Code turn: build the command, spawn it, stream its output,
//! watch for a wedged CLI, and clean up whatever happens.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tauri::{AppHandle, Emitter, Manager, State};

use super::env::{apply_shell_env, find_claude};
use super::stream::StreamState;
use super::{stop_child, ClaudeCodeState};
use crate::bridge::{BridgeState, PERMISSION_TOOL};

/// A CLI that wedges — no output, never exits — would otherwise pin the run
/// forever. Silence, not duration, is the signal; a long think still streams.
const IDLE_TIMEOUT: Duration = Duration::from_secs(180);
const WATCHDOG_TICK: Duration = Duration::from_secs(5);
const EVENT: &str = "cc://event";

/// Spawn a Claude Code turn. `resume` is the prior session id (empty for the
/// first turn). Streams `cc://event` payloads; the frontend filters by run_id.
/// `mcp_config` is the pack's `--mcp-config` JSON (empty = none); `env` is the
/// pack's environment, applied to the CLI process (and thus its MCP servers).
// The arguments are the JS invoke payload, one per field; bundling them into a
// struct would only move the list.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub fn claude_code_run(
    app: AppHandle,
    state: State<ClaudeCodeState>,
    run_id: String,
    model: String,
    system: String,
    prompt: String,
    resume: String,
    mcp_config: Option<String>,
    env: Option<HashMap<String, String>>,
    disallowed_tools: Option<Vec<String>>,
    bridge_tools: Option<Vec<serde_json::Value>>,
    approvals: Option<bool>,
) -> Result<(), String> {
    if run_id.len() != 10
        || !run_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    {
        return Err("Invalid conversation run ID.".into());
    }
    let bin = find_claude().ok_or_else(|| "Claude Code CLI not found on this machine.".to_string())?;

    let mut cmd = Command::new(&bin);
    // Run with the user's terminal environment so the CLI can reach node,
    // security, and its credential store — otherwise it 401s as "not signed in".
    apply_shell_env(&mut cmd);
    cmd.arg("-p").arg(&prompt);
    if let Some(vars) = env {
        // Pack/token env layered on top of the shell env, so it takes precedence.
        cmd.envs(vars);
    }
    // Unattended runs (channels, schedules) withhold the CLI's own machine
    // tools. Forge gates its in-app tools with an approval dialog, but the CLI
    // carries Read/Write/Bash of its own that the dialog never sees — without
    // this, a headless turn on this runtime could touch the machine unasked.
    if let Some(deny) = disallowed_tools.filter(|d| !d.is_empty()) {
        cmd.arg("--disallowed-tools").args(&deny);
    }

    let bridge = app.state::<BridgeState>();
    if !bridge.available()
        && (approvals.unwrap_or(false) || bridge_tools.as_ref().is_some_and(|tools| !tools.is_empty()))
    {
        return Err("Forge tool bridge is unavailable. Restart Forge and try again.".into());
    }
    let mcp_config = mount_bridge(
        &mut cmd,
        &bridge,
        &run_id,
        mcp_config,
        bridge_tools,
        approvals.unwrap_or(false),
    );
    let mcp_config_path =
        write_mcp_config(&mut cmd, &run_id, mcp_config).inspect_err(|_| bridge.unregister(&run_id))?;
    session_args(&mut cmd, &resume, &system, &model);
    cmd.arg("--output-format")
        .arg("stream-json")
        .arg("--include-partial-messages")
        .arg("--verbose")
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    // Own process group, so `stop_child` can signal the CLI and everything the
    // Bash tool spawned under it (see `claude_code::stop_child`).
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }

    let mut child = cmd.spawn().map_err(|e| {
        bridge.unregister(&run_id);
        if let Some(path) = &mcp_config_path {
            let _ = std::fs::remove_file(path);
        }
        format!("Failed to start claude: {e}")
    })?;
    let Some(stdout) = child.stdout.take() else {
        let _ = child.kill();
        let _ = child.wait();
        bridge.unregister(&run_id);
        if let Some(path) = &mcp_config_path {
            let _ = std::fs::remove_file(path);
        }
        return Err("Claude Code stdout was unavailable.".into());
    };
    let stderr = child.stderr.take();
    let stderr_thread = std::thread::spawn(move || {
        let mut buf = String::new();
        if let Some(mut e) = stderr {
            let _ = e.read_to_string(&mut buf);
        }
        buf
    });
    state.children.lock().unwrap().insert(run_id.clone(), child);

    let watchdog = Watchdog::spawn(app.clone(), run_id.clone());
    std::thread::spawn(move || {
        let mut stream = StreamState::new(run_id.clone(), resume);
        for line in BufReader::new(stdout).lines() {
            let Ok(line) = line else { break };
            watchdog.touch();
            for event in stream.apply_line(&line) {
                let _ = app.emit(EVENT, event);
            }
        }
        let exit_error = reap_child(&app, &run_id, stderr_thread);
        if watchdog.finish() && stream.error.is_none() {
            stream.error = Some(format!(
                "Claude Code sent nothing for {}s and was stopped.",
                IDLE_TIMEOUT.as_secs()
            ));
        }
        if stream.error.is_none() {
            stream.error = exit_error;
        }
        if stream.error.is_none() && !stream.has_text() {
            stream.error = Some("Claude Code ended without a reply.".into());
        }
        app.state::<BridgeState>().unregister(&run_id);
        // The CLI has read the per-run MCP config by now; don't litter the temp dir.
        if let Some(path) = mcp_config_path {
            let _ = std::fs::remove_file(path);
        }
        let _ = app.emit(EVENT, stream.into_done());
    });

    Ok(())
}

/// Mount Forge's own tool bridge next to the pack's MCP servers: the agent's
/// Forge tools, and (with approvals on) the permission prompt that routes
/// every Bash/Write the CLI wants through Forge's approval gate.
fn mount_bridge(
    cmd: &mut Command,
    bridge: &BridgeState,
    run_id: &str,
    mcp_config: Option<String>,
    bridge_tools: Option<Vec<serde_json::Value>>,
    approvals: bool,
) -> Option<String> {
    let has_tools = bridge_tools.as_ref().is_some_and(|t| !t.is_empty());
    if !bridge.available() || !(approvals || has_tools) {
        return mcp_config;
    }
    let entry = bridge.register(run_id, bridge_tools.unwrap_or_default(), approvals);
    let mut cfg: serde_json::Value = mcp_config
        .as_deref()
        .and_then(|c| serde_json::from_str(c).ok())
        .unwrap_or_else(|| serde_json::json!({ "mcpServers": {} }));
    cfg["mcpServers"]["forge"] = entry;
    // Forge's tools gate themselves; don't make the CLI ask again.
    cmd.env("MCP_TOOL_TIMEOUT", "1200000");
    cmd.arg("--allowedTools").arg("mcp__forge");
    if approvals {
        cmd.arg("--permission-prompt-tool")
            .arg(format!("mcp__forge__{PERMISSION_TOOL}"));
    }
    Some(cfg.to_string())
}

/// The CLI takes `--mcp-config` as a file path; write it per run, owner-only
/// (it carries the bridge's bearer secret).
fn write_mcp_config(cmd: &mut Command, run_id: &str, cfg: Option<String>) -> Result<Option<PathBuf>, String> {
    let Some(cfg) = cfg.filter(|c| !c.trim().is_empty()) else {
        return Ok(None);
    };
    let path = std::env::temp_dir().join(format!("forge-mcp-{run_id}.json"));
    use std::io::Write;
    let mut options = std::fs::OpenOptions::new();
    options.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options
        .open(&path)
        .map_err(|e| format!("Failed to create MCP config: {e}"))?;
    if let Err(e) = file.write_all(cfg.as_bytes()) {
        let _ = std::fs::remove_file(&path);
        return Err(format!("Failed to write MCP config: {e}"));
    }
    cmd.arg("--mcp-config").arg(&path);
    Ok(Some(path))
}

fn session_args(cmd: &mut Command, resume: &str, system: &str, model: &str) {
    if !resume.is_empty() {
        // Continue the existing session (identity/model already bound).
        cmd.arg("--resume").arg(resume);
        return;
    }
    // Fresh session: set identity + model.
    if !system.is_empty() {
        cmd.arg("--system-prompt").arg(system);
    }
    if !model.is_empty() {
        cmd.arg("--model").arg(model);
    }
}

/// Wait for the child to exit; a non-zero exit becomes the error (its stderr,
/// when it printed any).
fn reap_child(app: &AppHandle, run_id: &str, stderr_thread: std::thread::JoinHandle<String>) -> Option<String> {
    let c = app.state::<ClaudeCodeState>().children.lock().unwrap().remove(run_id)?;
    reap(c, stderr_thread)
}

/// The body of `reap_child`, callable in tests without a Tauri app.
fn reap(mut c: Child, stderr_thread: std::thread::JoinHandle<String>) -> Option<String> {
    // Bounded wait: a child that closed stderr but kept running must not pin
    // this thread forever. SIGKILL after the grace period so it cannot linger.
    let deadline = Instant::now() + Duration::from_secs(10);
    let status = loop {
        match c.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(50)),
            _ => {
                let _ = c.kill();
                break c.wait().ok()?;
            }
        }
    };
    let stderr = stderr_thread.join().unwrap_or_default();
    if status.success() {
        return None;
    }
    Some(if stderr.trim().is_empty() {
        "Claude Code exited unexpectedly.".into()
    } else {
        stderr.trim().to_string()
    })
}

/// Kills a run once it has been silent for IDLE_TIMEOUT.
pub(super) struct Watchdog {
    last_activity: Arc<Mutex<Instant>>,
    finished: Arc<AtomicBool>,
    timed_out: Arc<AtomicBool>,
}

impl Watchdog {
    pub(super) fn spawn(app: AppHandle, run_id: String) -> Self {
        let dog = Self {
            last_activity: Arc::new(Mutex::new(Instant::now())),
            finished: Arc::new(AtomicBool::new(false)),
            timed_out: Arc::new(AtomicBool::new(false)),
        };
        let (last, fin, timed) = (dog.last_activity.clone(), dog.finished.clone(), dog.timed_out.clone());
        std::thread::spawn(move || loop {
            std::thread::sleep(WATCHDOG_TICK);
            if fin.load(Ordering::Relaxed) {
                return;
            }
            // A human can take up to ten minutes to answer on the phone.
            // Bridge calls have their own deadline and are scoped to one run.
            if app.state::<BridgeState>().waiting(&run_id) {
                if let Ok(mut t) = last.lock() {
                    *t = Instant::now();
                }
                continue;
            }
            if last.lock().map(|t| t.elapsed()).unwrap_or_default() > IDLE_TIMEOUT {
                timed.store(true, Ordering::Relaxed);
                if let Some(c) = app.state::<ClaudeCodeState>().children.lock().unwrap().remove(&run_id) {
                    stop_child(c);
                }
                return;
            }
        });
        dog
    }

    pub(super) fn touch(&self) {
        if let Ok(mut t) = self.last_activity.lock() {
            *t = Instant::now();
        }
    }

    /// Stop watching; returns whether the run was killed for silence.
    pub(super) fn finish(&self) -> bool {
        self.finished.store(true, Ordering::Relaxed);
        self.timed_out.load(Ordering::Relaxed)
    }
}

#[cfg(test)]
mod process_tests {
    //! Real processes, real signals. A stub stands in for the CLI: the point
    //! is Forge's own spawn/reap/stop handling, not the model.
    use super::*;
    use std::process::{Child, Command, Stdio};

    fn stub(script: &str) -> Child {
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            let mut c = Command::new("sh");
            c.arg("-c").arg(script).stdout(Stdio::piped()).stderr(Stdio::piped());
            // Same as the real spawn: own group, so the group kill is in play.
            c.process_group(0);
            c.spawn().expect("spawn stub")
        }
    }

    fn stderr_of(c: &mut Child) -> std::thread::JoinHandle<String> {
        let e = c.stderr.take();
        std::thread::spawn(move || {
            let mut buf = String::new();
            if let Some(mut e) = e {
                use std::io::Read;
                let _ = e.read_to_string(&mut buf);
            }
            buf
        })
    }

    #[test]
    fn a_clean_exit_is_not_an_error() {
        let mut c = stub("echo hi; exit 0");
        let t = stderr_of(&mut c);
        assert_eq!(reap(c, t), None);
    }

    #[test]
    fn a_failed_exit_surfaces_its_stderr() {
        let mut c = stub("echo 'auth expired' >&2; exit 3");
        let t = stderr_of(&mut c);
        assert_eq!(reap(c, t).as_deref(), Some("auth expired"));
    }

    #[test]
    fn a_failure_with_no_stderr_still_reports_something() {
        let mut c = stub("exit 1");
        let t = stderr_of(&mut c);
        assert_eq!(reap(c, t).as_deref(), Some("Claude Code exited unexpectedly."));
    }

    #[cfg(unix)]
    #[test]
    fn stop_kills_the_grandchildren_the_cli_started() {
        use std::os::unix::process::CommandExt;
        let pid_file = std::env::temp_dir().join(format!("forge-stop-{}.txt", std::process::id()));
        let _ = std::fs::remove_file(&pid_file);
        // The stub backgrounds a grandchild, records its pid, then sleeps.
        let mut c = Command::new("sh");
        c.arg("-c")
            .arg(format!("sleep 60 & echo $! > {}; wait", pid_file.display()))
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        let child = c.process_group(0).spawn().expect("spawn stub");

        for _ in 0..100 {
            if pid_file.exists() {
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        let grandchild: i32 = std::fs::read_to_string(&pid_file)
            .expect("grandchild pid")
            .trim()
            .parse()
            .unwrap();

        crate::claude_code::stop_group(child);

        let mut gone = false;
        for _ in 0..100 {
            if !alive(grandchild) {
                gone = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        let _ = std::fs::remove_file(&pid_file);
        assert!(gone, "the grandchild outlived the run it belonged to");
    }

    #[cfg(unix)]
    fn alive(pid: i32) -> bool {
        Command::new("kill")
            .args(["-0", &pid.to_string()])
            .stderr(Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    }
}
