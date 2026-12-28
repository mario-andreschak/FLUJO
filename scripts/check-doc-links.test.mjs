import assert from 'node:assert/strict';
import test from 'node:test';
import { checkLocalMarkdownLinks, readMarkdownRepository } from './check-doc-links.mjs';

test('every local Markdown link in the repository points to a path that exists', async () => {
  const { files, repositoryPaths } = await readMarkdownRepository();
  assert.deepEqual(checkLocalMarkdownLinks(files, repositoryPaths), []);
});

test('inline, image and reference links report the file and line of a missing target', () => {
  const files = {
    'docs/start.md': [
      '[Present](guide.md#start)',
      '[Missing section](guide.md#gone)',
      '![Missing picture](../images/gone.png)',
      '[Old guide][old]',
      '[old]: <gone.md>',
    ].join('\n'),
    'docs/guide.md': '# Start',
  };
  const paths = new Set(['docs', 'docs/start.md', 'docs/guide.md', 'images']);
  assert.deepEqual(checkLocalMarkdownLinks(files, paths), [
    {
      file: 'docs/start.md',
      line: 2,
      target: 'guide.md#gone',
      detail: 'docs/start.md:2 links to guide.md#gone, but docs/guide.md has no heading with that address.',
    },
    {
      file: 'docs/start.md',
      line: 3,
      target: '../images/gone.png',
      detail: 'docs/start.md:3 links to ../images/gone.png, but that repository path does not exist.',
    },
    {
      file: 'docs/start.md',
      line: 5,
      target: 'gone.md',
      detail: 'docs/start.md:5 links to gone.md, but that repository path does not exist.',
    },
  ]);
});

test('a heading has the address that GitHub gives it', () => {
  const files = {
    'README.md': [
      '## Files under `<data>/accounts/`',
      '## Set `FLUJO_DATA_DIR` _yourself_',
      '## Apps & tools',
      '## 🚀 Start',
      '## <a id="old"></a>The **last** [part](#start)',
      '[1](#files-under-dataaccounts)',
      '[2](#set-flujo_data_dir-yourself)',
      '[3](#apps--tools)',
      '[4](#-start)',
      '[5](#the-last-part)',
    ].join('\n'),
  };
  assert.deepEqual(checkLocalMarkdownLinks(files, new Set(['README.md'])).map(({ target }) => target), ['#start']);
});

test('a link that never ends is read at once', () => {
  assert.deepEqual(checkLocalMarkdownLinks({ 'docs/start.md': `[Endless](${'\\a'.repeat(5_000)}` }), []);
});

test('web addresses, app routes and examples in code are not repository paths', () => {
  const files = {
    'README.md': [
      '[Web](https://example.com)',
      '[Mail](mailto:help@example.com)',
      '[App](/settings)',
      '[Here](#section)',
      '## Section',
      '`[Example](missing.md)`',
      '```md',
      '[Example](missing.md)',
      '```',
    ].join('\n'),
  };
  assert.deepEqual(checkLocalMarkdownLinks(files, new Set(['README.md'])), []);
});
