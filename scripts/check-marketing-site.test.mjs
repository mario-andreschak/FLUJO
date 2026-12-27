import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

function check(root = ROOT) {
  const [command, before] = process.platform === 'win32' ? ['py', ['-3']] : ['python3', []];
  const result = spawnSync(command, [...before, path.join(ROOT, 'scripts', 'check-marketing-site.py'), root], { encoding: 'utf8' });
  if (result.error) throw result.error;
  return result;
}

test('the published marketing site keeps its page, link, anchor and release contracts', () => {
  const { status, stdout, stderr } = check();
  assert.equal(status, 0, `${stdout}${stderr}`);
});

test('a page without the shared frame, with an unknown class or without a download is found', (t) => {
  const copy = mkdtempSync(path.join(os.tmpdir(), 'flujo-site-test-'));
  t.after(() => rmSync(copy, { recursive: true, force: true }));
  for (const part of ['package.json', 'README.md', 'docs/start-here/desktop.md', 'docs/start-here/windows.md', 'githubpages']) {
    cpSync(path.join(ROOT, part), path.join(copy, part), { recursive: true, filter: (file) => !/\.(mp4|webm|mp3|m4a|png|jpg|webp|woff2)$/.test(file) });
  }
  const change = (page, from, to) => {
    const file = path.join(copy, 'githubpages', page);
    const html = readFileSync(file, 'utf8');
    assert.ok(html.includes(from), `${page} has no ${from}`);
    writeFileSync(file, html.replace(from, () => to));
  };
  change('guides/persona/index.html', '<footer class="site-footer">', '<footer>');
  change('guides/first-agent/index.html', '<a href="/compare/">Compare</a>', '');
  change('features/index.html', 'class="page-hero"', 'class="page-hero big-hero"');
  change('start/index.html', '/releases/latest/download/flujo-desktop-setup.exe', '/releases/latest/download/flujo-setup-old.exe');

  const { status, stdout } = check(copy);
  assert.equal(status, 1);
  assert.deepEqual(JSON.parse(stdout).errors.filter((issue) => !issue.includes('missing local target')), [
    'githubpages/features/index.html: class "big-hero" is not in githubpages/assets/site.css',
    'githubpages/guides/first-agent/index.html: copy the site-header from githubpages/features/index.html',
    'githubpages/guides/persona/index.html: copy the site-footer from githubpages/features/index.html',
    'githubpages/start/index.html: no link to the download flujo-desktop-setup.exe',
    'githubpages/start/index.html: links the download flujo-setup-old.exe, which docs/start-here does not offer',
  ]);
});
