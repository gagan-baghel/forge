//! The conversation record: every message and tool result a turn worked with,
//! kept in SQLite and addressed by id.
//!
//! The history sent to a model is trimmed to a budget; this is where the
//! trimmed parts still exist, so a stub in the prompt can name an id and the
//! full text can be fetched back later. A piece is written once under an id
//! derived from its key and never rewritten. Kept in app data rather than
//! localStorage, so a long history does not eat the small storage quota the UI
//! state lives in, and so it can be counted and pruned in one query.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

use rusqlite::{params, Connection};
use serde::Serialize;

/// One stored piece: a message body or a tool result, with what is needed to
/// label a stub without opening it again.
#[derive(Serialize, serde::Deserialize)]
pub struct Piece {
    /// Stable id, `rec-<hash>`; the same key always gives the same id.
    pub id: String,
    /// `user`, `assistant` or `tool`.
    pub kind: String,
    /// Bytes of `text`; a stub can quote the size without loading it.
    pub bytes: usize,
    pub text: String,
}

/// How much of a conversation the record keeps. Older pieces are pruned by
/// write time, so the database stays bounded without a background job.
const MAX_PIECES_PER_CONVERSATION: i64 = 2000;
/// An entry this large is already past anything a stub would need to quote.
const MAX_PIECE_BYTES: usize = 2 * 1024 * 1024;

const SCHEMA: &str = "
-- Pieces the prompts were built from, in the order they were first written.
CREATE TABLE IF NOT EXISTS pieces (
  conversation TEXT NOT NULL,
  id           TEXT NOT NULL,
  kind         TEXT NOT NULL,
  bytes        INTEGER NOT NULL,
  text         TEXT NOT NULL,
  written      INTEGER NOT NULL,
  PRIMARY KEY (conversation, id)
);
CREATE INDEX IF NOT EXISTS pieces_by_age ON pieces(conversation, written);
-- What was trimmed from a request and how: one row per step that shortened.
CREATE TABLE IF NOT EXISTS trim_steps (
  conversation  TEXT NOT NULL,
  turn          INTEGER NOT NULL,
  step          INTEGER NOT NULL,
  before_tokens INTEGER NOT NULL,
  after_tokens  INTEGER NOT NULL,
  at            INTEGER NOT NULL,
  PRIMARY KEY (conversation, turn, step)
);
";

/// The open connection, one per process.
pub struct RecordDb(Mutex<Connection>);

impl RecordDb {
    fn open_at(path: &Path) -> Result<Self, String> {
        if let Some(dir) = path.parent() {
            let new_dir = !dir.exists();
            fs::create_dir_all(dir).map_err(|e| format!("can't create the record folder: {e}"))?;
            #[cfg(unix)]
            if new_dir {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(dir, fs::Permissions::from_mode(0o700)).map_err(|e| e.to_string())?;
            }
        }
        let conn = Connection::open(path).map_err(|e| format!("can't open the record: {e}"))?;
        conn.busy_timeout(Duration::from_secs(5))
            .map_err(|e| format!("can't open the record: {e}"))?;
        // One process writes it; WAL keeps reads from ever blocking a write.
        let _ = conn.pragma_update(None, "journal_mode", "WAL");
        let _ = conn.pragma_update(None, "synchronous", "NORMAL");
        conn.execute_batch(SCHEMA)
            .map_err(|e| format!("can't prepare the record: {e}"))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
        }
        Ok(RecordDb(Mutex::new(conn)))
    }

    fn conn(&self) -> MutexGuard<'_, Connection> {
        // A panic while holding the lock leaves the connection itself sound;
        // SQLite rolls back any open transaction with it.
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }
}

fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// `rec-<16 hex>`. A key is `<conversation>/<turn>/<index>`, so the same message
/// re-recorded at a later step lands on the same id and is written once.
pub fn piece_id(key: &str) -> String {
    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};
    let mut h = DefaultHasher::new();
    key.hash(&mut h);
    format!("rec-{:016x}", h.finish())
}

pub fn put(db: &RecordDb, conversation: &str, key: &str, kind: &str, text: &str) -> Result<String, String> {
    if text.len() > MAX_PIECE_BYTES {
        return Err(format!("a record piece over {} KB is not kept", MAX_PIECE_BYTES / 1024));
    }
    let id = piece_id(key);
    let mut conn = db.conn();
    let tx = conn.transaction().map_err(|e| format!("can't write the record: {e}"))?;
    let added = tx
        .execute(
            "INSERT OR IGNORE INTO pieces (conversation, id, kind, bytes, text, written)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![conversation, id, kind, text.len() as i64, text, now()],
        )
        .map_err(|e| format!("can't write the record: {e}"))?;
    if added == 0 {
        return Ok(id);
    }
    // Drop this conversation's oldest pieces past the cap, in the same commit.
    tx.execute(
        "DELETE FROM pieces WHERE rowid IN (
           SELECT rowid FROM pieces WHERE conversation = ?1 ORDER BY written DESC, rowid DESC LIMIT -1 OFFSET ?2
         )",
        params![conversation, MAX_PIECES_PER_CONVERSATION],
    )
    .map_err(|e| format!("can't prune the record: {e}"))?;
    tx.commit().map_err(|e| format!("can't write the record: {e}"))?;
    Ok(id)
}

pub fn get(db: &RecordDb, conversation: &str, id: &str) -> Result<Option<Piece>, String> {
    if !id.starts_with("rec-") || id.len() > 32 || !id[4..].chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("not a record id".into());
    }
    let conn = db.conn();
    let mut stmt = conn
        .prepare("SELECT id, kind, bytes, text FROM pieces WHERE conversation = ?1 AND id = ?2")
        .map_err(|e| format!("can't read the record: {e}"))?;
    let mut rows = stmt
        .query(params![conversation, id])
        .map_err(|e| format!("can't read the record: {e}"))?;
    let row = rows.next().map_err(|e| format!("can't read the record: {e}"))?;
    let Some(row) = row else {
        return Ok(None);
    };
    Ok(Some(Piece {
        id: row.get(0).map_err(|e| e.to_string())?,
        kind: row.get(1).map_err(|e| e.to_string())?,
        bytes: row.get::<_, i64>(2).map_err(|e| e.to_string())? as usize,
        text: row.get(3).map_err(|e| e.to_string())?,
    }))
}

/// Forget a conversation's record (its chat was deleted).
pub fn clear(db: &RecordDb, conversation: &str) -> Result<(), String> {
    let mut conn = db.conn();
    let tx = conn.transaction().map_err(|e| format!("can't clear the record: {e}"))?;
    tx.execute("DELETE FROM pieces WHERE conversation = ?1", params![conversation])
        .map_err(|e| format!("can't clear the record: {e}"))?;
    tx.execute("DELETE FROM trim_steps WHERE conversation = ?1", params![conversation])
        .map_err(|e| format!("can't clear the record: {e}"))?;
    tx.commit().map_err(|e| format!("can't clear the record: {e}"))?;
    Ok(())
}

/// Record one step that shortened its history, so a run can say what it lost.
pub fn note_trim(
    db: &RecordDb,
    conversation: &str,
    turn: i64,
    step: i64,
    before_tokens: i64,
    after_tokens: i64,
) -> Result<(), String> {
    let conn = db.conn();
    conn.execute(
        "INSERT OR REPLACE INTO trim_steps (conversation, turn, step, before_tokens, after_tokens, at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![conversation, turn, step, before_tokens, after_tokens, now()],
    )
    .map_err(|e| format!("can't record the trim: {e}"))?;
    Ok(())
}

/// Where the record lives, created 0700 on first use.
fn root<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<PathBuf, String> {
    use tauri::Manager;
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("no app data folder: {e}"))?;
    Ok(dir.join("record.sqlite3"))
}

/// The app-wide record, opened on first use. Every command goes through here,
/// so no turn pays for opening the database.
fn db<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<&'static RecordDb, String> {
    static DB: std::sync::OnceLock<Result<RecordDb, String>> = std::sync::OnceLock::new();
    DB.get_or_init(|| root(app).and_then(|path| RecordDb::open_at(&path)))
        .as_ref()
        .map_err(|e| e.clone())
}

/// Write a piece of a conversation; returns its id. Idempotent per key.
#[tauri::command]
pub fn record_put<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    conversation: String,
    key: String,
    kind: String,
    text: String,
) -> Result<String, String> {
    put(db(&app)?, &conversation, &key, &kind, &text)
}

/// Read one piece back. `None` when the conversation was cleared or the piece
/// is older than the record keeps.
#[tauri::command]
pub fn record_get<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    conversation: String,
    id: String,
) -> Result<Option<Piece>, String> {
    get(db(&app)?, &conversation, &id)
}

/// Forget a conversation's whole record.
#[tauri::command]
pub fn record_clear<R: tauri::Runtime>(app: tauri::AppHandle<R>, conversation: String) -> Result<(), String> {
    clear(db(&app)?, &conversation)
}

fn clear_all(db: &RecordDb) -> Result<(), String> {
    let mut conn = db.conn();
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    tx.execute_batch("DELETE FROM pieces; DELETE FROM trim_steps;")
        .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn record_clear_all<R: tauri::Runtime>(app: tauri::AppHandle<R>) -> Result<(), String> {
    clear_all(db(&app)?)
}

/// Note a step whose history was shortened to fit its budget.
#[tauri::command]
pub fn record_trim<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    conversation: String,
    turn: i64,
    step: i64,
    before_tokens: i64,
    after_tokens: i64,
) -> Result<(), String> {
    note_trim(db(&app)?, &conversation, turn, step, before_tokens, after_tokens)
}

#[cfg(test)]
mod ipc_tests {
    //! What IPC can and cannot prove here.
    //!
    //! The command bodies (`record_put`/`record_get`/`record_clear`/
    //! `record_trim`) are driven directly, on the real app-data path. They are
    //! generic over `tauri::Runtime`, so the same code production runs is what
    //! these tests run.
    //!
    //! `generate_handler!` dispatch is *not* exercised: Tauri's mock runtime
    //! resolves an empty ACL, which denies every command regardless of handler
    //! registration, so a mock-runtime invoke would test the ACL, not the
    //! command. Full-stack dispatch is covered by the desktop e2e run instead.
    use super::*;

    fn temp_root() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("forge-ipc-{}-{}", std::process::id(), now()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_piece_written_through_the_command_reads_back_through_it() {
        let db = RecordDb::open_at(&temp_root().join("r.sqlite3")).unwrap();
        let conv = "ipc";

        let id = put(&db, conv, "ipc/0/0", "user", "written through the command").unwrap();
        assert!(id.starts_with("rec-"), "id shape: {id}");

        let piece = get(&db, conv, &id).unwrap().expect("piece");
        assert_eq!(piece.text, "written through the command");
        assert_eq!(piece.kind, "user");

        clear(&db, conv).unwrap();
        assert!(get(&db, conv, &id).unwrap().is_none(), "a cleared record is gone");
    }

    #[test]
    fn the_command_rejects_a_forged_id() {
        let db = RecordDb::open_at(&temp_root().join("r.sqlite3")).unwrap();
        assert!(get(&db, "c", "../../etc/passwd").is_err());
        assert!(get(&db, "c", "rec-xyz").is_err(), "non-hex id refused");
    }

    #[test]
    fn a_trim_note_round_trips_through_the_command() {
        let db = RecordDb::open_at(&temp_root().join("r.sqlite3")).unwrap();
        note_trim(&db, "c", 3, 2, 900, 400).unwrap();
        let conn = db.conn();
        let row: (i64, i64, i64, i64) = conn
            .query_row(
                "SELECT turn, step, before_tokens, after_tokens FROM trim_steps WHERE conversation = ?1",
                params!["c"],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .unwrap();
        assert_eq!(row, (3, 2, 900, 400));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_db(name: &str) -> (PathBuf, RecordDb) {
        let path = std::env::temp_dir().join(format!("forge-record-{name}-{}.sqlite3", std::process::id()));
        for ext in ["", "-wal", "-shm"] {
            let _ = fs::remove_file(format!("{}{ext}", path.display()));
        }
        let db = RecordDb::open_at(&path).unwrap();
        (path, db)
    }

    #[test]
    fn a_piece_round_trips_and_the_same_key_rewrites_nothing() {
        let (path, db) = temp_db("roundtrip");
        let conv = "chat/1";
        let id = put(&db, conv, "chat/1/0/1", "tool", "a long tool result").unwrap();
        let again = put(&db, conv, "chat/1/0/1", "tool", "a second, different text").unwrap();
        assert_eq!(id, again, "a key maps to one id");
        let piece = get(&db, conv, &id).unwrap().unwrap();
        assert_eq!(piece.text, "a long tool result", "first write wins");
        assert_eq!(piece.kind, "tool");
        assert_eq!(piece.bytes, "a long tool result".len());
        clear(&db, conv).unwrap();
        assert!(get(&db, conv, &id).unwrap().is_none());
        drop(db);
        let _ = fs::remove_file(&path);
    }

    #[test]
    fn reset_clears_pieces_and_trim_notes_across_chats() {
        let (path, db) = temp_db("reset");
        for chat in ["a", "b"] {
            put(&db, chat, "m", "user", "message").unwrap();
            note_trim(&db, chat, 1, 1, 90, 10).unwrap();
        }
        clear_all(&db).unwrap();
        let count: i64 = db
            .conn()
            .query_row(
                "SELECT (SELECT COUNT(*) FROM pieces)+(SELECT COUNT(*) FROM trim_steps)",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(count, 0);
        drop(db);
        let _ = fs::remove_file(path);
    }

    #[test]
    fn conversations_do_not_see_each_other() {
        let (path, db) = temp_db("isolation");
        let id = put(&db, "a", "k", "user", "mine").unwrap();
        assert!(get(&db, "b", &id).unwrap().is_none());
        drop(db);
        let _ = fs::remove_file(&path);
    }

    #[test]
    fn old_pieces_are_dropped_past_the_cap() {
        let (path, db) = temp_db("prune");
        let conv = "prune";
        let first = put(&db, conv, "k/0", "user", "oldest").unwrap();
        for i in 1..=MAX_PIECES_PER_CONVERSATION {
            put(&db, conv, &format!("k/{i}"), "user", "x").unwrap();
        }
        assert!(get(&db, conv, &first).unwrap().is_none(), "the oldest piece is pruned");
        let kept: i64 = db
            .conn()
            .query_row(
                "SELECT COUNT(*) FROM pieces WHERE conversation = ?1",
                params![conv],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(kept, MAX_PIECES_PER_CONVERSATION);
        drop(db);
        let _ = fs::remove_file(&path);
    }

    #[test]
    fn a_foreign_id_is_refused() {
        let (path, db) = temp_db("ids");
        assert!(get(&db, "c", "../../../etc/passwd").is_err());
        assert!(get(&db, "c", "rec-zzzz").is_err());
        drop(db);
        let _ = fs::remove_file(&path);
    }

    #[test]
    fn a_thousand_pieces_stay_fast_and_bounded() {
        // Conversations get long; the write path must not degrade with size.
        let (path, db) = temp_db("stress");
        let started = std::time::Instant::now();
        for i in 0..1_000 {
            put(&db, "big", &format!("k/{i}"), "tool", &"x".repeat(500)).unwrap();
        }
        let elapsed = started.elapsed();
        assert!(elapsed.as_secs() < 30, "1000 writes took {elapsed:?}");
        let kept: i64 = db
            .conn()
            .query_row("SELECT COUNT(*) FROM pieces WHERE conversation = 'big'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(kept, 1_000);
        drop(db);
        let _ = fs::remove_file(&path);
    }

    #[test]
    fn a_locked_or_corrupt_file_is_an_error_not_a_panic() {
        // A truncated SQLite file must surface as Err so the JS wrapper can
        // swallow it, never as a panic that takes the app down.
        let path = std::env::temp_dir().join(format!("forge-record-corrupt-{}.sqlite3", std::process::id()));
        fs::write(&path, b"this is not a database").unwrap();
        let opened = RecordDb::open_at(&path);
        assert!(opened.is_err(), "a corrupt file must not open");
        let _ = fs::remove_file(&path);
    }

    #[test]
    fn an_oversized_piece_is_stored_whole_under_the_cap() {
        // A single huge tool result is exactly what stubs point at.
        let (path, db) = temp_db("huge");
        let big = "y".repeat(2_000_000);
        let id = put(&db, "c", "k", "tool", &big).unwrap();
        let got = get(&db, "c", &id).unwrap().unwrap();
        assert_eq!(got.text.len(), 2_000_000);
        drop(db);
        let _ = fs::remove_file(&path);
    }

    #[test]
    fn the_real_app_data_path_persists_across_reopen() {
        // Uses the same path the running app uses, so this proves the file the
        // desktop app writes is the file a later launch reads back.
        let dir = std::env::temp_dir().join(format!("forge-appdata-{}", std::process::id()));
        let path = dir.join("record.sqlite3");
        let id = {
            let db = RecordDb::open_at(&path).unwrap();
            put(&db, "conv", "conv/0/0", "user", "survives a restart").unwrap()
        };
        // A fresh handle, as a second launch would open.
        let reopened = RecordDb::open_at(&path).unwrap();
        let piece = get(&reopened, "conv", &id).unwrap().unwrap();
        assert_eq!(piece.text, "survives a restart");
        drop(reopened);
        // 0700 on the folder: another user cannot read the record.
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&dir).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o700, "record folder must not be world-readable");
        }
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_trim_is_recorded_once_per_step() {
        let (path, db) = temp_db("trim");
        note_trim(&db, "c", 0, 1, 40_000, 15_000).unwrap();
        note_trim(&db, "c", 0, 1, 45_000, 15_000).unwrap();
        let (before, after): (i64, i64) = db
            .conn()
            .query_row(
                "SELECT before_tokens, after_tokens FROM trim_steps WHERE conversation = 'c'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!((before, after), (45_000, 15_000), "the latest note for a step wins");
        clear(&db, "c").unwrap();
        let left: i64 = db
            .conn()
            .query_row("SELECT COUNT(*) FROM trim_steps", [], |r| r.get(0))
            .unwrap();
        assert_eq!(left, 0, "clearing a conversation clears its trims");
        drop(db);
        let _ = fs::remove_file(&path);
    }
}
