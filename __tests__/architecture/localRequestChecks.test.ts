import fs from 'node:fs';
import path from 'node:path';

const SRC = path.join(process.cwd(), 'src');

const sources = () => fs.readdirSync(SRC, { recursive: true, encoding: 'utf8' })
  .filter(file => /\.tsx?$/.test(file))
  .map(file => ({ file: file.split(path.sep).join('/'), text: fs.readFileSync(path.join(SRC, file), 'utf8') }))
  .filter(({ file }) => file !== 'utils/http/localRequest.ts');

const filesWith = (pattern: RegExp) => sources().filter(({ text }) => pattern.test(text)).map(({ file }) => file).sort();

describe('who counts as the person this FLUJO belongs to', () => {
  it('is decided in localRequest.ts alone: no route works it out from the exposure mode, the host or the proxy headers', () => {
    expect(filesWith(/\bisLoopbackRequest\b/)).toEqual([]);
    expect(filesWith(/\bhasUntrustedForwarding\b/)).toEqual(['backend/services/security/ownerAccess.ts']);
  });

  it('is asked for this computer alone only where a sign-in is not enough', () => {
    expect(filesWith(/\bthisComputerOnly\b/)).toEqual([
      'app/api/agent-permissions/route.ts',
      'app/api/cloud/instance/route.ts',
      'app/api/encryption/system-key/route.ts',
      'app/api/snapshot/_auth.ts',
      'backend/services/accounts/outsideCaller.ts',
    ]);
  });
});
