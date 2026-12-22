//! One-way backups of visible Markdown in an existing workspace.
//! The webview only supplies a saved workspace ID, never a path or Git arguments.
use crate::{
    files::{self, Error, Result},
    lock,
    workspaces::Store,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    io::{Read, Seek, Write},
    os::unix::process::CommandExt,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::Mutex,
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

mod status;
#[cfg(test)]
mod tests;

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    minutes: u16,
    target: String,
    pending: Option<Pending>,
    last_push: Option<u64>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
struct Pending {
    commit: String,
    base: String,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum Action {
    Inspect {
        #[serde(default)]
        remote: bool,
    },
    Configure {
        minutes: u16,
        target: String,
    },
    Run {
        target: String,
        manual: bool,
    },
}

fn problem(message: &str) -> Error {
    Error::new(409, message)
}

const CHANGED: &str = "The repository, branch or remote changed. Turn off backups and check the new destination before enabling them again.";
const HISTORY: &str = "The branch has other unpushed commits or is out of sync. Resolve this in Git, then check again.";
const OFFLINE: &str =
    "Couldn’t reach the remote branch. Check your connection, credentials and upstream branch.";
const SETUP: &str = "Set an upstream branch on a named Git remote, then check again.";

// No interactive prompts, shell command strings or raw stderr in the UI.
// A file for stdout also lets large, NUL-delimited status results exceed a pipe buffer.
fn git(dir: &Path, args: &[&str], input: Option<&[u8]>, failure: &str) -> Result<Vec<u8>> {
    let stdin = if let Some(data) = input {
        let mut file = tempfile::tempfile()?;
        file.write_all(data)?;
        file.rewind()?;
        Stdio::from(file)
    } else {
        Stdio::null()
    };
    let mut output = tempfile::tempfile()?;
    let mut command = Command::new("/usr/bin/git");
    for (key, _) in std::env::vars_os() {
        if key.to_string_lossy().starts_with("GIT_") {
            command.env_remove(key);
        }
    }
    #[cfg(test)]
    command
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1");
    let mut child = command
        .current_dir(dir)
        .args([
            "--no-optional-locks",
            "--literal-pathspecs",
            "-c",
            "core.fsmonitor=false",
        ])
        .args(args)
        .env("GIT_NO_REPLACE_OBJECTS", "1")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_ASKPASS", "/usr/bin/false")
        .env("GCM_INTERACTIVE", "never")
        .env("GIT_SSH_COMMAND", "/usr/bin/ssh -o BatchMode=yes")
        .env(
            "GIT_ALLOW_PROTOCOL",
            if cfg!(test) { "file" } else { "https:ssh:file" },
        )
        .stdin(stdin)
        .stdout(output.try_clone()?)
        .stderr(Stdio::null())
        .process_group(0)
        .spawn()
        .map_err(|_| {
            problem("Git couldn’t start. Install the Mac command line tools and try again.")
        })?;
    let start = Instant::now();
    loop {
        if let Some(status) = child.try_wait()? {
            if !status.success() {
                return Err(problem(failure));
            }
            output.rewind()?;
            let mut data = Vec::new();
            output.read_to_end(&mut data)?;
            return Ok(data);
        }
        if start.elapsed() > Duration::from_secs(30) {
            // Stop this invocation's entire group, including a stalled SSH client.
            unsafe {
                libc::kill(-(child.id() as i32), libc::SIGKILL);
            }
            child.wait()?;
            return Err(problem(failure));
        }
        thread::sleep(Duration::from_millis(10));
    }
}

fn read(dir: &Path, args: &[&str], failure: &str) -> Result<String> {
    String::from_utf8(git(dir, args, None, failure)?)
        .map(|s| s.trim_end_matches('\n').to_owned())
        .map_err(|_| problem(failure))
}

// Show enough to identify the destination without exposing credentials or query strings.
fn destination(url: &str) -> Result<String> {
    if let Ok(parsed) = tauri::Url::parse(url) {
        if matches!(parsed.scheme(), "ssh" | "https" | "file") {
            let host = parsed.host_str().unwrap_or("");
            let port = parsed.port().map(|v| format!(":{v}")).unwrap_or_default();
            return Ok(format!("{host}{port}{}", parsed.path()));
        }
    } else if url.starts_with('/') || url.starts_with("./") || url.starts_with("../") {
        return Ok(url.into());
    } else if let Some((host, path)) = url.split_once(':') {
        if !path.starts_with(':') && !host.contains('/') {
            return Ok(format!("{}:{path}", host.rsplit('@').next().unwrap_or("")));
        }
    }
    Err(problem("Choose an HTTPS, SSH or local Git remote."))
}

struct Repo {
    root: PathBuf,
    git_dir: PathBuf,
    branch: String,
    remote: String,
    remote_ref: String,
    upstream: String,
    target: String,
    destination: String,
}

fn in_worktree(folder: &Path) -> bool {
    folder.ancestors().any(|dir| dir.join(".git").exists())
}

// A modify/delete conflict can leave an ordinary-looking note on disk.
// Check the index at write time too, before a pending sidebar scan catches up.
pub fn ensure_merged(path: &Path) -> Result<()> {
    let Some(folder) = path.parent().filter(|dir| in_worktree(dir)) else {
        return Ok(());
    };
    let name = path
        .file_name()
        .and_then(|v| v.to_str())
        .ok_or_else(|| problem(SETUP))?;
    let entries = git(
        folder,
        &["ls-files", "--unmerged", "-z", "--", name],
        None,
        "Git couldn’t check for conflicts.",
    )?;
    if !entries.is_empty() {
        return Err(Error::new(
            423,
            "Resolve the Git conflict before changing this note.",
        ));
    }
    Ok(())
}

fn repo_root(folder: &Path) -> Result<PathBuf> {
    let missing =
        "This workspace isn’t in a Git repository. Open a tracked folder or set up Git first.";
    if !in_worktree(folder) {
        return Err(problem(missing));
    }
    let root = PathBuf::from(read(folder, &["rev-parse", "--show-toplevel"], missing)?);
    if !folder.starts_with(&root) || !root.is_absolute() {
        return Err(problem(missing));
    }
    Ok(root)
}

impl Repo {
    fn inspect(folder: &Path) -> Result<Self> {
        files::verify_root(folder)?;
        Self::from_root(folder, repo_root(folder)?)
    }

    fn from_root(folder: &Path, root: PathBuf) -> Result<Self> {
        let git_dir = PathBuf::from(read(folder, &["rev-parse", "--absolute-git-dir"], SETUP)?);
        let branch = read(
            folder,
            &["symbolic-ref", "--quiet", "HEAD"],
            "Check out a local branch before enabling backups.",
        )?;
        if !branch.starts_with("refs/heads/") {
            return Err(problem("Check out a local branch before enabling backups."));
        }
        if read(folder, &["remote"], SETUP)?.is_empty() {
            return Err(problem("No Git remote found. Add a remote and push this branch with an upstream, then check again."));
        }
        let format =
            "--format=%(refname)%00%(upstream:remotename)%00%(upstream:remoteref)%00%(upstream)";
        let refs = read(
            folder,
            &["for-each-ref", "--count=1", format, &branch],
            SETUP,
        )?;
        let fields: Vec<_> = refs.split('\0').collect();
        let [local, remote, remote_ref, upstream] = fields.as_slice() else {
            return Err(problem(SETUP));
        };
        if *local != branch
            || remote.is_empty()
            || *remote == "."
            || remote.starts_with('-')
            || !remote_ref.starts_with("refs/heads/")
            || !upstream.starts_with("refs/remotes/")
        {
            return Err(problem(SETUP));
        }
        let url = read(
            folder,
            &["remote", "get-url", "--push", "--all", remote],
            SETUP,
        )?;
        if url.is_empty()
            || url.contains('\n')
            || url != read(folder, &["remote", "get-url", remote], SETUP)?
        {
            return Err(problem(
                "Backups need one matching fetch and push address for the upstream remote.",
            ));
        }
        let destination = destination(&url)?;
        let target = format!(
            "{:x}",
            Sha256::digest(format!(
                "{}\0{}\0{refs}\0{url}",
                root.display(),
                git_dir.display()
            ))
        );
        Ok(Self {
            root,
            git_dir,
            branch,
            remote: remote.to_string(),
            remote_ref: remote_ref.to_string(),
            upstream: upstream.to_string(),
            target,
            destination,
        })
    }

    fn check(&self, saved: &Settings) -> Result<(String, String)> {
        if saved.minutes != 0 && self.target != saved.target {
            return Err(problem(CHANGED));
        }
        for marker in [
            "MERGE_HEAD",
            "REBASE_HEAD",
            "rebase-apply",
            "rebase-merge",
            "CHERRY_PICK_HEAD",
            "REVERT_HEAD",
            "sequencer",
            "BISECT_START",
            "index.lock",
        ] {
            if self.git_dir.join(marker).try_exists()? {
                return Err(problem(
                    "Another Git operation is in progress. Finish it before backing up.",
                ));
            }
        }
        read(
            &self.root,
            &[
                "diff",
                "--cached",
                "--quiet",
                "--no-ext-diff",
                "--ignore-submodules=none",
            ],
            "Git has staged changes or conflicts. Commit or unstage them first.",
        )?;
        read(
            &self.root,
            &["var", "GIT_AUTHOR_IDENT"],
            "Set your name and email in Git, then check again.",
        )?;
        let head = read(&self.root, &["rev-parse", "--verify", "HEAD"], SETUP)?;
        let base = read(
            &self.root,
            &["rev-parse", "--verify", &self.upstream],
            SETUP,
        )?;
        let ours = self.target == saved.target
            && saved
                .pending
                .as_ref()
                .is_some_and(|p| p.commit == head && p.base == base);
        if head != base && !ours {
            return Err(problem(HISTORY));
        }
        if head == base && self.target == saved.target {
            if let Some(pending) = &saved.pending {
                read(
                    &self.root,
                    &["merge-base", "--is-ancestor", &pending.commit, &head],
                    HISTORY,
                )?;
            }
        }
        Ok((head, base))
    }

    fn verify_remote(&self, base: &str) -> Result<()> {
        let refs = read(
            &self.root,
            &[
                "ls-remote",
                "--exit-code",
                "--refs",
                "--",
                &self.remote,
                &self.remote_ref,
            ],
            OFFLINE,
        )?;
        if refs != format!("{base}\t{}", self.remote_ref) {
            return Err(problem("The remote branch changed. The histories are out of sync. Review the incoming changes in Git."));
        }
        Ok(())
    }

    fn commit_notes(&self, folder: &Path, parent: &str) -> Result<Option<String>> {
        let failed =
            "Git couldn’t commit the notes. Check your Git identity, hooks and signing settings.";
        let mut paths = Vec::new();
        let mut new = Vec::new();
        for change in status::changes(&self.root, folder, true)? {
            let name = change.repo_path;
            paths.extend_from_slice(name.as_bytes());
            paths.push(0);
            if change.untracked {
                new.extend_from_slice(name.as_bytes());
                new.push(0);
            }
        }
        if paths.is_empty() {
            return Ok(None);
        }
        // The scan or a remote check can take time. Ensure we're still on the
        // branch the user approved before writing anything to the index.
        if read(&self.root, &["symbolic-ref", "--quiet", "HEAD"], CHANGED)? != self.branch
            || read(&self.root, &["rev-parse", "--verify", "HEAD"], HISTORY)? != parent
        {
            return Err(problem(HISTORY));
        }
        // --only leaves unrelated index entries alone. New files need an
        // intent-to-add entry before Git accepts them in a path-limited commit.
        let spec = "--pathspec-from-file=-";
        let nul = "--pathspec-file-nul";
        if !new.is_empty() {
            git(
                &self.root,
                &["add", "--intent-to-add", spec, nul],
                Some(&new),
                failed,
            )?;
        }
        let date = Command::new("/bin/date").arg("+%Y-%m-%d %H:%M").output()?;
        let message = format!(
            "Whitman backup · {}",
            String::from_utf8_lossy(&date.stdout).trim()
        );
        git(
            &self.root,
            &["commit", "--only", "-m", &message, spec, nul],
            Some(&paths),
            failed,
        )?;

        // Verify the actual commit before allowing it to leave this machine,
        // including the effects of any local hooks or concurrent Git operations.
        let commit = read(&self.root, &["rev-parse", "--verify", "HEAD"], HISTORY)?;
        if read(&self.root, &["show", "-s", "--format=%P", &commit], HISTORY)? != parent {
            return Err(problem(HISTORY));
        }
        let included = git(
            &self.root,
            &[
                "diff-tree",
                "-r",
                "--no-renames",
                "--name-only",
                "-z",
                parent,
                &commit,
            ],
            None,
            HISTORY,
        )?;
        let allowed: std::collections::HashSet<_> = paths.split(|&b| b == 0).collect();
        if included.split(|&b| b == 0).any(|p| !allowed.contains(p)) {
            return Err(problem(
                "The commit included unexpected files. Review it in Git before pushing.",
            ));
        }
        Ok(Some(commit))
    }

    fn push(&self, commit: &str, base: &str) -> Result<()> {
        self.verify_remote(base)?;
        let refspec = format!("{commit}:{}", self.remote_ref);
        read(
            &self.root,
            &[
                "push",
                "--no-follow-tags",
                "--recurse-submodules=no",
                "--",
                &self.remote,
                &refspec,
            ],
            "Push failed. Check your connection, Git credentials and remote branch.",
        )?;
        Ok(())
    }
}

pub fn perform(store: &Mutex<Store>, id: &str, action: Action) -> Result<Value> {
    let folder = lock(store)?.data.get(id)?.clone();
    let mut saved = folder.backup.unwrap_or_default();
    let save = |settings: &Settings| lock(store)?.set_backup(id, settings.clone());
    // Turning backups off must work even if Git, the folder or the remote is gone.
    if let Action::Configure { minutes: 0, .. } = action {
        saved.minutes = 0;
        save(&saved)?;
        return Ok(json!({ "settings": saved }));
    }

    let target = match &action {
        Action::Inspect { remote } => return status::inspect(&folder.root, &saved, *remote),
        Action::Configure { target, .. } | Action::Run { target, .. } => target,
    };
    let repo = Repo::inspect(&folder.root)?;
    let (head, base) = repo.check(&saved)?;
    if target != &repo.target {
        return Err(problem(CHANGED));
    }
    if saved.target != repo.target {
        saved = Settings {
            target: repo.target.clone(),
            ..Default::default()
        };
    }
    if let Action::Configure { minutes, .. } = action {
        if !matches!(minutes, 5 | 15 | 30 | 60) {
            return Err(problem("Choose a valid backup interval."));
        }
        if saved.minutes == 0 {
            repo.verify_remote(&base)?;
        }
        saved.minutes = minutes;
        save(&saved)?;
        return Ok(json!({ "settings": saved }));
    }
    if saved.minutes == 0 {
        if !matches!(action, Action::Run { manual: true, .. }) {
            return Err(problem("Automatic Git backups are off."));
        }
        repo.verify_remote(&base)?;
    }

    if let Some(commit) = repo.commit_notes(&folder.root, &head)? {
        saved.pending = Some(Pending {
            commit,
            base: base.clone(),
        });
        // Record exactly which commit may be retried, including after a restart.
        save(&saved)?;
    } else if head == base {
        // An external merge and push may already have included a pending backup.
        if saved.minutes != 0 {
            repo.verify_remote(&base)?;
        }
        if saved.pending.take().is_some() {
            save(&saved)?;
        }
        return Ok(json!({ "settings": saved, "message": "No Markdown changes to back up." }));
    }
    let pending = saved.pending.as_ref().ok_or_else(|| problem(HISTORY))?;
    let current = Repo::inspect(&folder.root)?;
    let (tip, upstream) = current.check(&saved)?;
    if current.target != saved.target || tip != pending.commit {
        return Err(problem(HISTORY));
    }
    if tip != upstream {
        if let Err(error) = current.push(&tip, &upstream) {
            return Ok(
                json!({ "settings": saved, "warning": format!("Committed locally. {}", error.message) }),
            );
        }
    }
    saved.pending = None;
    saved.last_push = Some(
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs(),
    );
    save(&saved)?;
    Ok(json!({ "settings": saved, "message": "Git backup complete." }))
}
