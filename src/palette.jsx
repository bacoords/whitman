import React, { useLayoutEffect, useMemo, useRef } from 'react';
import { CommandMenu, store, useCommand, useCommandLoader } from '@wordpress/commands';
import { Button } from '@wordpress/components';
import { useDispatch, useSelect } from '@wordpress/data';
import { calendar, closeSmall, cloudUpload, folder, listView, page, plus, search, settings } from '@wordpress/icons';
import { ariaKeyShortcut, displayShortcut } from '@wordpress/keycodes';
import { Tabs } from '@wordpress/ui';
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
          {['Not saved', 'Autosave paused', 'File unavailable'].includes(tab.status) &&
            <span className="tab-problem" aria-hidden="true">●</span>}
        </Tabs.Tab>
        <Button className="close-tab" icon={closeSmall} size="small"
          label={'Close ' + label} onClick={() => onClose(tab)} />
      </div>;
    })}
  </Tabs.List>;
}

export default function FilePalette({ workspace, tabs, active, onCloseTab, onSelect, onOpen, onNew, onNewFolder, onToday, onMenu, library, onSwitch, onSettings, onSidebar, onBackup }) {
  const { open } = useDispatch(store);
  const isOpen = useSelect(select => select(store).isOpen(), []);
  useCommand({
    name: 'whitman/today', context: 'root', label: "Today's daily note",
    icon: calendar, category: 'command', disabled: !onToday,
    callback: ({ close }) => { close(); onToday(); },
  });
  useCommand({
    name: 'whitman/backup', context: 'root', label: 'Back up now',
    icon: cloudUpload, category: 'command', keywords: backupKeywords, disabled: !onBackup,
    callback: ({ close }) => { close(); onBackup(); },
  });
  useCommand({
    name: 'whitman/open-folder', context: 'root', label: 'Open folder',
    icon: folder, category: 'command', callback: ({ close }) => { close(); onOpen(); },
  });
  useCommand({
    name: 'whitman/new-file', context: 'root', label: 'New Markdown file',
    icon: plus, category: 'command', keywords: newFileKeywords, disabled: !workspace.name,
    callback: ({ close }) => { close(); onNew(); },
  });
  useCommand({
    name: 'whitman/new-folder', context: 'root', label: 'New folder',
    icon: folder, category: 'command', disabled: !workspace.name,
    callback: ({ close }) => { close(); onNewFolder(); },
  });
  useCommand({
    name: 'whitman/toggle-sidebar', context: 'root', label: 'Toggle Files sidebar',
    icon: listView, category: 'command', disabled: !workspace.id,
    callback: ({ close }) => { close(); onSidebar(); },
  });
  useCommand({
    name: 'whitman/settings', context: 'root', label: 'Settings',
    icon: settings, category: 'command', keywords: settingsKeywords,
    callback: ({ close }) => { close(); onSettings(); },
  });
  useCommandLoader({
    name: 'whitman/switch-workspace', context: 'root', category: 'command',
    hook: function useWorkspaceCommands({ search: term }) {
      const commands = useMemo(() => (library?.folders || [])
        .filter(item => item.id !== workspace.id)
        .map(item => ({
          name: 'whitman/workspace/' + item.id,
          label: 'Switch workspace to ' + workspaceName(item, library), icon: folder, category: 'command',
          callback: ({ close }) => { close(); onSwitch(item.id); },
        }))
        .filter(command => command.label.toLowerCase().includes(term.toLowerCase())),
      [library, workspace.id, onSwitch, term]);
      return { commands, isLoading: false };
    },
  });
  useCommandLoader({
    name: 'whitman/open-file', context: 'root', category: 'edit',
    hook: function useFileCommands({ search: term }) {
      // Bound the number of rendered options while searching the full index.
      const commands = useMemo(() => {
        const words = term.toLowerCase().trim().split(/\s+/);
        const results = [];
        for (const path of workspace.files) {
          const key = path.toLowerCase();
          if (!words.every(word => key.includes(word))) continue;
          results.push({
            name: 'whitman/file/' + workspace.id + '/' + path,
            label: path, icon: page, category: 'edit',
            callback: ({ close }) => { close(); onSelect(path); },
          });
          if (results.length === (term ? 50 : 8)) break;
        }
        return results;
      }, [term, workspace, onSelect]);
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
