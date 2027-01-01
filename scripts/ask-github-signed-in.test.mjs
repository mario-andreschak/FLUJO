import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';

const repeats = `data:text/javascript,${encodeURIComponent('globalThis.fetch = async (address, options) => options.headers;')}`;
const signsIn = new URL('ask-github-signed-in.mjs', import.meta.url).href;

function sentTo(address, GITHUB_TOKEN) {
  const asks = `console.log(JSON.stringify(await fetch(${JSON.stringify(address)}, { headers: { accept: 'json' } })));`;
  return JSON.parse(execFileSync(process.execPath, ['--import', repeats, '--import', signsIn, '--input-type=module', '--eval', asks],
    { env: { ...process.env, GITHUB_TOKEN }, encoding: 'utf8', windowsHide: true }));
}

test('a played FLUJO signs in at the API of GitHub, nowhere else, and only when the run has a key', () => {
  assert.deepEqual(sentTo('https://api.github.com/repos/a/b', 'of-this-run'), { accept: 'json', authorization: 'Bearer of-this-run' });
  assert.deepEqual(sentTo('https://example.com/repos/a/b', 'of-this-run'), { accept: 'json' });
  assert.deepEqual(sentTo('https://api.github.com/repos/a/b', ''), { accept: 'json' });
});
