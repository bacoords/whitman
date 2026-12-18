use crate::files::{Error, Result};
use serde::Serialize;
use std::time::Duration;
use tauri::{AppHandle, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};

#[derive(Serialize)]
pub struct Release {
    version: String,
    notes: Option<String>,
}

// Keep both the update source and the download location out of webview control.
fn release_url(version: &str) -> String {
    format!("https://github.com/bacoords/whitman/releases/download/v{version}/Whitman.app.tar.gz")
}

async fn latest(app: &AppHandle) -> Result<Option<Update>> {
    let updater = app
        .updater_builder()
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|_| Error::new(500, "Couldn’t start the updater."))?;
    let update = updater.check().await.map_err(|_| {
        Error::new(
            503,
            "Couldn’t check GitHub for updates. Check your connection and try again.",
        )
    })?;
    if let Some(item) = &update {
        if item.download_url.as_str() != release_url(&item.version) {
            return Err(Error::new(
                400,
                "Unexpected update location. Check for updates again later.",
            ));
        }
    }
    Ok(update)
}

#[tauri::command]
pub async fn check_update(app: AppHandle) -> Result<Option<Release>> {
    Ok(latest(&app).await?.map(|item| Release {
        version: item.version,
        notes: item.body,
    }))
}

#[tauri::command]
pub async fn install_update(app: AppHandle, version: String) -> Result<()> {
    // Outside a Mac app bundle the plugin would target the executable's parent.
    let exe = tauri::process::current_binary(&app.env())?;
    if !exe.ends_with("Whitman.app/Contents/MacOS/whitman") {
        return Err(Error::new(
            400,
            "Open the installed Whitman.app to update it.",
        ));
    }
    // The release may have changed since the notification. Never install a
    // different version from the one the user reviewed.
    let mut update = latest(&app)
        .await?
        .filter(|item| item.version == version)
        .ok_or_else(|| Error::new(409, "The release changed. Check for updates again."))?;
    update.timeout = Some(Duration::from_secs(180));
    let bytes = update.download(|_, _| {}, || {}).await.map_err(|_| {
        Error::new(
            502,
            "Couldn’t download and verify the update. Check for updates and try again.",
        )
    })?;
    tauri::async_runtime::spawn_blocking(move || update.install(bytes))
        .await
        .map_err(|_| Error::new(500, "Couldn’t finish installing the update."))?
        .map_err(|_| Error::new(500, "Couldn’t install the update. Check that Whitman can write to its Applications folder."))?;
    app.request_restart();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;
    use std::{fs, path::PathBuf};
    use tauri::test::{mock_builder, mock_context, noop_assets};

    // The release job uses the real plugin and public key against a disposable
    // previous installation before making the GitHub release public.
    #[test]
    #[ignore = "requires a signed release directory"]
    fn verify_release_bundle() {
        let dir = PathBuf::from(std::env::var_os("WHITMAN_RELEASE_DIR").unwrap());
        let manifest: Value =
            serde_json::from_slice(&fs::read(dir.join("latest.json")).unwrap()).unwrap();
        let version = env!("CARGO_PKG_VERSION");
        assert_eq!(manifest["version"], version);
        let mut ctx = mock_context(noop_assets());
        ctx.package_info_mut().version = "0.0.1".parse().unwrap();
        let config: Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        ctx.config_mut().plugins = serde_json::from_value(config["plugins"].clone()).unwrap();
        let app = mock_builder()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .build(ctx)
            .unwrap();
        let tmp = tempfile::tempdir().unwrap();
        let exe = tmp.path().join("Whitman.app/Contents/MacOS/whitman");
        fs::create_dir_all(exe.parent().unwrap()).unwrap();
        fs::write(&exe, b"previous build").unwrap();
        let updater = app.updater_builder().executable_path(&exe).build().unwrap();
        let update = updater.restore_update(manifest.clone()).unwrap().unwrap();
        assert_eq!(update.download_url.as_str(), release_url(version));
        let bytes = fs::read(dir.join("Whitman.app.tar.gz")).unwrap();
        assert!(update.verify(&bytes[1..]).is_err());
        let mut other = manifest;
        other["version"] = "1000.0.0".into();
        assert!(updater
            .restore_update(other)
            .unwrap()
            .unwrap()
            .verify(&bytes)
            .is_err());
        update.install(bytes).unwrap();
        assert_eq!(
            fs::read(&exe).unwrap(),
            fs::read(dir.join("Whitman.app/Contents/MacOS/whitman")).unwrap()
        );
    }
}
