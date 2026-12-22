use super::*;
use std::{fs, os::unix::fs::symlink};
use tempfile::{tempdir, TempDir};

fn cmd(dir: &Path, args: &[&str]) -> String {
    let out = Command::new("/usr/bin/git")
        .current_dir(dir)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_ALLOW_PROTOCOL", "file")
        .args(args)
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{args:?}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8(out.stdout)
        .unwrap()
        .trim_end()
        .to_string()
}

struct Fixture {
    _temp: TempDir,
    repo: PathBuf,
    notes: PathBuf,
    remote: PathBuf,
    settings: PathBuf,
    store: Mutex<Store>,
    id: String,
    target: String,
}

impl Fixture {
    fn new() -> Self {
        let temp = tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let repo = root.join("project");
        let notes = repo.join("My notes");
        let remote = root.join("remote.git");
        let settings = root.join("settings");
        fs::create_dir_all(&notes).unwrap();
        cmd(
            &root,
            &["init", "--bare", "--initial-branch=main", "remote.git"],
        );
        cmd(&repo, &["init", "--initial-branch=main"]);
        cmd(&repo, &["config", "user.name", "Test"]);
        cmd(&repo, &["config", "user.email", "test@example.com"]);
        fs::write(repo.join(".gitignore"), "ignored.md\n").unwrap();
        fs::write(notes.join("edit.md"), "old").unwrap();
        fs::write(notes.join("delete.md"), "old").unwrap();
        cmd(&repo, &["add", "."]);
        cmd(&repo, &["commit", "-m", "Initial"]);
        cmd(&repo, &["remote", "add", "vault", remote.to_str().unwrap()]);
        cmd(&repo, &["push", "-u", "vault", "main"]);
        let mut store = Store::load(&settings).unwrap();
        let id = store.add(&notes).unwrap();
        let target = Repo::inspect(&notes).unwrap().target;
        Self {
            _temp: temp,
            repo,
            notes,
            remote,
            settings,
            store: Mutex::new(store),
            id,
            target,
        }
    }

    fn configure(&self, minutes: u16) -> Result<Value> {
        perform(
            &self.store,
            &self.id,
            Action::Configure {
                minutes,
                target: self.target.clone(),
            },
        )
    }

    fn run(&self) -> Result<Value> {
        perform(
            &self.store,
            &self.id,
            Action::Run {
                target: self.target.clone(),
                manual: false,
            },
        )
    }
}

#[test]
fn requires_a_repository_tracking_branch_and_reachable_remote() {
    let f = Fixture::new();
    assert!(Repo::inspect(&f.settings).is_err());
    assert!(f.configure(1).is_err());
    assert!(f.run().is_err());
    fs::rename(&f.remote, f.remote.with_extension("offline")).unwrap();
    assert_eq!(f.configure(15).unwrap_err().message, OFFLINE);
    assert!(f
        .store
        .lock()
        .unwrap()
        .data
        .get(&f.id)
        .unwrap()
        .backup
        .is_none());
    cmd(&f.repo, &["branch", "--unset-upstream"]);
    assert_eq!(f.configure(15).unwrap_err().message, SETUP);
    cmd(&f.repo, &["remote", "remove", "vault"]);
    assert!(f
        .configure(15)
        .unwrap_err()
        .message
        .contains("No Git remote"));
}

#[test]
fn only_visible_markdown_in_the_workspace_reaches_the_remote() {
    let f = Fixture::new();
    let info = perform(&f.store, &f.id, Action::Inspect { remote: false }).unwrap();
    assert_eq!(info["repo"]["remote"], "vault");
    assert_eq!(info["repo"]["remoteBranch"], "main");
    assert_eq!(f.configure(15).unwrap()["settings"]["minutes"], 15);
    fs::write(f.repo.join("outside.md"), "skip").unwrap();
    fs::write(f.notes.join("edit.md"), "new").unwrap();
    fs::remove_file(f.notes.join("delete.md")).unwrap();
    for dir in [".trash", ".obsidian", "node_modules", "Journal"] {
        fs::create_dir(f.notes.join(dir)).unwrap();
        fs::write(f.notes.join(dir).join("day.md"), "day").unwrap();
    }
    symlink(f.repo.join("outside.md"), f.notes.join("linked.md")).unwrap();
    for name in [
        "notes.txt",
        "ignored.md",
        ".private.md",
        "-[file].MARKDOWN",
        "a\nb.md",
    ] {
        fs::write(f.notes.join(name), "content").unwrap();
    }
    let result = f.run().unwrap();
    assert!(result["settings"]["lastPush"].is_number(), "{result}");
    assert_eq!(cmd(&f.remote, &["show", "main:My notes/edit.md"]), "new");
    let tree = cmd(&f.remote, &["ls-tree", "-r", "--name-only", "main"]);
    assert_eq!(tree, ".gitignore\nMy notes/-[file].MARKDOWN\nMy notes/Journal/day.md\n\"My notes/a\\nb.md\"\nMy notes/edit.md");
    assert!(f.run().unwrap()["message"]
        .as_str()
        .unwrap()
        .starts_with("No Markdown"));
    assert_eq!(cmd(&f.remote, &["rev-list", "--count", "main"]), "2");
    assert!(cmd(&f.repo, &["diff", "--cached", "--name-only"]).is_empty());
    assert!(f.configure(0).is_ok());
    assert!(f.run().is_err());
}

#[test]
fn stops_for_staged_files_other_commits_and_changed_destinations() {
    let f = Fixture::new();
    f.configure(5).unwrap();
    fs::write(f.notes.join("edit.md"), "new").unwrap();
    fs::write(f.repo.join("code.rs"), "unrelated").unwrap();
    cmd(&f.repo, &["add", "code.rs"]);
    assert!(f.run().unwrap_err().message.contains("staged"));
    assert_eq!(
        cmd(&f.repo, &["diff", "--cached", "--name-only"]),
        "code.rs"
    );
    cmd(&f.repo, &["commit", "-m", "My work"]);
    assert_eq!(f.run().unwrap_err().message, HISTORY);
    cmd(
        &f.repo,
        &["remote", "set-url", "vault", "/other/destination"],
    );
    assert_eq!(f.run().unwrap_err().message, CHANGED);
    assert_eq!(cmd(&f.remote, &["rev-list", "--count", "main"]), "1");
    cmd(&f.repo, &["checkout", "--detach"]);
    assert!(f.run().is_err());
    f.configure(0).unwrap();
}

#[test]
fn a_pending_push_survives_restart_and_retries_without_another_edit() {
    let f = Fixture::new();
    f.configure(30).unwrap();
    let offline = f.remote.with_extension("offline");
    fs::rename(&f.remote, &offline).unwrap();
    fs::write(f.notes.join("edit.md"), "one").unwrap();
    assert!(f.run().unwrap()["warning"].is_string());
    fs::write(f.notes.join("edit.md"), "two").unwrap();
    assert!(f.run().unwrap()["settings"]["pending"].is_object());
    fs::rename(&offline, &f.remote).unwrap();
    *f.store.lock().unwrap() = Store::load(&f.settings).unwrap();
    let result = f.run().unwrap();
    assert!(result["settings"]["pending"].is_null(), "{result}");
    assert_eq!(cmd(&f.remote, &["rev-list", "--count", "main"]), "3");
    assert_eq!(cmd(&f.remote, &["show", "main:My notes/edit.md"]), "two");
}

#[test]
fn manual_backup_works_at_repo_root_without_starting_a_schedule() {
    let f = Fixture::new();
    let root_id = f.store.lock().unwrap().add(&f.repo).unwrap();
    fs::write(f.repo.join("Root.md"), "root").unwrap();
    let action = Action::Run {
        target: f.target.clone(),
        manual: true,
    };
    let result = perform(&f.store, &root_id, action).unwrap();
    assert_eq!(result["settings"]["minutes"], 0);
    assert_eq!(cmd(&f.remote, &["show", "main:Root.md"]), "root");
    assert!(f
        .store
        .lock()
        .unwrap()
        .data
        .get(&f.id)
        .unwrap()
        .backup
        .is_none());
}

#[test]
fn refuses_another_writers_remote_history_and_leaves_their_work_intact() {
    let f = Fixture::new();
    f.configure(60).unwrap();
    let other = f.repo.parent().unwrap().join("other");
    cmd(
        &f.repo,
        &["clone", f.remote.to_str().unwrap(), other.to_str().unwrap()],
    );
    fs::write(other.join("README.md"), "another writer").unwrap();
    cmd(&other, &["add", "README.md"]);
    cmd(
        &other,
        &[
            "-c",
            "user.name=Other",
            "-c",
            "user.email=other@example.org",
            "commit",
            "-m",
            "New work",
        ],
    );
    cmd(&other, &["push"]);
    let advanced = cmd(&f.remote, &["rev-parse", "main"]);
    let info = perform(&f.store, &f.id, Action::Inspect { remote: true }).unwrap();
    assert!(info["warning"].as_str().unwrap().contains("out of sync"));
    assert!(f.run().unwrap_err().message.contains("out of sync"));
    assert_eq!(
        cmd(&f.repo, &["rev-parse", "main"]),
        cmd(&f.repo, &["rev-parse", "vault/main"])
    );
    fs::write(f.notes.join("edit.md"), "local work").unwrap();
    let result = f.run().unwrap();
    assert!(result["warning"].as_str().unwrap().contains("out of sync"));
    assert_eq!(cmd(&f.remote, &["rev-parse", "main"]), advanced);
    assert_eq!(cmd(&f.remote, &["show", "main:My notes/edit.md"]), "old");
    assert_eq!(
        fs::read_to_string(f.notes.join("edit.md")).unwrap(),
        "local work"
    );
    assert!(!f.repo.join("README.md").exists());
    cmd(&f.repo, &["fetch", "vault"]);
    let info = perform(&f.store, &f.id, Action::Inspect { remote: false }).unwrap();
    assert_eq!(info["ahead"], 1);
    assert_eq!(info["behind"], 1);
    cmd(&f.repo, &["merge", "--no-edit", "vault/main"]);
    cmd(&f.repo, &["push"]);
    assert!(f.run().unwrap()["settings"]["pending"].is_null());
}

#[test]
fn changed_branch_and_git_operations_pause_a_configured_workspace() {
    let f = Fixture::new();
    f.configure(5).unwrap();
    cmd(&f.repo, &["switch", "--track", "-c", "other", "vault/main"]);
    assert_eq!(f.run().unwrap_err().message, CHANGED);
    cmd(&f.repo, &["switch", "main"]);
    fs::write(f.repo.join(".git/MERGE_HEAD"), "in progress").unwrap();
    assert!(f.run().unwrap_err().message.contains("in progress"));
}

#[test]
fn sanitizes_remote_addresses() {
    assert_eq!(
        destination("https://user:secret@example.org/notes.git?token=test").unwrap(),
        "example.org/notes.git"
    );
    assert_eq!(
        destination("git@example.org:user/notes.git").unwrap(),
        "example.org:user/notes.git"
    );
}

#[test]
fn sidebar_lists_only_workspace_notes_even_when_backups_are_blocked() {
    let f = Fixture::new();
    fs::write(f.notes.join("edit.md"), "edited").unwrap();
    fs::remove_file(f.notes.join("delete.md")).unwrap();
    fs::write(f.notes.join("draft note.md"), "added").unwrap();
    fs::write(f.notes.join(".hidden.md"), "hidden").unwrap();
    fs::write(f.repo.join("outside.md"), "outside").unwrap();
    cmd(&f.repo, &["add", "outside.md"]);
    let inspect = || perform(&f.store, &f.id, Action::Inspect { remote: false }).unwrap();
    let info = inspect();
    assert!(info["issue"].as_str().unwrap().contains("staged"));
    assert_eq!(
        info["changes"],
        json!([
            {"path":"delete.md", "kind":"deleted", "missing":true},
            {"path":"edit.md", "kind":"modified", "missing":false},
            {"path":"draft note.md", "kind":"added", "missing":false},
        ])
    );
    assert_eq!(
        cmd(&f.repo, &["diff", "--cached", "--name-only"]),
        "outside.md"
    );
    cmd(&f.repo, &["remote", "remove", "vault"]);
    assert!(inspect()["setup"]
        .as_str()
        .unwrap()
        .contains("No Git remote"));
}

#[test]
fn merge_conflicts_stay_visible_until_git_resolves_them() {
    let f = Fixture::new();
    f.configure(15).unwrap();
    cmd(&f.repo, &["switch", "-c", "other"]);
    fs::write(f.notes.join("edit.md"), "incoming").unwrap();
    cmd(&f.repo, &["commit", "-am", "incoming"]);
    cmd(&f.repo, &["switch", "main"]);
    fs::write(f.notes.join("edit.md"), "local").unwrap();
    cmd(&f.repo, &["commit", "-am", "local"]);
    assert!(git(&f.repo, &["merge", "other"], None, "conflict").is_err());
    let inspect = || perform(&f.store, &f.id, Action::Inspect { remote: false }).unwrap();
    let info = inspect();
    assert_eq!(info["changes"][0]["kind"], "conflict");
    assert_eq!(info["changes"][0]["path"], "edit.md");
    assert!(info["issue"].as_str().unwrap().contains("conflicting"));
    fs::write(f.notes.join("edit.md"), "resolved on disk").unwrap();
    assert_eq!(
        ensure_merged(&f.notes.join("edit.md")).unwrap_err().status,
        423
    );
    assert!(ensure_merged(&f.notes).is_err());
    ensure_merged(&f.notes.join("delete.md")).unwrap();
    assert_eq!(inspect()["changes"][0]["kind"], "conflict");
    assert!(f.run().is_err());
    cmd(&f.repo, &["add", "My notes/edit.md"]);
    ensure_merged(&f.notes.join("edit.md")).unwrap();
    assert!(inspect()["issue"].as_str().unwrap().contains("operation"));
    cmd(&f.repo, &["commit", "-m", "Merge"]);
    assert_eq!(inspect()["ahead"], 3);
    cmd(&f.repo, &["push"]);
    assert!(inspect()["issue"].is_null());
    assert!(inspect()["changes"].as_array().unwrap().is_empty());
}
