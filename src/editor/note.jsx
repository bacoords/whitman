import React, { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { createBlock } from '@wordpress/blocks';
import { __experimentalConfirmDialog as ConfirmDialog } from '@wordpress/components';
import { Notice } from '@wordpress/ui';
import Editor from './editor.jsx';
import { readFile, saveFile } from '../api.mjs';
import { readNote, writeNote } from '../markdown/markdown.mjs';
import { hasConflictMarkers } from '../markdown/conflicts.mjs';

// Each mounted tab owns its file target, revision, pending save and history.
// Switching tabs never redirects an asynchronous operation to a different file.
export default function Note({ folder, tab, active, preview, onStatus, links, onNavigate, jump, notify, gitConflict }) {
  const { path } = tab;
  const [doc, setDoc] = useState(null);
  const [status, setStatus] = useState('Opening…');
  const [problem, setProblem] = useState('');
  const [conflict, setConflict] = useState(false);
  const [confirmReload, setConfirmReload] = useState(false);
  const [source, setSource] = useState(null);
  const state = useRef({
    path, revision: null, note: null, saved: '', local: '', saving: null, blocked: false,
    sequence: 0, timer: null, invalid: false, checking: false, pending: false,
  }).current;

  useEffect(() => { onStatus(path, status); }, [onStatus, path, status]);

  function load(data, label) {
    if (state.unmerged || hasConflictMarkers(data.text)) return protect(data.text);
    const note = readNote(data.text, createBlock);
    clearTimeout(state.timer);
    Object.assign(state, { revision: data.revision, note, saved: data.text, local: data.text, blocked: false, invalid: false });
    setConflict(false);
    setProblem('');
    setDoc({ blocks: note.blocks, key: ++state.sequence });
    setStatus(label);
  }

  function pause() {
    state.blocked = true;
    clearTimeout(state.timer);
    setConflict(true);
    setStatus('Autosave paused');
    setProblem('The file changed on disk while you were editing. Copy any draft text you want to keep before reloading.');
  }

  function dirty() {
    return state.invalid || state.local !== state.saved;
  }

  // A clean conflicted tab can close normally. A draft must survive both
  // the conflict and an external resolution until the user chooses to reload.
  function protect(text) {
    clearTimeout(state.timer);
    state.protected = true;
    if (dirty()) pause();
    setConfirmReload(false);
    setStatus('Git conflict');
    setSource(text);
  }

  useLayoutEffect(() => {
    state.unmerged = gitConflict;
    if (gitConflict) protect('');
    if (state.protected) checkDisk();
  }, [gitConflict]);

  async function checkDisk() {
    if (state.checking || state.saving) {
      state.pending = true;
      return;
    }
    state.checking = true;
    state.pending = false;
    const revision = state.revision;
    const target = state.path;
    try {
      const data = await readFile(folder, target);
      if (target !== state.path || state.saving || state.revision !== revision) return;
      if (state.unmerged || hasConflictMarkers(data.text)) return protect(data.text);
      if (state.protected) {
        state.protected = false;
        setSource(null);
        if (state.blocked || dirty()) return pause();
        return load(data, 'Reloaded from disk');
      }
      if (state.blocked) return;
      if (!revision) load(data, 'Saved to disk');
      else if (data.revision !== revision) {
        if (dirty()) pause();
        else load(data, 'Reloaded from disk');
      } else if (!dirty()) {
        setProblem('');
        setStatus(current => current === 'File unavailable' ? 'Saved to disk' : current);
      }
    } catch (e) {
      if (!state.blocked && !state.protected && target === state.path) {
        setProblem(e.message);
        if (!dirty()) setStatus('File unavailable');
      }
    } finally {
      state.checking = false;
      if (state.pending) checkDisk();
    }
  }

  function save() {
    if (state.saving) return state.saving;
    if (state.blocked || state.protected || state.invalid) return false;
    if (!dirty()) return true;
    clearTimeout(state.timer);
    const text = state.local;
    state.saving = saveFile(folder, state.path, state.revision, text).then(result => {
      state.revision = result.revision;
      state.saved = text;
      if (!dirty() && !state.protected) {
        setStatus('Saved to disk');
        setProblem('');
      }
      return true;
    }).catch(e => {
      if (e.status === 423) protect('');
      else if (e.status === 409) pause();
      else { setStatus('Not saved'); setProblem(e.message); }
      return false;
    }).finally(() => {
      state.saving = null;
      if (!state.blocked && !state.protected && !state.invalid && state.local !== text) scheduleSave();
      if (state.pending) checkDisk();
    });
    return state.saving;
  }

  function scheduleSave() {
    clearTimeout(state.timer);
    state.timer = setTimeout(save, 500);
  }

  function change(blocks) {
    if (state.blocked || state.protected) return;
    try {
      state.local = writeNote(state.note, blocks);
      state.invalid = false;
      setProblem('');
      if (dirty() || state.saving) {
        setStatus('Saving…');
        scheduleSave();
      } else {
        clearTimeout(state.timer);
        setStatus('Saved to disk');
      }
    } catch (e) {
      clearTimeout(state.timer);
      state.invalid = true;
      setStatus('Not saved');
      setProblem(e.message);
    }
  }

  const unsaved = () => state.blocked || dirty() || Boolean(state.saving);
  useImperativeHandle(tab.controller, () => ({
    checkDisk, unsaved,
    revision: () => state.revision,
    retarget(next) {
      state.path = next;
      checkDisk();
    },
    async flush() {
      while (unsaved()) {
        if (!await save()) return false;
      }
      return true;
    },
  }));

  useEffect(() => {
    checkDisk();
    const onClose = e => {
      if (unsaved()) { e.preventDefault(); e.returnValue = ''; }
    };
    window.addEventListener('beforeunload', onClose);
    return () => {
      clearTimeout(state.timer);
      window.removeEventListener('beforeunload', onClose);
    };
  }, []);

  async function reload() {
    setConfirmReload(false);
    try { load(await readFile(folder, path), 'Reloaded from disk'); } catch (e) { setProblem(e.message); }
  }

  return <>
    <Notice.List>
      {source !== null ? <Notice.Root intent="warning">
        <Notice.Description>{conflict
          ? 'Git conflict. Your unsaved draft is read-only. Copy anything you want to keep before resolving the conflict in Git.'
          : 'This note has a Git conflict. Whitman will reopen it for editing once you resolve it in Git.'}</Notice.Description>
      </Notice.Root> : problem && <Notice.Root intent={conflict ? 'warning' : 'error'}>
        <Notice.Description>{problem}</Notice.Description>
        {conflict && <Notice.Actions>
          <Notice.ActionButton onClick={() => setConfirmReload(true)}>Reload disk version</Notice.ActionButton>
        </Notice.Actions>}
      </Notice.Root>}
    </Notice.List>
    {active && confirmReload && <ConfirmDialog
      confirmButtonText="Discard draft and reload"
      onCancel={() => setConfirmReload(false)}
      onConfirm={reload}
    >Discard your unsaved changes and reload {path} from disk?</ConfirmDialog>}
    {source !== null && !conflict ? <pre className="git-source">{source}</pre> :
      doc && <Editor key={doc.key} doc={doc} active={active} preview={preview || source !== null} autoFocus={tab.autoFocus && doc.key === 1}
      links={links} path={path} onNavigate={onNavigate} jump={jump} notify={notify}
      onEdit={change} onSave={save} />}
  </>;
}
