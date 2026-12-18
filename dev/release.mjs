// Prepare the Mac download and the static manifest consumed by Tauri.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const tag = process.env.GITHUB_REF_NAME;
assert.match(version, /^\d+\.\d+\.\d+$/);
assert.equal(tag, 'v' + version, 'The tag must match the app version');
const dir = process.env.WHITMAN_RELEASE_DIR;
const cmd = (bin, args) => execFileSync(bin, args, { cwd: dir, encoding: 'utf8' }).trim();
const bundle = 'Whitman.app';
const archive = bundle + '.tar.gz';
const zip = 'Whitman-' + version + '-macOS-arm64.zip';
const signature = readFileSync(join(dir, archive + '.sig'), 'utf8').trim();
assert.ok(signature);
assert.equal(cmd('lipo', ['-archs', bundle + '/Contents/MacOS/whitman']), 'arm64');
assert.equal(cmd('/usr/libexec/PlistBuddy', ['-c', 'Print CFBundleShortVersionString', bundle + '/Contents/Info.plist']), version);
cmd('codesign', ['--verify', '--strict', '--deep', bundle]);
cmd('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', bundle, zip]);

const notes = process.env.RELEASE_NOTES?.trim() || 'Whitman ' + version + ' is available for Mac.';
const manifest = {
  version, notes, pub_date: new Date().toISOString(),
  platforms: {
    'darwin-aarch64': {
      signature,
      url: 'https://github.com/bacoords/whitman/releases/download/' + tag + '/' + archive,
    },
  },
};
writeFileSync(join(dir, 'latest.json'), JSON.stringify(manifest, null, 2) + '\n');
writeFileSync(join(dir, 'SHA256SUMS.txt'), [zip, archive, archive + '.sig', 'latest.json'].map(file =>
  createHash('sha256').update(readFileSync(join(dir, file))).digest('hex') + '  ' + file + '\n'
).join(''));
writeFileSync(join(dir, 'release.md'), `> [!WARNING]
> Whitman is experimental and saves directly to your Markdown files. Keep a separate backup of your notes.

## What’s new

${notes}

## Install

Download **${zip}** for Apple silicon Macs running macOS 14 or later. Quit Whitman, unzip the download and move **Whitman.app** to Applications. The other files are for the in-app updater and verification.

If your copy has **Whitman → Check for Updates…**, you can install from there. Earlier versions need a manual install.

The app is ad hoc signed and hasn’t been notarized by Apple. macOS may block it from opening. [Build from source](https://github.com/bacoords/whitman/blob/${tag}/README.md#development).
`);
