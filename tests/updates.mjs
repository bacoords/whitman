import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { editorConfig } from '../vite.config.mjs';
import pkg from '../package.json' with { type: 'json' };

// Exercise the Mac UI without calling GitHub, installing software or touching real notes.
const port = 14179;
const server = await createServer({ configFile: false, ...editorConfig({ port, directory: 'tests' }) });
let browser;
try {
  await server.listen();
  const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  browser = await chromium.launch({ executablePath:
    !existsSync(chromium.executablePath()) && existsSync(chrome) ? chrome : undefined });
  const page = await browser.newPage();
  page.setDefaultTimeout(9000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    const listeners = [];
    const app = window.demo = { checks: 0, events: [], text: 'First line', release: {
      version: '9.0.0', notes: 'Update notes <b>in plain text</b>',
    } };
    window.isTauri = true;
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
    window.__TAURI_INTERNALS__ = {
      transformCallback: fn => listeners.push(fn) - 1,
      async invoke(command, { event, handler, action, folder, version } = {}) {
        if (command === 'plugin:event|listen' && event === 'app-action') {
          app.menu = () => listeners[handler]({ payload: 'updates' });
        }
        if (command === 'workspaces') return { main: 'Work', folders:
          ['Work', 'Home'].map(id => ({ id, root: '/example/' + id })) };
        if (command === 'list_folder') return { id: folder, name: folder, files: ['Test.md'], directories: [] };
        if (command === 'git_backup') return { settings: { minutes: 0 } };
        if (command === 'remember') app.events.push('save session ' + folder);
        if (command === 'note') {
          if (action.op === 'save') {
            if (app.failSave) throw { message: 'Simulated save failure.' };
            app.text = action.text;
            app.events.push('saved');
          }
          return { text: app.text, revision: app.text };
        }
        if (command === 'check_update') {
          app.checks++;
          if (app.offline) throw { message: 'Unable to check while offline.' };
          return app.release;
        }
        if (command === 'install_update') {
          app.events.push('install ' + version);
          throw { message: 'Could not verify this update.' };
        }
      },
    };
  });
  await page.goto('http://127.0.0.1:' + port);
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  const view = page.getByRole('button', { name: 'View update' });
  const install = settings.getByRole('button', { name: 'Install and Restart' });
  const check = settings.getByRole('button', { name: 'Check for updates' });
  const auto = settings.getByRole('switch', { name: 'Automatically check for updates' });
  const menu = () => page.evaluate(() => window.demo.menu());
  const note = page.frameLocator('iframe[name="editor-canvas"]').locator('p').first();
  await note.waitFor({ timeout: 20000 });
  await view.click();
  await settings.getByRole('tab', { name: 'Updates', selected: true }).waitFor();
  await settings.getByText('Update notes <b>in plain text</b>', { exact: true }).waitFor();
  assert.equal(await auto.isChecked(), true);
  await settings.getByRole('button', { name: 'Later' }).click();
  await settings.waitFor({ state: 'hidden' });
  assert.equal(await view.count(), 0);
  await page.reload();
  await note.waitFor();
  assert.equal(await page.evaluate(() => window.demo.checks), 0);
  assert.equal(await view.count(), 0);
  await menu();
  await install.waitFor();
  assert.equal(await page.evaluate(() => window.demo.checks), 1);
  await auto.click();
  await page.evaluate(() => { window.demo.offline = true; });
  await check.click();
  await settings.getByText('Unable to check while offline.').waitFor();
  await page.evaluate(() => { window.demo.offline = false; window.demo.release = null; });
  await check.click();
  await settings.getByText('Whitman is up to date.').waitFor();
  await page.evaluate(version => {
    localStorage.setItem('whitman:resume-after-update', JSON.stringify({ id: 'Home', version }));
    const prefs = JSON.parse(localStorage.getItem('whitman:updates'));
    localStorage.setItem('whitman:updates', JSON.stringify({ ...prefs, attempted: 0 }));
  }, pkg.version);
  await page.reload();
  await note.waitFor();
  await page.getByRole('button', { name: 'Switch workspace, Home' }).waitFor();
  assert.equal(await page.evaluate(() => window.demo.checks), 0);
  await page.evaluate(() => { window.demo.failSave = true; });
  await note.click();
  await page.keyboard.type('Draft ');
  await menu();
  assert.equal(await auto.isChecked(), false);
  await install.click();
  await page.locator('span').filter({ hasText: /Resolve the unsaved changes/ }).first().waitFor();
  assert.equal(await page.evaluate(() => window.demo.events.some(e => e.startsWith('install'))), false);
  await page.evaluate(() => { window.demo.failSave = false; });
  await menu();
  await install.click();
  await page.locator('span').filter({ hasText: 'Could not verify this update.' }).first().waitFor();
  assert.deepEqual(await page.evaluate(() => window.demo.events.slice(-3)), ['saved', 'save session Home', 'install 9.0.0']);
  assert.equal(await page.evaluate(() => localStorage.getItem('whitman:resume-after-update')), null);
  await page.reload();
  await page.getByRole('button', { name: 'Switch workspace, Work' }).waitFor();
  assert.deepEqual(errors, []);
  console.log('PASS update checks, opt-out, manual checks, deferral, failure handling, saving and workspace restoration');
} finally {
  await browser?.close();
  await server.close();
}
