import React, { useEffect, useMemo, useRef } from 'react';
import { store } from '@wordpress/block-editor';
import { useDispatch, useSelect } from '@wordpress/data';
import { addFilter } from '@wordpress/hooks';
import { page } from '@wordpress/icons';
import { applyFormat, create, insert, registerFormatType } from '@wordpress/rich-text';
import { Icon } from '@wordpress/ui';
import { headingKey, parseWikiHref, relativeUrl, webUrl, wikiLink } from '../markdown/links.mjs';

const name = 'whitman/wiki-link';
registerFormatType(name, {
  title: 'Note link', tagName: 'a', className: 'whitman-wiki',
  attributes: { url: 'href', title: 'title' },
  __unstableInputRule(value) {
    const { text, start, end, formats } = value;
    if (start !== end || text.slice(start - 2, start) !== ']]') return value;
    const match = /(?<![!\\])\[\[([^\[\]\n]+)\]\]$/.exec(text.slice(0, start));
    if (!match || formats[match.index]?.some(format =>
      ['core/link', 'core/code', name].includes(format.type))) return value;
    const link = wikiLink(match[1]);
    if (!link) return value;
    const formatted = applyFormat(create({ text: link.label }), {
      type: name, attributes: { url: link.href, title: link.target },
    }, 0, link.label.length);
    return insert(value, formatted, match.index, start);
  },
});

// Use the RichText completer so the caret, options and keyboard controls
// behave like Gutenberg's slash inserter, including in lists and tables.
const completer = {
  name: 'whitman/notes', triggerPrefix: '[[',
  allowContext: (before, after) => !/[!\\]$/.test(before) && !/^[^\[\]\n]*\]\]/.test(after),
  useItems(query) {
    const links = useSelect(select => select(store).getSettings().noteLinks, []);
    return [useMemo(() => {
      if (!links || /[\[\]#|\n]/.test(query)) return [];
      const { index, from } = links;
      return index.search(query, from).filter(({ path }) => !/[\[\]#|]/.test(path)).map(item => ({
        key: item.path, value: index.wikiTarget(item),
        label: <><Icon icon={page} />{item.path}</>,
      }));
    }, [links, query])];
  },
  getOptionCompletion(raw) {
    const { href, target, label } = wikiLink(raw);
    return <a className="whitman-wiki" href={href} title={target}>{label}</a>;
  },
};

addFilter('editor.Autocomplete.completers', 'whitman/notes', (options, block) =>
  block === 'core/code' ? options : [...options, completer]);

export function linkSettings(index, from) {
  return {
    noteLinks: { index, from },
    __experimentalFetchLinkSuggestions: async query => index.search(query, from).map(({ path }) => ({
      id: path, title: path, type: 'note', url: relativeUrl(from, path),
    })),
  };
}

export function followLink(event, index, from, onNavigate) {
  const anchor = event.target.closest?.('a[href]');
  if (!anchor) return;
  // Leave modified clicks in RichText available for editing the link.
  if ((event.altKey || event.shiftKey) && anchor.closest('[contenteditable="true"]')) return;
  const href = anchor.getAttribute('href');
  const wiki = anchor.classList.contains('whitman-wiki');
  const external = !wiki && webUrl(href);
  const target = wiki ? wikiLink(parseWikiHref(href) || '')?.target : href;
  event.preventDefault();
  event.stopPropagation();
  onNavigate(external ? { external } : index.resolve(from, target, wiki) || { invalid: true });
}

// Move Gutenberg's selection too, otherwise its writing flow scrolls the
// previous caret back into view after following a same-document link.
export function HeadingJump({ jump, blocks, notify, previewCanvas }) {
  const { selectionChange } = useDispatch(store);
  const handled = useRef();
  useEffect(() => {
    if (handled.current === jump) return;
    handled.current = jump;
    const target = headingKey(jump.heading);
    function findHeading(items) {
      for (const block of items) {
        if (block.name === 'core/heading' && headingKey(create({ html: block.attributes.content }).text) === target) {
          return block.clientId;
        }
        const child = findHeading(block.innerBlocks);
        if (child) return child;
      }
    }
    const id = findHeading(blocks);
    if (!id) notify('Heading “' + jump.heading + '” was not found in this note.');
    else if (previewCanvas) previewCanvas.current?.querySelector('#block-' + id)?.scrollIntoView();
    else selectionChange(id, 'content', 0, 0);
  }, [jump, blocks, notify, previewCanvas, selectionChange]);
  return null;
}
