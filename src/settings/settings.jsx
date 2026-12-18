import React, { useContext, useState } from 'react';
import { Button, DropdownMenu, Modal } from '@wordpress/components';
import { useMediaQuery } from '@wordpress/compose';
import { calendar, closeSmall, cloudUpload, folder, home, keyboard, moreVertical, styles } from '@wordpress/icons';
import { isAppleOS, isKeyboardEvent, keyboardShortcut } from '@wordpress/keycodes';
import { Badge, Icon, InputControl, KeyboardShortcutDisplay, RadioGroupControl, Stack, SwitchControl, Tabs, Text } from '@wordpress/ui';
import { desktop } from '../api.mjs';
import { AppearanceContext } from './appearance.jsx';
import GitBackups from './backups.jsx';
import { dailyPath, formats } from './daily.mjs';
import { workspaceName } from '../workspace/workspaces.jsx';

const { primary, primaryShift } = keyboardShortcut;
export const sidebarShortcut = isAppleOS()
  ? { displayShortcut: '⌃⌘S', ariaKeyShortcut: 'Control+Meta+S', label: 'Control Command S' }
  : primaryShift('s');

// The Mac menu owns its accelerators. In the browser, Gutenberg relays
// keydowns from the canvas to the outer window.
export function browserAction(event) {
  if (isKeyboardEvent.primary(event, ',')) return 'settings';
  if (isKeyboardEvent.primary(event, 'w')) return 'close';
  const toggleFiles = isAppleOS()
    ? event.ctrlKey && event.metaKey && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 's'
    : isKeyboardEvent.primaryShift(event, 's');
  if (toggleFiles) return 'sidebar';
}

const groups = [
  ['Navigation', [
    ['Toggle Files sidebar', sidebarShortcut],
    ['Search files and commands', primary('k')],
    ['Open Settings', primary(',')],
    ...(desktop ? [
      ['Open a folder', primary('o')],
      ['New Markdown file', primary('n')],
      ['Close current tab', primary('w')],
      ['Close window', primaryShift('w')],
      ['Quit Whitman', primary('q')],
    ] : []),
    ['Show menu for a focused file, folder or tab', keyboardShortcut.shift('F10')],
  ]],
  ['Editing', [
    ['Save now', primary('s')],
    ['Undo', primary('z')],
    ['Redo', primaryShift('z')],
    ['Bold', primary('b')],
    ['Italic', primary('i')],
    ['Link selected text', primary('k')],
    ['Choose a block in a new paragraph', keyboardShortcut.undefined('/')],
    ['Search for a note link', { displayShortcut: '[[', label: 'Two opening square brackets' }],
  ]],
];

function Shortcuts() {
  return <Stack direction="column" gap="xl">
    {groups.map(([heading, entries]) => <section key={heading}>
      <Text render={<h3 />} variant="heading-sm">{heading}</Text>
      <dl className="shortcut-list">
        {entries.map(([name, keys]) => <div key={name}>
          <dt>{name}</dt>
          <dd><kbd aria-label={keys.label}><KeyboardShortcutDisplay shortcut={keys} /></kbd></dd>
        </div>)}
      </dl>
    </section>)}
  </Stack>;
}

function Workspaces({ workspace, library, onOpen, onSwitch, onNewFolder, onMain, onForget }) {
  return <Stack direction="column" gap="lg">
    <Stack align="center" justify="space-between" gap="md">
      <Text>{library ? 'The main workspace opens when Whitman starts.' : 'Saved workspaces are available in the Mac app.'}</Text>
      <Button variant="secondary" icon={folder} onClick={onOpen}>Open folder…</Button>
    </Stack>
    {!library && workspace.name && <Text className="workspace-path">{workspace.prefix}</Text>}
    {library && !library.folders.length && <Text>Open a folder to add your first workspace.</Text>}
    {library?.folders.map(item => {
      const active = workspace.id === item.id;
      const main = library.main === item.id;
      const name = workspaceName(item, library);
      return <Stack key={item.id} align="center" gap="sm" className="settings-workspace">
        <Stack direction="column" gap="xs" className="workspace-info">
          <Stack align="center" gap="sm" wrap="wrap">
            <strong>{item.root.split('/').at(-1) || '/'}</strong>
            {active && <Badge intent="informational">Current</Badge>}
            {main && <Badge>Main</Badge>}
          </Stack>
          <Text variant="body-sm" className="workspace-path">{item.root}</Text>
        </Stack>
        {!active && <Button variant="tertiary" size="compact" aria-label={'Switch to ' + name}
          onClick={() => onSwitch(item.id)}>Switch</Button>}
        <DropdownMenu label={'Workspace options for ' + name} icon={moreVertical}
          toggleProps={{ size: 'compact' }}
          popoverProps={{ inline: true, placement: 'bottom-end', shift: true }}
          controls={[
            ...(active ? [{ title: 'New folder…', icon: folder, onClick: () => onNewFolder() }] : []),
            ...(!main ? [{ title: 'Set as main workspace', icon: home, onClick: () => onMain(item.id) }] : []),
            { title: 'Forget workspace…', icon: closeSmall, onClick: () => onForget(item.id) },
          ]} />
      </Stack>;
    })}
  </Stack>;
}

const FolderOptions = React.memo(function FolderOptions({ directories }) {
  return <datalist id="daily-folders">
    {directories.map(path => <option key={path} value={path.slice(0, -1)} />)}
  </datalist>;
});

function DailyNotes({ workspace, onOpen, draft, setDraft, save, error, preview, revert }) {
  if (!workspace.name) return <Stack direction="column" align="start" gap="lg">
    <Text>Open a workspace to set up daily notes for that folder.</Text>
    <Button variant="secondary" icon={folder} onClick={onOpen}>Open folder…</Button>
  </Stack>;

  const fieldProps = {
    autoComplete: 'off',
    onBlur: () => save(draft),
    onKeyDown(event) { if (event.key === 'Enter') event.currentTarget.blur(); },
  };
  return <Stack direction="column" gap="lg">
    <SwitchControl label="Enable daily notes" checked={draft.enabled}
      description={`Open or create a note for today in ${workspace.name} from the ${desktop ? 'File menu or ' : ''}command palette.`}
      onCheckedChange={enabled => save({ ...draft, enabled })} />
    {draft.enabled && <>
      <InputControl {...fieldProps} label="Folder" list="daily-folders" placeholder="Workspace root"
        description="Leave blank for the workspace root. Missing folders are created when you open the note."
        value={draft.folder} onValueChange={folder => setDraft({ ...draft, folder })} />
      <FolderOptions directories={workspace.directories} />
      <InputControl {...fieldProps} label="Date format" spellCheck={false}
        value={draft.format} onValueChange={format => setDraft({ ...draft, format })}
        description="Use YYYY for year, MM for month, DD for day, dddd for weekday and / for subfolders."
        suffix={<DropdownMenu icon={calendar} label="Choose a date format" noIcons
          toggleProps={{ size: 'compact' }} popoverProps={{ inline: true, placement: 'bottom-end', shift: true }}
          controls={formats.map(format => ({ title: format, onClick: () => save({ ...draft, format }) }))} />} />
      {error ? <Stack align="center" gap="sm">
        <span role="alert" className="settings-error">Changes weren’t saved. {error}</span>
        <Button variant="tertiary" size="compact" onClick={revert}>Revert</Button>
      </Stack> : <Stack direction="column" gap="xs">
        <Text variant="heading-sm">Today’s note</Text>
        <code className="daily-preview" aria-live="polite">{preview}</code>
      </Stack>}
    </>}
  </Stack>;
}

function Appearance() {
  const { appearance, onChange } = useContext(AppearanceContext);
  const [error, setError] = useState('');
  async function choose(changes) {
    setError('');
    try { await onChange({ ...appearance, ...changes }); }
    catch { setError('Couldn’t save the appearance setting. Please try again.'); }
  }
  return <Stack direction="column" gap="xl">
    <RadioGroupControl label="Color scheme" value={appearance.theme} onValueChange={theme => choose({ theme })}
      description="Applies to all workspaces."
      items={[
        { value: 'system', label: 'System', description: desktop ? 'Follow the appearance of your Mac.' : 'Follow your device’s appearance.' },
        { value: 'light', label: 'Light' },
        { value: 'dark', label: 'Dark' },
      ]} />
    <SwitchControl label="Top toolbar" checked={appearance.topToolbar}
      description="Keep block controls at the top of the editor in all workspaces."
      onCheckedChange={topToolbar => choose({ topToolbar })} />
    {error && <span className="settings-error" role="alert">{error}</span>}
  </Stack>;
}

const sections = [
  ['workspaces', 'Workspaces', folder],
  ['daily', 'Daily notes', calendar],
  ...(desktop ? [['git', 'Git backups', cloudUpload]] : []),
  ['appearance', 'Appearance', styles],
  ['shortcuts', 'Keyboard shortcuts', keyboard],
];

export default function Settings({ onClose, daily, onDailyChange, backup, ...props }) {
  const compact = useMediaQuery('(max-width: 559px)');
  const [draft, setDraft] = useState(daily);
  const [saveError, setSaveError] = useState('');
  let preview, error;
  try { preview = dailyPath(draft); }
  catch (e) { error = e.message; }

  function save(next) {
    // Disabling the feature always works, even halfway through editing a format.
    if (!next.enabled) next = { ...daily, enabled: false };
    setDraft(next);
    setSaveError('');
    if (next.enabled === daily.enabled && next.folder === daily.folder && next.format === daily.format) return;
    try { dailyPath(next); }
    catch { return; }
    try { onDailyChange(next); }
    catch {
      setDraft(daily);
      setSaveError('Could not save daily notes settings. Check browser storage.');
    }
  }

  return <Modal title="Settings" className="settings-modal" onRequestClose={() => { save(draft); onClose(); }}>
    <Tabs.Root defaultValue="workspaces" orientation="vertical" className="settings-tabs">
      <Tabs.List aria-label="Settings" activateOnFocus>
        {sections.map(([value, label, icon]) => <Tabs.Tab key={value} value={value}
          aria-label={label} title={compact ? label : undefined}>
          <Stack render={<span />} align="center" gap="sm">
            <Icon icon={icon} size={20} />
            {!compact && label}
          </Stack>
        </Tabs.Tab>)}
      </Tabs.List>
      <Tabs.Panel value="workspaces"><Workspaces {...props} /></Tabs.Panel>
      <Tabs.Panel value="daily">
        <DailyNotes workspace={props.workspace} onOpen={props.onOpen} draft={draft} setDraft={setDraft}
          save={save} error={error} preview={preview} revert={() => save(daily)} />
        {saveError && <span role="alert" className="settings-error">{saveError}</span>}
      </Tabs.Panel>
      {desktop && <Tabs.Panel value="git">
        <GitBackups workspace={props.workspace} backup={backup} onOpen={props.onOpen} />
      </Tabs.Panel>}
      <Tabs.Panel value="appearance"><Appearance /></Tabs.Panel>
      <Tabs.Panel value="shortcuts"><Shortcuts /></Tabs.Panel>
    </Tabs.Root>
  </Modal>;
}
