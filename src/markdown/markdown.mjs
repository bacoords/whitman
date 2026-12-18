import { fromMarkdown } from 'mdast-util-from-markdown';
import { frontmatter } from 'micromark-extension-frontmatter';
import { frontmatterFromMarkdown } from 'mdast-util-frontmatter';
import { gfmTable } from 'micromark-extension-gfm-table';
import { gfmTableFromMarkdown } from 'mdast-util-gfm-table';
import { toHast } from 'mdast-util-to-hast';
import { toHtml } from 'hast-util-to-html';
import { decodeHTML } from 'entities';
import Turndown from 'turndown';
import { parseWikiHref, wikiLink } from './links.mjs';

const turndown = new Turndown({ strongDelimiter: '**', emDelimiter: '*' });
// These are ordinary text to CommonMark, but escaping the brackets breaks
// wiki links, callouts and task markers in the applications that read them.
const escapeText = turndown.escape.bind(turndown);
turndown.escape = text => text.split(/(!?\[\[[^\n]*?\]\]|\[![\w-]+\]|\[[ xX]\])/g)
  .map((part, index) => index % 2 ? part : escapeText(part)).join('');
turndown.addRule('wiki-link', {
  filter: node => node.nodeName === 'A' && node.getAttribute('class')?.split(/\s+/).includes('whitman-wiki'),
  replacement(content, node) {
    const raw = parseWikiHref(node.getAttribute('href'));
    const link = raw && wikiLink(raw);
    if (!link) return content;
    const label = node.textContent;
    return '[[' + (label === link.label ? raw : link.target + '|' + label) + ']]';
  },
});

function inlineSupported(node) {
  if (node.type === 'link') {
    if (/^[a-z][a-z\d+.-]*:/i.test(node.url) && !/^(https?:|mailto:)/i.test(node.url)) return false;
  } else if (!['text', 'emphasis', 'strong', 'inlineCode', 'break'].includes(node.type)) {
    return false;
  }
  return !node.children || node.children.every(inlineSupported);
}

const asText = value => toHtml({ type: 'text', value });
const lineBreaks = value => value.replace(/\r\n?|\n/g, '<br>');
const plainText = html => decodeHTML(html.replace(/<br\s*\/?>/gi, '\n'));

// Only decorate text. Code, existing Markdown links and Obsidian embeds
// keep their own syntax. HAST escapes both labels and attributes.
function wikiLinks(node) {
  if (node.tagName === 'a' || node.tagName === 'code') return node;
  if (node.children) return { ...node, children: node.children.flatMap(wikiLinks) };
  if (node.type !== 'text' || !node.value.includes('[[')) return node;
  const result = [];
  let start = 0;
  for (const match of node.value.matchAll(/(?<![!\\])\[\[([^\[\]\n]+)\]\]/g)) {
    const link = wikiLink(match[1]);
    if (!link) continue;
    result.push({ type: 'text', value: node.value.slice(start, match.index) }, {
      type: 'element', tagName: 'a',
      properties: { className: ['whitman-wiki'], href: link.href, title: link.target },
      children: [{ type: 'text', value: link.label }],
    });
    start = match.index + match[0].length;
  }
  return [...result, { type: 'text', value: node.value.slice(start) }];
}

function inlineContent(node) {
  // A HAST root inserts whitespace between siblings. Render the paragraph's
  // inline children instead, so a bold word doesn't introduce line breaks.
  const { children } = toHast({ type: 'paragraph', children: node.children });
  return lineBreaks(toHtml(children.flatMap(wikiLinks)).replace(/<br>\n/g, '<br>'));
}

// Gutenberg list items own one rich text field followed by sublists.
// Don't flatten more complex Markdown items and lose their structure.
function isSimpleList(node) {
  return node.children.every(item => item.children.every((child, i) =>
    child.type === 'list'
      ? isSimpleList(child)
      : i === 0 && child.type === 'paragraph' && child.children.every(inlineSupported)
  ));
}

function readTable(node) {
  const rows = [];
  for (const row of node.children) {
    const header = !rows.length;
    const cells = [];
    if (row.children.length > node.align.length) return null;
    for (const align of node.align) {
      // GFM pads short rows and uses inline <br> for breaks within a cell.
      const cell = row.children[cells.length];
      const children = (cell?.children ?? []).map(child =>
        child.type === 'html' && /^<br\s*\/?>$/i.test(child.value) ? { type: 'break' } : child
      );
      if (!children.every(inlineSupported)) return null;
      cells.push({
        tag: header ? 'th' : 'td',
        ...(header && { scope: 'col' }),
        ...(align && { align }),
        content: inlineContent({ children }),
      });
    }
    rows.push({ cells });
  }
  return { head: rows.slice(0, 1), body: rows.slice(1) };
}

export function readNote(text, createBlock) {
  const bom = text.startsWith('\uFEFF') ? 1 : 0;
  const eol = text.match(/\r\n?|\n/)?.[0] || '\n';
  const ast = fromMarkdown(text.slice(bom), {
    extensions: [frontmatter(['yaml']), gfmTable()],
    mdastExtensions: [frontmatterFromMarkdown(['yaml']), gfmTableFromMarkdown()],
  });
  const start = node => node.position.start.offset + bom;
  const end = node => node.position.end.offset + bom;
  const source = node => text.slice(start(node), end(node));
  const literal = new Set();
  const codeInfo = new Map();

  function readBlock(node) {
    switch (node.type) {
      case 'heading':
      case 'paragraph':
        if (node.children.every(inlineSupported)) {
          const content = inlineContent(node);
          return node.type === 'heading'
            ? createBlock('core/heading', { level: node.depth, content })
            : createBlock('core/paragraph', { content });
        }
        break;
      case 'blockquote':
        return createBlock('core/quote', {}, node.children.map(readBlock));
      case 'table': {
        const table = readTable(node);
        if (table) return createBlock('core/table', table);
        break;
      }
      case 'list': {
        if (!isSimpleList(node)) break;
        const items = node.children.map(item => {
          const first = item.children[0];
          const inline = first?.type === 'paragraph' ? first.children : [];
          const [head, ...rest] = inline;
          // Check the source too. Escaped brackets, links and inline code
          // can look like a task marker after Markdown has been parsed.
          const task = head?.type === 'text' && /^\[([ xX])\](?:[ \t]+|$)/.exec(source(first));
          const content = task
            ? inlineContent({ children: [{ ...head, value: head.value.slice(task[0].length) }, ...rest] })
            : inlineContent({ children: inline });
          const nested = item.children.filter(child => child.type === 'list').map(readBlock);
          return createBlock('core/list-item', { content, ...(task && { checked: task[1] !== ' ' }) }, nested);
        });
        const attributes = { ordered: node.ordered };
        // Keep mixed lists from disk mixed until the author converts the list.
        if (items.every(item => item.attributes.checked !== undefined)) attributes.checklist = true;
        if (node.ordered && node.start !== 1) attributes.start = node.start;
        return createBlock('core/list', attributes, items);
      }
      case 'code': {
        const block = createBlock('core/code', { content: asText(node.value) });
        codeInfo.set(block.clientId, [node.lang, node.meta].filter(Boolean).join(' '));
        return block;
      }
      case 'thematicBreak':
        return createBlock('core/separator');
    }

    // Unsupported source (including raw HTML) is editable literal text. Never
    // mount HTML from the file or load its embedded resources in the canvas.
    const raw = source(node);
    const block = createBlock('core/paragraph', {
      content: lineBreaks(asText(raw)),
      ...(node.type === 'html' && /^\s*<!--/.test(raw) && { className: 'whitman-comment' }),
    });
    literal.add(block.clientId);
    return block;
  }

  // Keep YAML and the BOM outside the editable block tree.
  const nodes = ast.children.filter(node => node.type !== 'yaml');
  const entries = new Map();
  const blocks = nodes.map((node, index) => {
    const block = readBlock(node);
    const gap = index ? text.slice(end(nodes[index - 1]), start(node)) : '';
    entries.set(block.clientId, { block, raw: source(node), index, gap });
    return block;
  });
  const prefix = nodes.length ? text.slice(0, start(nodes[0])) : text;
  const suffix = nodes.length ? text.slice(end(nodes.at(-1))) : '';
  if (!blocks.length) blocks.push(createBlock('core/paragraph'));
  return { blocks, entries, prefix, suffix, eol, literal, codeInfo };
}

// Compare just the content Markdown can represent. Gutenberg may initialize
// other attributes on mount or change the selection without changing the file.
function unchanged(block, initial) {
  if (block === initial) return true;
  const a = block.attributes;
  const b = initial.attributes;
  if (block.name === 'core/table' && initial.name === block.name) {
    return String(a.caption ?? '') === String(b.caption ?? '') &&
      ['head', 'body', 'foot'].every(section =>
        a[section] === b[section] || JSON.stringify(a[section]) === JSON.stringify(b[section])
      );
  }
  return block.name === initial.name &&
    String(a.content ?? '') === String(b.content ?? '') &&
    String(a.citation ?? '') === String(b.citation ?? '') &&
    a.level === b.level && a.ordered === b.ordered && a.start === b.start &&
    a.checklist === b.checklist && a.checked === b.checked &&
    block.innerBlocks.length === initial.innerBlocks.length &&
    block.innerBlocks.every((child, i) => unchanged(child, initial.innerBlocks[i]));
}

function serializeTable({ head = [], body = [], foot = [], caption }) {
  // Core creates body-only tables. Markdown always treats row one as a header.
  const rows = [...head, ...body, ...foot];
  const width = rows.reduce((max, row) => Math.max(max, row.cells.length), 0);
  if (!width) return ''; // The inserter's dimension picker is still open.
  const alignments = { left: ':---', center: ':---:', right: '---:' };
  const columns = Array.from({ length: width }, (_, i) => i);
  const formatRow = values => '| ' + values.join(' | ') + ' |';
  const lines = rows.map(row => formatRow(columns.map(i => {
    const content = String(row.cells[i]?.content ?? '');
    return turndown.turndown(content).replace(/ *\n/g, '<br>').replaceAll('|', '\\|');
  })));
  lines.splice(1, 0, formatRow(columns.map(i => alignments[rows[0].cells[i]?.align] ?? '---')));
  // Gutenberg can supply an empty RichTextData object for a missing caption.
  const captionText = turndown.turndown(String(caption ?? ''));
  if (captionText) lines.push('', captionText);
  return lines.join('\n');
}

function serialize(block, note) {
  const { name, attributes, innerBlocks, clientId } = block;
  const html = String(attributes.content ?? '');
  const children = () => innerBlocks.map(child => serialize(child, note)).filter(Boolean);
  switch (name) {
    case 'core/paragraph':
      if (note.literal.has(clientId) && !/<(?!br\b)/i.test(html)) return plainText(html);
      return turndown.turndown(html);
    case 'core/heading': {
      const title = turndown.turndown(html).replace(/ *\n/g, ' ');
      return title ? '#'.repeat(attributes.level ?? 2) + ' ' + title : '';
    }
    case 'core/list':
      return innerBlocks.map((item, i) => {
        const marker = attributes.ordered ? (attributes.start ?? 1) + i + '. ' : '- ';
        const task = attributes.checklist || item.attributes.checked !== undefined;
        const box = task ? (item.attributes.checked ? '[x]' : '[ ]') : '';
        let body = serialize(item, note);
        if (!task && /^\[[ xX]\](?=\s|$)/.test(body)) body = '\\' + body;
        const gap = task && body && !body.startsWith('\n') ? ' ' : '';
        return marker + box + gap + body.replace(/\n/g, '\n' + ' '.repeat(marker.length));
      }).join('\n');
    case 'core/list-item':
      return [turndown.turndown(html), ...children()].join('\n');
    case 'core/table':
      return serializeTable(attributes);
    case 'core/quote': {
      const lines = children();
      if (attributes.citation) lines.push(turndown.turndown(String(attributes.citation)));
      return lines.join('\n\n').replace(/^/gm, '> ');
    }
    case 'core/code': {
      const code = plainText(html);
      const info = note.codeInfo.get(clientId) || '';
      const marker = info.includes('`') ? '~' : '`';
      const runs = code.match(marker === '~' ? /~+/g : /`+/g) || [];
      const length = runs.reduce((n, run) => Math.max(n, run.length + 1), 3);
      const fence = marker.repeat(length);
      return fence + info + '\n' + code + '\n' + fence;
    }
    case 'core/separator':
      return '***';
    default:
      throw new Error('This block can’t be saved as Markdown. Remove it or convert it to a paragraph.');
  }
}

export function writeNote(note, blocks) {
  const { entries, eol, prefix, suffix } = note;
  let body = '';
  let previous;
  for (const block of blocks) {
    const original = entries.get(block.clientId);
    const entry = original?.block.name === block.name ? original : undefined;
    const value = entry && unchanged(block, entry.block)
      ? entry.raw
      : serialize(block, note).replace(/\r\n?|\n/g, eol);
    // An empty paragraph is a useful place for the caret, even though it
    // has no standalone representation in Markdown.
    if (!value) continue;
    if (body) {
      const adjacent = previous && entry && previous.index + 1 === entry.index;
      body += adjacent ? entry.gap : eol + eol;
    }
    body += value;
    previous = entry;
  }
  if (!body) return prefix;
  const afterMetadata = !entries.size && prefix.trim() && !/[\r\n][ \t]*$/.test(prefix) ? eol + eol : '';
  return prefix + afterMetadata + body + suffix;
}
