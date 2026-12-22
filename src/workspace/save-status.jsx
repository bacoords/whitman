import React from 'react';
import { Button, Dropdown, MenuGroup, MenuItem, NavigableMenu, VisuallyHidden } from '@wordpress/components';
import { cloud, moreHorizontal } from '@wordpress/icons';

const labels = { modified: 'Modified', deleted: 'Deleted', added: 'Added', conflict: 'Conflict' };

// Only link to a GitHub repository root, never open a raw Git remote URL.
function githubLink(destination) {
  const match = /^github\.com[/:]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(destination);
  if (!match || match.slice(1).some(part => /^\.+$/.test(part))) return null;
  return 'https://github.com/' + match[1] + '/' + match[2];
}

function BackupMenu({ backup, onSettings, onLink, lastPush }) {
  const { status, operation, repo, run, inspect } = backup;
  const link = githubLink(status.repo?.destination);
  return <Dropdown popoverProps={{ placement: 'bottom-end', shift: true, offset: 4 }}
    renderToggle={({ isOpen, onToggle }) => <Button icon={moreHorizontal} size="small"
      label="Git backup options" aria-haspopup="menu" aria-expanded={isOpen} onClick={onToggle} />}
    renderContent={({ onClose }) => {
      const choose = action => () => { onClose(); action(); };
      return <NavigableMenu role="menu" aria-label="Git backup options" className="components-dropdown-menu__menu">
        <MenuGroup label={lastPush && 'Last backup · ' + lastPush}>
          <MenuItem disabled={!repo || !!operation} onClick={choose(run)}>Back up now</MenuItem>
          <MenuItem disabled={!!operation} onClick={choose(inspect)}>Check again</MenuItem>
        </MenuGroup>
        <MenuGroup>
          {link && <MenuItem onClick={choose(() => onLink({ external: link }))}>View on GitHub</MenuItem>}
          <MenuItem onClick={choose(onSettings)}>Backup settings</MenuItem>
        </MenuGroup>
      </NavigableMenu>;
    }} />;
}

function ChangedNotes({ changes, onSelect }) {
  const names = new Set();
  const duplicates = new Set();
  for (const { path } of changes) {
    const name = path.split('/').at(-1);
    if (names.has(name)) duplicates.add(name);
    names.add(name);
  }
  return <ul className="changed-notes" aria-label="Changed notes">
    {changes.map(({ path, kind, missing }) => {
      const name = path.split('/').at(-1);
      return <li key={path}>
        <Button size="compact" title={path} disabled={missing} aria-label={labels[kind] + ' ' + path}
          onClick={() => onSelect(path)}>
          <span className="file-name" dir="auto">{name}</span>
          {duplicates.has(name) && path !== name && <small className="file-name">{path.slice(0, -name.length - 1)}</small>}
          {kind !== 'modified' && <small className={kind === 'conflict' ? 'status-error' : undefined}>{labels[kind]}</small>}
        </Button>
      </li>;
    })}
  </ul>;
}

function GitStatus({ backup, onSelect, onSettings, onLink }) {
  const { status, settings, issue, pending, operation } = backup;
  const { changes = [], ahead, behind } = status;
  const conflicts = changes.filter(change => change.kind === 'conflict');
  const last = settings?.lastPush && settings.target === status.repo?.target
    ? new Date(settings.lastPush * 1000) : null;
  const lastPush = last?.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  const when = last && (last.toDateString() === new Date().toDateString()
    ? last.toLocaleTimeString(undefined, { timeStyle: 'short' })
    : last.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }));
  const summary = conflicts.length ? conflicts.length + (conflicts.length === 1 ? ' conflict' : ' conflicts')
    : operation === 'run' ? 'Backing up…' : operation === 'inspect' ? 'Checking…'
    : pending ? 'Push pending' : issue ? 'Backups paused'
    : status.setup ? 'Not configured'
    : changes.length ? changes.length + (changes.length === 1 ? ' change' : ' changes') + ' to back up'
    : !settings?.minutes ? 'Automatic backups off' : last ? 'Last backup ' + when : 'No changes';
  return <section className="git-status">
    <div className="status-row">
      <strong>Git</strong>
      <span role="status" className={issue || pending ? 'status-error' : undefined}>{summary}</span>
      <BackupMenu backup={backup} lastPush={lastPush} onSettings={onSettings} onLink={onLink} />
    </div>
    {!!(ahead || behind) && <p>{ahead} ahead · {behind} behind</p>}
    {issue && <p>{conflicts.length ? 'Resolve in Git to resume backups.' : issue}</p>}
    {!!changes.length && <ChangedNotes changes={conflicts.length
      ? [...conflicts, ...changes.filter(change => change.kind !== 'conflict')] : changes} onSelect={onSelect} />}
  </section>;
}

export default function SaveStatus({ local, backup, onSelect, onSettings, onLink }) {
  const { status, settings, issue, pending, refresh } = backup;
  const git = !!(status.repo || status.changes || settings?.minutes);
  if (!local && !git) return null;
  const attention = (git && (issue || pending)) || local === 'Git conflict';
  const localLabel = local === 'Saved to disk' ? 'Saved' : local === 'Git conflict' ? 'Read-only' : local;
  const description = [localLabel, attention && 'Git needs attention'].filter(Boolean).join('. ');
  return <Dropdown contentClassName="save-popover" focusOnMount={true}
    popoverProps={{ placement: 'bottom-end', shift: true, offset: 6 }}
    onToggle={open => { if (open) refresh(); }}
    renderToggle={({ isOpen, onToggle }) => <>
      <Button className="save-cloud" icon={cloud} label="Save status" showTooltip
        isPressed={isOpen} aria-expanded={isOpen} aria-description={description}
        data-attention={attention ? '' : undefined} aria-busy={local === 'Saving…'} onClick={onToggle} />
      <VisuallyHidden role="status">{description}</VisuallyHidden>
    </>}
    renderContent={({ onClose }) => <div className="save-details">
      {local && <div className="status-row"><strong>Local</strong><span>{localLabel}</span></div>}
      {git && <GitStatus backup={backup} onLink={onLink}
        onSelect={path => { onClose(); onSelect(path); }}
        onSettings={() => { onClose(); onSettings(); }} />}
    </div>} />;
}
