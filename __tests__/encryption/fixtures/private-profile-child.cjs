// Disposable source-process probe, never an installed-runtime acceptance claim.
const path = require('node:path');
const { root } = require('../../helpers/runSources.cjs');
const lines = require('node:readline').createInterface({ input: process.stdin })[Symbol.asyncIterator]();
(async () => {
  const input = JSON.parse((await lines.next()).value);
  const format = require(path.join(root, 'src/utils/encryption/format.ts'));
  const secure = require(path.join(root, 'src/utils/encryption/secure.ts'));
  if (input.operation === 'mint') {
    const wrap = format.wrapKeyring;
    format.wrapKeyring = async (...args) => {
      const metadata = await wrap(...args);
      process.stdout.write('READY_TO_COMMIT\n');
      if ((await lines.next()).value !== 'commit') throw new Error('Fixture commit barrier failed');
      return metadata;
    };
    const ciphertext = await secure.encryptWithPassword(input.value);
    process.stdout.write(`${JSON.stringify({ ciphertext })}\n`);
  } else {
    const { runWithWorkspace } = require(path.join(root, 'src/utils/workspace.ts'));
    const values = await runWithWorkspace(input.workspace, () => Promise.all(input.ciphertexts.map(value => secure.decryptWithPassword(value))));
    process.stdout.write(`${JSON.stringify({ recovered: values.every((value, index) => value === input.expected[index]) })}\n`);
  }
  process.stdin.destroy();
})().catch(() => { process.stderr.write('Private profile source probe failed.\n'); process.exitCode = 1; process.stdin.destroy(); });
