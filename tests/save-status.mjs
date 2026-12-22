import assert from 'node:assert/strict';
import { webkit } from 'playwright';
import { createServer } from 'vite';
import { editorConfig } from '../vite.config.mjs';

// Real WebKit and editor, with an isolated Mac bridge. Git behavior is tested
// against local repositories in src-tauri/src/backup/tests.rs.
const port = 14181;
const server = await createServer({ configFile: false, ...editorConfig({ port, directory: 'tests' }) });
let browser;
try {
  await server.listen();
  browser = await webkit.launch();
  const page = await browser.newPage({ viewport: { width: 1100, height: 735 } });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    const settings = { minutes: 15, target: 'field', lastPush: Math.floor(Date.now() / 1000) };
    const repo = { root: '/Documents/Field Notes', branch: 'main', remote: 'origin', remoteBranch: 'main',
      target: 'field', destination: 'github.com:writer/field-notes.git' };
    const changes = [{ path: 'Harbor.md', kind: 'modified' }, { path: 'Routes/Ferry.md', kind: 'added' },
      { path: 'Archive.md', kind: 'deleted', missing: true }];
    const demo = window.demo = { changes, settings, repo, saves: [], checks: 0, runs: 0,
      text: '# The morning ferry\n\nA cool morning on the water.', links: [] };
    window.isTauri = true;
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
    window.__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      async invoke(command, { action, url } = {}) {
        if (command === 'workspaces') return { main: 'field', folders: [
          { id: 'field', root: repo.root, backup: settings, session: { active: 'Harbor.md', paths: ['Harbor.md'], sidebar: true } },
        ] };
        if (command === 'list_folder') return { id: 'field', name: 'Field Notes', files:
          ['Harbor.md', 'Routes/Ferry.md', ...Array.from({length: 40}, (_, i) => 'Journal ' + (i+1) + '.md')], directories: ['Routes/'] };
        if (command === 'git_backup') {
          if (action.op === 'inspect') {
            if (demo.localOnly) return {settings:{minutes:0},setup:'This workspace isn’t in a Git repository.'};
            if (action.remote) demo.checks++;
            return structuredClone({ settings, repo, changes: demo.changes, issue: demo.issue,
              warning: action.remote ? demo.warning : undefined });
          }
          if (action.op === 'run') {
            demo.runs++;
            demo.changes = [];
            return { settings, message: 'Git backup complete.' };
          }
        }
        if (command === 'open_web_link') demo.links.push(url);
        if (command === 'note') {
          if (action.op === 'save') demo.saves.push(action.text);
          const text = action.path === 'Harbor.md' ? demo.text : 'The ferry route.';
          return { text, revision: text };
        }
      },
    };
  });
  await page.goto('http://127.0.0.1:' + port);
  const cloud = page.getByRole('button', { name: 'Save status', exact: true });
  const panel = page.locator('.save-details');
  const button = name => panel.getByRole('button', { name, exact: true });
  const item = name => page.getByRole('menuitem', { name, exact: true });
  const options = button('Git backup options');
  const badge = page.locator('.save-cloud[data-attention]');
  const paragraph = page.frameLocator('iframe[name="editor-canvas"]').locator('p').first();
  const focus = () => page.evaluate(() => window.dispatchEvent(new Event('focus')));
  const shot = async name => {
    if (process.env.WHITMAN_SCREENSHOTS) {
      await page.waitForTimeout(300);
      await page.screenshot({ path: process.env.WHITMAN_SCREENSHOTS + '/' + name + '.png' });
    }
  };
  await paragraph.waitFor({timeout:20000});
  assert.equal(await page.locator('header').getByText('Saved to disk').count(), 0);
  assert.equal(await cloud.getAttribute('aria-expanded'), 'false');
  assert.equal(await badge.count(), 0);
  await shot('toolbar');
  await cloud.click();
  await panel.getByText('Saved', {exact:true}).waitFor();
  await panel.getByText('3 changes to back up').waitFor();
  assert.ok(await button('Deleted Archive.md').isDisabled());
  assert.equal(await panel.locator('.changed-notes svg').count(), 0);
  assert.equal(await panel.getByText('Back up now').count(), 0);
  await shot('changes');
  await options.click();
  await item('View on GitHub').click();
  assert.deepEqual(await page.evaluate(() => demo.links), ['https://github.com/writer/field-notes']);
  await options.click();
  await item('Backup settings').click();
  await page.getByRole('dialog').getByRole('tab', { name: 'Git backups', selected: true }).waitFor();
  await page.keyboard.press('Escape');
  await panel.waitFor({state:'hidden'});
  await cloud.click();
  await button('Added Routes/Ferry.md').click();
  await panel.waitFor({state:'hidden'});
  await page.frameLocator('iframe[name="editor-canvas"]').getByText('The ferry route.').waitFor();
  await cloud.click();
  await button('Modified Harbor.md').click();
  await page.frameLocator('iframe[name="editor-canvas"]').getByText('A cool morning').waitFor();
  assert.equal(await page.evaluate(() => demo.checks), 0);
  await cloud.click();
  await options.click();
  await item('Check again').click();
  await page.waitForFunction(() => demo.checks === 1);
  await options.click();
  await item('Back up now').click();
  await panel.getByText(/Last backup/).waitFor();
  assert.equal(await page.evaluate(() => demo.runs), 1);
  await page.keyboard.press('Escape');
  await panel.waitFor({state:'hidden'});
  console.log('PASS cloud separates local and Git status, links changed notes and keeps all backup actions in the menu');

  await page.evaluate(() => { demo.localOnly = true; });
  await focus();
  await cloud.click();
  await panel.locator('.git-status').waitFor({state:'detached'});
  await panel.getByText('Local').waitFor();
  await shot('local');
  await page.evaluate(() => {
    demo.localOnly = false;
    demo.changes = [{path:'Daily Notes/2026/12/2026-12-21-Monday.md',kind:'modified'}];
  });
  await focus();
  await panel.getByText('1 change to back up').waitFor();
  assert.equal(await panel.locator('.changed-notes').innerText(), '2026-12-21-Monday.md');
  await shot('single');
  await options.click();
  await item('Back up now').waitFor();
  await shot('options');
  await page.keyboard.press('Escape');
  await options.waitFor();
  await page.evaluate(() => {
    demo.changes = Array.from({length:30}, (_, i) => ({path:'Drafts/' + i + '/Notes.md',kind:'modified'}));
  });
  await focus();
  await panel.getByText('30 changes to back up').waitFor();
  assert.match(await button('Modified Drafts/0/Notes.md').innerText(), /Drafts\/0/);
  assert.equal(await badge.count(), 0);
  const list = panel.locator('.changed-notes');
  assert.ok(await list.evaluate(el => {el.scrollTop = el.scrollHeight; return el.scrollTop > 0;}));
  await cloud.click();
  await panel.waitFor({state:'hidden'});
  console.log('PASS local-only folders, compact filenames, duplicate paths, keyboard dismissal and scrollable lists');

  const raw = '# The morning ferry\n\n<<<<<<< HEAD\nOur draft.\n=======\nTheir draft.\n>>>>>>> origin/main';
  await page.evaluate(raw => {
    demo.text = raw;
    demo.changes = [{path:'Harbor.md',kind:'conflict'}];
    demo.issue = 'Resolve the conflicting notes in Git. Whitman will check again when the files change.';
  }, raw);
  await focus();
  await badge.waitFor();
  assert.equal(await cloud.getAttribute('aria-expanded'), 'false');
  await shot('badge');
  await page.getByRole('button', {name:'Files', exact:true}).click();
  await page.locator('#sidebar').waitFor({state:'hidden'});
  await cloud.click();
  await button('Conflict Harbor.md').waitFor();
  await options.click();
  assert.ok(await item('Back up now').isDisabled());
  await page.keyboard.press('Escape');
  await page.locator('.git-source').waitFor();
  assert.equal(await page.locator('.git-source').textContent(), raw);
  assert.equal(await page.locator('iframe[name="editor-canvas"]').count(), 0);
  await page.emulateMedia({ colorScheme:'dark' });
  await page.locator('html[data-theme=dark]').waitFor();
  assert.equal(await cloud.evaluate(el => {
    const [r, g, b] = getComputedStyle(el, '::after').backgroundColor.match(/\d+/g).map(Number);
    return r > 2 * g && r > 2 * b;
  }), true);
  await shot('conflict');
  await cloud.click();
  await page.evaluate(() => { demo.text = 'Clean on disk, still unmerged.'; });
  await focus();
  await page.getByText('Clean on disk, still unmerged.').waitFor();
  assert.equal(await cloud.getAttribute('aria-expanded'), 'false');
  await page.evaluate(() => { demo.text = 'Resolved.'; demo.issue = null; demo.changes = []; });
  await focus();
  await paragraph.waitFor();
  assert.equal(await paragraph.textContent(), 'Resolved.');
  await badge.waitFor({state:'detached'});
  console.log('PASS conflicts badge the cloud with Files closed and protect notes until the index is clear');

  await paragraph.fill('Unsaved draft.');
  await page.evaluate(raw => { demo.text = raw; }, raw);
  await focus();
  await page.getByText(/Your unsaved draft is read-only/).waitFor();
  await page.waitForTimeout(650);
  assert.equal(await paragraph.textContent(), 'Unsaved draft.');
  assert.equal(await paragraph.evaluate(el => el.isContentEditable), false);
  assert.deepEqual(await page.evaluate(() => demo.saves), []);
  await page.evaluate(() => { demo.text = 'Final disk version.'; });
  await focus();
  await page.getByText('Autosave paused').waitFor();
  assert.equal(await paragraph.textContent(), 'Unsaved draft.');
  await page.getByRole('button', { name: 'Reload disk version' }).click();
  await page.getByRole('button', { name: 'Discard draft and reload' }).click();
  await page.frameLocator('iframe[name="editor-canvas"]').getByText('Final disk version.').waitFor();
  assert.deepEqual(await page.evaluate(() => demo.saves), []);
  await cloud.click();
  await page.evaluate(() => { demo.warning = 'The remote branch changed. Review incoming changes in Git.'; });
  await options.click();
  await item('Check again').click();
  await badge.waitFor();
  await focus();
  await panel.getByText(/Review incoming changes/).waitFor();
  await page.evaluate(() => { demo.warning = null; });
  await options.click();
  await item('Check again').click();
  await badge.waitFor({state:'detached'});
  await panel.getByText(/Last backup/).waitFor();
  assert.equal(await page.evaluate(() => demo.runs), 1);
  assert.deepEqual(errors, []);
  console.log('PASS draft survives external resolution and checking remote changes leaves local files alone');
} finally {
  await browser?.close();
  await server.close();
}
