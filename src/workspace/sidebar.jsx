import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Button, __experimentalTreeGrid as TreeGrid,
  __experimentalTreeGridRow as TreeGridRow, __experimentalTreeGridCell as TreeGridCell,
} from '@wordpress/components';
import { Icon } from '@wordpress/ui';
import { chevronRightSmall, folder, moreVertical, page, plus } from '@wordpress/icons';
import { fileMenuTrigger } from './file-menu.jsx';
import { Switcher } from './workspaces.jsx';

function fileTree(paths) {
  const root = new Map();
  for (const path of paths) {
    let branch = root;
    let prefix = '';
    const parts = path.split('/');
    for (const part of parts.slice(0, -1)) {
      prefix += part + '/';
      if (!branch.has(part)) branch.set(part, { name: part, path: prefix, items: new Map() });
      branch = branch.get(part).items;
    }
    if (parts.at(-1)) branch.set(parts.at(-1), { path, name: parts.at(-1) });
  }
  return root;
}

// Keep moves inside this tree. Pointer capture works for quick drags in the
// Mac webview and keeps dropped URLs, Finder files and selected text out.
function useFileDrag(onMove) {
  const source = useRef(null);
  const dragged = useRef(false);
  const [over, setOver] = useState(null);
  const frame = useRef();
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  function clear() {
    cancelAnimationFrame(frame.current);
    source.current = null;
    setOver(null);
  }

  function targetAt(x, y) {
    const item = document.elementFromPoint(x, y)?.closest('[data-drop-directory]');
    const directory = item?.dataset.dropDirectory;
    const path = source.current?.path;
    if (directory == null || !path || (path.endsWith('/') && directory.startsWith(path))) return null;
    return directory;
  }

  function track(x, y, list) {
    setOver(targetAt(x, y));
    const { top, bottom, left, right } = list.getBoundingClientRect();
    if (x < left || x >= right || y < top || y >= bottom) return;
    const step = y < top + 28 ? -8 : y > bottom - 28 ? 8 : 0;
    const before = list.scrollTop;
    list.scrollTop += step;
    if (list.scrollTop !== before) frame.current = requestAnimationFrame(() => track(x, y, list));
  }

  function file(path) {
    return {
      'data-movable': true,
      onPointerDown(event) {
        if (event.button !== 0 || !event.isPrimary || event.pointerType === 'touch' || event.ctrlKey) return;
        dragged.current = false;
        source.current = { path, id: event.pointerId, x: event.clientX, y: event.clientY };
        event.currentTarget.setPointerCapture(event.pointerId);
      },
      onPointerMove(event) {
        const start = source.current;
        if (!start || start.id !== event.pointerId) return;
        if (!dragged.current) {
          if (Math.hypot(event.clientX - start.x, event.clientY - start.y) < 5) return;
          dragged.current = true;
          event.currentTarget.focus({ preventScroll: true });
        }
        cancelAnimationFrame(frame.current);
        track(event.clientX, event.clientY, event.currentTarget.closest('.file-scroll'));
      },
      onPointerUp(event) {
        if (source.current?.id !== event.pointerId) return;
        const directory = targetAt(event.clientX, event.clientY);
        clear();
        if (!dragged.current || directory === null) return;
        const name = path.slice(path.lastIndexOf('/', path.length - 2) + 1);
        onMove(path, directory + name);
      },
      onLostPointerCapture: clear,
      onClickCapture(event) {
        if (dragged.current && event.detail) {
          event.preventDefault();
          event.stopPropagation();
          dragged.current = false;
        }
      },
    };
  }
  function destination(directory) {
    return { 'data-drop-directory': directory, 'data-drop-target': over === directory || undefined };
  }
  function cancel() {
    if (!source.current) return false;
    clear();
    return true;
  }
  return { file, destination, cancel };
}

function expandParents(previous, path) {
  const parts = path.replace(/\/$/, '').split('/');
  if (parts.length === 1) return previous;
  const next = new Set(previous);
  for (let i = 1; i < parts.length; i++) next.add(parts.slice(0, i).join('/') + '/');
  return next;
}

function Files({ workspace, active, onSelect, menuPath, onMenu, drag, folderToReveal, onRevealed }) {
  const tree = useMemo(() => fileTree([...workspace.directories, ...workspace.files]), [workspace]);
  const [expanded, setExpanded] = useState(new Set());
  const selected = useRef(null);
  const created = useRef(null);

  useEffect(() => {
    if (!active) return;
    setExpanded(previous => expandParents(previous, active));
    const frame = requestAnimationFrame(() => selected.current?.scrollIntoView({ block: 'nearest' }));
    return () => cancelAnimationFrame(frame);
  }, [active]);

  useEffect(() => {
    if (folderToReveal) setExpanded(previous => expandParents(previous, folderToReveal));
  }, [folderToReveal]);

  // The folder may arrive in the disk listing after its parent expands.
  useEffect(() => {
    const row = created.current;
    if (!row) return;
    const frame = requestAnimationFrame(() => {
      row.scrollIntoView({ block: 'nearest' });
      row.querySelector('button')?.focus({ preventScroll: true });
      onRevealed(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [folderToReveal, expanded, tree, onRevealed]);

  function toggle(path) {
    setExpanded(previous => {
      const next = new Set(previous);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }

  function rows(items, level) {
    // TreeGrid expects siblings in a single table body and uses aria-level
    // for keyboard navigation, just like the block editor's List View.
    const sorted = [...items.values()].sort((a, b) => Number(!!b.items) - Number(!!a.items));
    return sorted.map(({ path, name, items: children }, index) => {
      const open = children ? expanded.has(path) : undefined;
      const current = path === active;
      const openMenu = fileMenuTrigger(path, onMenu);
      return <React.Fragment key={path}>
        <TreeGridRow
          ref={current ? selected : path === folderToReveal ? created : undefined}
          level={level} positionInSet={index + 1} setSize={items.size}
          isExpanded={open} data-expanded={open} data-path={path}
          className={'block-editor-list-view-leaf' + (current ? ' is-selected is-first-selected is-last-selected' : '')}
          onContextMenu={openMenu} onKeyDown={openMenu}
          {...(children && drag.destination(path))}
        >
          <TreeGridCell className="block-editor-list-view-block__contents-cell">
            {props => <Button {...props}
              {...(workspace.name && drag.file(path))}
              className="block-editor-list-view-block-contents block-editor-list-view-block-select-button"
              aria-current={current ? 'page' : undefined} aria-expanded={open}
              title={path} onClick={() => children ? toggle(path) : onSelect(path)}>
              <span className="block-editor-list-view__expander" aria-hidden="true"><Icon icon={chevronRightSmall} /></span>
              <span className="block-editor-block-icon"><Icon icon={children ? folder : page} /></span>
              <span className="file-name">{name}</span>
            </Button>}
          </TreeGridCell>
          <TreeGridCell className={'block-editor-list-view-block__menu-cell' +
            (current || menuPath === path ? ' is-visible' : '')}>
            {props => <Button {...props} icon={moreVertical} size="small"
              label={(children ? 'Folder' : 'File') + ' options for ' + path} aria-haspopup="menu" aria-expanded={menuPath === path}
              onClick={openMenu} />}
          </TreeGridCell>
        </TreeGridRow>
        {open && rows(children, level + 1)}
      </React.Fragment>;
    });
  }

  if (!tree.size) return <p className="folder-empty">No Markdown files in this folder.</p>;
  return <TreeGrid className="block-editor-list-view-tree file-tree"
    aria-label="Markdown files" applicationAriaLabel="Folder navigation"
    onExpandRow={row => toggle(row.dataset.path)} onCollapseRow={row => toggle(row.dataset.path)}>
    {rows(tree, 1)}
  </TreeGrid>;
}

export default function Sidebar({ workspace, active, onSelect, onClose, onOpen, onNew, menuPath, onMenu, onMove, picking, switcher, folderToReveal, onRevealed }) {
  const drag = useFileDrag(onMove);
  function rootMenu(event) {
    // File and folder rows already handle their own context menus.
    if (workspace.name && !event.defaultPrevented) fileMenuTrigger('', onMenu)(event);
  }
  return <aside id="sidebar" aria-label="Files" onContextMenu={rootMenu} onKeyDown={event => {
    if (event.key === 'Escape' && !event.defaultPrevented && !drag.cancel()) onClose();
  }}>
    <div className="folder-bar" {...drag.destination('')}>
      {switcher
        ? <Switcher {...switcher} workspace={workspace} picking={picking} />
        : <strong className="file-name" title={workspace.name || undefined}>{workspace.name || 'Local files'}</strong>}
      {workspace.name && <Button size="compact" icon={plus} label="New Markdown file"
        showTooltip disabled={picking} onClick={onNew} />}
      {!switcher && <Button size="compact" variant="tertiary" icon={folder} onClick={onOpen}
        disabled={picking} isBusy={picking}>Open folder</Button>}
    </div>
    <div className="file-scroll">
      <Files workspace={workspace} active={active} onSelect={onSelect}
        folderToReveal={folderToReveal} onRevealed={onRevealed}
        menuPath={menuPath} onMenu={onMenu} drag={drag} />
    </div>
  </aside>;
}
