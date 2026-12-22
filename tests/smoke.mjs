import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, realpath, writeFile, rename, mkdtemp, rm, symlink, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { editorConfig } from '../vite.config.mjs';
import { dailyPath } from '../src/settings/daily.mjs';

const dir = await mkdtemp(join(tmpdir(), 'one-note-'));
const file = join(dir, 'example.md');
const initial = [
  '\uFEFF---', 'title: My note', '---', '', '# My note', '',
  'Edit this paragraph.', '', 'Some **bold** and *italic* text.', '',
  '> [!NOTE]', '> Read [[other|this]] too.', '', 'See [[other]].', '',
  '3. First', '   - Nested', '4. Last', '', '',
].join('\r\n');
await writeFile(file, initial);
const vault = join(dir, 'Work notes');
await mkdir(join(vault, 'Projects'), { recursive: true });
await mkdir(join(vault, 'Journal'));
await mkdir(join(vault, '.private'));
const home = join(vault, 'Home.md');
const project = join(vault, 'Projects', 'Cover.md');
const diary = join(vault, 'Journal', 'Cover.md');
await writeFile(home, 'Welcome.');
await writeFile(project, '# Project\n\nProject draft.');
await writeFile(diary, '# Journal\n\nJournal draft.');
await writeFile(join(vault, '.private', 'Hidden.md'), 'Hidden');
await writeFile(join(vault, 'Ignore.txt'), 'Text');
await symlink(file, join(vault, 'Link.md'));
await symlink(dir, join(vault, 'Outside'), 'dir');
const url = 'http://127.0.0.1:14178';
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function expectFile(expected, target = file) {
  for (let i = 0; i < 60; i++) {
    if (await readFile(target, 'utf8') === expected) return;
    await delay(50);
  }
  assert.equal(await readFile(target, 'utf8'), expected);
}

let browser;
let server;
try {
  // Keep native dialogs, Finder and clipboard writes out of the user's session.
  let choice = null;
  const revealed = [];
  server = await createServer({ configFile: false, ...editorConfig({
    port: 14178, file, directory: null, pickFolder: async () => choice,
    reveal: async target => { revealed.push(target); },
  }) });
  await server.listen();
  assert.equal((await fetch(url + '/note-api')).status, 403);
  assert.equal((await fetch(url + '/sample.md')).status, 403);
  const installedChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  const executablePath = process.env.CHROMIUM_PATH || (
    !existsSync(chromium.executablePath()) && existsSync(installedChrome) ? installedChrome : undefined
  );
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage();
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: {
      async writeText(text) { window.copiedPath = text; },
    } });
  });
  const errors = [];
  let puts = 0;
  page.on('request', req => { if (req.method() === 'PUT') puts++; });
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', msg => { if (msg.type() === 'error') console.error('Console:', msg.text()); });
  page.setDefaultTimeout(5000);
  await page.goto(url);
  const canvas = page.frameLocator('iframe[name="editor-canvas"]');
  const paragraphs = canvas.locator('.is-root-container > [data-type="core/paragraph"]');
  const block = paragraphs.first();
  await block.waitFor({ timeout: 15000 });
  await delay(650);
  assert.equal(await page.title(), 'example.md – Whitman');
  assert.equal(puts, 0);
  assert.equal(await readFile(file, 'utf8'), initial);
  assert.equal(await canvas.locator('[data-type="note/source"]').count(), 0);
  assert.equal(await canvas.locator('h1').innerText(), 'My note');
  assert.equal(await paragraphs.nth(1).innerText(), 'Some bold and italic text.');
  assert.equal(await canvas.locator('blockquote p').innerText(), '[!NOTE]\nRead this too.');
  assert.equal(await canvas.locator('blockquote a').getAttribute('title'), 'other');
  assert.equal(await canvas.locator('ol').getAttribute('start'), '3');
  assert.equal(await canvas.locator('ol ul li').innerText(), 'Nested');
  const header = page.locator('header.note-header');
  const leftTools = header.locator('.toolbar').first().getByRole('button');
  const toolLabels = () => leftTools.evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label')));
  assert.deepEqual(await toolLabels(), ['Files', 'Undo', 'Redo']);
  console.log('PASS opening is read-only and the left toolbar contains only Files, Undo and Redo');

  async function expectScheme(scheme) {
    await page.locator('html[data-theme="' + scheme + '"]').waitFor();
    const colors = node => node.evaluate(el => {
      const style = getComputedStyle(el);
      return [style.colorScheme, style.backgroundColor];
    });
    const body = await colors(page.locator('body'));
    assert.equal(body[0], scheme);
    assert.deepEqual(await colors(canvas.locator('body')), body);
    return body[1];
  }
  const settingsDialog = page.getByRole('dialog', { name: 'Settings', exact: true });
  async function openAppearance() {
    await page.keyboard.press('ControlOrMeta+,');
    await settingsDialog.getByRole('tab', { name: 'Appearance' }).click();
  }
  async function closeSettings() {
    await page.keyboard.press('Escape');
    await settingsDialog.waitFor({ state: 'detached' });
  }
  async function chooseAppearance(option) {
    await openAppearance();
    const radio = settingsDialog.getByRole('radio', { name: option, exact: true });
    await radio.click();
    assert.ok(await radio.isChecked());
    await closeSettings();
  }
  const light = await expectScheme('light');
  await page.emulateMedia({ colorScheme: 'dark' });
  const dark = await expectScheme('dark');
  assert.notEqual(light, dark);
  await chooseAppearance('Light');
  assert.equal(await expectScheme('light'), light);
  await page.emulateMedia({ colorScheme: 'light' });
  await chooseAppearance('Dark');
  await page.reload();
  await block.waitFor();
  assert.equal(await expectScheme('dark'), dark);
  await header.getByRole('button', { name: 'Preview' }).click();
  await canvas.locator('.is-preview-mode h1').waitFor();
  assert.equal(await expectScheme('dark'), dark);
  await chooseAppearance('System');
  assert.equal(await expectScheme('light'), light);
  await header.getByRole('button', { name: 'Preview' }).click();
  await block.waitFor();
  assert.equal(puts, 0);
  assert.equal(await readFile(file, 'utf8'), initial);
  console.log('PASS appearance follows system changes, persists overrides and themes the canvas and preview without writes');

  const topToolbar = page.locator('.top-toolbar');
  const toolbarToggle = settingsDialog.getByRole('switch', { name: 'Top toolbar' });
  const blockTools = page.getByRole('toolbar', { name: 'Block tools' });
  await block.click();
  await blockTools.waitFor();
  assert.equal(await topToolbar.count(), 0);
  await openAppearance();
  assert.equal(await toolbarToggle.isChecked(), false);
  await toolbarToggle.click();
  await closeSettings();
  await block.click();
  await topToolbar.getByRole('button', { name: 'Bold' }).waitFor();
  assert.equal(await blockTools.count(), 1);
  await page.reload();
  await canvas.locator('h1').click();
  await topToolbar.getByRole('button', { name: 'Heading 1', exact: true }).waitFor();
  await header.getByRole('button', { name: 'Preview' }).click();
  await canvas.locator('.is-preview-mode h1').waitFor();
  assert.equal(await topToolbar.count(), 0);
  await header.getByRole('button', { name: 'Preview' }).click();
  await block.click();
  await topToolbar.getByRole('button', { name: 'Paragraph', exact: true }).waitFor();
  assert.equal(puts, 0);
  await block.selectText();
  await topToolbar.getByRole('button', { name: 'Bold' }).click();
  await expectFile(initial.replace('Edit this paragraph.', '**Edit this paragraph.**'));
  await openAppearance();
  assert.ok(await toolbarToggle.isChecked());
  await toolbarToggle.click();
  await closeSettings();
  await block.click();
  await blockTools.waitFor();
  assert.equal(await topToolbar.count(), 0);
  await page.keyboard.press('ControlOrMeta+z');
  await expectFile(initial);
  console.log('PASS Top toolbar persists, follows block selection, hides in Preview and preserves undo when toggled');

  await block.fill('Edited in Gutenberg.');
  const edited = initial.replace('Edit this paragraph.', 'Edited in Gutenberg.');
  await expectFile(edited);
  await block.click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Added here.');
  const inserted = edited.replace('Edited in Gutenberg.', 'Edited in Gutenberg.\r\n\r\nAdded here.');
  await expectFile(inserted);
  assert.equal(await paragraphs.nth(1).innerText(), 'Added here.');
  await page.keyboard.press('ControlOrMeta+z');
  await expectFile(edited);
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expectFile(inserted);
  console.log('PASS Enter, undo and redo update the file and preserve untouched Markdown and CRLF');

  await canvas.locator('ol ul [aria-label="List text"]').fill('Changed child');
  const withList = inserted.replace('Nested', 'Changed child');
  await expectFile(withList);
  console.log('PASS a nested list edit preserves numbering and indentation');

  const external = withList.replace('Edited in Gutenberg.', 'Written outside.');
  await writeFile(file + '.tmp', external);
  await rename(file + '.tmp', file);
  await canvas.getByText('Written outside.', { exact: true }).waitFor({ timeout: 2200 });
  await page.getByText('Reloaded from disk', { exact: true }).waitFor();
  console.log('PASS external atomic replacement appears without a page reload');

  await block.fill('Unsaved draft.');
  const competing = external.replace('Written outside.', 'Competing version on disk.');
  await writeFile(file, competing);
  await page.getByText('Autosave paused', { exact: true }).waitFor();
  await delay(700);
  assert.equal(await readFile(file, 'utf8'), competing);
  assert.equal(await block.textContent(), 'Unsaved draft.');
  await page.getByRole('button', { name: 'Reload disk version' }).click();
  await page.getByRole('button', { name: 'Discard draft and reload' }).click();
  await canvas.getByText('Competing version on disk.', { exact: true }).waitFor();
  console.log('PASS conflicting edits keep both versions until an explicit reload');

  const current = await fetch(url + '/note-api', { headers: { 'X-Note-Editor': '1' } }).then(r => r.json());
  await writeFile(file, '');
  const stale = await fetch(url + '/note-api', {
    method: 'PUT', headers: { Origin: url, 'X-Note-Editor': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify({ revision: current.revision, text: 'Stale write' }),
  });
  assert.equal(stale.status, 409);
  assert.equal(await readFile(file, 'utf8'), '');
  await canvas.locator('[data-type="core/paragraph"][data-empty="true"]').first().waitFor({ timeout: 2200 });
  console.log('PASS stale writes are refused and an empty file is ready for typing');

  await block.click();
  await page.keyboard.type('Start here.');
  await page.keyboard.press('Enter');
  await page.keyboard.type('/list');
  await page.getByText('List', { exact: true }).first().waitFor();
  await page.keyboard.press('Enter');
  await canvas.locator('ul li').first().waitFor();
  await page.keyboard.type('One');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Two');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.keyboard.type('After ');
  await page.keyboard.press('ControlOrMeta+b');
  await page.keyboard.type('both');
  await page.keyboard.press('ControlOrMeta+b');
  await expectFile('Start here.\n\n- One\n- Two\n\nAfter **both**');
  await page.reload();
  await canvas.locator('p strong').waitFor();
  assert.equal(await canvas.locator('p strong').innerText(), 'both');
  assert.equal(await canvas.locator('ul li').count(), 2);
  console.log('PASS slash insertion, list continuation and exit, and bold text survive a reload');

  await block.click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await canvas.locator('p.is-selected[data-empty="true"]').waitFor();
  await page.keyboard.type('Next paragraph.');
  await expectFile('Start here.\n\nNext paragraph.\n\n- One\n- Two\n\nAfter **both**');
  await page.keyboard.press('Home');
  await page.keyboard.press('Backspace');
  await expectFile('Start here.Next paragraph.\n\n- One\n- Two\n\nAfter **both**');
  assert.deepEqual(errors, []);
  console.log('PASS Enter inserts a focused paragraph before a list and Backspace merges it');

  const items = canvas.locator('[aria-label="List text"]');
  const boxes = canvas.getByRole('checkbox');
  await writeFile(file, '- First\n- Second\n- Third\n  - Child');
  await items.nth(3).waitFor();
  await items.nth(1).click();
  await page.keyboard.press('Home');
  await page.keyboard.type('[ ]');
  await boxes.nth(2).waitFor();
  assert.equal(await boxes.count(), 3);
  await page.keyboard.type(' Edit ');
  const tasks = '- [ ] First\n- [ ] Edit Second\n- [ ] Third\n  - Child';
  await expectFile(tasks);
  await boxes.first().click();
  const done = tasks.replace('[ ] First', '[x] First');
  await expectFile(done);
  await page.keyboard.press('ControlOrMeta+z');
  await expectFile(tasks);
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expectFile(done);
  await page.reload();
  await boxes.first().waitFor();
  assert.equal(await boxes.first().isChecked(), true);
  assert.equal(await boxes.nth(1).isChecked(), false);
  await items.first().click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('New task');
  await expectFile(done.replace('First', 'First\n- [ ] New task'));
  assert.equal(await boxes.nth(1).isChecked(), false);
  await page.reload();
  await items.first().click();
  await page.getByRole('button', { name: 'Checklist', exact: true }).click();
  await expectFile('- First\n- New task\n- Edit Second\n- Third\n  - Child');
  assert.equal(await boxes.count(), 0);
  console.log('PASS typing [ ] converts siblings, preserves nesting and text, and checks survive undo, reload and Enter');

  await writeFile(file, '');
  await canvas.locator('p[data-empty="true"]').first().click();
  await page.keyboard.type('/checklist');
  await page.getByText('Checklist', { exact: true }).first().waitFor();
  await page.keyboard.press('Enter');
  await boxes.first().waitFor();
  await page.keyboard.type('From slash');
  await page.keyboard.press('Enter');
  await page.keyboard.type('[x] Finished');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.keyboard.type('After');
  await page.keyboard.press('Enter');
  await page.keyboard.type('[ ] More');
  await expectFile('- [ ] From slash\n- [x] Finished\n\nAfter\n\n- [ ] More');
  await writeFile(file, '- [X] Updated externally\n- Plain item');
  await canvas.getByRole('checkbox', { name: 'Updated externally' }).waitFor();
  assert.equal(await boxes.count(), 1);
  await boxes.first().click();
  await expectFile('- [ ] Updated externally\n- Plain item');
  assert.deepEqual(errors, []);
  console.log('PASS slash and paragraph checklist shortcuts, exit on Enter and external mixed-list updates');

  const button = name => page.getByRole('button', { name, exact: true });
  const tab = name => page.getByRole('tab', { name, exact: true });
  const menuItem = name => page.getByRole('menuitem', { name, exact: true });
  const revealLabel = process.platform === 'darwin' ? 'Reveal in Finder'
    : process.platform === 'win32' ? 'Show in File Explorer' : 'Open containing folder';
  const fileButton = name => page.locator('.file-tree').getByRole('button', { name, exact: true });
  const selectFolder = () => page.getByText('Open folder', { exact: true }).first().click();
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  const search = palette.getByRole('combobox');
  const sidebarKeys = process.platform === 'darwin' ? 'Control+Meta+s' : 'Control+Shift+s';
  await items.first().click();
  await page.keyboard.press(sidebarKeys);
  await page.locator('#sidebar').waitFor({ state: 'detached' });
  assert.equal(await button('Files').getAttribute('aria-expanded'), 'false');
  await page.keyboard.press(sidebarKeys);
  await page.locator('#sidebar').waitFor();
  assert.equal(await button('Close sidebar').count(), 0);
  await page.keyboard.press('ControlOrMeta+,');
  const settingsTabs = settingsDialog.getByRole('tablist', { name: 'Settings' });
  const workspacesTab = settingsTabs.getByRole('tab', { name: 'Workspaces', selected: true });
  await workspacesTab.waitFor();
  assert.equal(await settingsTabs.getAttribute('aria-orientation'), 'vertical');
  assert.deepEqual(await settingsTabs.getByRole('tab').allTextContents(),
    ['Workspaces', 'Daily notes', 'Appearance', 'Keyboard shortcuts']);
  async function checkScope(label, scope) {
    const activePanel = settingsDialog.getByRole('tabpanel', { name: label, exact: true });
    const selected = settingsTabs.getByRole('tab', { name: label, selected: true });
    assert.equal(await selected.getAttribute('aria-description'), scope);
    await activePanel.getByRole('heading', { name: label, exact: true }).waitFor();
    await activePanel.getByText(scope, { exact: true }).waitFor();
  }
  await settingsTabs.getByText('Current workspace', { exact: true }).waitFor();
  await settingsTabs.getByText('All workspaces', { exact: true }).waitFor();
  // Measure both edges in the same frame while the modal scales into view.
  const [navRight, panelLeft] = await settingsDialog.evaluate(dialog => [
    dialog.querySelector('[role="tablist"]').getBoundingClientRect().right,
    dialog.querySelector('[role="tabpanel"]:not([hidden])').getBoundingClientRect().left,
  ]);
  assert.ok(navRight <= panelLeft + 1);
  await page.keyboard.press(sidebarKeys);
  assert.equal(await page.locator('#sidebar').count(), 1);
  await workspacesTab.press('ArrowDown');
  await checkScope('Daily notes', 'No workspace open');
  await closeSettings();
  await tab('example.md').click();
  await search.fill('Settings');
  await palette.getByRole('option').filter({ hasText: 'Settings' }).click();
  await workspacesTab.waitFor();
  await settingsTabs.getByRole('tab', { name: 'Keyboard shortcuts' }).click();
  await checkScope('Keyboard shortcuts', 'All workspaces');
  await settingsDialog.getByText('Switch to tab by position').waitFor();
  await settingsDialog.getByText('Choose a block in a new paragraph').waitFor();
  await settingsTabs.getByRole('tab', { name: 'Appearance' }).click();
  await checkScope('Appearance', 'All workspaces');
  await closeSettings();
  await tab('example.md').click();
  await search.fill('Toggle Files sidebar');
  await palette.getByRole('option').filter({ hasText: 'Toggle Files sidebar' }).click();
  await page.locator('#sidebar').waitFor({ state: 'detached' });
  await button('Files').click();
  await page.locator('#sidebar').waitFor();
  assert.deepEqual(errors, []);
  console.log('PASS sidebar shortcuts, modal guards and Settings from the editor and command palette');
  const headers = { 'X-Note-Editor': '1' };
  const postFile = (folder, path) => fetch(url + '/note-api/files?' + new URLSearchParams({ folder, path }), {
    method: 'POST', headers: { ...headers, Origin: url, 'Content-Type': 'application/json' },
  });
  const change = (route, params, method = 'POST') => fetch(url + '/note-api/' + route + '?' + new URLSearchParams(params), {
    method, headers: { ...headers, Origin: url, 'Content-Type': 'application/json' },
  });
  assert.equal((await change('daily', { folder: 'default' })).status, 403);
  assert.equal((await change('files', { folder: 'default', path: 'example.md' }, 'DELETE')).status, 403);
  assert.equal((await postFile('default', 'Forbidden.md')).status, 403);
  assert.equal((await postFile('default', 'Forbidden/')).status, 403);
  await tab('example.md').click({ button: 'right' });
  await menuItem('Copy path').waitFor();
  assert.equal(await menuItem('New file').count(), 0);
  assert.equal(await menuItem('New folder').count(), 0);
  assert.equal(await menuItem('Rename').count(), 0);
  assert.equal(await menuItem('Delete').count(), 0);
  await menuItem('Copy path').click();
  await page.locator('.file-snackbar').getByText('Path copied to clipboard.').waitFor();
  assert.equal(await page.evaluate(() => window.copiedPath), await realpath(file));
  assert.equal((await change('reveal', { folder: 'default', path: 'other.md' })).status, 403);
  await button('File options for example.md').click();
  const singleReveal = page.waitForResponse(r => r.url().includes('/note-api/reveal?'));
  await menuItem(revealLabel).click();
  assert.equal((await singleReveal).status(), 200);
  assert.deepEqual(revealed, [await realpath(file)]);
  console.log('PASS single-file copy and reveal without granting rename, deletion or access to other files');
  await selectFolder();
  await tab('example.md').waitFor();
  choice = vault;
  await selectFolder();
  await canvas.getByText('Welcome.').waitFor();
  const folder = await page.evaluate(() => JSON.parse(sessionStorage.getItem('whitman:workspace')).id);
  const listing = await fetch(url + '/note-api/files?folder=' + folder, { headers }).then(r => r.json());
  assert.deepEqual(listing.files, ['Home.md', 'Journal/Cover.md', 'Projects/Cover.md']);
  for (const path of ['../example.md', '.private/Hidden.md', 'Link.md', 'Outside/example.md', 'Ignore.txt',
    '/', '../', 'Outside/', 'Home.md/', 'Projects//', '.private/']) {
    const result = await fetch(url + '/note-api/?' + new URLSearchParams({ folder, path }), { headers });
    assert.equal(result.ok, false, path);
    assert.equal((await change('reveal', { folder, path })).ok, false, path);
  }
  assert.equal(revealed.length, 1);
  for (const path of ['../Forbidden.md', '/Forbidden.md', '.private/New.md', 'Outside/New.md', 'New.txt', 'Missing/New.md',
    '../Forbidden/', '/Forbidden/', '.private/New/', 'Outside/New/', 'Missing/New/', 'node_modules/', 'Projects//']) {
    assert.equal((await postFile(folder, path)).status, 400, path);
  }
  assert.equal((await postFile(folder, 'Home.md/')).status, 409);
  assert.equal(existsSync(join(dir, 'New')), false);
  assert.equal(existsSync(join(dir, 'Forbidden')), false);
  assert.equal(existsSync(join(dir, 'Forbidden.md')), false);
  assert.equal(existsSync(join(dir, 'New.md')), false);
  const snapshot = await fetch(url + '/note-api/?' + new URLSearchParams({ folder, path: 'Home.md' }), { headers }).then(r => r.json());
  const currentHome = { folder, path: 'Home.md', revision: snapshot.revision };
  const projectFolder = { folder, path: 'Projects/' };
  const info = await fetch(url + '/note-api/?' + new URLSearchParams(projectFolder), { headers }).then(r => r.json());
  for (const target of ['Projects/Child/', 'New.md', 'Outside/Child/', '../Parent/']) {
    assert.equal((await change('files', { ...projectFolder, revision: info.revision, target }, 'PATCH')).status, 400);
  }
  assert.equal((await change('files', { ...projectFolder, revision: 'stale' }, 'DELETE')).status, 409);
  for (const target of ['../Moved.md', 'Outside/New.md', '.private/New.md', 'New.txt']) {
    assert.equal((await change('files', { ...currentHome, target }, 'PATCH')).status, 400);
  }
  assert.equal((await change('files', { ...currentHome, target: 'Journal/Cover.md' }, 'PATCH')).status, 409);
  assert.equal((await change('files', { ...currentHome, revision: 'stale' }, 'DELETE')).status, 409);
  await symlink(dir, join(vault, '.trash'), 'dir');
  await symlink(dir, join(vault, 'Daily Notes'), 'dir');
  assert.equal((await change('files', currentHome, 'DELETE')).ok, false);
  for (const path of ['Daily Notes/Today.md', '../Today.md', 'Outside/Today.md', '.private/Today.md', 'Nope/../Today.md', 'Nope/log.txt']) {
    assert.equal((await change('daily', { folder, path })).ok, false);
  }
  assert.equal(existsSync(join(vault, 'Nope')), false);
  assert.equal(existsSync(join(dir, 'Today.md')), false);
  assert.equal(await readFile(home, 'utf8'), 'Welcome.');
  assert.equal(await readFile(diary, 'utf8'), '# Journal\n\nJournal draft.');
  console.log('PASS picker cancellation and folder boundaries, including symlinks and hidden files');

  await fileButton('Projects').focus();
  await page.keyboard.press('ArrowRight');
  await fileButton('Cover.md').click();
  await canvas.getByText('Project draft.').waitFor();
  assert.equal(await page.locator('#sidebar [role=tab]').count(), 0);
  await button('Files').click();
  await page.locator('#sidebar').waitFor({ state: 'detached' });
  await button('Files').click();
  await block.fill('Project changes.');
  await tab('Home.md').click();
  await canvas.getByText('Welcome.').waitFor();
  await block.fill('Home changes.');
  await expectFile('# Project\n\nProject changes.', project);
  await expectFile('Home changes.', home);
  await tab('Cover.md').click();
  await canvas.getByText('Project changes.').waitFor();
  await button('Undo').click();
  await expectFile('# Project\n\nProject draft.', project);
  assert.equal(await readFile(home, 'utf8'), 'Home changes.');
  console.log('PASS files toggle, arrow keys, independent per-tab saves and undo');

  await block.click();
  await page.keyboard.press('ControlOrMeta+k');
  await search.fill('cover');
  await palette.getByRole('option').filter({ hasText: 'Journal/Cover.md' }).waitFor();
  assert.equal(await palette.getByRole('option').filter({ hasText: 'Cover.md' }).count(), 2);
  await page.keyboard.press('Enter');
  await canvas.getByText('Journal draft.').waitFor();
  await tab('Projects/Cover.md').waitFor();
  await tab('Journal/Cover.md').waitFor();
  const titles = header.getByRole('tablist', { name: 'Open files' });
  assert.equal(await titles.getByRole('tab').count(), 3);
  assert.equal(await header.locator('.file-name').count(), 3);
  assert.equal(await titles.locator('[role=tab] kbd, [role=tab] > svg').count(), 0);
  await palette.waitFor({ state: 'detached' });
  const firstTitle = await tab('Home.md').boundingBox();
  const nextTitle = await tab('Projects/Cover.md').boundingBox();
  const strip = await titles.boundingBox();
  assert.ok(Math.abs(firstTitle.x - strip.x) <= 5);
  assert.ok(nextTitle.x > firstTitle.x + firstTitle.width);

  await block.click();
  await page.keyboard.press('ControlOrMeta+1');
  await canvas.getByText('Home changes.').waitFor();
  await page.keyboard.press('ControlOrMeta+9');
  await page.keyboard.press('ControlOrMeta+1');
  assert.equal(await tab('Home.md').getAttribute('aria-selected'), 'true');
  assert.equal(await palette.isVisible(), false);
  await page.keyboard.press('ControlOrMeta+2');
  await canvas.getByText('Project draft.').waitFor();
  await page.keyboard.press('ControlOrMeta+3');
  await canvas.getByText('Journal draft.').waitFor();
  await tab('Journal/Cover.md').click();
  await search.waitFor();
  await page.keyboard.press('ControlOrMeta+1');
  assert.equal(await header.locator('[role="tab"][aria-selected="true"]').getAttribute('aria-label'), 'Journal/Cover.md');
  assert.equal(await search.inputValue(), '');
  console.log('PASS numbered tab shortcuts from the editor, missing positions and command palette guard');
  await search.fill('Projects/Cover');
  await palette.getByRole('option').filter({ hasText: 'Projects/Cover.md' }).click();
  await canvas.getByText('Project draft.').waitFor();
  assert.equal(await page.locator('.document-tab').count(), 3);
  console.log('PASS native command palette finds both paths and reuses an existing tab');

  await tab('Journal/Cover.md').click({ button: 'right' });
  await menuItem('Copy path').click();
  await page.locator('.file-snackbar').getByText('Path copied to clipboard.').waitFor();
  assert.equal(await page.evaluate(() => window.copiedPath), await realpath(diary));
  await tab('Journal/Cover.md').press('Shift+F10');
  const revealResponse = page.waitForResponse(r => r.url().includes('/note-api/reveal?'));
  await menuItem(revealLabel).click();
  assert.equal((await revealResponse).status(), 200);
  assert.equal(revealed.at(-1), await realpath(diary));
  assert.equal(await tab('Projects/Cover.md').getAttribute('aria-selected'), 'true');
  assert.equal(await palette.isVisible(), false);
  console.log('PASS background tab actions target the right file with duplicate names and preserve the active tab');

  await writeFile(diary + '.tmp', 'Outside diary edit.');
  await rename(diary + '.tmp', diary);
  const newPath = join(vault, 'Projects', 'Café & Tea #1.md');
  await writeFile(newPath, 'Added externally.');
  await fileButton('Café & Tea #1.md').waitFor({ timeout: 2200 });
  await tab('Journal/Cover.md').click();
  await canvas.getByText('Outside diary edit.').waitFor();
  await fileButton('Café & Tea #1.md').click();
  await canvas.getByText('Added externally.').waitFor();
  await block.fill('Saved on close.');
  await button('Close Café & Tea #1.md').click();
  await expectFile('Saved on close.', newPath);
  await tab('Café & Tea #1.md').waitFor({ state: 'detached' });
  await page.reload();
  await tab('Journal/Cover.md').waitFor();
  await tab('Projects/Cover.md').click();
  await canvas.getByText('Project draft.').waitFor();
  assert.equal(await page.locator('.document-tab').count(), 3);
  console.log('PASS folder changes, background reload, close-time save and tab restoration');

  await openAppearance();
  await toolbarToggle.click();
  await closeSettings();
  const long = join(vault, 'Long.markdown');
  await writeFile(long, Array.from({ length: 64 }, (_, i) => 'Paragraph ' + i).join('\n\n'));
  await fileButton('Long.markdown').click();
  const paragraph = canvas.getByText('Paragraph 40', { exact: true });
  await paragraph.click();
  await page.keyboard.press('Home');
  await topToolbar.getByRole('button', { name: 'Bold' }).waitFor();
  const offset = await paragraph.evaluate(node => node.ownerDocument.defaultView.scrollY);
  assert.ok(offset > 0);
  // In WebKit, the paragraph can be visible before the new iframe's load handler runs.
  const expectScrollRestored = () => page.waitForFunction(expected =>
    document.querySelector('iframe[name="editor-canvas"]')?.contentWindow?.scrollY === expected,
    offset, { timeout: 1500 });
  await tab('Home.md').click();
  await canvas.getByText('Home changes.').waitFor();
  await tab('Long.markdown').click();
  await canvas.locator('p.is-selected').filter({ hasText: 'Paragraph 40' }).waitFor();
  await expectScrollRestored();
  await button('Preview').click();
  await canvas.locator('.is-preview-mode').waitFor();
  await paragraph.waitFor();
  await expectScrollRestored();
  await button('Preview').click();
  await canvas.locator('p.is-selected').filter({ hasText: 'Paragraph 40' }).waitFor();
  await expectScrollRestored();
  await openAppearance();
  await toolbarToggle.click();
  await closeSettings();
  await button('Close Long.markdown').click();
  await tab('Projects/Cover.md').click();
  await canvas.getByText('Project draft.').waitFor();
  console.log('PASS returning to a tab restores the selected block and scroll position');

  await block.fill('Keep my draft.');
  await writeFile(project, 'New version.');
  await tab('Home.md').click();
  await page.locator('.document-tab .tab-problem').waitFor();
  await tab('Projects/Cover.md').click();
  await canvas.getByText('Keep my draft.').waitFor();
  await block.click();
  await page.keyboard.press('ControlOrMeta+w');
  await button('Cancel').click();
  await canvas.getByText('Keep my draft.').waitFor();
  assert.equal(await readFile(project, 'utf8'), 'New version.');
  await button('Reload disk version').click();
  await button('Discard draft and reload').click();
  await canvas.getByText('New version.').waitFor();
  await button('Files').click();
  await page.setViewportSize({ width: 390, height: 760 });
  await button('Files').click();
  await fileButton('Home.md').click();
  await page.locator('#sidebar').waitFor({ state: 'detached' });
  await canvas.getByText('Home changes.').waitFor();
  const inView = () => titles.evaluate(list => {
    const tab = list.querySelector('[aria-selected=true]').getBoundingClientRect();
    const strip = list.getBoundingClientRect();
    return tab.left >= strip.left - 1 && tab.right <= strip.right + 1 && tab.right <= window.innerWidth;
  });
  assert.ok(await inView());
  assert.deepEqual(errors, []);
  console.log('PASS background conflicts protect drafts and the mobile sidebar returns to the editor');

  await page.setViewportSize({ width: 1100, height: 760 });
  await button('Files').click();
  const create = page.getByRole('dialog', { name: 'New Markdown file' });
  const name = create.getByRole('textbox', { name: 'File name' });
  await button('New Markdown file').click();
  await name.fill('Home');
  await page.keyboard.press('Enter');
  await create.getByText(/already exists/).first().waitFor();
  assert.equal(await readFile(home, 'utf8'), 'Home changes.');
  await name.fill('Projects/Budget');
  await button('Create file').click();
  await tab('Budget.md').waitFor();
  await fileButton('Budget.md').waitFor();
  const budget = join(vault, 'Projects', 'Budget.md');
  assert.equal(await readFile(budget, 'utf8'), '');
  assert.equal(await tab('Home.md').getAttribute('aria-selected'), 'false');
  await canvas.locator('p:focus').waitFor();
  console.log('PASS sidebar creates a focused tab in a subfolder without overwriting existing notes');

  await page.keyboard.type('/table');
  await page.getByText('Table', { exact: true }).first().waitFor();
  await page.keyboard.press('Enter');
  await canvas.getByRole('button', { name: 'Create Table' }).click();
  const cells = canvas.locator('td [contenteditable="true"]');
  for (const [i, value] of ['Project', 'Budget', 'A | B', '450'].entries()) {
    await cells.nth(i).click();
    await page.keyboard.type(value);
  }
  const tableText = '| Project | Budget |\n| --- | --- |\n| A \\| B | 450 |';
  await expectFile(tableText, budget);
  await page.reload();
  await canvas.locator('th').getByText('Budget', { exact: true }).waitFor();
  assert.equal(await cells.first().innerText(), 'A | B');
  await cells.nth(1).click();
  await page.keyboard.press('End');
  await page.keyboard.type('0');
  await expectFile(tableText.replace('450', '4500'), budget);
  await writeFile(budget, tableText.replace('--- | ---', ':--- | ---:').replace('450', '700'));
  await canvas.locator('td.has-text-align-right').getByText('700').waitFor({ timeout: 2200 });
  console.log('PASS /table insertion, escaped pipes, editing after reload and external alignment changes');

  await page.locator('.palette-trigger').click();
  await search.fill('new file');
  await palette.getByRole('option').filter({ hasText: 'New Markdown file' }).click();
  await name.fill('A new note.markdown');
  await page.keyboard.press('Enter');
  await tab('A new note.markdown').waitFor();
  await canvas.locator('p:focus').waitFor();
  await page.keyboard.type('From the palette.');
  await expectFile('From the palette.', join(vault, 'A new note.markdown'));
  await tab('Budget.md').click();
  await canvas.locator('td').getByText('700').waitFor();
  assert.deepEqual(errors, []);
  console.log('PASS command palette creates a named file in another tab with autosave');

  const folderName = page.getByRole('textbox', { name: 'Folder name' });
  for (const [source, parent, sibling, subfolder, otherTab] of [
    ['A new note.markdown', vault, 'Summary', 'Images', 'Budget.md'],
    ['Budget.md', join(vault, 'Projects'), 'Totals', 'Receipts', 'Summary.md'],
  ]) {
    if (await tab(otherTab).getAttribute('aria-selected') !== 'true') await tab(otherTab).click();
    await fileButton(source).click({ button: 'right' });
    await menuItem('New file').click();
    await name.fill(sibling);
    await page.keyboard.press('Enter');
    await tab(sibling + '.md').waitFor();
    await canvas.locator('p:focus').waitFor();
    assert.equal(await readFile(join(parent, sibling + '.md'), 'utf8'), '');

    await tab(otherTab).click();
    await tab(source).click({ button: 'right' });
    await menuItem('New folder').click();
    await folderName.fill(subfolder);
    await page.keyboard.press('Enter');
    await fileButton(subfolder).and(page.locator(':focus')).waitFor();
    assert.deepEqual(await readdir(join(parent, subfolder)), []);
    assert.equal(await tab(otherTab).getAttribute('aria-selected'), 'true');
  }
  console.log('PASS file and background tab menus create siblings at the workspace root and in nested folders');

  choice = join(dir, 'Empty');
  await mkdir(choice);
  await selectFolder();
  const newFolder = page.getByRole('dialog', { name: 'New folder' });
  await page.locator('.folder-empty').click({ button: 'right' });
  assert.equal(await page.title(), 'Whitman');
  await menuItem('New folder').waitFor();
  assert.equal(await menuItem('Delete').count(), 0);
  assert.equal(await menuItem('Rename').count(), 0);
  await menuItem('New folder').click();
  await folderName.and(page.locator(':focus')).waitFor();
  await newFolder.getByText('Create in “Empty”.').waitFor();
  await folderName.fill('Cancelled');
  await button('Cancel').click();
  assert.equal(existsSync(join(choice, 'Cancelled')), false);
  await page.locator('.folder-bar').getByText('Empty').click({ button: 'right' });
  await menuItem('New folder').click();
  await folderName.fill('Drafts');
  await page.keyboard.press('Enter');
  await fileButton('Drafts').and(page.locator(':focus')).waitFor();
  assert.deepEqual(await readdir(choice), ['Drafts']);
  assert.deepEqual(await readdir(join(choice, 'Drafts')), []);
  assert.equal(await titles.getByRole('tab').count(), 0);
  console.log('PASS workspace and empty-sidebar menus create a root folder without opening a document');

  const firstNote = page.locator('.no-document').getByRole('button', { name: 'New Markdown file' });
  await firstNote.click();
  await name.fill('Cancelled');
  await button('Cancel').click();
  assert.equal(existsSync(join(choice, 'Cancelled.md')), false);
  await firstNote.click();
  await name.fill('First');
  await page.keyboard.press('Enter');
  await tab('First.md').waitFor();
  await canvas.locator('p:focus').waitFor();
  assert.equal(await readFile(join(choice, 'First.md'), 'utf8'), '');
  await tab('First.md').press('Delete');
  await header.getByRole('button', { name: 'Search files and commands' }).click();
  await search.fill('First.md');
  await palette.getByRole('option').filter({ hasText: 'First.md' }).click();
  await tab('First.md').waitFor();
  assert.deepEqual(errors, []);
  console.log('PASS cancellation, empty folders and title search after closing the last tab');

  await fileButton('Drafts').click({ button: 'right' });
  await menuItem('New folder').click();
  await newFolder.getByText('Create in “Empty/Drafts”.').waitFor();
  await folderName.fill('../New');
  await button('Create folder').click();
  await newFolder.getByText(/without slashes/).first().waitFor();
  await folderName.fill('.hidden');
  await button('Create folder').click();
  await newFolder.getByText(/hidden in Files/).first().waitFor();
  await folderName.fill('Ideas');
  await button('Create folder').click();
  await fileButton('Ideas').and(page.locator(':focus')).waitFor();
  assert.deepEqual(await readdir(join(choice, 'Drafts', 'Ideas')), []);
  assert.equal(await fileButton('Drafts').getAttribute('aria-expanded'), 'true');
  await button('Folder options for Drafts/').click();
  await menuItem('New folder').click();
  await folderName.fill('Ideas');
  await page.keyboard.press('Enter');
  await newFolder.getByText(/already exists/).first().waitFor();
  await button('Cancel').click();
  await fileButton('Drafts').press('Escape');
  await page.locator('#sidebar').waitFor({ state: 'detached' });
  await button('Files').and(page.locator(':focus')).waitFor();
  await page.keyboard.press('ControlOrMeta+k');
  await search.fill('new folder');
  await palette.getByRole('option').filter({ hasText: 'New folder' }).click();
  await folderName.fill('Reference');
  await page.keyboard.press('Enter');
  await fileButton('Reference').and(page.locator(':focus')).waitFor();
  assert.deepEqual(await readdir(join(choice, 'Reference')), []);
  assert.equal(await tab('First.md').getAttribute('aria-selected'), 'true');
  assert.equal(await titles.getByRole('tab').count(), 1);
  console.log('PASS new folders expand their parent, reject invalid and duplicate names, and keep the current note open');

  const dailyTab = settingsDialog.getByRole('tab', { name: 'Daily notes' });
  const dailySwitch = settingsDialog.getByRole('switch', { name: 'Enable daily notes' });
  const dailyFolder = settingsDialog.getByLabel('Folder', { exact: true });
  const dateFormat = settingsDialog.getByRole('textbox', { name: 'Date format' });
  const todayCommand = palette.getByRole('option').filter({ hasText: "Today's daily note" });
  async function checkDailyOff() {
    await page.keyboard.press('ControlOrMeta+k');
    await palette.getByRole('option').filter({ hasText: 'New Markdown file' }).first().waitFor();
    assert.equal(await todayCommand.count(), 0);
    await page.keyboard.press('Escape');
    await palette.waitFor({ state: 'detached' });
  }
  await checkDailyOff();
  await page.keyboard.press('ControlOrMeta+,');
  await dailyTab.click();
  await checkScope('Daily notes', 'Only in Empty');
  assert.equal(await dailySwitch.isChecked(), false);
  await dailySwitch.click();
  assert.equal(await dateFormat.inputValue(), 'YYYY-MM-DD');
  assert.equal(await dailyFolder.inputValue(), '');
  await dailyFolder.fill('../Outside');
  await settingsDialog.getByRole('alert').waitFor();
  await dailyFolder.fill('Writing/Journal');
  await dateFormat.fill('YYYY-MM');
  await settingsDialog.getByRole('alert').waitFor();
  await dateFormat.fill('YYYY/MM/DD');
  await settingsDialog.getByText(dailyPath({ folder: 'Writing/Journal', format: 'YYYY/MM/DD' }), { exact: true }).waitFor();
  await button('Choose a date format').click();
  const format = 'YYYY/MM/YYYY-MM-DD-dddd';
  await menuItem(format).click();
  const daily = dailyPath({ folder: 'Writing/Journal', format });
  await settingsDialog.getByText(daily, { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await settingsDialog.waitFor({ state: 'detached' });
  assert.equal(existsSync(join(choice, 'Writing')), false);
  await page.reload();
  await tab('First.md').waitFor();
  console.log('PASS daily notes are opt-in with validated formats and a path preview that writes nothing');
  const todayTab = tab(daily.split('/').at(-1));
  async function openToday() {
    await page.keyboard.press('ControlOrMeta+k');
    await todayCommand.waitFor();
    assert.equal(await todayCommand.getAttribute('aria-selected'), 'true');
    await page.keyboard.press('Enter');
    await todayTab.waitFor();
  }
  await block.click();
  await openToday();
  await canvas.locator('p:focus').waitFor();
  await tab('First.md').hover();
  const background = target => target.evaluate(el => getComputedStyle(el).backgroundColor);
  assert.equal(await background(tab('First.md')), await background(todayTab));
  assert.equal(await titles.locator(':scope > span[data-orientation]').isVisible(), false);
  await page.keyboard.type('Today’s work.');
  await page.keyboard.press('ControlOrMeta+w');
  await todayTab.waitFor({ state: 'detached' });
  assert.equal(await readFile(join(choice, daily), 'utf8'), 'Today’s work.');
  await openToday();
  await canvas.getByText('Today’s work.').waitFor();
  await openToday();
  await palette.waitFor({ state: 'detached' });
  assert.equal(await titles.getByRole('tab').count(), 2);
  await todayTab.press('ControlOrMeta+w');
  await todayTab.waitFor({ state: 'detached' });
  console.log('PASS tab highlight, daily creation and reuse, and close shortcut in the editor and toolbar');

  // Opening a file shouldn't move it ahead of more recently edited notes.
  const history = Array.from({ length: 10 }, (_, i) => 'Drafts/Note ' + (i + 1) + '.md');
  for (const [i, path] of history.entries()) {
    await writeFile(join(choice, path), 'Earlier draft.');
    await utimes(join(choice, path), 1000 + i, 1000 + i);
  }
  await page.reload();
  await tab('First.md').waitFor();
  const optionLabels = palette.getByRole('option').locator('.commands-command-menu__item-label');
  const suggestions = async () => {
    await page.keyboard.press('ControlOrMeta+k');
    await search.waitFor();
    await palette.getByRole('option', { selected: true }).waitFor();
    return optionLabels.allTextContents();
  };
  const expectedRecent = ["Today's daily note", 'First.md', ...history.slice(-7).reverse(), 'Open folder'];
  assert.deepEqual((await suggestions()).slice(0, 10), expectedRecent);
  assert.equal(await todayCommand.getAttribute('aria-selected'), 'true');
  assert.equal(await palette.getByText(daily, { exact: true }).count(), 0);
  await search.fill('Note 1.md');
  await palette.getByRole('option').filter({ hasText: history[0] }).click();
  await canvas.getByText('Earlier draft.').waitFor();
  assert.deepEqual((await suggestions()).slice(0, 10), expectedRecent);
  await page.keyboard.press('Escape');
  await palette.waitFor({ state: 'detached' });
  const updatedListing = page.waitForResponse(async r => r.url().includes('/note-api/files?') &&
    r.request().method() === 'GET' && (await r.json()).recent?.[0] === history[0]);
  await writeFile(join(choice, history[0]), 'Edited elsewhere.');
  await updatedListing;
  await canvas.getByText('Edited elsewhere.').waitFor();
  assert.deepEqual((await suggestions()).slice(0, 4), ["Today's daily note", history[0], 'First.md', history[9]]);
  await page.keyboard.press('Escape');
  await palette.waitFor({ state: 'detached' });
  await button('Close Note 1.md').click();
  await tab('Note 1.md').waitFor({ state: 'detached' });
  console.log('PASS palette pins today once, orders edits across folders, ignores opens and finds older files');

  await page.keyboard.press('ControlOrMeta+,');
  await dailyTab.click();
  assert.equal(await dailyFolder.inputValue(), 'Writing/Journal');
  assert.equal(await dateFormat.inputValue(), format);
  await dailySwitch.click();
  await page.keyboard.press('Escape');
  await page.reload();
  await tab('First.md').waitFor();
  await checkDailyOff();
  assert.deepEqual((await suggestions()).slice(0, 3), [history[0], daily, 'First.md']);
  await page.keyboard.press('Escape');
  await palette.waitFor({ state: 'detached' });
  assert.equal(await readFile(join(choice, daily), 'utf8'), 'Today’s work.');
  console.log('PASS disabling daily notes survives reload and keeps existing files');

  const first = join(choice, 'First.md');
  const renamed = join(choice, 'Plan.md');
  await block.fill('Save this when renaming.');
  await fileButton('First.md').click({ button: 'right' });
  await menuItem('Rename').click();
  const renameField = page.getByRole('dialog', { name: 'Rename file' }).getByRole('textbox');
  await renameField.and(page.locator(':focus')).waitFor();
  assert.equal(await renameField.evaluate(input => input.value.slice(input.selectionStart, input.selectionEnd)), 'First');
  await page.keyboard.type('Plan');
  assert.equal(await renameField.inputValue(), 'Plan.md');
  await page.keyboard.press('Enter');
  await tab('Plan.md').waitFor();
  assert.equal(existsSync(first), false);
  assert.equal(await readFile(renamed, 'utf8'), 'Save this when renaming.');
  await button('Undo').click();
  await expectFile('', renamed);
  await block.fill('Moving to a folder.');
  await mkdir(join(choice, 'Archive'));
  await fileButton('Plan.md').dragTo(fileButton('Archive'));
  const moved = join(choice, 'Archive', 'Plan.md');
  await button('File options for Archive/Plan.md').waitFor();
  assert.equal(existsSync(renamed), false);
  await expectFile('Moving to a folder.', moved);
  await block.fill('Updated after moving.');
  await expectFile('Updated after moving.', moved);
  await fileButton('Plan.md').dragTo(page.locator('.folder-bar'));
  await button('File options for Plan.md').waitFor();
  assert.equal(existsSync(moved), false);
  await expectFile('Updated after moving.', renamed);
  console.log('PASS right-click rename, undo across a rename, drag into an empty folder and back to root');

  await button('File options for Plan.md').click();
  await menuItem('Delete').click();
  await button('Cancel').click();
  assert.equal(existsSync(renamed), true);
  await fileButton('Plan.md').press('Shift+F10');
  await menuItem('Delete').click();
  await button('Move to trash').click();
  await tab('Plan.md').waitFor({ state: 'detached' });
  assert.equal(existsSync(renamed), false);
  await page.locator('.file-snackbar').getByText('Undo').click();
  await tab('Plan.md').waitFor();
  await canvas.getByText('Updated after moving.').waitFor();
  assert.equal(await readFile(renamed, 'utf8'), 'Updated after moving.');
  assert.deepEqual(errors, []);
  console.log('PASS file menu keyboard access, cancelling deletion, trash and undo');

  await writeFile(join(choice, 'Second.md'), 'Background document.');
  await fileButton('Second.md').click();
  await canvas.getByText('Background document.').waitFor();
  await tab('Plan.md').click();
  await button('Files').click();
  await tab('Plan.md').click({ button: 'right' });
  await menuItem('New file').and(page.locator(':focus')).waitFor();
  await page.keyboard.press('Escape');
  await menuItem('Copy path').waitFor({ state: 'detached' });
  assert.equal(await palette.isVisible(), false);
  await tab('Second.md').click({ button: 'right' });
  await menuItem('Rename').click();
  await renameField.fill('Background');
  await button('Rename').click();
  await tab('Background.md').waitFor();
  assert.equal(await tab('Plan.md').getAttribute('aria-selected'), 'true');
  assert.equal(await readFile(join(choice, 'Background.md'), 'utf8'), 'Background document.');
  await tab('Background.md').click({ button: 'right' });
  await menuItem('Delete').click();
  await button('Move to trash').click();
  await tab('Background.md').waitFor({ state: 'detached' });
  assert.equal(existsSync(join(choice, 'Background.md')), false);
  assert.equal(await tab('Plan.md').getAttribute('aria-selected'), 'true');
  await canvas.getByText('Updated after moving.').waitFor();
  await button('Files').click();
  console.log('PASS background tab rename and trash work with the sidebar closed without switching documents');

  await fileButton('Plan.md').click({ button: 'right' });
  await menuItem('Rename').click();
  await renameField.fill('plan.md');
  await button('Rename').click();
  await tab('plan.md').waitFor();
  assert.ok((await readdir(choice)).includes('plan.md'));
  await fileButton('plan.md').click({ button: 'right' });
  await menuItem('Delete').click();
  await button('Move to trash').waitFor();
  await writeFile(join(choice, 'plan.md'), 'Changed during confirmation.');
  await button('Move to trash').click();
  await page.getByText(/Review the latest version/).first().waitFor();
  assert.equal(await readFile(join(choice, 'plan.md'), 'utf8'), 'Changed during confirmation.');
  assert.deepEqual(errors, []);
  console.log('PASS case-only rename and protection against changes during trash confirmation');

  choice = join(dir, 'Linked notes');
  await mkdir(join(choice, 'Work'), { recursive: true });
  await mkdir(join(choice, 'Other'));
  const indexFile = join(choice, 'Index.md');
  const webAddress = 'https://example.org/report.md?one=1&two=a%20b#part';
  const indexText = '[[Work/Cover#Last section|Jump]] · [[Cover]] · [Notes](Work/Field%20notes.md) · [[Draft]]' +
    ' · [**Website**](' + webAddress + ')\n\nWrite here.';
  await writeFile(indexFile, indexText);
  await writeFile(join(choice, 'Work', 'Cover.md'),
    Array.from({ length: 42 }, (_, i) => 'Detail ' + i).join('\n\n') + '\n\n## Last section\n\nDestination.');
  await writeFile(join(choice, 'Other', 'Cover.md'), 'The other cover.');
  await writeFile(join(choice, 'Work', 'Field notes.md'), '[Return](../Index.md)');
  await selectFolder();
  const link = name => canvas.getByRole('link', { name, exact: true });
  await page.evaluate(() => {
    window.opened = [];
    window.open = (...args) => window.opened.push(args);
  });
  const website = link('Website');
  await website.locator('strong').click();
  const opened = () => page.evaluate(() => window.opened);
  const expected = [webAddress, '_blank', 'noopener,noreferrer'];
  assert.deepEqual(await opened(), [expected]);
  await website.click({ modifiers: ['Alt'] });
  const preview = page.locator('.block-editor-link-control__preview a[href]');
  await preview.click();
  assert.deepEqual(await opened(), [expected, expected]);
  assert.equal(await titles.getByRole('tab').count(), 1);
  assert.equal(await readFile(indexFile, 'utf8'), indexText);
  await page.keyboard.press('Escape');
  console.log('PASS web links in content and Gutenberg previews open externally without changing the note');
  const beforePreview = puts;
  await button('Preview').click();
  await canvas.locator('.is-preview-mode').waitFor();
  assert.equal(await canvas.locator('[contenteditable="true"]').count(), 0);
  assert.deepEqual(await toolLabels(), ['Files']);
  await website.click({ modifiers: ['Shift'] });
  assert.deepEqual(await opened(), [expected, expected, expected]);
  await link('Jump').click();
  await canvas.locator('.is-preview-mode h2').waitFor();
  await page.waitForFunction(() => {
    const doc = document.querySelector('iframe[name="editor-canvas"]').contentDocument;
    return doc.querySelector('h2').getBoundingClientRect().top < doc.defaultView.innerHeight;
  });
  await tab('Index.md').click();
  await canvas.locator('.is-preview-mode a').first().waitFor();
  await button('Preview').click();
  await canvas.locator('p[contenteditable=true]').first().waitFor();
  assert.equal(puts, beforePreview);
  assert.deepEqual(errors, []);
  console.log('PASS read-only preview follows web links and jumps to note headings without saving');
  await link('Jump').click();
  await canvas.locator('h2.is-selected').waitFor();
  await page.waitForFunction(() => {
    const doc = document.querySelector('iframe[name="editor-canvas"]').contentDocument;
    return doc.querySelector('h2').getBoundingClientRect().top < doc.defaultView.innerHeight;
  });
  await tab('Index.md').click();
  await link('Cover').click();
  await page.getByRole('dialog', { name: 'Choose a linked note' }).getByRole('button', { name: 'Other/Cover.md' }).click();
  await canvas.getByText('The other cover.').waitFor();
  await tab('Index.md').click();
  await link('Notes').click();
  await link('Return').click();
  await link('Draft').click();
  assert.equal(await name.inputValue(), 'Draft.md');
  await button('Cancel').click();
  assert.equal(existsSync(join(choice, 'Draft.md')), false);
  await link('Draft').click();
  await button('Create file').click();
  await tab('Draft.md').waitFor();
  assert.equal(await readFile(join(choice, 'Draft.md'), 'utf8'), '');
  assert.equal(await readFile(indexFile, 'utf8'), indexText);
  await tab('Index.md').click();
  await link('Draft').click();
  assert.equal(await titles.getByRole('tab').count(), 5);
  assert.deepEqual(await opened(), [expected, expected, expected]);
  await canvas.locator('p[data-empty="true"]').first().waitFor();
  console.log('PASS wiki aliases, heading navigation, duplicate names, relative links, missing-note creation and tab reuse');

  await tab('Index.md').click();
  await paragraphs.nth(1).click();
  await page.keyboard.press('End');
  await page.keyboard.type(' [[Cov');
  await page.getByRole('option').filter({ hasText: 'Other/Cover.md' }).click();
  await page.keyboard.type(' then [[Field notes|observations]].');
  await expectFile(indexText + ' [[Other/Cover]] then [[Field notes|observations]].', indexFile);
  await link('observations').click();
  await link('Return').click();
  await page.reload();
  await link('observations').waitFor();
  await tab('Draft.md').click();
  await block.click();
  await page.keyboard.type('My label');
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+End');
  await page.keyboard.press('ControlOrMeta+k');
  await page.getByPlaceholder('Search or type URL').fill('Field');
  await page.getByRole('option').filter({ hasText: 'Work/Field notes.md' }).click();
  await expectFile('[My label](./Work/Field%20notes.md)', join(choice, 'Draft.md'));
  await link('My label').click();
  await link('Return').waitFor();
  assert.deepEqual(errors, []);
  console.log('PASS [[ completion, typing aliases, reload and the native link tool with selected text');

  choice = join(dir, 'Folder actions');
  await mkdir(join(choice, 'Source', 'Nested'), { recursive: true });
  await mkdir(join(choice, 'Archive'));
  const comment = '<!--\n  Review <em>this</em> & check *that*\n-->';
  const sample = comment + '\n\n- [x] Read it\n- [ ] Revise it\n\nFirst draft.';
  await writeFile(join(choice, 'Source', 'A.md'), sample);
  await writeFile(join(choice, 'Source', 'Nested', 'B.md'), 'Draft B');
  await writeFile(join(choice, 'Source', '.hidden'), 'Secret');
  await writeFile(join(choice, 'Source', 'asset.txt'), 'Asset');
  await selectFolder();
  const muted = canvas.locator('p.whitman-comment');
  await muted.waitFor();
  assert.equal(await muted.innerText(), comment);
  assert.equal(await muted.locator('em').count(), 0);
  const color = item => item.evaluate(node => getComputedStyle(node).color);
  assert.notEqual(await color(muted), await color(paragraphs.last()));
  await paragraphs.last().fill('Revised.');
  await button('Preview').click();
  await canvas.locator('.is-preview-mode').waitFor();
  await canvas.getByText('Revised.').waitFor();
  assert.equal(await canvas.getByRole('checkbox').first().isDisabled(), true);
  assert.equal(await muted.innerText(), comment);
  await expectFile(sample.replace('First draft.', 'Revised.'), join(choice, 'Source', 'A.md'));
  await button('Preview').click();
  await button('Undo').click();
  await expectFile(sample, join(choice, 'Source', 'A.md'));
  console.log('PASS muted literal HTML comments, read-only tasks, pending saves and undo across preview');

  await fileButton('Nested').click({ button: 'right' });
  await menuItem('New file').click();
  await create.getByText(/Source\/Nested/).waitFor();
  assert.equal(await name.inputValue(), '');
  await name.fill('B');
  await button('Create file').click();
  await create.getByText(/already exists/).first().waitFor();
  await name.fill('New idea');
  await page.keyboard.press('Enter');
  await tab('New idea.md').waitFor();
  await canvas.locator('p:focus').waitFor();
  await page.keyboard.type('A nested note.');
  await expectFile('A nested note.', join(choice, 'Source', 'Nested', 'New idea.md'));
  assert.equal(existsSync(join(choice, 'New idea.md')), false);
  assert.equal(await readFile(join(choice, 'Source', 'Nested', 'B.md'), 'utf8'), 'Draft B');
  await button('Close New idea.md').click();
  await muted.waitFor();
  console.log('PASS New file in a collapsed subfolder creates a focused tab without overwriting existing notes');

  await fileButton('B.md').click();
  await block.fill('Pending edit.');
  await fileButton('Source').click({ button: 'right' });
  const menu = page.getByRole('menu', { name: 'Folder options for Source/' });
  await menu.waitFor();
  assert.ok(await menu.evaluate(node => {
    const first = node.querySelector('[role=menuitem]').getBoundingClientRect();
    const bounds = node.getBoundingClientRect();
    return first.top > bounds.top && first.left > bounds.left;
  }));
  await menuItem('Rename').click();
  assert.equal(await folderName.inputValue(), 'Source');
  await folderName.fill('Archive');
  await button('Rename').click();
  await page.getByRole('dialog', { name: 'Rename folder' }).getByText(/That name already exists/).first().waitFor();
  await folderName.fill('Writing');
  await button('Rename').click();
  await fileButton('Writing').waitFor();
  assert.equal(await readFile(join(choice, 'Writing', 'Nested', 'B.md'), 'utf8'), 'Pending edit.');
  await fileButton('Writing').dragTo(fileButton('Archive'));
  await button('Folder options for Archive/Writing/').waitFor();
  const renamedDir = join(choice, 'Archive', 'Writing');
  await button('Undo').click();
  await expectFile('Draft B', join(renamedDir, 'Nested', 'B.md'));
  await tab('A.md').click();
  await muted.waitFor();
  await paragraphs.last().fill('Moved.');
  const movedText = sample.replace('First draft.', 'Moved.');
  await expectFile(movedText, join(renamedDir, 'A.md'));
  assert.equal(existsSync(join(choice, 'Source')), false);
  assert.equal(existsSync(join(choice, 'Writing')), false);
  console.log('PASS folder menus, rename collisions and moving nested open tabs with their history');

  await fileButton('Writing').click({ button: 'right' });
  await menuItem('Delete').click();
  await page.getByText(/including hidden and non-Markdown files/).waitFor();
  await button('Move to trash').click();
  await tab('A.md').waitFor({ state: 'detached' });
  assert.equal(await tab('B.md').count(), 0);
  assert.equal(existsSync(renamedDir), false);
  await page.locator('.file-snackbar').getByText('Undo').click();
  await tab('B.md').waitFor();
  await muted.waitFor();
  assert.equal(await tab('A.md').getAttribute('aria-selected'), 'true');
  assert.equal(await readFile(join(renamedDir, 'A.md'), 'utf8'), movedText);
  assert.equal(await readFile(join(renamedDir, '.hidden'), 'utf8'), 'Secret');
  assert.equal(await readFile(join(renamedDir, 'asset.txt'), 'utf8'), 'Asset');
  await fileButton('Writing').dragTo(page.locator('.folder-bar'));
  await button('Folder options for Writing/').waitFor();
  assert.equal(existsSync(renamedDir), false);
  assert.deepEqual(errors, []);
  console.log('PASS trash and restore entire folders, reopen affected tabs and drag folders back to root');

  // Exercise the Mac switcher with two empty workspaces, without opening a native picker.
  await page.addInitScript(() => {
    const timers = new Map();
    const originalInterval = window.setInterval;
    const cancel = window.clearInterval;
    window.setInterval = (fn, delay, ...rest) => {
      if (![5, 15, 30, 60].includes(delay / 60000)) return originalInterval(fn, delay, ...rest);
      timers.set(delay, fn);
      return delay;
    };
    window.clearInterval = id => { if (!timers.delete(id)) cancel(id); };
    window.git = { timers, calls: [], ready: false, settings: { minutes: 0 } };
    window.isTauri = true;
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
    window.__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      async invoke(command, { folder, action } = {}) {
        if (command === 'workspaces') return {
          main: 'Notes', folders: ['Notes', 'Writing'].map(id => ({ id, root: '/test/' + id })),
        };
        if (command === 'list_folder') return { id: folder, name: folder, files: [], directories: [] };
        if (command === 'git_backup') {
          const git = window.git;
          git.calls.push({ folder, ...action });
          if (!git.ready) throw { message: 'No Git remote found. Add a remote and push this branch with an upstream, then check again.' };
          if (action.op === 'inspect') return {
            settings: git.settings, repo: { root: '/Users/writer/Documents/' + folder, remote: 'origin', branch: 'main',
              remoteBranch: 'main', destination: 'github.com/writer/notes.git', target: 'checked' },
          };
          if (action.op === 'configure') {
            if (git.offline && action.minutes) throw { message: 'Couldn’t reach the remote branch.' };
            git.settings = { ...git.settings, minutes: action.minutes, target: action.target };
            return { settings: git.settings };
          }
          if (action.op === 'run') {
            git.settings = { ...git.settings, lastPush: Math.floor(Date.now() / 1000) };
            return { settings: git.settings, message: 'Git backup complete.' };
          }
        }
      },
    };
  });
  await page.reload();
  const switcher = page.getByRole('menu', { name: 'Workspaces', exact: true });
  for (const name of ['Notes', 'Writing']) {
    await button('Switch workspace, ' + name).click();
    await switcher.waitFor();
    assert.equal(await switcher.getByRole('menuitemradio').count(), 2);
    assert.deepEqual(await switcher.getByRole('menuitem').allTextContents(), ['Manage workspaces…']);
    assert.equal(await button('Close sidebar').count(), 0);
    if (name === 'Notes') await switcher.getByRole('menuitemradio', { name: 'Writing' }).click();
  }
  await menuItem('Manage workspaces…').click();
  await settingsDialog.getByRole('button', { name: 'Open folder…' }).waitFor();
  const gitTab = settingsTabs.getByRole('tab', { name: 'Git backups' });
  const autoBackup = settingsDialog.getByRole('switch', { name: 'Automatic backups' });
  const backUpNow = settingsDialog.getByRole('button', { name: 'Back up now' });
  await dailyTab.click();
  await checkScope('Daily notes', 'Only in Writing');
  await dailyTab.press('ArrowDown');
  await checkScope('Git backups', 'Only in Writing');
  await settingsDialog.getByText(/No Git remote found/).waitFor();
  assert.ok(await autoBackup.isDisabled());
  assert.ok(await backUpNow.isDisabled());
  await page.evaluate(() => { window.git.ready = true; window.git.offline = true; });
  await button('Check again').click();
  await settingsDialog.getByText('main → origin/main').waitFor();
  await autoBackup.click();
  await settingsDialog.getByText(/Couldn’t reach/).waitFor();
  assert.equal(await autoBackup.isChecked(), false);
  assert.equal(await page.evaluate(() => window.git.timers.size), 0);
  await page.evaluate(() => { window.git.offline = false; });
  await autoBackup.click();
  const interval = settingsDialog.getByRole('combobox', { name: 'Backup interval' });
  await interval.waitFor();
  assert.equal(await interval.innerText(), 'Every 15 minutes');
  await interval.click();
  await page.getByRole('option', { name: 'Every 30 minutes' }).click();
  await backUpNow.click();
  await settingsDialog.getByText('Git backup complete.').waitFor();
  await closeSettings();
  assert.deepEqual(await page.evaluate(() => [...window.git.timers.keys()]), [1800000]);
  await page.evaluate(() => window.git.timers.get(1800000)());
  await button('Search files and commands').click();
  await search.fill('Back up now');
  await palette.getByRole('option').filter({ hasText: 'Back up now' }).click();
  await page.waitForFunction(() => window.git.calls.filter(call => call.op === 'run').length === 3);
  assert.deepEqual(await page.evaluate(() => window.git.calls.filter(call => call.op === 'run')),
    [true, false, true].map(manual => ({ folder: 'Writing', op: 'run', manual, target: 'checked' })));
  await button('Switch workspace, Writing').click();
  await menuItem('Manage workspaces…').click();
  await gitTab.click();
  await interval.waitFor();
  assert.equal(await interval.innerText(), 'Every 30 minutes');
  await autoBackup.click();
  await interval.waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => window.git.timers.size), 0);
  await settingsTabs.getByRole('tab', { name: 'Workspaces' }).click();
  console.log('PASS Git setup checks, interval changes, automatic and manual backup, palette and disabling the timer');
  await button('Workspace options for Writing').click();
  await menuItem('Set as main workspace').waitFor();
  await menuItem('Forget workspace…').waitFor();
  await menuItem('New folder…').click();
  await newFolder.getByText('Create in “Writing”.').waitFor();
  assert.deepEqual(errors, []);
  console.log('PASS Mac workspace picker only switches workspaces or opens management in Settings');
} finally {
  await browser?.close();
  await server?.close();
  await rm(dir, { recursive: true, force: true });
}
