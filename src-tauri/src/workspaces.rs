use crate::files::{verify_root, Error, Result};
use serde::{Deserialize, Serialize};
use std::{
    fs, io,
    path::{Path, PathBuf},
};
use tempfile::NamedTempFile;
use uuid::Uuid;

#[derive(Clone, Deserialize, Serialize, Debug, PartialEq)]
pub struct DailySettings {
    pub enabled: bool,
    pub folder: String,
    pub format: String,
}

#[derive(Clone, Deserialize, Serialize, Debug, PartialEq)]
pub struct Session {
    pub paths: Vec<String>,
    pub active: Option<String>,
    pub sidebar: bool,
    #[serde(default)]
    pub daily: Option<DailySettings>,
}

#[derive(Clone, Deserialize, Serialize, Debug)]
pub struct Folder {
    pub id: String,
    pub root: PathBuf,
    pub session: Option<Session>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub backup: Option<crate::backup::Settings>,
}

#[derive(Default, Clone, Deserialize, Serialize, Debug)]
pub struct Workspaces {
    pub folders: Vec<Folder>,
    pub main: Option<String>,
    // None follows macOS, including for settings saved before appearance was added.
    pub theme: Option<tauri::Theme>,
    #[serde(default, rename = "topToolbar")]
    pub top_toolbar: bool,
}

impl Workspaces {
    pub fn get(&self, id: &str) -> Result<&Folder> {
        self.folders
            .iter()
            .find(|f| f.id == id)
            .ok_or_else(|| Error::new(404, "Open the workspace again to restore access."))
    }

    fn add(&mut self, path: &Path) -> Result<String> {
        let root = path.canonicalize()?;
        verify_root(&root)?;
        fs::read_dir(&root)?;
        if let Some(folder) = self.folders.iter().find(|f| f.root == root) {
            return Ok(folder.id.clone());
        }
        let id = Uuid::new_v4().to_string();
        self.folders.push(Folder {
            id: id.clone(),
            root,
            session: None,
            backup: None,
        });
        self.main.get_or_insert(id.clone());
        Ok(id)
    }
}

pub struct Store {
    file: PathBuf,
    pub data: Workspaces,
}

impl Store {
    pub fn load(dir: &Path) -> io::Result<Self> {
        fs::create_dir_all(dir)?;
        let file = dir.join("workspaces.json");
        let data = match fs::read(&file) {
            Ok(bytes) => match serde_json::from_slice(&bytes) {
                Ok(data) => data,
                Err(_) => {
                    // Keep a malformed settings file available for recovery.
                    let backup = dir.join(format!("workspaces-{}.bak", Uuid::new_v4()));
                    fs::rename(&file, backup)?;
                    Workspaces::default()
                }
            },
            Err(e) if e.kind() == io::ErrorKind::NotFound => Workspaces::default(),
            Err(e) => return Err(e),
        };
        Ok(Self { file, data })
    }

    // Only commit changes in memory after the new settings have reached disk.
    fn write(&mut self, data: Workspaces) -> Result<()> {
        let mut temp = NamedTempFile::new_in(self.file.parent().unwrap())?;
        serde_json::to_writer_pretty(&mut temp, &data)
            .map_err(|_| Error::new(500, "Could not save workspace settings."))?;
        temp.as_file().sync_all()?;
        temp.persist(&self.file).map_err(|e| e.error)?;
        self.data = data;
        Ok(())
    }

    pub fn add(&mut self, path: &Path) -> Result<String> {
        let mut data = self.data.clone();
        let id = data.add(path)?;
        self.write(data)?;
        Ok(id)
    }

    pub fn set_appearance(&mut self, theme: Option<tauri::Theme>, top_toolbar: bool) -> Result<()> {
        if self.data.theme == theme && self.data.top_toolbar == top_toolbar {
            return Ok(());
        }
        self.write(Workspaces {
            theme,
            top_toolbar,
            ..self.data.clone()
        })
    }

    pub fn set_backup(&mut self, id: &str, settings: crate::backup::Settings) -> Result<()> {
        let mut data = self.data.clone();
        let folder = data
            .folders
            .iter_mut()
            .find(|f| f.id == id)
            .ok_or_else(|| Error::new(404, "This workspace is no longer saved."))?;
        folder.backup = Some(settings);
        self.write(data)
    }

    pub fn remember(&mut self, id: &str, session: Session) -> Result<()> {
        if self.data.get(id)?.session.as_ref() == Some(&session) {
            return Ok(());
        }
        let mut data = self.data.clone();
        let folder = data
            .folders
            .iter_mut()
            .find(|f| f.id == id)
            .ok_or_else(|| Error::new(404, "This workspace is no longer saved."))?;
        folder.session = Some(session);
        self.write(data)
    }

    pub fn change(&mut self, id: &str, forget: bool) -> Result<Workspaces> {
        let mut data = self.data.clone();
        data.get(id)?;
        if forget {
            data.folders.retain(|f| f.id != id);
            if data.main.as_deref() == Some(id) {
                data.main = data.folders.first().map(|f| f.id.clone());
            }
        } else {
            data.main = Some(id.to_owned());
        }
        self.write(data)?;
        Ok(self.data.clone())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restores_main_and_independent_sessions_across_restarts() {
        let settings = tempfile::tempdir().unwrap();
        let first = tempfile::tempdir().unwrap();
        let second = tempfile::tempdir().unwrap();
        let mut store = Store::load(settings.path()).unwrap();
        let a = store.add(first.path()).unwrap();
        let b = store.add(second.path()).unwrap();
        assert_eq!(store.add(first.path()).unwrap(), a);
        assert_eq!(store.data.main, Some(a.clone()));
        assert_eq!(store.data.folders.len(), 2);
        store
            .remember(
                &a,
                Session {
                    paths: vec!["A.md".into()],
                    active: Some("A.md".into()),
                    sidebar: false,
                    daily: Some(DailySettings {
                        enabled: true,
                        folder: "Journal".into(),
                        format: "YYYY/MM/DD".into(),
                    }),
                },
            )
            .unwrap();
        store
            .remember(
                &b,
                Session {
                    paths: vec![],
                    active: None,
                    sidebar: true,
                    daily: None,
                },
            )
            .unwrap();
        store.change(&b, false).unwrap();
        let mut reopened = Store::load(settings.path()).unwrap();
        assert_eq!(reopened.data.main, Some(b.clone()));
        let tabs = reopened.data.get(&a).unwrap().session.as_ref().unwrap();
        assert!(!tabs.sidebar);
        let daily = tabs.daily.as_ref().unwrap();
        assert!(daily.enabled);
        assert_eq!(daily.folder, "Journal");
        assert_eq!(daily.format, "YYYY/MM/DD");
        assert_eq!(tabs.active.as_deref(), Some("A.md"));
        assert!(reopened
            .data
            .get(&b)
            .unwrap()
            .session
            .as_ref()
            .unwrap()
            .paths
            .is_empty());
        reopened.change(&b, true).unwrap();
        assert!(reopened.data.get(&b).is_err());
        assert_eq!(reopened.data.main, Some(a.clone()));
        assert!(second.path().exists());
        assert!(reopened.change(&a, true).unwrap().main.is_none());
    }

    #[test]
    fn appearance_applies_across_workspaces_and_defaults_to_system() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(
            dir.path().join("workspaces.json"),
            r#"{"folders":[],"main":null}"#,
        )
        .unwrap();
        let mut store = Store::load(dir.path()).unwrap();
        assert_eq!(store.data.theme, None);
        assert!(!store.data.top_toolbar);
        store
            .set_appearance(Some(tauri::Theme::Dark), true)
            .unwrap();
        let folder = tempfile::tempdir().unwrap();
        let id = store.add(folder.path()).unwrap();
        store.change(&id, true).unwrap();
        let mut reopened = Store::load(dir.path()).unwrap();
        assert_eq!(reopened.data.theme, Some(tauri::Theme::Dark));
        assert!(reopened.data.top_toolbar);
        reopened.set_appearance(None, true).unwrap();
        let mut system = Store::load(dir.path()).unwrap();
        assert_eq!(system.data.theme, None);
        assert!(system.data.top_toolbar);
        system.set_appearance(None, false).unwrap();
        assert!(!Store::load(dir.path()).unwrap().data.top_toolbar);
    }

    #[test]
    fn loads_sessions_from_before_daily_settings() {
        let old: Session =
            serde_json::from_str(r#"{"paths":[],"active":null,"sidebar":true}"#).unwrap();
        assert!(old.daily.is_none());
    }

    #[test]
    fn preserves_invalid_settings_and_allows_startup() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("workspaces.json"), "{").unwrap();
        assert!(Store::load(dir.path()).unwrap().data.folders.is_empty());
        let backup = dir
            .path()
            .read_dir()
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        assert_eq!(backup.extension().unwrap(), "bak");
        assert_eq!(fs::read_to_string(backup).unwrap(), "{");
    }
}
