// Read-only workspace status. A merge can block backup setup, so collect the
// list of files independently of credentials, upstream and branch validation.
use super::*;

#[derive(Serialize)]
pub(super) struct Change {
    path: String,
    kind: &'static str,
    missing: bool,
    #[serde(skip)]
    pub repo_path: String,
    #[serde(skip)]
    pub untracked: bool,
}

// Share the same path filtering for the sidebar and the commit pathspec.
pub(super) fn changes(root: &Path, folder: &Path, for_commit: bool) -> Result<Vec<Change>> {
    let status = git(
        folder,
        &[
            "status",
            "--porcelain=v1",
            "-z",
            "--no-renames",
            "--untracked-files=all",
            "--",
            ".",
        ],
        None,
        "Git couldn’t check the workspace files.",
    )?;
    let mut changes = vec![];
    for item in status.split(|&b| b == 0).filter(|item| !item.is_empty()) {
        let untracked = item.starts_with(b"?? ");
        if for_commit && !item.starts_with(b" ") && !untracked {
            return Err(problem(
                "Git has staged changes or conflicts. Commit or unstage them first.",
            ));
        }
        let Some(name) = item.get(3..).and_then(|p| std::str::from_utf8(p).ok()) else {
            continue;
        };
        let file = root.join(name);
        let Ok(relative) = file.strip_prefix(folder) else {
            continue;
        };
        if !files::markdown(name)
            || !relative
                .iter()
                .all(|p| files::visible(&p.to_string_lossy()))
        {
            continue;
        }
        let code = &item[..2];
        let conflict = code.contains(&b'U') || matches!(code, b"AA" | b"DD");
        let missing = match file.symlink_metadata() {
            Ok(meta) if meta.is_file() && file.canonicalize()? == file => false,
            Err(e)
                if e.kind() == std::io::ErrorKind::NotFound
                    && (conflict || code.contains(&b'D')) =>
            {
                true
            }
            _ => continue,
        };
        let kind = if conflict {
            "conflict"
        } else if missing {
            "deleted"
        } else if untracked || code.contains(&b'A') {
            "added"
        } else {
            "modified"
        };
        changes.push(Change {
            path: relative.to_string_lossy().into_owned(),
            kind,
            missing,
            repo_path: name.to_owned(),
            untracked,
        });
    }
    Ok(changes)
}

pub(super) fn inspect(folder: &Path, saved: &Settings, remote: bool) -> Result<Value> {
    files::verify_root(folder)?;
    let mut result = json!({ "settings": saved });
    let root = match repo_root(folder) {
        Ok(root) => root,
        Err(e) => {
            result["setup"] = json!(e.message);
            return Ok(result);
        }
    };
    let entries = changes(&root, folder, false)?;
    let conflicted = entries.iter().any(|entry| entry.kind == "conflict");
    result["changes"] = json!(entries);
    if conflicted {
        result["issue"] = json!(
            "Resolve the conflicting notes in Git. Whitman will check again when the files change."
        );
    }
    let repo = match Repo::from_root(folder, root) {
        Ok(repo) => repo,
        Err(e) => {
            result["setup"] = json!(e.message);
            return Ok(result);
        }
    };
    result["repo"] = json!({
        "root": repo.root, "branch": repo.branch.trim_start_matches("refs/heads/"),
        "remote": repo.remote, "remoteBranch": repo.remote_ref.trim_start_matches("refs/heads/"),
        "destination": repo.destination, "target": repo.target,
    });
    if conflicted {
        return Ok(result);
    }
    match repo.check(saved) {
        Err(e) => {
            if e.message == HISTORY {
                // These are counts against the last known upstream, never a fetch or pull.
                let range = format!("HEAD...{}", repo.upstream);
                let counts = read(
                    &repo.root,
                    &["rev-list", "--left-right", "--count", &range],
                    HISTORY,
                )?;
                if let Some((ahead, behind)) = counts.split_once('\t') {
                    result["ahead"] = json!(ahead.parse::<u64>().ok());
                    result["behind"] = json!(behind.parse::<u64>().ok());
                }
            }
            result["issue"] = json!(e.message);
        }
        Ok((head, base)) => {
            if head == base {
                result["settings"]["pending"] = Value::Null;
            }
            if remote {
                if let Err(e) = repo.verify_remote(&base) {
                    result["warning"] = json!(e.message);
                }
            }
        }
    }
    Ok(result)
}
