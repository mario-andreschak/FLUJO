// Disposable Source process: no installed-runtime acceptance claim.
const fs = require('node:fs');
const path = require('node:path');
const { root } = require('../../helpers/runSources.cjs');
(async () => {
  const input = JSON.parse(fs.readFileSync(0, 'utf8'));
  if (input.operation === 'resume' || input.operation === 'rollback') {
    const { recoverCredentialMigration } = require(path.join(root, 'src/backend/services/workspace/credentialMigration.ts'));
    await recoverCredentialMigration({ recoveryPassphrase: input.recoveryPassphrase }, input.operation === 'rollback');
  } else {
    const secure = require(path.join(root, 'src/utils/encryption/secure.ts'));
    const { getWorkspaceDir } = require(path.join(root, 'src/utils/workspace.ts'));
    if (!await secure.isEncryptionLocked() || !await secure.authenticate(input.recoveryPassphrase)) throw new Error();
    const models = JSON.parse(fs.readFileSync(path.join(getWorkspaceDir('default-workspace'), 'db/models.json'), 'utf8'));
    const values = await Promise.all(models.map(model => secure.decryptWithPassword(model.ApiKey.slice('encrypted:'.length))));
    if (JSON.stringify(values) !== JSON.stringify(input.expected)) throw new Error();
  }
  process.stdout.write('MIGRATION_SOURCE_PASS\n');
})().catch(() => { process.stderr.write('Migration source probe failed.\n'); process.exitCode = 1; });
