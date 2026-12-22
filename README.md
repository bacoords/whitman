# Whitman

Write Markdown on your Mac with Gutenberg, the WordPress block editor. Open a folder of notes, edit in tabs, and see changes from other apps as you write. No WordPress installation required.

> [!WARNING]
> **Whitman is experimental.** It autosaves directly to your files. Bugs could change formatting or cause data loss. Back up your notes or try a copy of your folder first.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/field-notes-dark.png">
  <img src="docs/assets/field-notes-light.png" alt="Whitman editing The morning ferry, a draft with linked notes and a checklist in the Field Notes workspace">
</picture>

## Get started

[Download Whitman for Mac](https://github.com/bacoords/whitman/releases/latest) for Apple silicon and macOS 14 or later. Unzip the download and move **Whitman.app** to Applications. The app is ad hoc signed and hasn’t been notarized by Apple, so macOS may block it.

Press **⌘O** to open a folder, **⌘N** to create a note, or **⌘K** to find a file or command. Type `/` to insert a block or `[[` to link another note. Open **Settings** with **⌘,** to configure workspaces, daily notes, backups, and appearance or view keyboard shortcuts.

Starting with 0.0.3, Whitman checks GitHub Releases once a day while open. Use **Whitman → Check for Updates…** to check now or **Settings → Updates** to turn off automatic checks. Whitman waits for you to choose **Install and Restart**.

## Your files

- Whitman opens UTF-8 `.md` and `.markdown` files up to 1 MiB. Editing a block can change its Markdown formatting. If another app edits the same file, copy any unsaved draft before reloading from disk.
- Deleted items go to the workspace’s hidden `.trash` folder. Moving or renaming a file leaves links in other notes unchanged.
- Optional Git backups commit and push Markdown changes, including deletions, while the workspace is open. Check who can read the remote before enabling backups. Whitman never pulls changes.
- Click the cloud in the toolbar to check the current note’s local save status and see any Git changes. A red dot signals a Git issue. Open **…** for **Back up now** and other Git actions. Conflicted notes stay read-only until you resolve them in Git.

## Development

Use Node.js 22.13+ or 24. The Mac app also requires stable Rust, Cargo, and Xcode Command Line Tools.

```sh
npm ci
npm start           # Browser editor at http://127.0.0.1:4178
npm run mac:dev     # Run the Mac app
npm run mac:build   # Build Whitman.app
```

Run `npx playwright install chromium webkit` once, then `npm test` for JavaScript and browser tests. Run `npm run mac:test` for native tests. See [Publishing a release](dev/RELEASING.md) for the GitHub Actions workflow.

Check for updates manually with `npm outdated` for JavaScript and `cargo update --manifest-path src-tauri/Cargo.toml --dry-run` for compatible Rust releases. Update the pinned `@wordpress/*` packages together and run `npm test` to verify the editor in Chromium and WebKit.
