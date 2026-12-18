import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

export const desktop = isTauri();

export async function openWebLink(url) {
  if (desktop) return invoke('open_web_link', { url });
  window.open(url, '_blank', 'noopener,noreferrer');
}

// Only the browser build uses Vite's local HTTP API.
async function request(route, params, method = 'GET', body) {
  const headers = { 'X-Note-Editor': '1' };
  if (method !== 'GET') headers['Content-Type'] = 'application/json';
  const res = await fetch('/note-api/' + route + '?' + new URLSearchParams(params), {
    method, headers, body: JSON.stringify(body),
  });
  const result = await res.json();
  if (!res.ok) throw Object.assign(new Error(result.error || 'File unavailable.'), { status: res.status });
  return result;
}

function note(op, route, { folder, ...params }, method, body) {
  if (desktop) return invoke('note', { folder, action: { op, ...params, ...body } });
  return request(route, { folder, ...params }, method, body);
}

const { compare } = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
export async function listFolder(folder) {
  if (!desktop) return request('files', { folder });
  const listing = await invoke('list_folder', { folder });
  listing.files.sort(compare);
  listing.directories.sort(compare);
  return listing;
}

export const createItem = (folder, path) => note('create', 'files', { folder, path }, 'POST');
export const openDaily = (folder, path) => note('daily', 'daily', { folder, path }, 'POST');
export const setDailyMenu = enabled => invoke('set_daily_menu', { enabled });
export const revealFile = (folder, path) => note('reveal', 'reveal', { folder, path }, 'POST');
export const moveFile = (folder, path, target, revision) =>
  note('move', 'files', { folder, path, target, revision }, 'PATCH');
export const trashFile = (folder, path, revision) => note('trash', 'files', { folder, path, revision }, 'DELETE');
export const restoreFile = (folder, token) => note('restore', 'restore', { folder, token }, 'POST');
export const readFile = (folder, path) => note('read', '', { folder, path });
export const saveFile = (folder, path, revision, text) =>
  note('save', '', { folder, path }, 'PUT', { revision, text });

export async function chooseFolder() {
  if (!desktop) return request('folders', {}, 'POST');
  const id = await invoke('choose_folder');
  return id && listFolder(id);
}

export const checkUpdate = () => invoke('check_update');
export const installUpdate = version => invoke('install_update', { version });
export const workspaces = () => invoke('workspaces');
export const gitBackup = (folder, action) => invoke('git_backup', { folder, action });
export function browserAppearance() {
  try {
    const theme = localStorage.getItem('whitman:appearance');
    return {
      theme: theme === 'light' || theme === 'dark' ? theme : 'system',
      topToolbar: localStorage.getItem('whitman:top-toolbar') === 'true',
    };
  } catch { return { theme: 'system', topToolbar: false }; }
}

export async function saveAppearance({ theme, topToolbar }) {
  if (desktop) return invoke('set_appearance', { theme: theme === 'system' ? null : theme, topToolbar });
  localStorage.setItem('whitman:appearance', theme);
  localStorage.setItem('whitman:top-toolbar', String(topToolbar));
}

export const changeWorkspace = (folder, forget) => invoke('change_workspace', { folder, forget });
export const finishExit = () => invoke('finish_exit');

// Serialize writes so the last tab change wins even when switching or quitting immediately.
let pending = Promise.resolve();
export function remember(folder, session) {
  pending = pending.catch(() => {}).then(() => invoke('remember', { folder, session }));
  return pending;
}

export function onAppAction(callback, onError) {
  if (!desktop) return;
  let cancelled = false;
  const subscription = listen('app-action', ({ payload }) => {
    if (!cancelled) callback(payload);
  });
  subscription.then(() => invoke('editor_ready')).catch(onError);
  return () => {
    cancelled = true;
    subscription.then(stop => stop()).catch(onError);
  };
}

export function watchFolder(id, check, onError) {
  if (!desktop) {
    const events = new EventSource('/note-api/events?folder=' + encodeURIComponent(id));
    events.onopen = events.onmessage = check;
    return () => events.close();
  }
  let cancelled = false;
  let timer;
  const subscription = listen('disk-change', ({ payload }) => {
    if (cancelled || payload !== id) return;
    clearTimeout(timer);
    timer = setTimeout(check, 40);
  });
  subscription.then(async () => {
    if (cancelled) return;
    await invoke('watch', { folder: id || null });
    if (id && !cancelled) check();
  }).catch(error => { if (!cancelled) onError(error); });
  return () => {
    cancelled = true;
    clearTimeout(timer);
    subscription.then(stop => stop()).catch(onError);
  };
}
