import React, { useLayoutEffect, useRef } from 'react';
import { CommandMenu, store, useCommandLoader } from '@wordpress/commands';
import { Button } from '@wordpress/components';
import { useDispatch, useSelect } from '@wordpress/data';
import { calendar, closeSmall, cloudUpload, folder, listView, page, plus, search, settings, time } from '@wordpress/icons';
import { ariaKeyShortcut, displayShortcut } from '@wordpress/keycodes';
import { store as preferences } from '@wordpress/preferences';
import { Tabs } from '@wordpress/ui';
import { dailyPath } from './settings/daily.mjs';
import { fileMenuTrigger } from './workspace/file-menu.jsx';
import { workspaceName } from './workspace/workspaces.jsx';
import '@wordpress/commands/build-style/style.css';

const newFileKeywords = ['Create file', 'New note'];
const backupKeywords = ['Git', 'Backup', 'Commit', 'Push'];
const settingsKeywords = ['Preferences', 'Keyboard shortcuts', 'Manage workspaces', 'Appearance', 'Dark mode', 'Light mode'];
const shortcut = displayShortcut.primary('k');

function DocumentTabs({ tabs, active, onClose, onSearch, onMenu }) {
  const list = useRef(null);
  const current = useRef(null);
  useLayoutEffect(() => {
    // Sidebar and palette selections can activate a tab outside the visible strip.
    const reveal = () => current.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(list.current);
    return () => observer.disconnect();
  }, [active, tabs.length]);

  return <Tabs.List ref={list} className="document-tabs" aria-label="Open files" activateOnFocus={false}>
    {tabs.map((tab, index) => {
      const selected = tab.path === active;
      const duplicate = tabs.some(other => other.name === tab.name && other.path !== tab.path);
      const label = duplicate ? tab.path : tab.name;
      const openMenu = fileMenuTrigger(tab.path, onMenu);
      return <div key={tab.path} ref={selected ? current : null} className="document-tab"
        onContextMenu={openMenu} onKeyDown={openMenu}>
        <Tabs.Tab value={tab.path} className={selected ? 'palette-trigger' : undefined}
          render={<Button />}
          aria-keyshortcuts={index < 9 ? ariaKeyShortcut.primary(String(index + 1)) : undefined}
          aria-label={label} aria-description={tab.status} aria-haspopup={selected ? 'dialog' : undefined}
          title={selected ? tab.path + ' — Search files and commands' : tab.path}
          onClick={selected ? onSearch : undefined}
          onKeyDown={event => { if (event.key === 'Delete') onClose(tab); }}>
          <span className="file-name">{label}</span>
          {['Not saved', 'Autosave paused', 'File unavailable', 'Git conflict'].includes(tab.status) &&
            <span className="tab-problem" aria-hidden="true">●</span>}
        </Tabs.Tab>
        <Button className="close-tab" icon={closeSmall} size="small"
          label={'Close ' + label} onClick={() => onClose(tab)} />
      </div>;
    })}
  </Tabs.List>;
}

export default function FilePalette({ workspace, tabs, active, onCloseTab, onSelect, onOpen, onNew, onNewFolder, daily, onToday, onMenu, library, onSwitch, onSettings, onSidebar, onBackup }) {
  const { open } = useDispatch(store);
  const isOpen = useSelect(select => select(store).isOpen(), []);
  const { set } = useDispatch(preferences);

  // Core puts previously run commands above suggestions. Whitman's history is
  // the workspace's edit order, so selecting an item shouldn't pin it twice.
  const run = action => ({ close }) => {
    close();
    set('core/commands', 'recentlyUsed', []);
    action();
  };

  // One loader keeps suggestions in keyboard order, including when daily
  // notes are enabled or disabled while switching workspaces.
  useCommandLoader({
    name: 'whitman/workspace', context: 'root', category: 'command',
    hook: function useWorkspaceCommands({ search: term }) {
      const commands = [];
      function command(name, label, icon, action, keywords) {
        commands.push({ name: 'whitman/' + name, label, icon, keywords, callback: run(action) });
      }
      function file(path) {
        commands.push({
          name: 'whitman/file/' + workspace.id + '/' + path,
          label: path, icon: term ? page : time, category: 'edit', callback: run(() => onSelect(path)),
        });
      }

      if (onToday) command('today', "Today's daily note", calendar, onToday);
      if (!term) {
        let pinned;
        // Match the same local date and folder used on open, even after midnight.
        try { if (onToday) pinned = dailyPath(daily); } catch { /* Opening the note reports invalid settings. */ }
        const recent = workspace.recent ?? workspace.files;
        recent.filter(path => path !== pinned).slice(0, 8).forEach(file);
      }

      if (onBackup) command('backup', 'Back up now', cloudUpload, onBackup, backupKeywords);
      command('open-folder', 'Open folder', folder, onOpen);
      if (workspace.name) {
        command('new-file', 'New Markdown file', plus, onNew, newFileKeywords);
        command('new-folder', 'New folder', folder, onNewFolder);
      }
      if (workspace.id) command('toggle-sidebar', 'Toggle Files sidebar', listView, onSidebar);
      command('settings', 'Settings', settings, onSettings, settingsKeywords);
      for (const item of library?.folders || []) {
        if (item.id === workspace.id) continue;
        command('workspace/' + item.id, 'Switch workspace to ' + workspaceName(item, library),
          folder, () => onSwitch(item.id));
      }

      // A query searches the full index, including today's file by its path.
      if (term) {
        const words = term.toLowerCase().trim().split(/\s+/);
        let matches = 0;
        for (const path of workspace.files) {
          const key = path.toLowerCase();
          if (!words.every(word => key.includes(word))) continue;
          file(path);
          if (++matches === 50) break;
        }
      }
      return { commands, isLoading: false };
    },
  });

  return <>
    {tabs.length
      ? <DocumentTabs tabs={tabs} active={active} onClose={onCloseTab} onSearch={open} onMenu={onMenu} />
      : <Button className="palette-trigger" icon={search} onClick={open}
        label="Search files and commands" showTooltip shortcut={shortcut}>
        <span className="file-name">Search files and commands</span>
        <kbd>{shortcut}</kbd>
      </Button>}
    {/* A loader's close action hides the modal but retains its search text. */}
    <CommandMenu key={String(isOpen)} />
  </>;
}
