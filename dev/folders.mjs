import { execFile } from 'node:child_process';
import { link, lstat, mkdir, readdir, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { basename, dirname, join, sep } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const markdown = /\.(md|markdown)$/i;
const visible = part => part && !part.startsWith('.') && part !== 'node_modules' && !/[\\:\0]/.test(part);

// Only the system dialog can grant access to another directory. The HTTP
// client can never supply a root path, a command or shell arguments.
export async function chooseFolder() {
  try {
    if (process.platform === 'darwin') {
      const { stdout } = await run('/usr/bin/osascript', ['-e',
        'POSIX path of (choose folder with prompt "Open a Markdown folder in Whitman")']);
      return stdout.replace(/\n$/, '');
    }
    if (process.platform === 'win32') {
      const { stdout } = await run('powershell.exe', ['-NoProfile', '-STA', '-Command', `
        Add-Type -AssemblyName System.Windows.Forms
        [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
        $picker = New-Object System.Windows.Forms.FolderBrowserDialog
        if ($picker.ShowDialog() -eq 'OK') { [Console]::Write($picker.SelectedPath) }
      `]);
      return stdout;
    }
    const { stdout } = await run('zenity', ['--file-selection', '--directory', '--title=Open a Markdown folder']);
    return stdout.replace(/\n$/, '');
  } catch (error) {
    if (error.stderr?.includes('(-128)') || (process.platform === 'linux' && error.code === 1 && !error.stderr)) return null;
    throw new Error('Could not open the folder picker. Set NOTE_FOLDER and restart the server to open a folder.', { cause: error });
  }
}

export async function describeFolder(id, { root, single }) {
  // Keep the absolute prefix in memory so a copy click can write to the
  // clipboard immediately, while the browser still has user activation.
  const info = { id, prefix: join(root, sep), platform: process.platform };
  if (single) return { ...info, name: null, files: [single], recent: [single], directories: [] };
  const files = [];
  const directories = [];
  async function visit(directory, prefix) {
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      if (!visible(entry.name)) continue;
      const path = prefix + entry.name;
      if (entry.isFile() && markdown.test(entry.name)) files.push(path);
      if (entry.isDirectory()) {
        try {
          await visit(join(directory, entry.name), path + '/');
          directories.push(path + '/');
        } catch (e) {
          if (!['EACCES', 'EPERM', 'ENOENT'].includes(e.code)) throw e;
        }
      }
    }
  }
  await visit(root, '');
  const { compare } = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  // As on the Mac, reserve one extra result for the pinned daily note.
  const modified = new Map();
  for (let start = 0; start < files.length; start += 64) {
    await Promise.all(files.slice(start, start + 64).map(async path => {
      const stat = await lstat(join(root, path)).catch(() => null);
      modified.set(path, stat?.mtimeMs ?? -Infinity);
    }));
  }
  const recent = files.slice().sort((a, b) => modified.get(b) - modified.get(a) || compare(a, b)).slice(0, 9);
  return { ...info, name: basename(root) || root, files: files.sort(compare), recent, directories: directories.sort(compare) };
}

export async function revealNote(file) {
  if (process.platform === 'darwin') await run('/usr/bin/open', ['-R', file]);
  else if (process.platform === 'win32') await run('explorer.exe', ['/select,', file]);
  else await run('xdg-open', [dirname(file)]);
}

export async function resolveNote(folder, path) {
  return markdown.test(path) ? resolveItem(folder, path) : null;
}

export async function resolveItem({ root, single }, path) {
  const folder = path.endsWith('/');
  const parts = (folder ? path.slice(0, -1) : path).split('/');
  if ((!folder && !markdown.test(path)) || (single ? path !== single : !parts.every(visible))) return null;
  const file = join(root, ...parts);
  // Recheck the parent on each request, including after a symlink swap.
  // The final component is checked separately with lstat before reading.
  if (await realpath(dirname(file)) !== dirname(file)) return null;
  return file;
}

// Create one trusted path component at a time. Never follow an existing
// symlink into a directory outside the selected workspace.
async function directory(parent, name) {
  if (await realpath(parent) !== parent) throw new Error('Unexpected directory link.');
  const path = join(parent, name);
  try { await mkdir(path); } catch (e) { if (e.code !== 'EEXIST') throw e; }
  if (!(await lstat(path)).isDirectory()) throw new Error('Expected a directory.');
  return path;
}

export async function openDaily({ root }, path) {
  if (!path?.endsWith('.md') || !path.split('/').every(visible)) {
    throw new Error('Choose a Markdown file inside the workspace.');
  }
  let parent = root;
  for (const part of path.split('/').slice(0, -1)) parent = await directory(parent, part);
  const file = join(root, path);
  try {
    await writeFile(file, '', { flag: 'wx' });
    return { path, created: true };
  } catch (e) {
    if (e.code !== 'EEXIST' || !(await lstat(file)).isFile()) throw e;
    return { path, created: false };
  }
}

// Unlike rename(), link() fails if the destination already exists. Only
// remove the old name after the new name points to the same file.
export async function moveExclusive(source, destination, folder = false) {
  const original = await lstat(source);
  if (folder) {
    if (!original.isDirectory()) throw new Error('Expected a folder.');
    // Directory hard links are not available. Check even empty destinations
    // before rename, allowing a case change on a case-insensitive volume.
    const existing = await lstat(destination).catch(e => {
      if (e.code !== 'ENOENT') throw e;
    });
    if (existing && (existing.dev !== original.dev || existing.ino !== original.ino)) {
      throw Object.assign(new Error('That folder already exists.'), { code: 'EEXIST' });
    }
    return rename(source, destination);
  }
  if (!original.isFile()) throw new Error('Expected a file.');
  try {
    await link(source, destination);
  } catch (e) {
    // On a case-insensitive volume the new spelling can refer to the same
    // directory entry. Only use rename when there is exactly one name for it.
    if (e.code !== 'EEXIST' || original.nlink !== 1 || dirname(source) !== dirname(destination) ||
        basename(source).toLowerCase() !== basename(destination).toLowerCase()) throw e;
    const existing = await lstat(destination);
    if (existing.dev !== original.dev || existing.ino !== original.ino) throw e;
    return rename(source, destination);
  }
  await unlink(source);
}

export async function trashNote(folder, path, source) {
  const dir = await directory(folder.root, '.trash');
  const token = randomUUID();
  const name = token + '-' + basename(path);
  await moveExclusive(source, join(dir, name), path.endsWith('/'));
  folder.trashed ??= new Map();
  folder.trashed.set(token, { path, name });
  return { token, path };
}

export async function restoreNote(folder, token) {
  const entry = folder.trashed?.get(token);
  if (!entry) return null;
  const destination = await resolveItem(folder, entry.path);
  if (!destination) return null;
  const dir = await directory(folder.root, '.trash');
  await moveExclusive(join(dir, entry.name), destination, entry.path.endsWith('/'));
  folder.trashed.delete(token);
  return { path: entry.path };
}
