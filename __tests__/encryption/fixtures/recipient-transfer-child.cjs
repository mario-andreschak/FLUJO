// Disposable Source process: no installed-runtime acceptance claim.
const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { root } = require('../../helpers/runSources.cjs');
(async () => {
  const input = JSON.parse(fs.readFileSync(0, 'utf8'));
  if (input.operation === 'restore') {
    const { restoreCredentialTransfer } = require(path.join(root, 'src/backend/services/workspace/credentialTransfer.ts'));
    await restoreCredentialTransfer(fs.readFileSync(input.file), input.transferPassphrase, input.workspace, input.localPassphrase, {
      checkpoint: async step => {
        if (step !== input.holdAt || !process.connected) return;
        process.stdout.write('RECIPIENT_HOLDS\n');
        await once(process, 'message');
        process.disconnect();
      },
    });
    process.stdout.write('RECIPIENT_SOURCE_PASS\n');
  } else {
    const { runWithWorkspace, getWorkspaceDir } = require(path.join(root, 'src/utils/workspace.ts'));
    const secure = require(path.join(root, 'src/utils/encryption/secure.ts'));
    await runWithWorkspace(input.workspace, async () => {
      if (!await secure.authenticate(input.localPassphrase)) throw new Error();
      const models = JSON.parse(fs.readFileSync(path.join(getWorkspaceDir(input.workspace), 'db/models.json'), 'utf8'));
      const values = await Promise.all(models.map(model => secure.decryptWithPassword(model.ApiKey.slice('encrypted:'.length))));
      if (JSON.stringify(values) !== JSON.stringify(input.expected)) throw new Error();
      process.stdout.write('RECIPIENT_SOURCE_PASS\n');
    });
  }
})().catch(() => { process.stderr.write('Recipient source probe failed.\n'); process.exitCode = 1; });
