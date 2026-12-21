# Publishing Whitman for Mac

The [release workflow](../.github/workflows/release.yml) publishes a stable GitHub release when you push a tag like `v0.0.4`. It builds for Apple silicon, signs the updater archive and tests installation in a temporary folder before uploading the assets.

1. Bump the version in `package.json` and `src-tauri/Cargo.toml`. Update both lockfiles with `npm install --package-lock-only` and `npm run mac:test`.
2. Run `npm test`, commit the version changes with the release, and push the commit to `main`.
3. Tag that commit. The annotated tag body becomes the plain-text update summary in Whitman and the “What’s new” section on GitHub. GitHub also appends the full changelog link and any merged pull requests to the release page.

```sh
version=$(node -p "require('./package.json').version")
git tag -a "v$version" -m "Whitman $version" -m "Describe the changes here."
git push origin "refs/tags/v$version"
```

To retry an unpublished tag after fixing the workflow, run `gh workflow run release.yml --ref main -f tag=v0.0.4` with the existing tag. The workflow builds that tag’s source.

Confirm the [latest manifest](https://github.com/bacoords/whitman/releases/latest/download/latest.json) lists the new version and test **Whitman → Check for Updates…** on the previous build.

## Signing

The signing step reads the repository secret `TAURI_SIGNING_PRIVATE_KEY`. Keep a separate secure backup. The matching public key ships in `src-tauri/tauri.conf.json`. Replacing it without a transition release would prevent installed copies from verifying future updates.

The ZIP is for manual installs. Tauri uses the signed `.app.tar.gz` and `latest.json` for in-app updates. This signature is independent of Apple Developer ID signing and notarization.
