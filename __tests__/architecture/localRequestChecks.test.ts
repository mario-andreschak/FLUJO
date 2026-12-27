import fs from 'node:fs';
import path from 'node:path';

const SRC = path.join(process.cwd(), 'src');

const sources = () => fs.readdirSync(SRC, { recursive: true, encoding: 'utf8' })
  .filter(file => /\.tsx?$/.test(file))
  .map(file => ({ file: file.split(path.sep).join('/'), text: fs.readFileSync(path.join(SRC, file), 'utf8') }))
  .filter(({ file }) => file !== 'utils/http/localRequest.ts');

/** FLUJO knows who is signed in only inside one of these. Outside, a signed-in person looks like a stranger. */
const KNOWS_WHO_ASKS = /\bwith(WorkspaceRoute|RemoteAvatarRoute)\(/;
const ASKS_FOR_THE_PERSON = /strictLoopback: (?!true, thisComputerOnly)/;

const importsOf = ({ file, text }: { file: string; text: string }) => [...text.matchAll(/from '([^']+)'/g)]
  .map(([, from]) => (from.startsWith('.') ? path.posix.join(path.posix.dirname(file), from) : from.replace('@/', '')));

const filesWith = (pattern: RegExp) => sources().filter(({ text }) => pattern.test(text)).map(({ file }) => file).sort();

describe('who counts as the person this FLUJO belongs to', () => {
  it('is decided in localRequest.ts alone: no route works it out from the exposure mode, the host or the proxy headers', () => {
    expect(filesWith(/\bisLoopbackRequest\b/)).toEqual([]);
    expect(filesWith(/\bhasUntrustedForwarding\b/)).toEqual(['backend/services/security/ownerAccess.ts']);
  });

  it('is known to every route that asks for them, also through a helper: wrap it in withWorkspaceRoute', () => {
    const asking = sources().filter(({ text }) => ASKS_FOR_THE_PERSON.test(text));
    const helpers = asking.map(({ file }) => file.replace(/\.ts$/, '')).filter(file => !file.endsWith('/route'));
    const routes = sources().filter(({ file }) => file.endsWith('/route.ts'))
      .filter(route => ASKS_FOR_THE_PERSON.test(route.text) || importsOf(route).some(file => helpers.includes(file)));
    expect(routes.length).toBeGreaterThan(asking.length - helpers.length);
    expect(routes.filter(({ text }) => !KNOWS_WHO_ASKS.test(text)).map(({ file }) => file)).toEqual([]);
  });

  it('is asked for this computer alone only where a sign-in is not enough', () => {
    expect(filesWith(/\bthisComputerOnly\b/)).toEqual([
      'app/api/agent-permissions/route.ts',
      'app/api/cloud/instance/route.ts',
      'app/api/encryption/system-key/route.ts',
      'app/api/snapshot/_auth.ts',
      'backend/services/accounts/outsideCaller.ts',
      'backend/services/accounts/requestAccess.ts',
    ]);
  });
});
