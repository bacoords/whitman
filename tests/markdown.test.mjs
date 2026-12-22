import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readNote, writeNote } from '../src/markdown/markdown.mjs';
import { createLinkIndex, relativeUrl, webUrl, wikiLink } from '../src/markdown/links.mjs';
import { hasConflictMarkers } from '../src/markdown/conflicts.mjs';

test('Git markers are detected before Markdown parsing without mistaking headings or examples for conflicts', () => {
  const merge = '<<<<<<< HEAD\nFirst draft\n||||||| base\nOld draft\n=======\nSecond draft\n>>>>>>> origin/main';
  assert.ok(hasConflictMarkers(merge));
  assert.ok(hasConflictMarkers('\uFEFF' + merge.replaceAll('\n', '\r\n')));
  assert.equal(hasConflictMarkers('~~~diff\n' + merge + '\n~~~'), false);
  assert.equal(hasConflictMarkers('Heading\n=======\n\n<<<<<<< HEAD'), false);
  assert.equal(hasConflictMarkers('Example\n\n```\n' + merge + '\n```'), false);
});

let id = 0;
const block = (name, attributes = {}, innerBlocks = []) => ({ name, attributes, innerBlocks, clientId: ++id });
const read = text => readNote(text, block);
const paragraph = content => block('core/paragraph', { content });
const edit = (original, content) => ({ ...original, attributes: { ...original.attributes, content } });

test('note links preserve aliases and fragments without converting code, embeds or other links', () => {
  const source = '[[Folder/A & B#Plans|Next]] and [[Draft]]. `[[Example]]` ![[Image]] [Web](https://example.org)';
  const note = read(source);
  const [p] = note.blocks;
  const { content } = p.attributes;
  assert.equal(content.match(/whitman-wiki/g).length, 2);
  assert.match(content, />Next<\/a>/);
  assert.equal(writeNote(note, [edit(p, content + '!')]), source + '!');
  assert.equal(writeNote(note, [edit(p, content.replace('>Next<', '>Plans<'))]), source.replace('|Next', '|Plans'));
  assert.equal(wikiLink('#Local heading').label, 'Local heading');
  assert.equal(wikiLink('Folder/A#Details').label, 'A > Details');
  const escaped = read('[[A "quote" & more|A & B]]').blocks[0].attributes.content;
  assert.doesNotMatch(escaped, /title="A "quote"/);
});

test('web links keep queries and fragments separate from note paths', () => {
  const url = 'https://example.org/a.md?one=1&two=a%20b#section';
  assert.equal(webUrl(url), url);
  assert.equal(webUrl('//example.org/path'), 'https://example.org/path');
  assert.equal(webUrl('HTTP://localhost:4178/'), 'http://localhost:4178/');
  for (const target of ['../A.md', '#Title', '/Index.md', 'file:///a.md', 'javascript:alert(1)',
    'tauri://localhost/', 'mailto:test@example.org', 'https://', 'https://bad host', '///foo.md']) {
    assert.equal(webUrl(target), null, target);
  }
});

test('note lookup handles folder paths, duplicates, extensions and encoded relative URLs', () => {
  const from = 'Work/Today.md';
  const index = createLinkIndex([from, 'A/Cover.md', 'B/Cover.md', 'Café & tea.markdown', 'Work/Next.md']);
  const wiki = target => index.resolve(from, target, true);
  assert.deepEqual(wiki('Cover#Part'), { choices: ['A/Cover.md', 'B/Cover.md'], heading: 'Part' });
  assert.equal(index.resolve('A/Here.md', 'Cover', true).path, 'A/Cover.md');
  assert.equal(wiki('b/cover').path, 'B/Cover.md');
  assert.equal(wiki('Next').path, 'Work/Next.md');
  assert.equal(wiki('#Here').path, from);
  assert.equal(wiki('Draft').missing, 'Draft.md');
  assert.equal(index.resolve(from, 'Draft.md').missing, 'Work/Draft.md');
  assert.equal(index.resolve(from, './Next.md').path, 'Work/Next.md');
  assert.equal(index.wikiTarget(index.search('cafe', from)[0]), 'Café & tea');
  assert.equal(index.wikiTarget(index.search('b/cover', from)[0]), 'B/Cover');
  const url = relativeUrl(from, 'Café & tea.markdown');
  assert.equal(url, '../Caf%C3%A9%20%26%20tea.markdown');
  assert.deepEqual(index.resolve(from, url + '#The%20plan'), { path: 'Café & tea.markdown', heading: 'The plan' });
  for (const target of ['../../file.md', '../.private/File.md', '%2E%2E/%2E%2E/file.md', '/node_modules/A.md']) {
    assert.equal(index.resolve(from, target).invalid, true);
  }
  for (const target of ['https://example.org/file.md', 'mailto:mail@example.org', 'file:///note.md', '//host/x.md', 'photo.jpg']) {
    assert.equal(index.resolve(from, target), null);
  }
});

test('round trips untouched source including metadata, blank lines and unrecognized syntax', () => {
  for (const text of [
    '', '\n', '\uFEFF', '\uFEFF---\r\ntitle: Demo\r\n---\r\n\r\n',
    '---\ntitle: Demo\n---\n  Hello\n\n', 'A heading\n=========\n\n  Text\n',
    '1. Item\n\n   Another paragraph.\n\n2. Next\n', 'a\nb\n\n\n___\n\n![photo](image.jpg)',
    '> [!NOTE]\n> See [[Example|this]].\n\n<!-- comment -->\n',
  ]) {
    const note = read(text);
    assert.equal(writeNote(note, structuredClone(note.blocks)), text);
  }
});

test('the first paragraph in an empty note or after YAML stays outside the metadata', () => {
  for (const text of ['', '\uFEFF---\r\na: b\r\n---']) {
    const note = read(text);
    assert.equal(note.blocks.length, 1);
    assert.equal(note.blocks[0].name, 'core/paragraph');
    assert.equal(writeNote(note, [edit(note.blocks[0], 'New')]), text ? text + '\r\n\r\nNew' : 'New');
  }
});

test('moves, inserts, deletes and transforms preserve the original text of surviving blocks', () => {
  const note = read('---\ntitle: Demo\n---\n\n# First\nNext\n\n\n__Third__\n');
  const [first, next, third] = note.blocks;
  const prefix = '---\ntitle: Demo\n---\n\n';
  assert.equal(writeNote(note, [third, paragraph(), paragraph('New'), first]), prefix + '__Third__\n\nNew\n\n# First\n');
  assert.equal(writeNote(note, [{ ...first, name: 'core/paragraph' }, next]), prefix + 'First\n\nNext\n');
  assert.equal(writeNote(note, []), prefix);
});

test('inline formatting, soft wraps and wiki links stay in one editable paragraph', () => {
  const note = read('A **bold** word and *italics*\nSee [[Page|label]] and `code`.');
  const [p] = note.blocks;
  assert.equal(p.name, 'core/paragraph');
  assert.equal(p.attributes.content, 'A <strong>bold</strong> word and <em>italics</em><br>See <a class="whitman-wiki" href="#Page%7Clabel" title="Page">label</a> and <code>code</code>.');
  assert.equal(writeNote(note, [edit(p, p.attributes.content + ' OK')]),
    'A **bold** word and *italics*  \nSee [[Page|label]] and `code`. OK');
});

test('quotes, task lists, nested lists, code and separators write plain Markdown', () => {
  const note = read('~~~js sample\nold\n~~~');
  const code = edit(note.blocks[0], 'a &lt; b &amp;&amp; c<br>```');
  const quote = block('core/quote', {}, [paragraph('[!NOTE]<br>Read this.')]);
  const nested = block('core/list', { checklist: true }, [block('core/list-item', { content: 'Do this' })]);
  const list = block('core/list', { ordered: true, start: 10 }, [
    block('core/list-item', { content: 'Step' }, [nested]),
    block('core/list-item', { content: 'Finish' }),
  ]);
  assert.equal(writeNote(note, [quote, list, block('core/separator'), code]), [
    '> [!NOTE]  ', '> Read this.', '', '10. Step', '    - [ ] Do this', '11. Finish', '',
    '***', '', '````js sample', 'a < b && c', '```', '````',
  ].join('\n'));
});

test('tasks round-trip checked state, inline formatting, nesting and new list items', () => {
  const source = [
    '* [X] **Write** [[Draft]]', '  - [ ] Read it', '* [ ] [Send](https://example.org)', '* [ ]', '',
  ].join('\r\n');
  const note = read(source);
  const [list] = structuredClone(note.blocks);
  assert.equal(list.name, 'core/list');
  assert.equal(list.attributes.checklist, true);
  const [first, second, empty] = list.innerBlocks;
  assert.match(first.attributes.content, /^<strong>Write<\/strong> <a [^>]+>Draft<\/a>$/);
  assert.equal(first.attributes.checked, true);
  assert.equal(first.innerBlocks[0].attributes.checklist, true);
  assert.equal(second.attributes.checked, false);
  assert.equal(empty.attributes.content, '');
  assert.equal(writeNote(note, [list]), source);
  first.attributes.checked = false;
  assert.equal(writeNote(note, [list]), [
    '- [ ] **Write** [[Draft]]', '  - [ ] Read it', '- [ ] [Send](https://example.org)', '- [ ]', '',
  ].join('\r\n'));
  list.innerBlocks.push(block('core/list-item', { content: 'Archive' }));
  assert.match(writeNote(note, [list]), /- \[ \] Archive\r\n$/);
});

test('mixed lists retain plain siblings when a task changes and can convert as a group', () => {
  const note = read('3. Plain\n4. [ ] Task\n   - Nested\n5. `[x]` text');
  const [list] = structuredClone(note.blocks);
  assert.equal(list.attributes.checklist, undefined);
  assert.equal(list.innerBlocks[0].attributes.checked, undefined);
  assert.equal(list.innerBlocks[2].attributes.checked, undefined);
  list.innerBlocks[1].attributes.checked = true;
  assert.equal(writeNote(note, [list]), '3. Plain\n4. [x] Task\n   - Nested\n5. `[x]` text');
  list.attributes.checklist = true;
  assert.equal(writeNote(note, [list]), '3. [ ] Plain\n4. [x] Task\n   - Nested\n5. [ ] `[x]` text');
});

test('list markers are recognized only at the start of an item and outside links and code', () => {
  const text = '- [x](https://example.org)\n- [ ]suffix\n- Text [ ]\n- \\[x] escaped\n- `[ ]`\n- [[x]]';
  const note = read(text);
  const [list] = structuredClone(note.blocks);
  for (const item of list.innerBlocks) assert.equal(item.attributes.checked, undefined);
  list.innerBlocks.push(block('core/list-item', { checked: true, content: 'Task' }));
  assert.equal(writeNote(note, [list]), text + '\n- [x] Task');
});

test('raw HTML and embedded images stay literal and unknown editor blocks stop saving', () => {
  const note = read('<img src="remote.jpg">\n\n![alt](remote.jpg)\n\n[bad](javascript:bad)');
  for (const p of note.blocks) {
    assert.equal(p.name, 'core/paragraph');
    assert.doesNotMatch(p.attributes.content, /<(?:img|a)\b/);
  }
  assert.equal(writeNote(note, [edit(note.blocks[1], '![edited](remote.jpg)')]), '![edited](remote.jpg)');
  assert.throws(() => writeNote(note, [block('core/missing')]), /can’t be saved/);
});

test('multiline HTML comments are muted literal paragraphs with the original line endings', () => {
  const comment = '<!--\r\n  <b>Review</b> & check *this*\r\n-->';
  const note = read(comment + '\r\n\r\nAfter');
  const [first, second] = note.blocks;
  assert.equal(first.attributes.className, 'whitman-comment');
  assert.doesNotMatch(first.attributes.content, /<b>/);
  assert.equal(writeNote(note, [first, edit(second, 'Updated')]), comment + '\r\n\r\nUpdated');
  assert.equal(writeNote(note, [edit(first, first.attributes.content.replace('Review', 'Read'))]),
    comment.replace('Review', 'Read'));
});

test('pipe tables load as editable header and body cells and preserve untouched source', () => {
  const source = [
    'Title', '', 'Name | Size | Example', ':--- | :---: | ---:',
    '**Tea** | 2 | `a\\|b`', 'Short | [link](https://example.org)', '', 'After',
  ].join('\r\n');
  const note = read(source);
  const [before, table, after] = note.blocks;
  assert.equal(table.name, 'core/table');
  const { head, body } = table.attributes;
  assert.deepEqual(head[0].cells.map(c => c.tag), ['th', 'th', 'th']);
  assert.deepEqual(body[0].cells.map(c => c.align), ['left', 'center', 'right']);
  assert.deepEqual(body[0].cells.map(c => c.content), ['<strong>Tea</strong>', '2', '<code>a|b</code>']);
  assert.equal(body[1].cells[2].content, '');
  assert.equal(writeNote(note, [before, structuredClone(table), edit(after, 'End')]), source.replace('After', 'End'));

  const updated = structuredClone(table);
  updated.attributes.body[1].cells[0].content = 'A | B<br>More';
  const text = writeNote(note, [before, updated, after]);
  assert.equal(text, [
    'Title', '', '| Name | Size | Example |', '| :--- | :---: | ---: |',
    '| **Tea** | 2 | `a\\|b` |', '| A \\| B<br>More | [link](https://example.org) |  |', '', 'After',
  ].join('\r\n'));
  assert.deepEqual(read(text).blocks[1].attributes, updated.attributes);
});

test('new Gutenberg tables use row one for headers and keep captions as text', () => {
  const note = read('');
  const row = (...values) => ({ cells: values.map(content => ({ tag: 'td', content })) });
  assert.equal(writeNote(note, [block('core/table')]), '');
  const table = block('core/table', {
    body: [row('Label', 'Cost'), row('One', '2')], caption: 'Prices in <em>USD</em>',
  });
  const text = writeNote(note, [table]);
  assert.equal(text, '| Label | Cost |\n| --- | --- |\n| One | 2 |\n\nPrices in *USD*');
  const [reopened] = read(text).blocks;
  assert.equal(reopened.attributes.head[0].cells[1].content, 'Cost');
  const single = writeNote(note, [block('core/table', { body: [row('Only column')] })]);
  assert.equal(read(single).blocks[0].name, 'core/table');
});

test('unsupported table contents remain literal and cannot load remote resources', () => {
  for (const cell of ['<img src="https://example.org/x">', '![alt](image.jpg)', '[link](javascript:bad)']) {
    const source = '| Name |\n| --- |\n| ' + cell + ' |';
    const note = read(source);
    assert.equal(note.blocks[0].name, 'core/paragraph');
    assert.doesNotMatch(note.blocks[0].attributes.content, /<(?:img|a)\b/);
    assert.equal(writeNote(note, note.blocks), source);
  }
});
