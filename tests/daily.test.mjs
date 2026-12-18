import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dailyPath, dailySettings } from '../src/settings/daily.mjs';

const local = new Date(2026, 1, 6, 23, 59);
const path = (format, folder = '') => dailyPath({ format, folder }, local);

test('new workspaces start with daily notes off, with a plain local date at the root', () => {
  const options = dailySettings({ name: 'Writing', files: [] });
  assert.equal(options.enabled, false);
  assert.equal(dailyPath(options, local), '2026-02-06.md');
  assert.equal(dailyPath(options, new Date(2027, 0, 1, 0, 1)), '2027-01-01.md');
});

test('only saved workspaces with the old structure retain it, including a Daily Notes root', () => {
  const file = '2026/02/2026-02-06-Friday.md';
  const vault = { name: 'Writing', files: ['Daily Notes/' + file] };
  const legacy = dailySettings(vault, { paths: [] });
  assert.equal(legacy.enabled, true);
  assert.equal(dailyPath(legacy, local), vault.files[0]);
  assert.equal(dailyPath(dailySettings({ name: 'Daily Notes', files: [file] }, {}), local), file);
  assert.equal(dailySettings(vault).enabled, false);
  assert.equal(dailySettings({ name: 'Writing', files: ['Daily Notes/Readme.md'] }, {}).enabled, false);
  const disabled = { ...legacy, enabled: false };
  assert.deepEqual(dailySettings(vault, { daily: disabled }), disabled);
});

test('supports nested paths, named months, weekday names, literal text and optional .md', () => {
  assert.equal(path('YYYY/MM/DD', 'Work/Log/'), 'Work/Log/2026/02/06.md');
  assert.equal(path('YYYY/MMMM/YYYY-MMM-DD'), '2026/February/2026-Feb-06.md');
  assert.equal(path('[Notes] ddd, MMM Do YYYY.md'), 'Notes Fri, Feb 6th 2026.md');
  assert.equal(path('YYYY/[Q]Q/YYYYMMDD'), '2026/Q1/20260206.md');
  assert.equal(dailyPath({ folder: '', format: 'YYYY-DDDD' }, new Date(2024, 1, 29)), '2024-060.md');
});

test('invalid paths and time-dependent or incomplete formats cannot be used', () => {
  for (const folder of ['..', '/', 'a//b', 'Work/../Log', '/outside', '.private', 'node_modules', 'C:\\Logs']) {
    assert.throws(() => path('YYYY-MM-DD', folder), folder);
  }
  for (const format of ['', 'YYYY-MM', 'MM-DD', 'YYYY-[MM]-DD', 'YYYY-MM-DD HHmm', 'YYYY/MM/DD/',
    'YYYY/../MM-DD', '/YYYY-MM-DD', 'YYYY-MM-DD/.secret', 'YYYY/MM//DD', 'YYYY-MM-DD[foo']) {
    assert.throws(() => path(format), format);
  }
});
