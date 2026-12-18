import React from 'react';
import { MenuGroup, MenuItem, NavigableMenu, Popover } from '@wordpress/components';
import { useCopyToClipboard } from '@wordpress/compose';
import { copy, folder, pencil, plus, trash } from '@wordpress/icons';
import { revealFile } from '../api.mjs';

// A context click can target an inactive tab. Capture the file here so
// opening the menu never needs to change the editor's selection.
export function fileMenuTrigger(path, onOpen) {
  return event => {
    if (event.type === 'keydown' && event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
    event.preventDefault();
    const { clientX, clientY, currentTarget } = event;
    const anchor = event.type === 'contextmenu' && (clientX || clientY)
      ? { ownerDocument: currentTarget.ownerDocument, getBoundingClientRect: () => new DOMRect(clientX, clientY, 0, 0) }
      : currentTarget;
    onOpen({ path, anchor });
  };
}

export default function FileMenu({ workspace, path, anchor, onClose, onNew, onNewFolder, onRename, onDelete, notify, onError }) {
  const { platform, prefix } = workspace;
  const relative = path.replace(/\/$/, '');
  const fullPath = prefix + (platform === 'win32' ? relative.replaceAll('/', '\\') : relative);
  const copyRef = useCopyToClipboard(fullPath,
    () => notify('Path copied to clipboard.'),
    () => notify('Couldn’t copy the path to the clipboard.'));
  const revealLabel = platform === 'darwin' ? 'Reveal in Finder'
    : platform === 'win32' ? 'Show in File Explorer' : 'Open containing folder';

  function choose(action, target = path) {
    onClose();
    action(target);
  }

  function reveal(path) {
    revealFile(workspace.id, path).catch(error => onError(error.message));
  }

  const root = path === '';
  // Folder paths already end in a slash. A top-level file yields the workspace root ('').
  const directory = path.slice(0, path.lastIndexOf('/') + 1);
  const label = root ? 'Workspace options for ' + workspace.name : (path.endsWith('/') ? 'Folder' : 'File') + ' options for ' + path;
  return <Popover className="components-dropdown__content" anchor={anchor} placement="bottom-start"
    offset={4} shift focusOnMount="firstElement" onClose={onClose}>
    <NavigableMenu role="menu" aria-label={label} className="components-dropdown-menu__menu">
      {workspace.name && <MenuGroup>
        <MenuItem icon={plus} onClick={() => choose(onNew, directory)}>New file</MenuItem>
        <MenuItem icon={folder} onClick={() => choose(onNewFolder, directory)}>New folder</MenuItem>
      </MenuGroup>}
      {!root && <MenuGroup>
        <MenuItem ref={copyRef} icon={copy} onClick={onClose}>Copy path</MenuItem>
        <MenuItem icon={folder} onClick={() => choose(reveal)}>{revealLabel}</MenuItem>
      </MenuGroup>}
      {!root && workspace.name && <MenuGroup>
        <MenuItem icon={pencil} onClick={() => choose(onRename)}>Rename</MenuItem>
        <MenuItem icon={trash} onClick={() => choose(onDelete)}>Delete</MenuItem>
      </MenuGroup>}
    </NavigableMenu>
  </Popover>;
}
