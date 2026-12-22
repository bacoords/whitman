import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { webkit } from 'playwright';
import { createServer } from 'vite';
import { editorConfig } from '../vite.config.mjs';

// WebKit can report a valid text range even when Gutenberg makes the
// highlight transparent. Check the painted paragraph in the editor iframe.
const dir = await mkdtemp(join(tmpdir(), 'whitman-selection-'));
const port = 14180;
const file = join(dir, 'Selection.md');
const text = 'Select the morning light on the water.';
let server, browser;
try {
  await writeFile(file, '# A walk by the lake\n\n' + text);
  server = await createServer({ configFile: false, ...editorConfig({ port, file, directory: null }) });
  await server.listen();
  browser = await webkit.launch();
  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:' + port);
  const paragraph = page.frameLocator('iframe[name="editor-canvas"]').locator('p').first();
  for (const scheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.locator('html[data-theme="' + scheme + '"]').waitFor();
    await paragraph.click();
    await paragraph.selectText();
    assert.equal(await paragraph.evaluate(() => getSelection().toString()), text);

    // Compare the start of the selected line with the empty space to its
    // right. A visible highlight covers far more pixels than the letters.
    const shot = await paragraph.screenshot({ scale: 'css' });
    const coverage = await page.evaluate(async png => {
      const image = new Image();
      image.src = 'data:image/png;base64,' + png;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, 0, 0);
      const background = ctx.getImageData(image.width - 1, 0, 1, 1).data;
      const line = ctx.getImageData(0, 0, 100, image.height).data;
      let changed = 0;
      for (let i = 0; i < line.length; i += 4) {
        if ([0, 1, 2].some(c => Math.abs(line[i + c] - background[c]) > 20)) changed++;
      }
      return changed / (line.length / 4);
    }, shot.toString('base64'));
    assert.ok(coverage > 0.5, `Invisible WebKit selection in ${scheme} mode (${coverage})`);
  }
  console.log('PASS selected text is visible in WebKit in light and dark mode');
} finally {
  await browser?.close();
  await server?.close();
  await rm(dir, { recursive: true, force: true });
}
