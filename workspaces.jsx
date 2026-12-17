import React from 'react';
import { Button, Dropdown, MenuGroup, MenuItem, NavigableMenu } from '@wordpress/components';
import { Icon } from '@wordpress/ui';
import { check, chevronDownSmall, folder, settings } from '@wordpress/icons';

export function workspaceName(item, library) {
  const name = item.root.split('/').at(-1) || '/';
  const duplicate = library.folders.some(other => other.id !== item.id && other.root.split('/').at(-1) === name);
  return duplicate ? item.root : name;
}

export function Switcher({ library, workspace, onSwitch, onManage, picking }) {
  return <Dropdown className="workspace-switcher" popoverProps={{ placement: 'bottom-start' }}
    renderToggle={({ isOpen, onToggle }) => (
      <Button size="compact" aria-haspopup="menu" aria-expanded={isOpen} onClick={onToggle}
        disabled={picking} aria-label={'Switch workspace, ' + workspace.name} title={workspace.prefix}>
        <Icon icon={folder} />
        <strong className="file-name">{workspace.name}</strong>
        <Icon icon={chevronDownSmall} />
      </Button>
    )}
    renderContent={({ onClose }) => (
      <NavigableMenu role="menu" aria-label="Workspaces" className="workspace-menu components-dropdown-menu__menu">
        <MenuGroup label="Workspaces">
          {library.folders.map(item => <MenuItem key={item.id} role="menuitemradio"
            isSelected={item.id === workspace.id} icon={item.id === workspace.id ? check : undefined}
            info={item.id === library.main ? 'Main workspace' : undefined} title={item.root}
            onClick={() => { onClose(); onSwitch(item.id); }}>
            {workspaceName(item, library)}
          </MenuItem>)}
        </MenuGroup>
        <MenuGroup>
          <MenuItem icon={settings} onClick={() => { onClose(); onManage(); }}>Manage workspaces…</MenuItem>
        </MenuGroup>
      </NavigableMenu>
    )} />;
}

export function Welcome({ library, picking, onOpen, onSwitch, onManage }) {
  return <main className="no-document welcome">
    <h1>Open a Markdown folder</h1>
    <p>Each folder is a workspace. Your notes stay on your Mac.</p>
    <Button variant="primary" icon={folder} disabled={picking} onClick={onOpen}>Open folder</Button>
    {library.folders.length > 0 && <section aria-label="Saved workspaces">
      <div className="toolbar">
        <h2>Saved workspaces</h2>
        <Button variant="tertiary" disabled={picking} onClick={onManage}>Manage workspaces…</Button>
      </div>
      {library.folders.map(item => <div className="toolbar" key={item.id}>
        <Button variant="tertiary" disabled={picking} onClick={() => onSwitch(item.id)} title={item.root}>
          {workspaceName(item, library)}
        </Button>
      </div>)}
    </section>}
  </main>;
}
