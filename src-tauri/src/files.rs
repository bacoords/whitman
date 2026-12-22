use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    ffi::CString,
    fs::{self, OpenOptions},
    io::{self, Read, Write},
    os::unix::{
        ffi::OsStrExt,
        fs::{MetadataExt, OpenOptionsExt, PermissionsExt},
    },
    path::{Path, PathBuf},
    process::Command,
    time::SystemTime,
};
use tempfile::NamedTempFile;
use uuid::Uuid;

#[derive(Debug, Serialize)]
pub struct Error {
    pub status: u16,
    pub message: String,
}

pub type Result<T> = std::result::Result<T, Error>;

impl Error {
    pub fn new(status: u16, message: &str) -> Self {
        Self {
            status,
            message: message.to_owned(),
        }
    }
}

impl From<io::Error> for Error {
    fn from(e: io::Error) -> Self {
        match e.kind() {
            io::ErrorKind::AlreadyExists => {
                Self::new(409, "That name already exists. Choose another name.")
            }
            io::ErrorKind::NotFound => Self::new(
                404,
                "This file or folder is missing. Check its location and try again.",
            ),
            io::ErrorKind::PermissionDenied => Self::new(
                403,
                "Check that Whitman has permission to access this folder.",
            ),
            _ => Self::new(500, &format!("Could not complete the file operation. {e}")),
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum Action {
    Create {
        path: String,
    },
    Read {
        path: String,
    },
    Save {
        path: String,
        revision: String,
        text: String,
    },
    Move {
        path: String,
        revision: String,
        target: String,
    },
    Trash {
        path: String,
        revision: String,
    },
    Restore {
        token: String,
    },
    Daily {
        path: String,
    },
    Reveal {
        path: String,
    },
}

const LIMIT: u64 = 1024 * 1024;

pub fn visible(part: &str) -> bool {
    !part.is_empty()
        && !part.starts_with('.')
        && !part.eq_ignore_ascii_case("node_modules")
        && !part.contains([':', '\\', '\0'])
}

pub fn markdown(path: &str) -> bool {
    path.rsplit_once('.').is_some_and(|(_, ext)| {
        ext.eq_ignore_ascii_case("md") || ext.eq_ignore_ascii_case("markdown")
    })
}

fn directory(path: &Path, create: bool) -> Result<()> {
    if create {
        match fs::create_dir(path) {
            Ok(()) => (),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => (),
            Err(e) => return Err(e.into()),
        }
    }
    if !path.symlink_metadata()?.is_dir() {
        return Err(Error::new(
            403,
            "Choose an existing folder without symbolic links.",
        ));
    }
    Ok(())
}

pub fn verify_root(root: &Path) -> Result<()> {
    if !root.is_absolute() || root.canonicalize()? != root || !root.is_dir() {
        return Err(Error::new(
            403,
            "This workspace has moved. Choose the folder again.",
        ));
    }
    Ok(())
}

fn resolve(root: &Path, relative: &str) -> Result<PathBuf> {
    if !markdown(relative) {
        return Err(Error::new(
            400,
            "Choose a Markdown file inside the workspace.",
        ));
    }
    resolve_item(root, relative)
}

// A single trailing slash identifies a folder. Validate the leaf separately
// because the destination of a move must not exist yet.
fn resolve_item(root: &Path, relative: &str) -> Result<PathBuf> {
    let name = relative.strip_suffix('/').unwrap_or(relative);
    if !(relative.ends_with('/') || markdown(relative)) || !name.split('/').all(visible) {
        return Err(Error::new(
            400,
            "Choose a Markdown file or folder inside the workspace.",
        ));
    }
    let mut file = root.to_owned();
    let mut parts = name.split('/').peekable();
    while let Some(part) = parts.next() {
        file.push(part);
        if parts.peek().is_some() {
            directory(&file, false)?;
        }
    }
    Ok(file)
}

fn visit(
    dir: &Path,
    prefix: &str,
    files: &mut Vec<(String, Option<SystemTime>)>,
    dirs: &mut Vec<String>,
) -> io::Result<()> {
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        if !visible(&name) {
            continue;
        }
        let kind = entry.file_type()?;
        if kind.is_file() && markdown(&name) {
            let modified = entry.metadata().and_then(|info| info.modified()).ok();
            files.push((format!("{prefix}{name}"), modified));
        } else if kind.is_dir() {
            let child = format!("{prefix}{name}/");
            match visit(&entry.path(), &child, files, dirs) {
                Ok(()) => dirs.push(child),
                Err(e)
                    if matches!(
                        e.kind(),
                        io::ErrorKind::NotFound | io::ErrorKind::PermissionDenied
                    ) =>
                {
                    ()
                }
                Err(e) => return Err(e),
            }
        }
    }
    Ok(())
}

fn revision(data: &[u8]) -> String {
    format!("{:x}", Sha256::digest(data))
}

struct Note {
    text: String,
    revision: String,
    mode: u32,
}

fn read(path: &Path) -> Result<Note> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW_ANY | libc::O_NONBLOCK)
        .open(path)?;
    let info = file.metadata()?;
    if !info.is_file() || info.len() > LIMIT {
        return Err(Error::new(400, "Choose a UTF-8 Markdown file up to 1 MiB."));
    }
    let mut text = String::new();
    file.take(LIMIT + 1)
        .read_to_string(&mut text)
        .map_err(|_| Error::new(400, "Could not read the note. Check that it uses UTF-8."))?;
    if text.len() as u64 > LIMIT {
        return Err(Error::new(413, "The note exceeds 1 MiB."));
    }
    Ok(Note {
        revision: revision(text.as_bytes()),
        text,
        mode: info.mode() & 0o777,
    })
}

fn compare(path: &Path, expected: &str) -> Result<Note> {
    let file = read(path)?;
    if file.revision != expected {
        return Err(Error::new(
            409,
            "The file changed on disk. Review the latest version and try again.",
        ));
    }
    Ok(file)
}

fn save(path: &Path, expected: &str, text: &str) -> Result<Value> {
    if text.len() as u64 > LIMIT {
        return Err(Error::new(
            413,
            "The note exceeds 1 MiB. Shorten it to save.",
        ));
    }
    let current = compare(path, expected)?;
    if current.text != text {
        crate::backup::ensure_merged(path)?;
        let mut temp = NamedTempFile::new_in(path.parent().unwrap())?;
        temp.write_all(text.as_bytes())?;
        temp.as_file()
            .set_permissions(fs::Permissions::from_mode(current.mode))?;
        temp.as_file().sync_all()?;
        compare(path, expected)?;
        temp.persist(path).map_err(|e| e.error)?;
    }
    Ok(json!({ "revision": revision(text.as_bytes()) }))
}

fn create(path: &Path) -> io::Result<()> {
    OpenOptions::new()
        .write(true)
        .create_new(true)
        .custom_flags(libc::O_NOFOLLOW_ANY)
        .open(path)?;
    Ok(())
}

fn item_metadata(path: &Path, folder: bool) -> Result<fs::Metadata> {
    let info = path.symlink_metadata()?;
    if (folder && !info.is_dir()) || (!folder && !info.is_file()) {
        return Err(Error::new(
            400,
            "Choose a regular file or folder without symbolic links.",
        ));
    }
    Ok(info)
}

fn folder_revision(path: &Path) -> Result<String> {
    let info = item_metadata(path, true)?;
    Ok(format!(
        "{}:{}:{}:{}",
        info.dev(),
        info.ino(),
        info.mtime(),
        info.mtime_nsec()
    ))
}

fn checked_source(root: &Path, path: &str, expected: &str) -> Result<PathBuf> {
    let source = resolve_item(root, path)?;
    crate::backup::ensure_merged(&source)?;
    if path.ends_with('/') {
        if folder_revision(&source)? != expected {
            return Err(Error::new(
                409,
                "The folder changed on disk. Review the latest version and try again.",
            ));
        }
    } else {
        compare(&source, expected)?;
    }
    Ok(source)
}

fn move_item(from: &Path, to: &Path, folder: bool) -> Result<()> {
    let source = item_metadata(from, folder)?;
    let a = CString::new(from.as_os_str().as_bytes()).unwrap();
    let b = CString::new(to.as_os_str().as_bytes()).unwrap();
    // Both strings live through this call. macOS checks destination existence atomically.
    if unsafe { libc::renamex_np(a.as_ptr(), b.as_ptr(), libc::RENAME_EXCL) } == 0 {
        return Ok(());
    }
    let error = io::Error::last_os_error();
    // On case-insensitive volumes a spelling change can refer to the same directory entry.
    if error.kind() == io::ErrorKind::AlreadyExists
        && (folder || source.nlink() == 1)
        && from.parent() == to.parent()
    {
        let dest = to.symlink_metadata()?;
        if source.dev() == dest.dev() && source.ino() == dest.ino() {
            return Ok(fs::rename(from, to)?);
        }
    }
    Err(error.into())
}

fn daily_note(root: &Path, path: &str) -> Result<Value> {
    // Validate the full relative path before creating even the first directory.
    if !path.ends_with(".md") || !path.split('/').all(visible) {
        return Err(Error::new(
            400,
            "Choose a Markdown file inside the workspace.",
        ));
    }
    let mut parent = root.to_owned();
    if let Some((folders, _)) = path.rsplit_once('/') {
        for part in folders.split('/') {
            parent.push(part);
            directory(&parent, true)?;
        }
    }
    let file = root.join(path);
    let created = match create(&file) {
        Ok(()) => true,
        Err(e)
            if e.kind() == io::ErrorKind::AlreadyExists && file.symlink_metadata()?.is_file() =>
        {
            false
        }
        Err(e) => return Err(e.into()),
    };
    Ok(json!({ "path": path, "created": created }))
}

// Undo tokens are valid for one workspace during the running application.
#[derive(Default)]
pub struct Trash(HashMap<String, (String, String)>);

pub fn listing(root: &Path, id: &str) -> Result<Value> {
    verify_root(root)?;
    let (mut files, mut directories) = (vec![], vec![]);
    visit(root, "", &mut files, &mut directories)?;
    // The sidebar sorts by name in listFolder. Keep one extra suggestion in
    // case today's pinned note is among the eight most recently edited files.
    files.sort_unstable_by(|(a, at), (b, bt)| bt.cmp(at).then_with(|| a.cmp(b)));
    let paths: Vec<_> = files.into_iter().map(|(path, _)| path).collect();
    Ok(json!({
        "id": id,
        "name": root.file_name().unwrap_or(root.as_os_str()).to_string_lossy(),
        "platform": "darwin",
        "prefix": format!("{}/", root.to_string_lossy().trim_end_matches('/')),
        "files": paths,
        "recent": &paths[..paths.len().min(9)],
        "directories": directories
    }))
}

pub fn perform(root: &Path, id: &str, action: Action, trash: &mut Trash) -> Result<Value> {
    verify_root(root)?;
    match action {
        Action::Daily { path } => daily_note(root, &path),
        Action::Read { path } if path.ends_with('/') => {
            let rev = folder_revision(&resolve_item(root, &path)?)?;
            Ok(json!({ "revision": rev }))
        }
        Action::Read { path } => {
            let note = read(&resolve(root, &path)?)?;
            Ok(json!({ "text": note.text, "revision": note.revision }))
        }
        Action::Save {
            path,
            revision,
            text,
        } => save(&resolve(root, &path)?, &revision, &text),
        Action::Create { path } => {
            let target = resolve_item(root, &path)?;
            if path.ends_with('/') {
                fs::create_dir(target)?;
            } else {
                create(&target)?;
            }
            Ok(json!({ "path": path }))
        }
        Action::Move {
            path,
            revision,
            target,
        } => {
            let folder = path.ends_with('/');
            if folder != target.ends_with('/') || (folder && target.starts_with(&path)) {
                return Err(Error::new(
                    400,
                    "Choose a valid destination outside the folder being moved.",
                ));
            }
            let source = checked_source(root, &path, &revision)?;
            move_item(&source, &resolve_item(root, &target)?, folder)?;
            Ok(json!({ "path": target }))
        }
        Action::Trash { path, revision } => {
            let source = checked_source(root, &path, &revision)?;
            let token = Uuid::new_v4().to_string();
            let dir = root.join(".trash");
            directory(&dir, true)?;
            move_item(
                &source,
                &dir.join(format!(
                    "{token}-{}",
                    source.file_name().unwrap().to_string_lossy()
                )),
                path.ends_with('/'),
            )?;
            trash.0.insert(token.clone(), (id.to_owned(), path.clone()));
            Ok(json!({ "path": path, "token": token }))
        }
        Action::Restore { token } => {
            let (_, path) = trash
                .0
                .get(&token)
                .filter(|(folder, _)| folder == id)
                .ok_or_else(|| Error::new(404, "This item can no longer be restored here."))?;
            let target = resolve_item(root, path)?;
            let dir = root.join(".trash");
            directory(&dir, false)?;
            move_item(
                &dir.join(format!(
                    "{token}-{}",
                    target.file_name().unwrap().to_string_lossy()
                )),
                &target,
                path.ends_with('/'),
            )?;
            let result = json!({ "path": path });
            trash.0.remove(&token);
            Ok(result)
        }
        Action::Reveal { path } => {
            let target = resolve_item(root, &path)?;
            item_metadata(&target, path.ends_with('/'))?;
            if !Command::new("/usr/bin/open")
                .arg("-R")
                .arg(target)
                .status()?
                .success()
            {
                return Err(Error::new(
                    400,
                    "Could not reveal the item in Finder. Check its location.",
                ));
            }
            Ok(json!({ "path": path }))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    #[test]
    fn revisions_and_atomic_writes() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().canonicalize().unwrap().join("Note.md");
        fs::write(&path, "\u{feff}One\r\n").unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o640)).unwrap();
        let original = read(&path).unwrap();
        assert_eq!(original.text, "\u{feff}One\r\n");
        let inode = path.metadata().unwrap().ino();
        let written = save(&path, &original.revision, "Two").unwrap();
        assert_ne!(inode, path.metadata().unwrap().ino());
        let current = read(&path).unwrap();
        assert_eq!(written["revision"], current.revision);
        assert_eq!(current.mode, 0o640);
        assert_eq!(
            save(&path, &original.revision, "Stale").unwrap_err().status,
            409
        );
        assert_eq!(
            save(&path, &current.revision, &"x".repeat(LIMIT as usize + 1))
                .unwrap_err()
                .status,
            413
        );
        assert_eq!(fs::read_to_string(path).unwrap(), "Two");
    }

    #[test]
    fn creates_empty_folders_only_in_existing_workspace_directories() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let outside = tempfile::tempdir().unwrap();
        symlink(outside.path(), root.join("Outside")).unwrap();
        let create_item = |path: &str| {
            perform(
                &root,
                "a",
                Action::Create { path: path.into() },
                &mut Trash::default(),
            )
        };

        for path in ["Projects/", "Projects/Ideas/"] {
            assert_eq!(create_item(path).unwrap()["path"], path);
            assert!(root.join(path).is_dir());
            assert_eq!(create_item(path).unwrap_err().status, 409);
        }
        assert!(root
            .join("Projects/Ideas")
            .read_dir()
            .unwrap()
            .next()
            .is_none());
        create_item("Projects/Ideas/Plan.md").unwrap();
        assert_eq!(
            create_item("Projects/Ideas/Plan.md/").unwrap_err().status,
            409
        );
        assert!(root.join("Projects/Ideas/Plan.md").is_file());
        for path in [
            "/",
            ".hidden/",
            "../",
            "Projects/../Other/",
            "Outside/New/",
            "Missing/Child/",
            "node_modules/",
            "New",
        ] {
            assert!(create_item(path).is_err(), "{path}");
        }
        assert!(!root.join("Missing").exists());
        assert!(outside.path().read_dir().unwrap().next().is_none());
    }

    #[test]
    fn limits_access_to_visible_notes_in_workspace() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let outside = tempfile::tempdir().unwrap();
        fs::write(root.join("Note.MD"), "OK").unwrap();
        fs::write(root.join("note.txt"), "skip").unwrap();
        fs::write(root.join(".private.md"), "skip").unwrap();
        fs::create_dir(root.join("Projects")).unwrap();
        symlink(outside.path(), root.join("Outside")).unwrap();
        symlink(root.join("Note.MD"), root.join("Link.md")).unwrap();
        for path in [
            "../secret.md",
            ".private.md",
            "foo/../test.md",
            "note.txt",
            "/other.md",
            "Outside/note.md",
            "node_modules/x.md",
            "a\\b.md",
        ] {
            assert!(resolve(&root, path).is_err(), "{path}");
        }
        assert!(read(&root.join("Link.md")).is_err());
        let data = listing(&root, "a").unwrap();
        assert_eq!(data["files"], json!(["Note.MD"]));
        assert_eq!(data["recent"], json!(["Note.MD"]));
        assert_eq!(data["directories"], json!(["Projects/"]));
        symlink(outside.path(), root.join("Daily Notes")).unwrap();
        assert!(daily_note(&root, "Daily Notes/2026/Today.md").is_err());
        assert!(outside.path().read_dir().unwrap().next().is_none());
    }

    #[test]
    fn recent_notes_follow_disk_edits_across_folders() {
        use std::time::{Duration, UNIX_EPOCH};
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        fs::create_dir(root.join("Work")).unwrap();
        let touch = |name: &str, seconds| {
            fs::File::create(root.join(name))
                .unwrap()
                .set_modified(UNIX_EPOCH + Duration::from_secs(seconds))
                .unwrap();
        };
        touch("A.md", 100);
        touch("Work/Z.markdown", 300);
        touch("B.md", 100);
        assert_eq!(
            listing(&root, "a").unwrap()["recent"],
            json!(["Work/Z.markdown", "A.md", "B.md"])
        );
        touch("B.md", 400);
        assert_eq!(
            listing(&root, "a").unwrap()["recent"],
            json!(["B.md", "Work/Z.markdown", "A.md"])
        );
    }

    #[test]
    fn daily_note_is_reused() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let path = "Daily Notes/2026/12/2026-12-16-Wednesday.md";
        assert_eq!(
            daily_note(&root, path).unwrap(),
            json!({ "created": true, "path": path })
        );
        fs::write(root.join(path), "Today").unwrap();
        assert_eq!(daily_note(&root, path).unwrap()["created"], false);
        assert_eq!(fs::read_to_string(root.join(path)).unwrap(), "Today");
        assert_eq!(daily_note(&root, "2026-12-16.md").unwrap()["created"], true);
        assert!(root.join("2026-12-16.md").is_file());
        for path in [
            "../escape.md",
            "/outside.md",
            "test/../outside.md",
            "test//file.md",
            "test/.trash/file.md",
            "test/note.txt",
        ] {
            assert!(daily_note(&root, path).is_err());
        }
        assert!(!root.join("test").exists());
    }

    #[test]
    fn folder_actions_stay_in_workspace_and_restore_all_contents() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        fs::create_dir(root.join("Notes")).unwrap();
        fs::create_dir(root.join("Archive")).unwrap();
        fs::write(root.join("Notes/Entry.md"), "Draft").unwrap();
        fs::write(root.join("Notes/.private"), "Hidden").unwrap();
        symlink(root.join("Notes"), root.join("Link")).unwrap();
        let mut trash = Trash::default();
        let mut run = |action| perform(&root, "test", action, &mut trash);
        let info = |path: &str| Action::Read { path: path.into() };
        for path in [
            "/",
            "../",
            "./",
            "Notes//",
            ".trash/",
            "Link/",
            "Link/Entry.md",
            "Notes/Entry.md/",
        ] {
            assert!(run(info(path)).is_err(), "{path}");
        }
        let revision = run(info("Notes/")).unwrap()["revision"]
            .as_str()
            .unwrap()
            .to_owned();
        let move_to = |target: &str| Action::Move {
            path: "Notes/".into(),
            target: target.into(),
            revision: revision.clone(),
        };
        for target in [
            "Notes/Child/",
            "Archive/",
            "Other.md",
            "../Other/",
            "Link/Other/",
        ] {
            assert!(run(move_to(target)).is_err(), "{target}");
        }
        run(move_to("Archive/Projects/")).unwrap();
        let path = "Archive/Projects/";
        let trash_folder = |revision| Action::Trash {
            path: path.into(),
            revision,
        };
        assert_eq!(run(trash_folder("stale".into())).unwrap_err().status, 409);
        let current = run(info(path)).unwrap();
        let removed = run(trash_folder(current["revision"].as_str().unwrap().into())).unwrap();
        assert!(!root.join(path).exists());
        let restore = || Action::Restore {
            token: removed["token"].as_str().unwrap().into(),
        };
        fs::create_dir(root.join(path)).unwrap();
        assert_eq!(run(restore()).unwrap_err().status, 409);
        fs::remove_dir(root.join(path)).unwrap();
        run(restore()).unwrap();
        assert_eq!(
            fs::read_to_string(root.join(path).join("Entry.md")).unwrap(),
            "Draft"
        );
        assert_eq!(
            fs::read_to_string(root.join(path).join(".private")).unwrap(),
            "Hidden"
        );
    }

    #[test]
    fn rename_and_trash_never_overwrite() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let mut trash = Trash::default();
        let mut run = |id, action| perform(&root, id, action, &mut trash);
        let source = root.join("Name.md");
        run(
            "a",
            Action::Create {
                path: "Name.md".into(),
            },
        )
        .unwrap();
        fs::write(&source, "Existing").unwrap();
        assert_eq!(
            run(
                "a",
                Action::Create {
                    path: "Name.md".into()
                }
            )
            .unwrap_err()
            .status,
            409
        );
        let rev = read(&source).unwrap().revision;
        fs::write(root.join("Other.md"), "Other").unwrap();
        assert!(move_item(&source, &root.join("Other.md"), false).is_err());
        run(
            "a",
            Action::Move {
                path: "Name.md".into(),
                revision: rev.clone(),
                target: "name.md".into(),
            },
        )
        .unwrap();
        assert!(run(
            "a",
            Action::Trash {
                path: "name.md".into(),
                revision: "stale".into()
            }
        )
        .is_err());
        let result = run(
            "a",
            Action::Trash {
                path: "name.md".into(),
                revision: rev,
            },
        )
        .unwrap();
        let restore = || Action::Restore {
            token: result["token"].as_str().unwrap().into(),
        };
        assert!(run("b", restore()).is_err());
        let path = root.join("name.md");
        fs::write(&path, "New").unwrap();
        assert_eq!(run("a", restore()).unwrap_err().status, 409);
        assert_eq!(fs::read_to_string(&path).unwrap(), "New");
        fs::remove_file(&path).unwrap();
        run("a", restore()).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "Existing");
        assert!(run("a", restore()).is_err());
    }
}
