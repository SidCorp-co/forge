//! A fake `claude` for this module's tests: a script over a state directory, answering the verbs
//! the box runs (`agents --json`, `stop`, `rm`, `--bg`) from files the test writes, and recording
//! each call. Set as this thread's `claude` ([`super::FAKE_CLAUDE`]) while it lives, so a test never
//! reaches this box's own background service.
//!
//! Two shapes of roster: a whole `roster.json` the test swaps ([`FakeClaude::new`]), or a list
//! kept as one file per entry ([`FakeClaude::listing`]), where `stop`, `rm` and `--bg` change the
//! entries as Claude Code does: `rm` takes the entry off the list and keeps its conversation, and
//! `--bg --resume <session>` continues a kept conversation under its own id (ISS-2382).

use std::path::{Path, PathBuf};

pub(crate) struct FakeClaude {
    pub(crate) dir: PathBuf,
}

const SCRIPT: &str = r#"#!/bin/sh
state='STATE'
entries="$state/entries"
case "$1" in
  agents)
    if [ -d "$entries" ]; then
      printf '['; sep=''
      for f in "$entries"/*.json; do
        [ -f "$f" ] || continue
        if [ "$3" != "--all" ] && ! grep -q '"pid"' "$f"; then continue; fi
        printf '%s' "$sep"; cat "$f"; sep=','
      done
      printf ']\n'
    elif [ -f "$state/holder" ] && ! kill -0 "$(cat "$state/holder")" 2>/dev/null; then
      cat "$state/freed.json"
    else
      cat "$state/roster.json"
    fi ;;
  stop)
    echo "$2" >> "$state/stops"
    if [ -f "$state/on-stop/$2.json" ]; then mv "$state/on-stop/$2.json" "$entries/$2.json"; fi
    if [ -f "$state/on-stop.json" ]; then cp "$state/on-stop.json" "$state/roster.json"; fi ;;
  rm)
    echo "$2" >> "$state/rms"
    if [ -f "$state/rm-refused/$2" ]; then cat "$state/rm-refused/$2" >&2; exit 1; fi
    if [ ! -f "$entries/$2.json" ]; then echo "No session matching '$2'" >&2; exit 1; fi
    mv "$entries/$2.json" "$state/removed/$2.json"
    echo "removed $2" ;;
  --bg)
    if [ -d "$entries" ]; then
      echo "$*" >> "$state/launches"
      name=''; resume=''
      while [ $# -gt 0 ]; do
        case "$1" in
          --) break ;;
          --name) name="$2"; shift ;;
          --resume) resume="$2"; shift ;;
        esac
        shift
      done
      id="b$(ls "$state/conversations" | wc -l | tr -d ' ')x$$"
      if [ -n "$resume" ]; then
        if [ ! -f "$state/conversations/$resume" ]; then
          echo "No conversation found with session ID: $resume" >&2; exit 1
        fi
        sid="$resume"
      else
        sid="s-$id"
        : > "$state/conversations/$sid"
      fi
      printf '{"pid":999999999,"id":"%s","kind":"background","sessionId":"%s","name":"%s","status":"idle","state":"idle","startedAt":9}' \
        "$id" "$sid" "$name" > "$entries/$id.json"
      printf 'backgrounded \302\267 %s \302\267 %s\n' "$id" "$name"
      exit 0
    fi
    echo "$*" >> "$state/launches"
    if [ -f "$state/on-bg.json" ]; then
      cp "$state/on-bg.json" "$state/roster.json"
      cp "$state/on-bg.json" "$state/freed.json"
    fi
    cat "$state/bg-said" ;;
  *) echo "fake claude: no answer for $*" >&2; exit 2 ;;
esac
"#;

impl FakeClaude {
    /// A fake whose roster is `roster` (the JSON `claude agents --json` prints).
    pub(crate) fn new(tag: &str, roster: &str) -> Self {
        use std::os::unix::fs::PermissionsExt as _;
        let dir = std::env::temp_dir().join(format!(
            "forge-fake-claude-{}-{tag}-{}",
            std::process::id(),
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let script = dir.join("claude");
        let body = SCRIPT.replace("STATE", &dir.to_string_lossy());
        let staged = dir.join("claude.staged");
        std::fs::write(&staged, body).unwrap();
        std::fs::set_permissions(&staged, std::fs::Permissions::from_mode(0o755)).unwrap();
        std::fs::rename(&staged, &script).unwrap();
        Self::until_exec_free(&script);
        let fake = Self { dir };
        fake.write("roster.json", roster);
        super::FAKE_CLAUDE.with(|f| *f.borrow_mut() = Some(script));
        fake
    }

    /// Wait until `script` can be exec'd. A parallel test's `fork` between our write's open and
    /// close leaves a child holding a write fd to this inode until its own `exec`, and exec of a
    /// file held open for writing is ETXTBSY; closing and renaming do not release that copy.
    /// Our fd is closed, so no new copy appears: the spawn succeeds as soon as the children exec.
    fn until_exec_free(script: &Path) {
        for _ in 0..500 {
            match std::process::Command::new(script)
                .arg("--probe")
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status()
            {
                Err(e) if e.raw_os_error() == Some(26) => {
                    std::thread::sleep(std::time::Duration::from_millis(10));
                }
                _ => return,
            }
        }
        panic!(
            "fake claude {} stayed busy for writing for 5s",
            script.display()
        );
    }

    /// A fake whose roster is kept one entry a file, each of `entries` (one JSON object, its
    /// short `id` set) with its conversation kept, so `stop`, `rm` and `--bg` change it.
    pub(crate) fn listing(tag: &str, entries: &[String]) -> Self {
        let fake = Self::new(tag, "[]");
        for dir in [
            "entries",
            "on-stop",
            "removed",
            "rm-refused",
            "conversations",
        ] {
            std::fs::create_dir_all(fake.at(dir)).unwrap();
        }
        for e in entries {
            fake.entry(e);
        }
        fake
    }

    /// Add or replace one entry of a [`FakeClaude::listing`], its conversation kept.
    pub(crate) fn entry(&self, entry: &str) {
        let v: serde_json::Value = serde_json::from_str(entry).unwrap();
        let id = v["id"].as_str().expect("an entry with a short id");
        self.write(&format!("entries/{id}.json"), entry);
        if let Some(sid) = v["sessionId"].as_str() {
            self.write(&format!("conversations/{sid}"), "");
        }
    }

    /// The entry `claude stop <id>` leaves in a [`FakeClaude::listing`]; without one, a stop
    /// takes nothing.
    pub(crate) fn on_stop_entry(&self, entry: &str) {
        let v: serde_json::Value = serde_json::from_str(entry).unwrap();
        let id = v["id"].as_str().expect("an entry with a short id");
        self.write(&format!("on-stop/{id}.json"), entry);
    }

    /// `claude rm <id>` refuses, printing `said` and exiting 1, as Claude Code does for an
    /// unsafe worktree or unpushed commits.
    pub(crate) fn refuse_rm(&self, id: &str, said: &str) {
        self.write(&format!("rm-refused/{id}"), said);
    }

    /// The short ids a [`FakeClaude::listing`] lists now, sorted.
    pub(crate) fn listed_ids(&self) -> Vec<String> {
        let mut ids: Vec<String> = std::fs::read_dir(self.at("entries"))
            .unwrap()
            .flatten()
            .filter_map(|e| {
                e.file_name()
                    .to_str()
                    .and_then(|n| n.strip_suffix(".json"))
                    .map(str::to_string)
            })
            .collect();
        ids.sort();
        ids
    }

    /// Whether the conversation `session_id` is still kept (a `claude --resume` finds it).
    pub(crate) fn keeps_conversation(&self, session_id: &str) -> bool {
        self.at(&format!("conversations/{session_id}")).is_file()
    }

    /// What `claude --bg` prints, and the roster it leaves (`None`: unchanged).
    pub(crate) fn on_bg(&self, said: &str, roster_after: Option<&str>) {
        self.write("bg-said", said);
        if let Some(r) = roster_after {
            self.write("on-bg.json", r);
        }
    }

    /// The roster a `claude stop` leaves; without one, a stop takes nothing.
    pub(crate) fn on_stop(&self, roster_after: &str) {
        self.write("on-stop.json", roster_after);
    }

    /// Replace the roster `claude agents --json` prints.
    pub(crate) fn roster(&self, roster: &str) {
        self.write("roster.json", roster);
    }

    /// The roster printed once the process `pid` has exited, as a session's leaves the roster
    /// with its process.
    pub(crate) fn freed_when_gone(&self, pid: u32, roster_after: &str) {
        self.write("freed.json", roster_after);
        self.write("holder", &pid.to_string());
    }

    /// The calls recorded under `what` (`stops`, `rms`, `launches`), one a line.
    pub(crate) fn calls(&self, what: &str) -> String {
        std::fs::read_to_string(self.dir.join(what)).unwrap_or_default()
    }

    fn write(&self, name: &str, body: &str) {
        std::fs::write(self.at(name), body).unwrap();
    }

    fn at(&self, name: &str) -> PathBuf {
        Path::new(&self.dir).join(name)
    }
}

impl Drop for FakeClaude {
    fn drop(&mut self) {
        super::FAKE_CLAUDE.with(|f| *f.borrow_mut() = None);
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}
