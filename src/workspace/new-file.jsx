import React, { useCallback, useState } from 'react';
import { Button, Modal } from '@wordpress/components';
import { InputControl, Notice, Stack } from '@wordpress/ui';
import { createItem } from '../api.mjs';

export default function FileNameDialog({ workspace, original, suggested, directory = '', newFolder, onClose, onCreated, onRename }) {
  const folder = newFolder || original?.endsWith('/');
  const initial = original?.replace(/\/$/, '');
  const parent = directory ? workspace.name + '/' + directory.slice(0, -1) : workspace.name;
  const title = original ? (folder ? 'Rename folder' : 'Rename file') : (folder ? 'New folder' : 'New Markdown file');
  const description = newFolder ? `Create in “${parent}”.`
    : folder ? 'Enter a new name or a path under an existing folder. All contents will move with it.'
    : directory ? `Create in “${parent}”. We’ll add .md if needed.`
    : `Save in ${workspace.name} or an existing subfolder, such as Projects/Notes. We’ll add .md if needed.`;
  const [name, setName] = useState(initial || suggested || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // Select the basename once. Re-selecting on focus can override Select All
  // when replacing the full path, leaving a duplicate extension.
  const selectName = useCallback(input => {
    if (input && initial) input.setSelectionRange(initial.lastIndexOf('/') + 1, folder ? initial.length : initial.lastIndexOf('.'));
  }, [initial, folder]);

  async function submit(event) {
    event.preventDefault();
    const path = name.trim();
    if (busy || !path) return;
    if (newFolder && /[/:\\]/.test(path)) {
      setError('Enter a folder name without slashes or colons.');
      return;
    }
    if (newFolder && (path.startsWith('.') || path.toLowerCase() === 'node_modules')) {
      setError('That folder would be hidden in Files. Choose another name.');
      return;
    }
    if (path.split('/').some(part => !part.trim() || part.startsWith('.'))) {
      setError('Enter a name or a relative path such as Projects/Notes.');
      return;
    }
    setBusy(true);
    try {
      const target = folder ? path + '/' : /\.(md|markdown)$/i.test(path) ? path : path + '.md';
      if (original) {
        await onRename(original, target);
        onClose();
      } else {
        const item = await createItem(workspace.id, directory + target);
        onCreated(item.path);
      }
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  }

  return <Modal title={title} size="small" focusOnMount="firstInputElement"
    isDismissible={!busy} onRequestClose={() => { if (!busy) onClose(); }}>
    <form onSubmit={submit}>
      <Stack direction="column" gap="lg">
        <InputControl ref={selectName} label={folder ? 'Folder name' : 'File name'} value={name} readOnly={busy} autoComplete="off"
          onValueChange={value => { setName(value); setError(''); }}
          description={description} />
        <Notice.List>
          {error && <Notice.Root intent="error"><Notice.Description>{error}</Notice.Description></Notice.Root>}
        </Notice.List>
        <Stack direction="row" justify="flex-end" gap="sm">
          <Button type="button" variant="tertiary" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={!name.trim() || name.trim() === initial || busy}
            isBusy={busy}>{original ? 'Rename' : folder ? 'Create folder' : 'Create file'}</Button>
        </Stack>
      </Stack>
    </form>
  </Modal>;
}
