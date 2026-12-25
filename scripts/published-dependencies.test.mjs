import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PUBLIC_PACKAGES } from './release-packages.mjs';

const manifests = await Promise.all(['package.json', ...['bash', 'browser', 'filesystem', 'flujo'].map(name => `mcp-servers/${name}/package.json`)]
  .map(async file => ({ file, manifest: JSON.parse(await readFile(new URL(`../${file}`, import.meta.url), 'utf8')) })));

test('a published package depends on published packages only', () => {
  assert.deepEqual(manifests.map(({ manifest }) => manifest.name).sort(), [...PUBLIC_PACKAGES].sort());
  for (const { file, manifest } of manifests) {
    const linked = Object.entries({ ...manifest.dependencies, ...manifest.optionalDependencies }).filter(([, source]) => /^(?:file|link|workspace):/.test(source));
    assert.deepEqual(linked, [], `${file}: with a folder as a dependency, "npx flujo-ai" ends with an error of npm as soon as the next version is published. `
      + 'What the build takes in belongs under devDependencies; anything else is published on its own.');
  }
});
