import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { loadingPage } from '../src/loading-page.mjs';
import { Preferences, visibleBounds } from '../src/preferences.mjs';
import { KEYS, LANGUAGES, rowOf, texts } from '../src/text.mjs';

test('every text exists in every language and keeps its placeholders', () => {
  for (const key of KEYS) {
    const row = rowOf(key);
    assert.equal(row.length, LANGUAGES.length, key);
    const holes = (text) => (text.match(/\{\w+\}/g) ?? []).sort().join();
    for (const text of row) {
      assert.ok(text.trim(), key);
      assert.equal(holes(text), holes(row[0]), key);
    }
  }
});

test('speaks the language of the system, and English otherwise', () => {
  assert.equal(texts('de-AT')('quit'), 'FLUJO beenden');
  assert.equal(texts('zh-Hans-CN')('open'), '打开 FLUJO');
  assert.equal(texts('nl')('quit'), 'Quit FLUJO');
  assert.equal(texts('en-US')('upToDate', { version: '3.50.1' }), 'FLUJO 3.50.1 is the latest version.');
});

test('remembers preferences and starts with the defaults when the file is damaged', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'flujo-desktop-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'deep', 'app.json');
  const first = new Preferences(file);
  assert.equal(first.get('keepRunning'), true);
  void first.set('keepRunning', false);
  await first.set('toldAboutTray', true);
  const second = new Preferences(file);
  assert.equal(second.get('keepRunning'), false);
  assert.equal(second.get('toldAboutTray'), true);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).keepRunning, false);
  await writeFile(file, '{"keepRunning": fal');
  assert.equal(new Preferences(file).get('keepRunning'), true);
});

test('the window comes back where it was only while a screen is there', () => {
  const screen = { x: 0, y: 0, width: 1920, height: 1080 };
  const saved = { x: 2000, y: 100, width: 1200, height: 800, maximized: true };
  assert.equal(visibleBounds(saved, [screen]), null);
  assert.deepEqual(visibleBounds(saved, [screen, { x: 1920, y: 0, width: 1920, height: 1080 }]), { x: 2000, y: 100, width: 1200, height: 800 });
  assert.equal(visibleBounds(null, [screen]), null);
  assert.equal(visibleBounds({ x: 0, y: 0 }, [screen]), null);
});

test('the waiting page contains its words as text, never as markup', () => {
  const page = decodeURIComponent(loadingPage({ title: '<b>FLUJO</b>', detail: 'a & b', icon: 'data:image/png;base64,AA==', language: 'de' }).replace(/^[^,]*,/, ''));
  assert.ok(page.includes('&#60;b&#62;FLUJO') && page.includes('a &#38; b'));
  assert.ok(!page.includes('<b>FLUJO'));
});
