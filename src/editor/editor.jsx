import React, { useContext, useLayoutEffect, useMemo, useRef } from 'react';
import { BlockCanvas, BlockEditorProvider, BlockList, BlockToolbar } from '@wordpress/block-editor';
import { setDefaultBlockName, setUnregisteredTypeHandlerName } from '@wordpress/blocks';
import { Button, Fill } from '@wordpress/components';
import { useStateWithHistory } from '@wordpress/compose';
import { select } from '@wordpress/data';
import { redo, undo } from '@wordpress/icons';
import { store as richTextStore, unregisterFormatType } from '@wordpress/rich-text';
import { AppearanceContext, CanvasTheme } from '../settings/appearance.jsx';
import '@wordpress/format-library';
import { followLink, HeadingJump, linkSettings } from './internal-links.jsx';

// Load the core implementations, including their transforms and input rules.
// The missing-block handler is only for unsupported content on the clipboard.
import '@wordpress/block-library/build-module/paragraph/init.mjs';
import '@wordpress/block-library/build-module/heading/init.mjs';
import './checklist.jsx';
import '@wordpress/block-library/build-module/quote/init.mjs';
import '@wordpress/block-library/build-module/table/init.mjs';
import '@wordpress/block-library/build-module/code/init.mjs';
import '@wordpress/block-library/build-module/separator/init.mjs';
import '@wordpress/block-library/build-module/missing/init.mjs';

import '@wordpress/theme/design-tokens.css';
import tokens from '@wordpress/theme/design-tokens.css?inline';
import '@wordpress/components/build-style/style.css';
import '@wordpress/block-editor/build-style/style.css';
import contentStyles from '@wordpress/block-editor/build-style/content.css?inline';
import blockStyles from '@wordpress/block-library/build-style/style.css?inline';
import editorStyles from '@wordpress/block-library/build-style/editor.css?inline';
import themeStyles from '@wordpress/block-library/build-style/theme.css?inline';
import noteStyles from './canvas.css?inline';

setDefaultBlockName('core/paragraph');
setUnregisteredTypeHandlerName('core/missing');

const formats = ['core/bold', 'core/italic', 'core/code', 'core/link', 'whitman/wiki-link'];
for (const { name } of select(richTextStore).getFormatTypes()) {
  if (!formats.includes(name)) unregisterFormatType(name);
}

const styles = [tokens, contentStyles, blockStyles, editorStyles, themeStyles, noteStyles].map(css => ({ css }));
const settings = {
  allowedBlockTypes: [
    'core/paragraph', 'core/heading', 'core/list', 'core/list-item',
    'core/quote', 'core/table', 'core/code', 'core/separator',
  ],
  canLockBlocks: false,
  codeEditingEnabled: false,
  enableOpenverseMediaCategory: false,
};

export default function Editor({ doc, active, preview, autoFocus, onEdit, onSave, links, path, onNavigate, jump, notify }) {
  const { appearance } = useContext(AppearanceContext);
  const hasFixedToolbar = appearance.topToolbar && !preview;
  const editorSettings = useMemo(() => ({
    ...settings, ...linkSettings(links, path), isPreviewMode: preview, hasFixedToolbar,
  }), [links, path, preview, hasFixedToolbar]);
  const history = useStateWithHistory(doc.blocks);
  const lastBlocks = useRef(doc.blocks);
  const selection = useRef();
  const scroll = useRef(0);
  const canvas = useRef(null);
  const focusOnOpen = useRef(autoFocus);
  const onClick = useRef();
  onClick.current = event => followLink(event, links, path, onNavigate);

  // Gutenberg renders the link preview in a popover outside the canvas iframe.
  useLayoutEffect(() => {
    if (!active) return;
    function followPreview(event) {
      if (event.target.closest?.('.block-editor-link-control__preview a[href]')) onClick.current(event);
    }
    document.addEventListener('click', followPreview, true);
    return () => document.removeEventListener('click', followPreview, true);
  }, [active]);

  function update(blocks, options, staged) {
    selection.current = options.selection;
    history.setValue(blocks, staged);
  }

  // Each visit creates a new Gutenberg iframe. Restore its viewport after the
  // blocks render and track scrolling for the lifetime of that frame.
  function restoreScroll({ target }) {
    if (target.name !== 'editor-canvas') return;
    const view = target.contentWindow;
    canvas.current = view.document;
    view.document.addEventListener('click', event => onClick.current(event), true);

    // The iframe can load before Gutenberg mounts the block list. Waiting for
    // the list keeps WebKit from trying to scroll an empty document in Preview.
    const focus = !preview && focusOnOpen.current;
    const selector = focus ? '.is-root-container p[contenteditable="true"]' : '.is-root-container';
    const observer = new MutationObserver(whenReady);
    observer.observe(view.document, { childList: true, subtree: true, attributeFilter: ['contenteditable'] });
    whenReady();

    function whenReady() {
      if (!view.document.querySelector(selector)) return;
      observer.disconnect();
      view.requestAnimationFrame(() => {
        if (!target.isConnected) return;
        if (!jump) view.scrollTo(0, scroll.current);
        view.addEventListener('scroll', () => { scroll.current = view.scrollY; });
        if (focus) focusEditor(0, document.activeElement);
      });
    }

    // WebKit can mount the editable before the frame accepts keyboard input.
    // Focus the frame as well, and only retry while focus hasn't moved elsewhere.
    function focusEditor(attempt, previous) {
      if (!target.isConnected || !focusOnOpen.current) return;
      const current = document.activeElement;
      if (current !== previous && current !== target && current !== document.body) return;
      const paragraph = view.document.querySelector(selector);
      if (paragraph && !document.querySelector('.components-modal__frame')) {
        if (current !== target) target.focus({ preventScroll: true });
        paragraph.focus({ preventScroll: true });
      }
      if (document.activeElement === target && view.document.activeElement === paragraph) {
        focusOnOpen.current = false;
      } else if (attempt < 3) {
        view.requestAnimationFrame(() => focusEditor(attempt + 1, previous));
      }
    }
  }

  // Undo and redo are document changes too. An initial mount is never a save.
  useLayoutEffect(() => {
    if (lastBlocks.current !== history.value) {
      lastBlocks.current = history.value;
      onEdit(history.value);
    }
  }, [history.value, onEdit]);

  function shortcut(event) {
    // RichText already prevents native browser undo inside the canvas.
    // The provider's owner still has to apply the document history.
    if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
    const key = event.key.toLowerCase();
    if (key === 's' && !event.shiftKey && !(event.ctrlKey && event.metaKey)) {
      event.preventDefault();
      onSave();
    } else if (key === 'z' || key === 'y') {
      event.preventDefault();
      if (event.shiftKey || key === 'y') history.redo();
      else history.undo();
    }
  }

  // Keep each tab’s history alive, with a single active canvas and keyboard handler.
  if (!active) return null;
  return (
    <BlockEditorProvider
      key={preview ? 'preview' : 'edit'}
      settings={editorSettings}
      value={history.value}
      selection={preview ? undefined : selection.current}
      onChangeSelection={preview ? undefined : next => { selection.current = next; }}
      onInput={preview ? undefined : (blocks, options) => update(blocks, options, true)}
      onChange={preview ? undefined : (blocks, options) => update(blocks, options, false)}
    >
      {!preview && <Fill name="note-tools">
        <Button icon={undo} label="Undo" disabled={!history.hasUndo} onClick={history.undo} />
        <Button icon={redo} label="Redo" disabled={!history.hasRedo} onClick={history.redo} />
      </Fill>}
      {hasFixedToolbar && <div className="top-toolbar" onKeyDown={shortcut}>
        <BlockToolbar hideDragHandle />
      </div>}
      <main onKeyDown={preview ? undefined : shortcut} onLoadCapture={restoreScroll}>
        <BlockCanvas height="100%" styles={styles}>
          <CanvasTheme>
            <BlockList />
          </CanvasTheme>
          {jump && <HeadingJump jump={jump} blocks={history.value} notify={notify} previewCanvas={preview && canvas} />}
        </BlockCanvas>
      </main>
    </BlockEditorProvider>
  );
}
