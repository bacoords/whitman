import React, { useRef } from 'react';
import { BlockControls, RichText, store, useBlockProps, useInnerBlocksProps } from '@wordpress/block-editor';
import { createBlock, registerBlockType, registerBlockVariation } from '@wordpress/blocks';
import { metadata as list, settings as listSettings } from '@wordpress/block-library/build-module/list/index.mjs';
import { metadata as item, settings as itemSettings } from '@wordpress/block-library/build-module/list-item/index.mjs';
import { IndentUI } from '@wordpress/block-library/build-module/list-item/edit.mjs';
import { useEnter, useMerge, useMultiSelectTab, useTab } from '@wordpress/block-library/build-module/list-item/hooks/index.mjs';
import { ToolbarButton } from '@wordpress/components';
import { useMergeRefs } from '@wordpress/compose';
import { useRegistry, useSelect } from '@wordpress/data';
import { check } from '@wordpress/icons';
import { create, RichTextData, slice } from '@wordpress/rich-text';
import { Checkbox } from '@wordpress/ui';

function ChecklistToggle({ listId, active }) {
  const registry = useRegistry();
  function toggle() {
    const { updateBlockAttributes } = registry.dispatch(store);
    registry.batch(() => {
      updateBlockAttributes(listId, { checklist: active ? undefined : true });
      if (active) updateBlockAttributes(registry.select(store).getBlockOrder(listId), { checked: undefined });
    });
  }
  return <ToolbarButton icon={check} title="Checklist" isActive={!!active} onClick={toggle} />;
}

const CoreListEdit = listSettings.edit;
function ListEdit(props) {
  return <>
    <CoreListEdit {...props} />
    <BlockControls group="block">
      <ChecklistToggle listId={props.clientId} active={props.attributes.checklist} />
    </BlockControls>
  </>;
}

// Core treats Space at offset zero as Indent. After consuming the closing
// bracket, allow the optional Markdown separator without indenting the task.
function skipSeparator(field) {
  const view = field.ownerDocument.defaultView;
  view.addEventListener('keydown', event => {
    const selection = view.getSelection();
    if (event.key === ' ' && event.target.isContentEditable && selection?.isCollapsed &&
        selection.anchorOffset === 0 && field.contains(selection.anchorNode)) event.preventDefault();
  }, { capture: true, once: true });
}

// Retain Gutenberg's list editing hooks and inner blocks. The checkbox sits
// outside RichText so it never gets copied into the editable HTML.
function ListItemEdit({ attributes, setAttributes, clientId, mergeBlocks }) {
  const registry = useRegistry();
  const { listId, checklist, preview } = useSelect(select => {
    const editor = select(store);
    const listId = editor.getBlockRootClientId(clientId);
    return { listId, checklist: editor.getBlockAttributes(listId)?.checklist, preview: editor.getSettings().isPreviewMode };
  }, [clientId]);
  const { content, placeholder, checked } = attributes;
  const task = checklist || checked !== undefined;
  const blockProps = useBlockProps({
    className: task ? 'task-item' : undefined,
    'data-completed': checked || undefined,
  });
  const { children, ...props } = useInnerBlocksProps(blockProps, {
    renderAppender: false, __unstableDisableDropZone: true,
  });
  const field = useRef(null);
  const ref = useMergeRefs([field, useEnter(clientId), useTab(), useMultiSelectTab(clientId)]);
  const onMerge = useMerge(clientId, mergeBlocks);

  function change(next) {
    const value = create({ html: next });
    const marker = /^\[([ xX\u00a0])\][ \u00a0]?/.exec(value.text);
    // A literal marker already on disk must survive edits elsewhere in the item.
    const offset = registry.select(store).getSelectionStart().offset ?? 0;
    if (!marker || create({ html: content }).text.startsWith(value.text.slice(0, 3)) ||
        (offset !== 3 && marker[0].length === 3 && value.text.length > 3) ||
        value.formats[0]?.some(format => format.type === 'core/code' || format.type === 'core/link')) {
      setAttributes({ content: next });
      return;
    }
    const { updateBlockAttributes, selectionChange } = registry.dispatch(store);
    const length = marker[0].length;
    const caret = Math.max(0, offset - length);
    registry.batch(() => {
      updateBlockAttributes(listId, { checklist: true });
      setAttributes({
        checked: /x/i.test(marker[1]),
        content: new RichTextData(slice(value, length, value.text.length)),
      });
      selectionChange(clientId, 'content', caret, caret);
    });
    if (offset === 3) skipSeparator(field.current);
  }

  return <>
    <li {...props}>
      <RichText ref={ref} identifier="content" tagName="div" aria-label="List text"
        placeholder={placeholder || (task ? 'Task' : 'List')} value={content} onChange={change} onMerge={onMerge} />
      {task && <span className="task-box" contentEditable={false}>
        <Checkbox checked={!!checked} disabled={preview} aria-label={content?.text || 'Task'}
          onCheckedChange={checked => setAttributes({ checked })} />
      </span>}
      {children}
    </li>
    <BlockControls group="block">
      <ChecklistToggle listId={listId} active={checklist} />
      <IndentUI clientId={clientId} />
    </BlockControls>
  </>;
}

const prefixes = ['[ ]', '[x]', '[X]'].map(prefix => ({
  type: 'prefix', prefix,
  transform: content => createBlock(list.name, { checklist: true }, [
    createBlock(item.name, { checked: prefix !== '[ ]', content }),
  ]),
}));

registerBlockType({
  ...list, attributes: { ...list.attributes, checklist: { type: 'boolean' } },
}, {
  ...listSettings, edit: ListEdit,
  transforms: { ...listSettings.transforms, from: [...listSettings.transforms.from, ...prefixes] },
});
registerBlockType({
  ...item, attributes: { ...item.attributes, checked: { type: 'boolean', role: 'content' } },
}, { ...itemSettings, edit: ListItemEdit });
registerBlockVariation(list.name, {
  name: 'checklist', title: 'Checklist', icon: check, description: 'A list of tasks you can check off.',
  keywords: ['tasks', 'to-do'], attributes: { checklist: true }, isActive: ['checklist'], scope: ['inserter'],
});
