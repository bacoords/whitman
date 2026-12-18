import { defineConfig } from 'vite';
import { constants, watch } from 'node:fs';
import { copyFile, readFile, lstat, mkdir, realpath, rename, writeFile, unlink } from 'node:fs/promises';
import { basename, dirname, resolve, join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { chooseFolder, describeFolder, moveExclusive, openDaily, resolveItem, resolveNote, restoreNote, revealNote, trashNote } from './dev/folders.mjs';

const maxBytes = 1024 * 1024;
const hash = data => createHash('sha256').update(data).digest('hex');

async function manageFile(folder, route, method, params, send) {
  if (folder.single) return send(403, { error: 'Open a folder before managing files.' });
  if (route === '/daily') return send(200, await openDaily(folder, params.get('path')));
  if (route === '/restore') {
    const restored = await restoreNote(folder, params.get('token'));
    return restored ? send(200, restored) : send(404, { error: 'This item can no longer be restored here.' });
  }

  const path = params.get('path') ?? '';
  const source = await resolveItem(folder, path);
  if (!source) return send(400, { error: 'Choose a Markdown file or folder inside the workspace.' });
  const directory = path.endsWith('/');
  if (method === 'POST') {
    if (directory) await mkdir(source);
    else await writeFile(source, '', { flag: 'wx' });
    return send(201, { path });
  }
  const target = params.get('target') ?? '';
  const destination = method === 'PATCH' ? await resolveItem(folder, target) : null;
  if (method === 'PATCH' && (!destination || directory !== target.endsWith('/') || (directory && target.startsWith(path)))) {
    return send(400, { error: 'Choose a valid destination inside the workspace.' });
  }
  if ((await read(source, directory)).revision !== params.get('revision')) {
    return send(409, { error: 'The item changed on disk. Review the latest version and try again.' });
  }
  if (method === 'DELETE') return send(200, await trashNote(folder, path, source));
  await moveExclusive(source, destination, directory);
  send(200, { path: target });
}

async function read(file, directory = false) {
  const stat = await lstat(file);
  if (directory) {
    if (!stat.isDirectory()) throw new Error('Expected a folder.');
    return { revision: [stat.dev, stat.ino, stat.mtimeMs].join(':') };
  }
  if (!stat.isFile() || stat.size > maxBytes) throw new Error('Expected a Markdown file up to 1 MiB.');
  const data = await readFile(file);
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data);
  return { text, revision: hash(data), mode: stat.mode & 0o777 };
}

async function save(file, next, send) {
  const current = await read(file);
  const conflict = () => send(409, { error: 'The file changed on disk.' });
  if (current.revision !== next.revision) return conflict();
  if (current.text === next.text) return send(200, { revision: current.revision });
  const temp = join(dirname(file), '.note-editor-' + randomUUID() + '.tmp');
  try {
    await writeFile(temp, next.text, { flag: 'wx', mode: current.mode });
    if ((await read(file)).revision !== current.revision) return conflict();
    await rename(temp, file);
    send(200, { revision: hash(next.text) });
  } finally {
    await unlink(temp).catch(() => {});
  }
}

// One stream per tab. Watch the directory to follow editor saves that replace
// a file atomically. Stream invalidations only, never filenames or contents.
function watchFolder(folder, res) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
  res.write(': connected\n\n');
  let timer;
  let refreshFiles = false;
  let watcher;
  try {
    watcher = watch(folder.root, { recursive: !folder.single }, (event, name) => {
      if (folder.single && name && name !== folder.single) return;
      if (!folder.single && name && /(^|[\\/])(\.|node_modules[\\/])/.test(name)) return;
      if (!folder.single && event === 'rename') refreshFiles = true;
      clearTimeout(timer);
      timer = setTimeout(() => {
        res.write(refreshFiles ? 'data: files\n\n' : 'data: changed\n\n');
        refreshFiles = false;
      }, 40);
    });
    watcher.on('error', () => watcher.close());
  } catch {
    // The client also polls in case this filesystem doesn't support watching.
  }
  res.on('close', () => {
    clearTimeout(timer);
    watcher?.close();
  });
}

export function editorConfig({
  port = Number(process.env.NOTE_PORT || 4178),
  file = process.env.NOTE_FILE && resolve(process.env.NOTE_FILE),
  directory = process.env.NOTE_FOLDER,
  pickFolder = chooseFolder,
  reveal = revealNote,
} = {}) {
  const origin = 'http://127.0.0.1:' + port;
  const api = {
    name: 'whitman',
    async configureServer(server) {
      // Keep the editable browser sample out of source control and preserve local edits.
      if (!directory && !file) {
        file = resolve('sample.md');
        await copyFile('dev/sample.template.md', file, constants.COPYFILE_EXCL).catch(error => {
          if (error.code !== 'EEXIST') throw error;
        });
      }
      const initial = directory
        ? { root: await realpath(directory) }
        : { root: await realpath(dirname(file)), single: basename(file) };
      if (initial.single) {
        if (!await resolveNote(initial, initial.single)) throw new Error('Choose a Markdown file.');
        await read(file);
        server.watcher.unwatch(file);
      }
      const folders = new Map([['default', initial]]);
      let queue = Promise.resolve();
      function enqueue(change) {
        const task = queue.then(change);
        queue = task.catch(() => {});
        return task;
      }
      let picking = false;

      server.middlewares.use('/note-api', async (req, res) => {
        const send = (status, content) => {
          res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify(content));
        };
        if (req.headers.host !== '127.0.0.1:' + port ||
            (req.headers.origin && req.headers.origin !== origin)) return send(403, {});
        const { pathname, searchParams } = new URL(req.url, origin);
        const id = searchParams.get('folder') || 'default';
        const folder = folders.get(id);
        if (!folder) return send(404, { error: 'Open this folder again to restore access.' });
        if (pathname === '/events' && req.method === 'GET' && req.headers['sec-fetch-site'] === 'same-origin') {
          return watchFolder(folder, res);
        }
        if (req.headers['x-note-editor'] !== '1') return send(403, {});
        if (req.method !== 'GET' && (req.headers.origin !== origin || req.headers['content-type'] !== 'application/json')) {
          return send(403, {});
        }
        try {
          if (pathname === '/folders' && req.method === 'POST') {
            if (picking) return send(423, { error: 'Finish choosing a folder in the open dialog.' });
            picking = true;
            try {
              const selected = await pickFolder();
              if (!selected) return send(200, null);
              const scope = { root: await realpath(selected) };
              const token = randomUUID();
              const listing = await describeFolder(token, scope);
              folders.set(token, scope);
              return send(200, listing);
            } finally {
              picking = false;
            }
          }
          if (pathname === '/files' && req.method === 'GET') return send(200, await describeFolder(id, folder));
          if ((pathname === '/files' && ['POST', 'PATCH', 'DELETE'].includes(req.method)) ||
              (['/daily', '/restore'].includes(pathname) && req.method === 'POST')) {
            await enqueue(() => manageFile(folder, pathname, req.method, searchParams, send));
            return;
          }
          const path = searchParams.get('path') ?? folder.single ?? '';
          if (pathname === '/reveal' && req.method === 'POST') {
            const target = await resolveItem(folder, path);
            const stat = target && await lstat(target);
            if (!(path.endsWith('/') ? stat?.isDirectory() : stat?.isFile())) {
              return send(403, { error: 'Choose a Markdown file or folder in the workspace.' });
            }
            await reveal(target);
            return send(200, { path });
          }
          if (pathname !== '/') return send(404, {});
          if (req.method === 'GET') {
            const target = await resolveItem(folder, path);
            if (!target) return send(403, { error: 'Choose a Markdown file or folder in the workspace.' });
            const { text, revision } = await read(target, path.endsWith('/'));
            return send(200, { text, revision, name: basename(target) });
          }
          if (req.method !== 'PUT') return send(405, {});
          let body = '';
          req.setEncoding('utf8');
          for await (const part of req) {
            body += part;
            if (Buffer.byteLength(body) > maxBytes * 6 + 4096) return send(413, { error: 'File too large.' });
          }
          const next = JSON.parse(body);
          if (typeof next.text !== 'string' || typeof next.revision !== 'string') return send(400, {});
          if (Buffer.byteLength(next.text) > maxBytes) return send(413, { error: 'The note exceeds 1 MiB. Shorten it to save.' });
          await enqueue(async () => {
            const target = await resolveNote(folder, path);
            if (!target) return send(403, { error: 'Choose a Markdown file in the open folder.' });
            await save(target, next, send);
          });
        } catch (e) {
          if (pathname === '/reveal') {
            return send(500, { error: 'Could not show the file. Check that it still exists or use Copy path.' });
          }
          if (['/files', '/daily', '/restore'].includes(pathname) && req.method !== 'GET') {
            if (pathname === '/daily') return send(400, { error: 'Could not open today’s note. Check the path in Settings and the folder permissions.' });
            if (e.code === 'EEXIST') return send(409, { error: 'That name already exists. Choose another name.' });
            if (['ENOENT', 'ENOTDIR'].includes(e.code)) return send(400, { error: 'Check the path and choose an existing subfolder.' });
            return send(500, { error: 'Could not complete the file operation. Check the file name and folder permissions.' });
          }
          const error = pathname === '/folders'
            ? (e.cause ? e.message : 'Could not open that folder. Check its permissions and try again.')
            : e.code === 'ENOENT' ? 'The file is missing. Restore it or choose another file.'
              : 'Could not read or save this file. Check permissions, UTF-8 encoding and the 1 MiB limit.';
          send(500, { error });
        }
      });
    },
  };
  return {
    plugins: [api],
    server: {
      host: '127.0.0.1', port, strictPort: true, cors: false, hmr: false,
      fs: { strict: true, deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/*.md', '**/*.markdown', '**/.obsidian/**'] },
    },
  };
}
export default defineConfig(editorConfig());
