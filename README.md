# Whitman

Whitman is a Mac app for writing local Markdown files with the Gutenberg block editor. Open a folder of notes, edit in tabs, and see changes from other apps as you write. Your notes stay on disk. You can opt into Git backups for individual workspaces. No WordPress installation or database is required.

> [!WARNING]
> **Whitman is experimental.** It autosaves directly to your Markdown files. Bugs could change formatting or cause data loss. Back up your notes first or try Whitman on a copy of your folder.

## Whitman for Mac

Download the [Mac app from GitHub Releases](https://github.com/bacoords/whitman/releases/latest) or [build it from source](#build-the-mac-app). The download is for Apple silicon and macOS 14 or later. It is ad hoc signed and has not been notarized by Apple. macOS may prevent the downloaded app from opening.

Unzip the download and move **Whitman.app** to Applications. Open Whitman and choose **Open folder** or press **⌘O** to select a Markdown folder in the Mac folder picker. The app runs locally without a server.

The first folder becomes your **main workspace** and opens on launch. Click the folder name at the top of the sidebar to switch workspaces or choose **Manage workspaces** to open Settings. You can also press **⌘K** and type a workspace name. The editor shows one workspace at a time. Each keeps its own tabs, active note and sidebar visibility. File search, links and daily notes use the active folder.

Open **Whitman → Settings** with **⌘,** or search for **Settings** in the command palette.

- **Workspaces** lists saved folders and marks the current and main workspaces. Switch folders, open another folder, or use a row’s ⋮ menu to change the main workspace or forget a folder.
- **Daily notes** configures the current workspace’s [daily note location and filename](#daily-notes).
- **Git backups** lets you [commit and push Markdown changes](#git-backups-on-mac) manually or on a schedule in the Mac app.
- **Appearance** applies to every workspace. **System** follows your Mac as it switches between light and dark. Choose **Light** or **Dark** to keep Whitman in that mode. Turn on **Top toolbar** to pin Gutenberg’s block controls below the document tabs. By default, they float above the selected block.
- **Keyboard shortcuts** lists the built-in keys.

**Forget workspace** removes the saved location, tab list, daily note settings and backup schedule. All files stay on disk. If you forget the main workspace, the first remaining folder becomes the main workspace. If a folder is unavailable at startup, you can reopen it, choose another folder or use **Manage workspaces** to forget it.

| Shortcut | Action |
| --- | --- |
| ⌃⌘S | Toggle the Files sidebar |
| ⌘, | Open Settings |
| ⌘O | Open a folder |
| ⌘N | Create a Markdown file |
| ⌘K | Find files, workspaces and commands, or link selected text |
| ⌘W | Save and close the current tab |
| ⇧⌘W or ⌘Q | Save all open documents and close the app |

If a note has a conflict or fails to save, Whitman keeps the draft open. Resolve it before switching workspaces or quitting. Workspace settings live in `~/Library/Application Support/com.briancoords.whitman/workspaces.json`. That file stores folder locations and UI state. Note text stays in Markdown files and unsaved drafts stay in memory.

### Build the Mac app

Use Node.js 22.13+ or Node 24, stable Rust with Cargo, and the Xcode Command Line Tools. From this directory run

```sh
npm ci
npm run mac:build
open src-tauri/target/release/bundle/macos/Whitman.app
```

The build targets the current Mac architecture. It uses ad hoc signing for local use and has no Developer ID or notarization. Use `npm run mac:dev` to run the desktop app from source. The command builds the frontend first. Restart it after changing frontend files.

## Browser development

Use Node.js 22.13+ or Node 24.

```sh
npm ci
npm start
```

Open [Whitman](http://127.0.0.1:4178). The first run creates `sample.md` from `sample.template.md` unless you specify a file or folder. Typing autosaves to the local copy, which Git ignores.

Click **Open folder** in the sidebar to choose a directory on the computer running the server. The picker uses the macOS system dialog, Windows PowerShell or Zenity on Linux. You can also start with a folder or a single file from the command line.

```sh
NOTE_FOLDER="/absolute/path/to/notes" npm start
NOTE_FILE="/absolute/path/to/note.md" npm start
```

Use existing UTF-8 `.md` or `.markdown` files up to 1 MiB. The folder tree skips hidden paths, symbolic links and `node_modules`. Keep the Vite server on the loopback address. The file API runs with `npm start`. The static output of `npm run build` alone can't access local notes.

## Finding and switching notes

- Use the **Files** button at the far left of the toolbar to toggle the file sidebar. Press Escape while focused in the sidebar to close it.
- Click the eye beside the save status to **Preview** the note. You can read, follow links and switch tabs without editing. Click the eye again to return to the editor. Creating a new note switches back to editing automatically.
- With a folder open, click **+** beside the folder name or choose **New Markdown file** from the command palette. Enter a name like `Budget` or a path inside an existing subfolder like `Projects/Budget`. Whitman adds `.md` unless you already supplied `.md` or `.markdown`. **Create file** opens a blank tab ready for typing. An existing file with the same name stays unchanged.
- Right-click a subfolder or use its ⋮ menu and choose **New file** to create a note there. Enter just the file name. The dialog shows the destination folder, and the new tab opens ready for typing.
- Click the active title in the toolbar or press Cmd+K or Ctrl+K to search filenames and relative paths across the open folder. Use the arrow keys and Enter to open a result. When text is selected in the editor, the keyboard shortcut opens Gutenberg's link tool.
- Open files appear as tabs beside the editor controls, with new tabs added to the right. Click another title to switch notes. Scroll horizontally through the titles when they overflow. Each note has its own undo history and saves independently, even in the background. Tabs show relative paths when names repeat.
- Close the current document with Cmd+W in the Mac app. In a browser that reserves this shortcut, click × or press Delete with the document tab focused. Closing a tab saves pending edits. If the save fails, you can cancel or discard the draft.
- Browser sessions restore open tabs on refresh while the server is running. After restarting the server, choose the folder again. Persistent workspaces are available in the Mac app.

## Daily notes

Daily notes are off in new workspaces. Open a folder, go to **Settings → Daily notes** and turn on **Enable daily notes**. Each workspace remembers its own settings. The browser version saves them in local storage.

- **Folder** is relative to the workspace. Leave it blank to use the root, or enter a folder such as `Journal` or `Personal/Journal`.
- **Date format** defaults to `YYYY-MM-DD`. Pick a preset from the calendar menu or type a format. Use `/` for subfolders, `YYYY` for the year, `MM` or `MMMM` for the month, `DD` for the day and `dddd` for the weekday. Put fixed text in brackets, as in `[Notes for] YYYY-MM-DD`. Whitman adds `.md` automatically.
- **Today’s note** previews the full path as you type. Valid changes save when you leave the field, press Enter or close Settings. Changing the format leaves existing notes in place.

Choose **Today’s daily note** from the command palette (**⌘K** or **Ctrl+K**) or the Mac **File** menu. Whitman uses the local date, opens an existing note or creates the missing folders and a blank note. Turning daily notes off hides the command and leaves your files and format intact.

On upgrade, saved Mac workspaces containing notes in the original layout keep daily notes enabled. For example, the folder `Daily Notes` and format `YYYY/MM/YYYY-MM-DD-dddd` produce `Daily Notes/2026/12/2026-12-15-Tuesday.md`. If the workspace itself is named `Daily Notes`, Whitman uses its root.

## Git backups on Mac

Open **Settings → Git backups** in a workspace that is a Git repository or a folder inside one. Backups start off. Whitman checks the local branch and shows the repository, upstream branch and remote. If the controls are unavailable, follow the message and click **Check again** after fixing the Git setup.

- Use a trusted repository with an existing upstream branch. Configure your Git identity and credentials outside Whitman. The Mac app runs `/usr/bin/git` and needs to authenticate without a terminal prompt. The upstream remote must have one matching fetch and push address over SSH, HTTPS or a local path.
- Check the destination carefully. Anyone with access to that remote can read the notes you push. **Back up now** runs once. **Automatic backups** verifies that the remote branch is reachable and matches the local tracking information before saving the schedule. A successful read check cannot guarantee permission to push.
- Choose **5**, **15** (default), **30** or **60** minutes. The timer runs while Whitman has that workspace open. With automatic backups on, **⌘K → Back up now** runs an extra backup. The panel shows the last successful push.
- Each run finishes pending note saves and commits changes to visible `.md` and `.markdown` files under the workspace. This includes edits from other apps, new notes, moves and deletions. Git-ignored new files, hidden paths such as `.trash`, symlinks and `node_modules` are skipped. With no changes, Whitman only retries a pending push.
- If a push fails, the commit stays local. The next scheduled run retries it, even after restarting Whitman. Staged changes, other unpushed commits, conflicts and a changed destination pause the backup. Resolve Git issues separately. To approve a new destination, turn off automatic backups and review the new settings.

Whitman never pulls, merges or force-pushes. Changes from another device need to be brought into the local repository separately.

## Links

- Click an HTTP or HTTPS link in a note or Gutenberg’s link popover to open it in Chrome. If Chrome is unavailable the Mac app uses the default browser. In browser development, web links open in a new tab. Option-click a link in the editor to edit it.

- Open the vault folder and type `[[` in the editor to search its Markdown files. Select a result with the arrow keys and Enter. Whitman uses a short note name when it’s unique and includes the path when names repeat.
- You can also type a complete wiki link such as `[[Project plan]]`, `[[Work/Project plan|the plan]]`, `[[Project plan#Timeline]]` or `[[#Next steps]]`. The editor displays the label and saves the wiki syntax. Click the link to open or switch to its tab.
- For a regular Markdown link, select text, press Cmd+K or Ctrl+K and choose a local file. This writes a relative link like `[the plan](./Work/Project%20plan.md)`.
- A bare wiki name looks for a unique match in the open folder. If there are several, a file in the current note’s directory takes precedence. Otherwise you can choose the file. Wiki paths start at the vault root unless they begin with `./` or `../`. Standard Markdown paths are relative to the source file.
- Clicking a missing note offers to create it. Confirm the file name to create it in the open folder or an existing subfolder. Renaming or moving a file leaves links in other notes unchanged.

## Organizing files

- Right-click a file in the sidebar or its tab and choose **New file** or **New folder** to create an item alongside it. This also works for files at the workspace root.
- To create a folder at the workspace root, right-click the workspace name or empty space in Files and choose **New folder**. You can also use **New folder** in the command palette or the current workspace’s ⋮ menu in **Settings → Workspaces** on Mac.
- To create a subfolder, right-click its parent or use the parent’s ⋮ menu and choose **New folder**. Enter a name and press Return. Whitman reveals the empty folder in Files and keeps your current note open.
- Right-click a document tab, file or folder to open its menu. You can also press Shift+F10 or use the ⋮ button in the sidebar. Actions apply to the item you picked, even on a background tab.
- **Copy path** copies the full local path. **Reveal in Finder** selects the file on macOS. On Windows the menu offers **Show in File Explorer**, and on Linux it opens the containing folder.
- **Rename** and **Delete** are available after opening a folder.
- Drag a file or folder onto another folder to move it, or onto the workspace header to return it to the root. You can also enter a different relative path in **Rename**. Whitman updates open tabs and preserves their undo history. Links in other notes stay unchanged.
- **Delete** asks for confirmation and moves the item into the workspace’s hidden `.trash` directory. Folder actions include all contents, even hidden files and attachments. Click **Undo** to put the item back and reopen its tabs. After the message disappears, you can recover it manually from `.trash`. Trashed items have a unique prefix to avoid collisions.

## Editing

- Enter splits a paragraph. Backspace at the start merges it with the previous paragraph. Use the toolbar to move or remove blocks.
- Type `/` in a new paragraph to choose a block. You can also type `- ` to start a list or `## ` to start a heading. Press Enter twice to leave a list.
- Type `[ ]` at the start of any list item to turn all items at that level into tasks. Use `[x]` to start checked. Click a box to toggle it. Enter adds an unchecked item, and Enter on an empty item exits the list. The **Checklist** toolbar button converts the list in either direction. Existing files can mix tasks and plain bullets.
- To start a checklist from a paragraph, type `[ ]` followed by a space, or choose `/checklist`.
- Type `/table` and choose the number of columns and rows. Use the first row for column labels. The editor saves a GitHub Flavored Markdown pipe table and shows the first row as a header when reopened. Column alignment, inline formatting, escaped pipes and cell breaks (`<br>`) are supported. Captions become separate paragraphs.
- Bold, italic, inline code and links are available in the block toolbar. Use the undo and redo buttons or the usual keyboard shortcuts.
- The editor saves after a half-second pause. Cmd+S or Ctrl+S in the canvas saves immediately.
- Save the same file from another application to see the change here. If both versions have changed, autosave pauses and the editor keeps your draft on screen. Copy any draft text you need before choosing **Reload disk version** and confirming.

## Markdown behavior

YAML front matter stays in the file, outside the canvas. Ordinary paragraphs, headings, bullets, numbered lists, nested lists, blockquotes, tables, code blocks and horizontal rules become core blocks. Callout markers and Obsidian embeds remain literal text.

Standalone HTML comments appear as muted, editable text with the `<!--` and `-->` delimiters visible. Unsupported syntax such as embedded images, raw HTML and list items with multiple paragraphs appears as literal text. Unchanged top-level blocks retain their original source, including spacing and markup. Editing a block can normalize its Markdown, including emphasis markers, line breaks, list indentation and fence style. Empty paragraphs give you a place to type and disappear when reopening the file. WordPress-only presentation settings are not stored in Markdown.

## Implementation

- `appearance.jsx` uses the WordPress `ThemeProvider` at the app root and inside the Gutenberg canvas. Whitman saves the appearance in the Mac app’s workspace settings file or in browser local storage.
- `api.mjs` routes file operations to Rust commands inside Tauri and the Vite HTTP API in a browser. The desktop build uses the system WebKit view. Only the native picker can add workspace roots.
- `src-tauri/src/main.rs` connects the Mac menus, quit handling and recursive file watcher to the editor. `files.rs` implements Markdown file operations, revision checks and atomic saves. `workspaces.rs` saves workspace settings outside the notes folders. `workspaces.jsx` provides the switcher and first-launch screen.
- `backups.jsx` runs the active workspace’s backup timer. `src-tauri/src/backup.rs` validates Git state, restricts commits to the workspace and retries pending pushes.
- `src.jsx` manages open documents with WordPress Tabs. Each `note.jsx` instance tracks a file's revision, draft and saves. Only the active note mounts a Gutenberg canvas.
- `sidebar.jsx` uses WordPress TreeGrid for files and folders. `palette.jsx` registers a file search loader and an Open folder command with `@wordpress/commands`.
- `editor.jsx` loads the required core block modules, including List Item and the non-insertable missing-block handler. `BlockEditorProvider` controls the document, `BlockCanvas` provides the editing surface and `useStateWithHistory` groups Gutenberg's input and change events into undo steps.
- `checklist.jsx` registers Checklist as a variation of the core List block. It uses Gutenberg’s List Item editing hooks for Enter, Tab, merging and indentation. Check the hook imports when upgrading `@wordpress/block-library`.
- `markdown.mjs` maps the Markdown syntax tree to Gutenberg blocks and uses their client IDs to reuse untouched source when saving. New or changed blocks are written as Markdown.
- `folders.mjs` handles folder selection, indexing and path checks. `vite.config.mjs` watches directories so that replacing a file also triggers a notification. The browser rechecks on focus and periodically in case a notification is missed. Writes compare file revisions before replacing the file atomically. The last comparison and rename are separate operations, so simultaneous writers can still race.

## Tests

Run `npm run mac:test` for native file operations, revision conflicts, daily notes, workspace persistence, recovery and Git backups using temporary local repositories. `npm test` checks Markdown conversion, daily note formats and migration, then runs the browser suite using temporary files and a dedicated server.

```sh
npx playwright install chromium
npm test
```

You can set `CHROMIUM_PATH` to an existing browser executable. The tests also support an installed Google Chrome on macOS. They substitute a temporary folder for the system dialog and exercise Markdown conversion, the Gutenberg canvas, tables, file creation, folder navigation, search, tabs, autosave, external changes and conflicts.
