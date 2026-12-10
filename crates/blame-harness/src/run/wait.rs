//! `run_task` kind `wait`: waits, without running anything, on a job the
//! agent detached (`nohup … &`) until its process ends, a line of its log
//! matches, or the time runs out.
//!
//! A long job outlives `run_task`'s 120 s command timeout, so agents detach
//! it and poll: `sleep 115; tail log`, then `inspect`, two model requests
//! every two minutes that each re-read the whole context. In a 3-hour
//! benchmark story (US-013, 2026-12-10) such polls were 146 of 274 requests
//! and 55 % of the tokens read. One wait of up to 30 minutes costs one.

use crate::failure::Signal;
use crate::json::Json;
use crate::obj;
use crate::present::redact_secrets;
use crate::text::js_trim;
use regex::Regex;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant};

pub const DEFAULT_MINUTES: u64 = 10;
pub const MAX_MINUTES: u64 = 30;
/// How often the process and the file are looked at.
const POLL: Duration = Duration::from_secs(1);
/// The process is asked about less often: `ps` is a process of its own.
const PROCESS_POLL: Duration = Duration::from_secs(3);
/// The end of the log shown with the result.
const TAIL_LINES: usize = 20;
const TAIL_BYTES: u64 = 4_000;
/// What one look at the file scans at most, so a log that grows by
/// gigabytes cannot hold the wait.
const SCAN_BYTES: u64 = 8 * 1024 * 1024;

/// What a wait was asked to watch.
pub struct WaitRequest {
    pub pid: Option<u32>,
    pub file: Option<PathBuf>,
    /// The file as the agent named it, for the result.
    pub file_label: Option<String>,
    pub pattern: Option<Regex>,
    pub from: u64,
    pub limit: Duration,
}

#[derive(Debug, PartialEq, Eq)]
enum Reason {
    Exited,
    Matched,
    Timeout,
    Cancelled,
}

impl Reason {
    fn as_str(&self) -> &'static str {
        match self {
            Reason::Exited => "exited",
            Reason::Matched => "matched",
            Reason::Timeout => "timeout",
            Reason::Cancelled => "cancelled",
        }
    }
}

/// Parses `run_task`'s wait input; the error is the message the model reads.
pub fn request(input: &Json, root: &str) -> Result<WaitRequest, String> {
    let pid = match input.get("pid").and_then(Json::as_f64) {
        Some(pid) if pid >= 1.0 && pid <= u32::MAX as f64 && pid.fract() == 0.0 => Some(pid as u32),
        Some(_) => return Err("pid must be a positive whole number.".into()),
        None => None,
    };
    let file_label = input
        .get("file")
        .and_then(Json::as_str)
        .map(js_trim)
        .filter(|file| !file.is_empty())
        .map(str::to_string);
    let pattern = match input.get("match").and_then(Json::as_str) {
        Some(pattern) => Some(
            Regex::new(pattern).map_err(|error| format!("match is not a valid regex: {error}"))?,
        ),
        None => None,
    };
    if pattern.is_some() && file_label.is_none() {
        return Err("match needs file: the log whose lines it is tested against.".into());
    }
    if pid.is_none() && pattern.is_none() {
        return Err(
            "Give pid (wait until that process ends), file with match (wait until a line matches), or both."
                .into(),
        );
    }
    if pid.is_some() && cfg!(windows) {
        return Err("Waiting on a pid is not available on Windows: use file with match.".into());
    }
    let file = file_label.as_ref().map(|file| {
        let path = Path::new(file);
        if path.is_absolute() {
            path.to_path_buf()
        } else {
            Path::new(root).join(path)
        }
    });
    let from = input
        .get("from")
        .and_then(Json::as_str)
        .and_then(|from| from.parse::<u64>().ok())
        .unwrap_or(0);
    let minutes = input
        .get("minutes")
        .and_then(Json::as_f64)
        .map(|minutes| minutes.clamp(1.0, MAX_MINUTES as f64) as u64)
        .unwrap_or(DEFAULT_MINUTES);
    Ok(WaitRequest {
        pid,
        file,
        file_label,
        pattern,
        from,
        limit: Duration::from_secs(minutes * 60),
    })
}

/// Waits as asked and says why it stopped, with the end of the log.
pub fn wait(request: &WaitRequest, signal: &Signal) -> Json {
    let started = Instant::now();
    let deadline = started + request.limit;
    let mut scan = Scan::new(request.from);
    let mut alive = request.pid.map(process_alive);
    let mut asked = Instant::now();
    let pid_missing = alive == Some(false);
    let reason = loop {
        if let (Some(file), Some(pattern)) = (&request.file, &request.pattern)
            && scan.find(file, pattern)
        {
            break Reason::Matched;
        }
        if alive == Some(false) {
            break Reason::Exited;
        }
        if signal.aborted() {
            break Reason::Cancelled;
        }
        let now = Instant::now();
        if now >= deadline {
            break Reason::Timeout;
        }
        std::thread::sleep(POLL.min(deadline - now));
        if let Some(pid) = request.pid
            && asked.elapsed() >= PROCESS_POLL
        {
            alive = Some(process_alive(pid));
            asked = Instant::now();
        }
    };
    // A process that ended may have written its last lines meanwhile.
    if reason == Reason::Exited
        && let (Some(file), Some(pattern)) = (&request.file, &request.pattern)
        && scan.find(file, pattern)
    {
        return result(request, &scan, Reason::Matched, started, pid_missing);
    }
    result(request, &scan, reason, started, pid_missing)
}

fn result(
    request: &WaitRequest,
    scan: &Scan,
    reason: Reason,
    started: Instant,
    pid_missing: bool,
) -> Json {
    let waited = started.elapsed().as_secs();
    let mut data = obj! {
        "reason" => reason.as_str(),
        "waitedSeconds" => waited as f64,
    };
    if let Some(pid) = request.pid {
        let running = !matches!(reason, Reason::Exited) && process_alive(pid);
        data.set(
            "process",
            obj! { "pid" => pid as f64, "running" => running },
        );
        if pid_missing {
            data.set(
                "note",
                "The process had already ended (or never existed) when the wait began.",
            );
        }
    }
    if let (Some(file), Some(label)) = (&request.file, &request.file_label) {
        let mut log = obj! { "path" => label.as_str() };
        match std::fs::metadata(file) {
            Ok(metadata) => {
                if let Some(line) = &scan.matched {
                    log.set("matchedLine", redact_secrets(line));
                }
                log.set("tail", redact_secrets(&tail(file, metadata.len())));
                // Where the next wait starts so that lines already seen do
                // not match again.
                log.set("cursor", scan.offset.to_string());
            }
            Err(_) => log.set("missing", true),
        }
        data.set("file", log);
    }
    if matches!(reason, Reason::Timeout) {
        let mut next = obj! { "kind" => "wait" };
        if let Some(pid) = request.pid {
            next.set("pid", pid as f64);
        }
        if let Some(label) = &request.file_label {
            next.set("file", label.as_str());
        }
        if let Some(pattern) = &request.pattern {
            next.set("match", pattern.as_str());
            next.set("from", scan.offset.to_string());
        }
        next.set("minutes", (request.limit.as_secs() / 60) as f64);
        data.set("nextWait", next);
    }
    if matches!(reason, Reason::Cancelled) {
        return obj! {
            "status" => "blocked",
            "category" => "environment",
            "message" => "The wait was cancelled.",
            "data" => data,
        };
    }
    obj! { "status" => "ok", "data" => data }
}

/// The log read so far: complete lines only, so a line being written is
/// tested once whole.
struct Scan {
    offset: u64,
    matched: Option<String>,
}

impl Scan {
    fn new(from: u64) -> Scan {
        Scan {
            offset: from,
            matched: None,
        }
    }

    /// Reads what the file gained since the last look; true when one of its
    /// new complete lines matches (the offset then stops after that line).
    fn find(&mut self, path: &Path, pattern: &Regex) -> bool {
        let Ok(mut file) = File::open(path) else {
            return false;
        };
        let Ok(length) = file.metadata().map(|metadata| metadata.len()) else {
            return false;
        };
        // Truncated or replaced: read it again from the start.
        if length < self.offset {
            self.offset = 0;
        }
        if length == self.offset {
            return false;
        }
        let end = length.min(self.offset + SCAN_BYTES);
        let mut bytes = Vec::with_capacity((end - self.offset) as usize);
        if file.seek(SeekFrom::Start(self.offset)).is_err()
            || file
                .take(end - self.offset)
                .read_to_end(&mut bytes)
                .is_err()
        {
            return false;
        }
        let mut consumed = 0usize;
        for line in bytes.split_inclusive(|byte| *byte == b'\n') {
            // A line still being written waits for its end, unless the scan
            // window cut it.
            if !line.ends_with(b"\n") && end == length {
                break;
            }
            consumed += line.len();
            let text = String::from_utf8_lossy(line);
            let text = text.trim_end_matches(['\n', '\r']);
            if pattern.is_match(text) {
                self.offset += consumed as u64;
                self.matched = Some(shorten(text, 500));
                return true;
            }
        }
        self.offset += consumed as u64;
        false
    }
}

/// The last lines of the file.
fn tail(path: &Path, length: u64) -> String {
    let Ok(mut file) = File::open(path) else {
        return String::new();
    };
    let start = length.saturating_sub(TAIL_BYTES);
    let mut bytes = Vec::new();
    if file.seek(SeekFrom::Start(start)).is_err() || file.read_to_end(&mut bytes).is_err() {
        return String::new();
    }
    let text = String::from_utf8_lossy(&bytes);
    let text = text.trim_end();
    let mut lines: Vec<&str> = text.lines().collect();
    // The first line of a window that starts mid-file is cut.
    if start > 0 && lines.len() > 1 {
        lines.remove(0);
    }
    let from = lines.len().saturating_sub(TAIL_LINES);
    lines[from..]
        .iter()
        .map(|line| shorten(line, 400))
        .collect::<Vec<_>>()
        .join("\n")
}

fn shorten(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_string();
    }
    let cut: String = text.chars().take(max).collect();
    format!("{cut}…")
}

/// Whether the process still runs: `ps` knows it and it is not a zombie.
/// Asked through `ps` rather than kill(2) to keep the harness free of
/// unsafe code (as `process.rs` sends its signals through kill(1)).
fn process_alive(pid: u32) -> bool {
    if cfg!(windows) {
        return false;
    }
    match Command::new("ps")
        .args(["-o", "stat=", "-p", &pid.to_string()])
        .output()
    {
        Ok(output) => {
            let state = String::from_utf8_lossy(&output.stdout);
            let state = state.trim();
            !state.is_empty() && !state.starts_with('Z')
        }
        Err(_) => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn input(text: &str) -> Json {
        Json::parse(text).expect("input")
    }

    fn scratch(name: &str) -> PathBuf {
        let directory =
            std::env::temp_dir().join(format!("blame-wait-{}-{}", name, std::process::id()));
        let _ = std::fs::remove_dir_all(&directory);
        std::fs::create_dir_all(&directory).expect("scratch");
        directory
    }

    #[test]
    fn asks_for_something_to_wait_on() {
        let error = request(&input(r#"{"kind":"wait"}"#), "/w")
            .err()
            .expect("refused");
        assert!(error.contains("pid"), "{error}");
        let error = request(&input(r#"{"kind":"wait","match":"EXIT"}"#), "/w")
            .err()
            .expect("refused");
        assert!(error.contains("needs file"), "{error}");
        let error = request(
            &input(r#"{"kind":"wait","file":"a.log","match":"("}"#),
            "/w",
        )
        .err()
        .expect("refused");
        assert!(error.contains("regex"), "{error}");
    }

    #[test]
    fn a_relative_log_is_in_the_workspace_and_minutes_are_bounded() {
        let parsed = request(
            &input(r#"{"kind":"wait","file":"logs/run.log","match":"done","minutes":90}"#),
            "/w",
        )
        .expect("request");
        assert_eq!(parsed.file, Some(PathBuf::from("/w/logs/run.log")));
        assert_eq!(parsed.limit, Duration::from_secs(MAX_MINUTES * 60));
        let parsed = request(
            &input(r#"{"kind":"wait","file":"/tmp/x.log","match":"done"}"#),
            "/w",
        )
        .expect("request");
        assert_eq!(parsed.file, Some(PathBuf::from("/tmp/x.log")));
        assert_eq!(parsed.limit, Duration::from_secs(DEFAULT_MINUTES * 60));
    }

    #[test]
    fn a_line_already_written_matches_at_once_and_the_cursor_passes_it() {
        let directory = scratch("matched");
        let log = directory.join("run.log");
        std::fs::write(&log, "frame 1\nRENDER EXIT 0\nframe 2\n").expect("log");
        let parsed = request(
            &input(&format!(
                r#"{{"kind":"wait","file":{},"match":"RENDER EXIT"}}"#,
                crate::json::quote(log.to_str().unwrap())
            )),
            "/w",
        )
        .expect("request");
        let result = wait(&parsed, &Signal::default());
        let data = result.get("data").expect("data");
        assert_eq!(data.get("reason").and_then(Json::as_str), Some("matched"));
        let file = data.get("file").expect("file");
        assert_eq!(
            file.get("matchedLine").and_then(Json::as_str),
            Some("RENDER EXIT 0")
        );
        assert_eq!(file.get("cursor").and_then(Json::as_str), Some("22"));
        assert!(
            file.get("tail")
                .and_then(Json::as_str)
                .unwrap()
                .ends_with("frame 2")
        );
    }

    #[test]
    fn a_line_written_later_ends_the_wait() {
        let directory = scratch("later");
        let log = directory.join("run.log");
        std::fs::write(&log, "EXIT old\n").expect("log");
        let writer = {
            let log = log.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(1_500));
                let mut file = std::fs::OpenOptions::new()
                    .append(true)
                    .open(&log)
                    .expect("append");
                // Written in two parts: the half line must not match alone.
                file.write_all(b"progress 50%\nHEVC EX").expect("write");
                file.flush().expect("flush");
                std::thread::sleep(Duration::from_millis(1_500));
                file.write_all(b"IT 0\n").expect("write");
            })
        };
        let parsed = request(
            &input(&format!(
                r#"{{"kind":"wait","file":{},"match":"^HEVC EXIT","from":"9","minutes":1}}"#,
                crate::json::quote(log.to_str().unwrap())
            )),
            "/w",
        )
        .expect("request");
        let started = Instant::now();
        let result = wait(&parsed, &Signal::default());
        writer.join().expect("writer");
        let data = result.get("data").expect("data");
        assert_eq!(data.get("reason").and_then(Json::as_str), Some("matched"));
        assert_eq!(
            data.get("file")
                .and_then(|file| file.get("matchedLine"))
                .and_then(Json::as_str),
            Some("HEVC EXIT 0")
        );
        assert!(started.elapsed() >= Duration::from_millis(2_500));
    }

    #[cfg(unix)]
    #[test]
    fn a_process_that_ends_ends_the_wait() {
        let mut child = Command::new("sleep").arg("2").spawn().expect("sleep");
        let pid = child.id();
        // Reaped by a thread, as a detached job is by init.
        let reaper = std::thread::spawn(move || child.wait());
        let parsed = request(
            &input(&format!(r#"{{"kind":"wait","pid":{pid},"minutes":1}}"#)),
            "/w",
        )
        .expect("request");
        let result = wait(&parsed, &Signal::default());
        reaper.join().expect("reaper").expect("status");
        let data = result.get("data").expect("data");
        assert_eq!(data.get("reason").and_then(Json::as_str), Some("exited"));
        let process = data.get("process").expect("process");
        assert_eq!(process.get("running").and_then(Json::as_bool), Some(false));
        assert!(data.get("note").is_none());
    }

    #[cfg(unix)]
    #[test]
    fn a_process_already_gone_is_said() {
        let parsed =
            request(&input(r#"{"kind":"wait","pid":999999,"minutes":1}"#), "/w").expect("request");
        let result = wait(&parsed, &Signal::default());
        let data = result.get("data").expect("data");
        assert_eq!(data.get("reason").and_then(Json::as_str), Some("exited"));
        assert!(data.get("note").is_some());
    }

    #[test]
    fn a_cancelled_wait_returns_at_once() {
        let directory = scratch("cancelled");
        let log = directory.join("run.log");
        std::fs::write(&log, "working\n").expect("log");
        let parsed = request(
            &input(&format!(
                r#"{{"kind":"wait","file":{},"match":"never"}}"#,
                crate::json::quote(log.to_str().unwrap())
            )),
            "/w",
        )
        .expect("request");
        let signal = Signal::default();
        signal.abort();
        let result = wait(&parsed, &signal);
        assert_eq!(result.get("status").and_then(Json::as_str), Some("blocked"));
    }

    #[test]
    fn a_wait_that_runs_out_says_how_to_go_on() {
        let directory = scratch("timeout");
        let log = directory.join("run.log");
        std::fs::write(&log, "screening 3/60\n").expect("log");
        let request = WaitRequest {
            pid: None,
            file: Some(log),
            file_label: Some("/tmp/p9/stages.log".into()),
            pattern: Some(Regex::new("SCREENING EXIT").unwrap()),
            from: 0,
            limit: Duration::from_millis(1_200),
        };
        let result = wait(&request, &Signal::default());
        let data = result.get("data").expect("data");
        assert_eq!(data.get("reason").and_then(Json::as_str), Some("timeout"));
        let file = data.get("file").expect("file");
        assert_eq!(
            file.get("tail").and_then(Json::as_str),
            Some("screening 3/60")
        );
        assert_eq!(file.get("cursor").and_then(Json::as_str), Some("15"));
        let next = data.get("nextWait").expect("nextWait");
        assert_eq!(next.get("from").and_then(Json::as_str), Some("15"));
        assert_eq!(
            next.get("match").and_then(Json::as_str),
            Some("SCREENING EXIT")
        );
    }

    #[test]
    fn a_truncated_log_is_read_again_from_its_start() {
        let directory = scratch("truncated");
        let log = directory.join("run.log");
        std::fs::write(&log, "DONE\n").expect("log");
        let mut scan = Scan::new(10_000);
        assert!(scan.find(&log, &Regex::new("DONE").unwrap()));
    }
}
