import React, { createRef, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Button, Modal, Popover, Slot, SlotFillProvider, SnackbarList, __experimentalConfirmDialog as ConfirmDialog } from '@wordpress/components';
import { useViewportMatch } from '@wordpress/compose';
import { Notice, Spinner, Tabs } from '@wordpress/ui';
import { folder, listView, plus, seen } from '@wordpress/icons';
import {
  browserAppearance, changeWorkspace, chooseFolder, desktop, finishExit, listFolder, moveFile, onAppAction,
  openDaily, openWebLink, readFile, remember, restoreFile, saveAppearance, setDailyMenu, trashFile, watchFolder, workspaces,
} from './api.mjs';
import { dailyPath, dailySettings } from './settings/daily.mjs';
import { AppTheme } from './settings/appearance.jsx';
import { restartWithUpdate, startupFolder, useUpdates } from './settings/updates.jsx';
import { useGitBackups } from './settings/backups.jsx';
import { Welcome } from './workspace/workspaces.jsx';
import Settings, { browserAction, sidebarShortcut } from './settings/settings.jsx';
import Note from './editor/note.jsx';
import FileNameDialog from './workspace/new-file.jsx';
import FileMenu from './workspace/file-menu.jsx';
import Sidebar from './workspace/sidebar.jsx';
import SaveStatus from './workspace/save-status.jsx';
import FilePalette from './palette.jsx';
import { createLinkIndex } from './markdown/links.mjs';
import './app.css';

const sessionKey = 'whitman:workspace';
const empty = { id: '', name: null, files: [], directories: [] };
const errorText = error => error.message || String(error);
const newTab = path => ({
  id: crypto.randomUUID(), path, name: path.split('/').at(-1), controller: createRef(), status: 'Opening…',
});
const samePaths = (a, b) => a.length === b.length && a.every((path, i) => path === b[i]);
// Folder paths from the tree always end in a slash, so "Work/" never matches "Workshop/".
const contains = (path, file) => file === path || (path.endsWith('/') && file?.startsWith(path));

function initialTabs(workspace, session) {
  const paths = session?.paths.filter(path => workspace.files.includes(path)) ?? [];
  if (!paths.length && workspace.files.length && !(desktop && session?.paths.length === 0)) {
    paths.push(workspace.files.find(path => !path.includes('/')) || workspace.files[0]);
  }
  const tabs = paths.map(newTab);
  return { tabs, active: paths.includes(session?.active) ? session.active : paths[0] };
}

function Workspace({ initial, session, library: saved, warning, create, updates, onReplace }) {
  const [library, setLibrary] = useState(saved);
  const [workspace, setWorkspace] = useState(initial);
  const [{ tabs, active, jump }, setDocs] = useState(() => initialTabs(initial, session));
  const links = useMemo(() => createLinkIndex(workspace.files), [workspace.files]);
  const [picking, setPicking] = useState(false);
  const [menu, setMenu] = useState(null);
  const [fileDialog, setFileDialog] = useState(create ? { type: 'name' } : null);
  const [changing, setChanging] = useState(false);
  const [notices, setNotices] = useState([]);
  const [problem, setProblem] = useState(warning || '');
  const [discard, setDiscard] = useState(null);
  const mobile = useViewportMatch('medium', '<');
  const [sidebar, setSidebar] = useState(session?.sidebar ?? !mobile);
  const dailyKey = 'whitman:daily:' + initial.prefix;
  const [daily, setDaily] = useState(() => {
    if (!desktop && initial.name) {
      try {
        const saved = JSON.parse(localStorage.getItem(dailyKey));
        if (saved && typeof saved.enabled === 'boolean') {
          dailyPath(saved);
          return saved;
        }
      } catch { /* A stale browser preference must not prevent opening a workspace. */ }
    }
    return dailySettings(initial, desktop ? session : null);
  });
  const dailyEnabled = !!workspace.name && daily.enabled;
  const [folderToReveal, setFolderToReveal] = useState(null);
  const [preview, setPreview] = useState(false);
  const toggle = useRef(null);
  const currentTabs = useRef(tabs);
  currentTabs.current = tabs;
  const selected = tabs.find(tab => tab.path === active);
  const id = workspace.id;
  const latest = useRef(0);
  const navigation = useRef(0);
  const action = useRef(null);
  const busy = useRef(false);
  const backup = useGitBackups(saved?.folders.find(item => item.id === id), {
    flush: flushNotes, notify, busy, changing,
  });
  const conflicted = useMemo(() => new Set(backup.status.changes
    ?.filter(change => change.kind === 'conflict').map(change => change.path)), [backup.status.changes]);

  const refreshFiles = useCallback(async () => {
    const request = ++latest.current;
    try {
      const next = await listFolder(id);
      if (request === latest.current) setWorkspace(prev => {
        if (!samePaths(prev.files, next.files) || !samePaths(prev.directories, next.directories)) return next;
        // An edit can change the palette order without changing the file tree.
        return samePaths(prev.recent ?? [], next.recent ?? []) ? prev : { ...prev, recent: next.recent };
      });
    } catch (e) { if (request === latest.current) setProblem(e.message); }
  }, [id]);

  useEffect(() => {
    document.title = selected ? selected.name + ' – Whitman' : 'Whitman';
  }, [selected?.name]);

  // Changes to save status shouldn't cause a workspace write.
  const snapshot = JSON.stringify({ paths: tabs.map(tab => tab.path), active, sidebar, daily });
  useEffect(() => {
    if (!id) return;
    if (desktop) remember(id, JSON.parse(snapshot)).catch(e => setProblem(errorText(e)));
    else sessionStorage.setItem(sessionKey, JSON.stringify({ id, paths: tabs.map(tab => tab.path), active }));
  }, [id, snapshot]);

  useEffect(() => {
    if (desktop) setDailyMenu(dailyEnabled).catch(e => setProblem(errorText(e)));
  }, [dailyEnabled]);

  function updateDaily(settings) {
    if (!desktop) localStorage.setItem(dailyKey, JSON.stringify(settings));
    setDaily(settings);
  }

  useEffect(() => {
    if (desktop) return onAppAction(event => action.current(event), e => setProblem(errorText(e)));
    function handleKey(event) {
      const command = browserAction(event);
      if (!command || event.isComposing) return;
      event.preventDefault();
      if (!event.repeat) action.current(command);
    }
    window.addEventListener('keydown', handleKey, true);
    return () => window.removeEventListener('keydown', handleKey, true);
  }, []);

  useEffect(() => {
    function checkFiles() {
      for (const tab of currentTabs.current) tab.controller.current?.checkDisk();
      if (initial.name) refreshFiles();
    }
    let scan;
    const stop = watchFolder(id, () => {
      checkFiles();
      if (desktop) {
        clearTimeout(scan);
        scan = setTimeout(backup.refresh, 500);
      }
    }, e => setProblem(errorText(e)));
    const interval = setInterval(checkFiles, 5000);
    window.addEventListener('focus', checkFiles);
    return () => {
      latest.current++;
      stop();
      clearInterval(interval);
      clearTimeout(scan);
      window.removeEventListener('focus', checkFiles);
    };
  }, [id, initial.name, refreshFiles, backup.refresh]);

  const onStatus = useCallback((path, status) => {
    setDocs(prev => ({
      ...prev, tabs: prev.tabs.map(tab => tab.path === path ? { ...tab, status } : tab),
    }));
  }, []);

  const selectFile = useCallback((path, { autoFocus = false, heading } = {}) => {
    if (!path) return;
    if (autoFocus) setPreview(false);
    navigation.current++;
    setDocs(prev => ({
      active: path,
      jump: heading ? { heading } : undefined,
      tabs: prev.tabs.some(tab => tab.path === path) ? prev.tabs : [...prev.tabs, { ...newTab(path), autoFocus }],
    }));
    if (mobile) setSidebar(false);
  }, [mobile]);

  function newFile() {
    setFileDialog({ type: 'name' });
  }

  function newFolder(directory = '') {
    setFileDialog({ type: 'name', directory, newFolder: true });
  }

  function openSettings() {
    setMenu(null);
    setFileDialog({ type: 'settings' });
  }

  function showUpdates() {
    setMenu(null);
    setFileDialog({ type: 'settings', section: 'updates' });
  }

  function toggleSidebar() {
    if (!id) return;
    if (sidebar && document.activeElement?.closest('#sidebar')) toggle.current?.focus();
    setMenu(null);
    setSidebar(visible => !visible);
  }

  function navigate({ external, path, heading, choices, missing }) {
    if (external) openWebLink(external).catch(error => notify(errorText(error)));
    else if (path) selectFile(path, { heading });
    else if (choices) setFileDialog({ type: 'choose', choices, heading });
    else if (missing && workspace.name) setFileDialog({ type: 'name', suggested: missing });
    else if (missing) notify('Open the folder containing this note to follow its links.');
    else notify('This link points outside the open folder or uses an unsupported path.');
  }

  function notify(content, actions) {
    const notice = { id: crypto.randomUUID(), content, actions };
    setNotices(prev => [...prev, notice]);
  }

  function openCreated(path) {
    setFileDialog(null);
    refreshFiles();
    if (path.endsWith('/')) {
      setFolderToReveal(path);
      setSidebar(true);
    } else selectFile(path, { autoFocus: true });
  }

  async function today() {
    if (!dailyEnabled) return;
    const request = ++navigation.current;
    try {
      const file = await openDaily(id, dailyPath(daily));
      if (file.created) refreshFiles();
      // A user may select another file or close today's tab during the request.
      if (request === navigation.current) selectFile(file.path, { autoFocus: file.created });
    } catch (e) { setProblem(e.message); }
  }

  async function fileRevision(path) {
    if ([...conflicted].some(file => contains(path, file))) {
      throw new Error('Resolve the Git conflict before moving or deleting this note.');
    }
    const affected = currentTabs.current.filter(tab => contains(path, tab.path));
    for (const tab of affected) {
      const note = tab.controller.current;
      if (note && (!await note.flush() || note.unsaved())) {
        throw new Error('Resolve the unsaved changes in ' + tab.path + ' first.');
      }
    }
    const file = affected.find(tab => tab.path === path);
    return file?.controller.current?.revision() ?? (await readFile(id, path)).revision;
  }

  async function renameFile(path, target) {
    if (path === target) return;
    if (contains(path, target)) throw new Error('A folder can’t be moved inside itself.');
    if (currentTabs.current.some(tab => contains(target, tab.path))) {
      throw new Error('A tab is already open at that path. Choose another name.');
    }
    const moved = file => contains(path, file) ? target + file.slice(path.length) : file;
    setChanging(true);
    try {
      const revision = await fileRevision(path);
      await moveFile(id, path, target, revision);
      // Keep each panel's history and redirect future saves, including in background tabs.
      for (const tab of currentTabs.current) {
        if (contains(path, tab.path)) tab.controller.current?.retarget(moved(tab.path));
      }
      setDocs(prev => ({
        active: moved(prev.active),
        tabs: prev.tabs.map(tab => contains(path, tab.path)
          ? { ...tab, path: moved(tab.path), name: moved(tab.path).split('/').at(-1) } : tab),
      }));
      refreshFiles();
    } finally { setChanging(false); }
  }

  async function askDelete(path) {
    try {
      const revision = await fileRevision(path);
      setFileDialog({ type: 'trash', path, revision });
    } catch (e) { setProblem(e.message); }
  }

  async function confirmDelete() {
    const { path, revision } = fileDialog;
    const affected = currentTabs.current.filter(tab => contains(path, tab.path));
    setFileDialog(null);
    setChanging(true);
    try {
      if (affected.some(tab => tab.controller.current?.unsaved())) throw new Error('Save your changes before moving to trash.');
      const item = await trashFile(id, path, revision);
      const reopen = affected.map(tab => tab.path);
      const focus = reopen.includes(active) ? active : undefined;
      removeTabs(tab => contains(path, tab.path));
      notify('Moved ' + path + ' to trash.', [
        { label: 'Undo', onClick: () => undoDelete(item.token, reopen, focus) },
      ]);
      refreshFiles();
    } catch (e) { setProblem(e.message); }
    finally { setChanging(false); }
  }

  async function undoDelete(token, reopen, focus) {
    try {
      await restoreFile(id, token);
      refreshFiles();
      if (reopen.length) setDocs(prev => ({
        tabs: [...prev.tabs, ...reopen.filter(path => !prev.tabs.some(tab => tab.path === path)).map(newTab)],
        active: focus ?? prev.active ?? reopen[0],
      }));
    } catch (e) { setProblem(e.message + ' The item is still in .trash.'); }
  }

  function removeTabs(matches) {
    setDocs(prev => {
      const remaining = prev.tabs.filter(tab => !matches(tab));
      if (remaining.length === prev.tabs.length) return prev;
      if (remaining.some(tab => tab.path === prev.active)) return { ...prev, tabs: remaining };
      const index = prev.tabs.findIndex(tab => tab.path === prev.active);
      const neighbor = prev.tabs.slice(index + 1).find(tab => !matches(tab)) ?? remaining.at(-1);
      return { tabs: remaining, active: neighbor?.path };
    });
    setDiscard(null);
  }

  function removeTab(tab) {
    removeTabs(item => item.controller === tab.controller);
  }

  async function closeTab(tab) {
    navigation.current++;
    const note = tab.controller.current;
    if (note && (!await note.flush() || note.unsaved())) {
      selectFile(tab.path);
      setDiscard(tab);
      return;
    }
    removeTab(tab);
  }

  async function flushNotes(reveal = false) {
    await Promise.all(currentTabs.current.map(tab => tab.controller.current?.flush()));
    const unsaved = currentTabs.current.find(tab => tab.controller.current?.unsaved());
    if (unsaved) {
      if (reveal) selectFile(unsaved.path);
      throw new Error('Resolve the unsaved changes in ' + unsaved.path + ' before continuing.');
    }
  }

  function openFolder() {
    return changeView('open');
  }

  async function changeView(intent, target) {
    if (busy.current || changing || (intent === 'switch' && target === id)) return;
    busy.current = true;
    if (intent === 'update') setFileDialog({ type: 'installing' });
    setPicking(true);
    setProblem('');
    try {
      await backup.finish();
      // Forgetting a background workspace must not change the current session.
      if (intent === 'forget' && target !== id) {
        setLibrary(await changeWorkspace(target, true));
        openSettings();
        return;
      }
      const pickingFolder = ['open', 'new'].includes(intent);
      const picked = pickingFolder ? await chooseFolder() : null;
      if (pickingFolder && !picked) return;
      await flushNotes(true);
      if (desktop && id) await remember(id, JSON.parse(snapshot));
      if (intent === 'quit') return await finishExit();
      if (intent === 'update') return await restartWithUpdate(id, target);
      const forget = intent === 'forget';
      let nextLibrary;
      if (desktop) {
        nextLibrary = forget ? await changeWorkspace(target, true) : await workspaces();
        setLibrary(nextLibrary);
        if (forget) target = nextLibrary.main;
      }
      let next = picked;
      if (forget && !target) next = empty;
      if (!next) {
        try { next = await listFolder(target); }
        catch (e) {
          if (!forget) throw e;
          return onReplace(empty, null, nextLibrary, errorText(e));
        }
      }
      if (next.id === id) return;
      const previous = nextLibrary?.folders.find(item => item.id === next.id)?.session;
      onReplace(next, previous, nextLibrary, '', intent === 'new');
    } catch (e) {
      if (intent === 'update') setFileDialog(null);
      setProblem(errorText(e));
    } finally { busy.current = false; setPicking(false); }
  }

  action.current = event => {
    if (changing || picking) return;
    if (event === 'quit' || event === 'quit-window') return changeView('quit');
    if (event === 'updates' && fileDialog?.type === 'settings') {
      showUpdates();
      return updates.check();
    }
    if (fileDialog || discard || document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
    if (event === 'updates') {
      showUpdates();
      return updates.check();
    }
    if (event.startsWith('tab-')) {
      const tab = tabs[Number(event.slice(4)) - 1];
      if (tab && tab !== selected) {
        setMenu(null);
        selectFile(tab.path);
      }
      return;
    }
    if (event === 'settings') openSettings();
    if (event === 'sidebar') toggleSidebar();
    if (event === 'close' && selected) closeTab(selected);
    if (event === 'open') openFolder();
    if (event === 'daily') today();
    if (event === 'new') id ? newFile() : changeView('new');
  };

  const switcher = {
    library,
    onSwitch: target => changeView('switch', target),
    onManage: openSettings,
  };

  async function setMainWorkspace(target) {
    try {
      setLibrary(await changeWorkspace(target, false));
    } catch (e) {
      setFileDialog(null);
      setProblem(errorText(e));
    }
  }

  function confirmForget() {
    setFileDialog(null);
    changeView('forget', fileDialog.target);
  }

  function closeSidebar() {
    setSidebar(false);
    toggle.current?.focus();
  }

  return <SlotFillProvider>
    <Tabs.Root className="editor-shell" value={active ?? null} onValueChange={selectFile} inert={changing || picking}>
      <header className="note-header">
        <div className="toolbar">
          {id && <Button ref={toggle} icon={listView} label="Files" showTooltip
            shortcut={{ display: sidebarShortcut.displayShortcut, ariaLabel: sidebarShortcut.label }}
            aria-keyshortcuts={sidebarShortcut.ariaKeyShortcut}
            isPressed={sidebar} aria-expanded={sidebar} aria-controls={sidebar ? 'sidebar' : undefined}
            onClick={toggleSidebar} />}
          <Slot name="note-tools" className="note-tools" bubblesVirtually />
        </div>
        <FilePalette workspace={workspace} tabs={tabs} active={active} onCloseTab={closeTab}
          library={library} onSwitch={switcher.onSwitch}
          onSidebar={toggleSidebar} onSettings={openSettings} onBackup={backup.command}
          onSelect={selectFile} onOpen={openFolder} onNew={newFile} onNewFolder={newFolder}
          daily={daily} onToday={dailyEnabled ? today : undefined} onMenu={setMenu} />
        <div className="toolbar">
          <SaveStatus local={selected?.status} backup={backup} onSelect={selectFile} onLink={navigate}
            onSettings={() => setFileDialog({ type: 'settings', section: 'git' })} />
          {selected && <Button icon={seen} label="Preview" showTooltip isPressed={preview}
            onClick={() => {
              setDocs(prev => ({ ...prev, jump: undefined }));
              setPreview(value => !value);
            }} />}
        </div>
      </header>
      <Notice.List>
        {desktop && updates.release && !updates.deferred && !fileDialog && <Notice.Root intent="info">
          <Notice.Description>Whitman {updates.release.version} is available.</Notice.Description>
          <Notice.Actions>
            <Notice.ActionButton onClick={showUpdates}>View update</Notice.ActionButton>
            <Notice.ActionButton onClick={updates.later}>Later</Notice.ActionButton>
          </Notice.Actions>
        </Notice.Root>}
        {problem && <Notice.Root intent="error">
          <Notice.Description>{problem}</Notice.Description>
          <Notice.CloseIconButton onClick={() => setProblem('')} />
        </Notice.Root>}
      </Notice.List>
      <div className="workspace">
        {id && sidebar && <Sidebar workspace={workspace} active={active} onSelect={selectFile}
          switcher={desktop ? switcher : null}
          folderToReveal={folderToReveal} onRevealed={setFolderToReveal}
          menuPath={menu?.path} onMenu={setMenu}
          onMove={(path, target) => renameFile(path, target).catch(e => setProblem(e.message))}
          onOpen={openFolder} onNew={newFile} picking={picking} onClose={closeSidebar} />}
        {!id ? <Welcome {...switcher} onOpen={openFolder} picking={picking} /> : tabs.length ? <div className="documents">
          {tabs.map(tab => <Tabs.Panel key={tab.id} value={tab.path} keepMounted className="document-panel">
            <Note tab={tab} folder={id} active={tab.path === active} preview={preview} onStatus={onStatus}
              gitConflict={conflicted.has(tab.path)}
              links={links} onNavigate={navigate} jump={active === tab.path ? jump : undefined} notify={notify} />
          </Tabs.Panel>)}
        </div> : <main className="no-document">
          <p>{workspace.files.length ? 'Select a Markdown file to start editing.' : 'No Markdown files in this folder.'}</p>
          {workspace.name
            ? <Button variant="primary" icon={plus} onClick={newFile}>New Markdown file</Button>
            : <Button variant="secondary" icon={folder} disabled={picking} onClick={openFolder}>Open folder</Button>}
        </main>}
      </div>
    </Tabs.Root>
    {menu && <FileMenu {...menu} workspace={workspace} onClose={() => setMenu(null)}
      onNew={directory => setFileDialog({ type: 'name', directory })} onNewFolder={newFolder}
      onRename={path => setFileDialog({ type: 'name', path })} onDelete={askDelete}
      notify={notify} onError={setProblem} />}
    {fileDialog?.type === 'installing' && <Modal title="Updating Whitman" size="small" isDismissible={false}
      shouldCloseOnClickOutside={false} shouldCloseOnEsc={false} onRequestClose={() => {}}>
      <p role="status">Whitman will restart when the update is installed.</p>
      <Spinner />
    </Modal>}
    {fileDialog?.type === 'settings' && <Settings library={library} workspace={workspace}
      updates={updates} onInstall={target => changeView('update', target)}
      section={fileDialog.section} onSectionChange={section => setFileDialog({ type: 'settings', section })}
      daily={daily} onDailyChange={updateDaily} backup={backup}
      onNewFolder={newFolder} onMain={setMainWorkspace}
      onForget={target => setFileDialog({ type: 'forget', target })}
      onClose={() => setFileDialog(null)}
      onOpen={() => { setFileDialog(null); openFolder(); }}
      onSwitch={target => { setFileDialog(null); switcher.onSwitch(target); }} />}
    {fileDialog?.type === 'choose' && <Modal title="Choose a linked note" size="small" onRequestClose={() => setFileDialog(null)}>
      {fileDialog.choices.map(path => <Button key={path} variant="tertiary" className="linked-note"
        onClick={() => { setFileDialog(null); selectFile(path, { heading: fileDialog.heading }); }}>{path}</Button>)}
    </Modal>}
    {fileDialog?.type === 'name' && <FileNameDialog workspace={workspace} original={fileDialog.path}
      suggested={fileDialog.suggested} directory={fileDialog.directory} newFolder={fileDialog.newFolder}
      onCreated={openCreated} onRename={renameFile} onClose={() => setFileDialog(null)} />}
    {fileDialog?.type === 'trash' && <ConfirmDialog confirmButtonText="Move to trash"
      onConfirm={confirmDelete} onCancel={() => setFileDialog(null)}>
      Move “{fileDialog.path}”{fileDialog.path.endsWith('/') && ' and all its contents, including hidden and non-Markdown files,'} to the .trash folder in {workspace.name}?
    </ConfirmDialog>}
    {fileDialog?.type === 'forget' && <ConfirmDialog confirmButtonText="Forget workspace"
      onConfirm={confirmForget} onCancel={switcher.onManage}>
      Forget {library.folders.find(item => item.id === fileDialog.target)?.root} and its saved tabs?
      Your files will remain on disk.
    </ConfirmDialog>}
    <SnackbarList className="file-snackbar" notices={notices}
      onRemove={id => setNotices(prev => prev.filter(item => item.id !== id))} />
    {discard && <ConfirmDialog confirmButtonText="Discard draft and close"
      onConfirm={() => removeTab(discard)} onCancel={() => setDiscard(null)}>
      Changes to {discard.path} couldn’t be saved. Closing this tab will discard the draft.
    </ConfirmDialog>}
    <Popover.Slot />
  </SlotFillProvider>;
}

function App() {
  const updates = useUpdates();
  const [startup, setStartup] = useState(null);
  const [error, setError] = useState('');
  const [appearance, setAppearance] = useState(() => desktop ? { theme: 'system', topToolbar: false } : browserAppearance());

  async function changeAppearance(next) {
    await saveAppearance(next);
    setAppearance(next);
  }

  async function start() {
    setError('');
    try {
      if (desktop) {
        const library = await workspaces();
        setAppearance({ theme: library.theme ?? 'system', topToolbar: library.topToolbar ?? false });
        const folder = startupFolder(library);
        const main = library.folders.find(item => item.id === folder);
        if (!main) return setStartup({ initial: empty, library });
        try {
          setStartup({ initial: await listFolder(main.id), session: main.session, library });
        } catch (e) {
          setStartup({ initial: empty, library, warning: 'Couldn’t open ' + main.root + '. ' + errorText(e) });
        }
        return;
      }
      const session = JSON.parse(sessionStorage.getItem(sessionKey));
      if (session) {
        try {
          setStartup({ initial: await listFolder(session.id), session });
          return;
        } catch (e) {
          if (e.status !== 404) throw e;
        }
      }
      setStartup({ initial: await listFolder('default') });
    } catch (e) { setError(errorText(e)); }
  }
  useEffect(() => { start(); }, []);
  return <AppTheme appearance={appearance} onChange={changeAppearance}>
    {error ? <Notice.Root intent="error">
      <Notice.Description>{error}</Notice.Description>
      <Notice.Actions><Notice.ActionButton onClick={start}>Try again</Notice.ActionButton></Notice.Actions>
    </Notice.Root> : !startup ? <Spinner /> :
      <Workspace key={startup.initial.id} updates={updates} {...startup}
        onReplace={(initial, session, library, warning, create) => setStartup({ initial, session, library, warning, create })} />}
  </AppTheme>;
}

createRoot(document.getElementById('root')).render(<App />);
