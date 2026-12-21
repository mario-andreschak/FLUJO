import { constants, promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { getDataDir } from '../../../utils/paths';
import { realpath } from '../../../utils/realpath';
import { getExposureMode } from '../../../utils/http/exposureMode';
import { authenticateOwnerBearer, issueOwnerCredential, type OwnerPolicy } from './ownerCredentials';
import { readOwnerPolicy, ownerPolicyRevision } from './ownerPolicy';
import { createOwnerSession, ownerBrowserRequestAllowed } from './ownerSession';
import { grantsOthers } from '../../../utils/privateFileMode';

const MAX_PAIRING_AGE = 15 * 60 * 1000;
async function configuration() {
  if (process.env.FLUJO_WORKER_MODE === '1' || getExposureMode() !== 'localhost') throw new Error();
  const policy = process.env.FLUJO_OWNER_AUTH_FILE?.trim();
  const bootstrap = process.env.FLUJO_OWNER_BOOTSTRAP_FILE?.trim();
  const origin = new URL(process.env.FLUJO_OWNER_BROWSER_ORIGIN ?? '');
  if (!['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)
      || !['http:', 'https:'].includes(origin.protocol) || origin.origin !== process.env.FLUJO_OWNER_BROWSER_ORIGIN
      || !policy || !bootstrap || !path.isAbsolute(policy) || !path.isAbsolute(bootstrap)
      || path.dirname(policy) !== path.dirname(bootstrap) || policy === bootstrap) throw new Error();
  const directory = path.dirname(policy);
  const roots = [path.resolve(getDataDir())];
  try { roots.push(await realpath(roots[0])); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  if (roots.some(root => {
    const relative = path.relative(root, directory);
    return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
  })) throw new Error();
  const stat = await fs.lstat(directory, { bigint: true });
  if (!stat.isDirectory() || stat.isSymbolicLink() || await realpath(directory) !== directory
      || (process.platform !== 'win32' && (grantsOthers(stat)
        || stat.uid !== BigInt(process.getuid?.() ?? -1)))) throw new Error();
  try { await fs.lstat(policy); throw new Error('Owner already enrolled'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  return { policy, bootstrap, directory, stat };
}
async function grant(now: number) {
  const configured = await configuration();
  const policy = await readOwnerPolicy(configured.bootstrap);
  const [credential] = policy.credentials;
  if (!Number.isSafeInteger(now) || now < 0 || policy.credentials.length !== 1 || !credential
      || credential.revokedAt !== null || credential.issuedAt > now || credential.expiresAt <= now
      || credential.expiresAt - credential.issuedAt > MAX_PAIRING_AGE
      || credential.workspaceId !== undefined || credential.scopes.length !== 2
      || !['control:admin', 'secrets:read'].every(scope => credential.scopes.includes(scope as 'control:admin' | 'secrets:read'))) throw new Error();
  return { ...configured, grant: policy };
}
export async function isOwnerBootstrapAvailable(now = Date.now()): Promise<boolean> {
  try { await grant(now); return true; } catch { return false; }
}
export async function isOwnerBootstrapRequest(request: Request): Promise<boolean> {
  try {
    return new URL(request.url).pathname === '/api/owner/bootstrap'
      && ['GET', 'POST'].includes(request.method) && ownerBrowserRequestAllowed(request, request.method === 'POST')
      && await isOwnerBootstrapAvailable();
  } catch { return false; }
}
/** Capability proves control of the private local bootstrap file; Host is never authority. */
export async function pairFirstOwner(request: Request, confirmed: boolean, now = Date.now()) {
  if (!confirmed || !ownerBrowserRequestAllowed(request, true)) throw new Error();
  const configured = await grant(now);
  const principal = authenticateOwnerBearer(request, configured.grant, now);
  if (!principal) throw new Error();
  // Enrollment authorizes the owner to review MCP proposals; each host still
  // requires its own explicit approval before it can execute.
  const issued = issueOwnerCredential(['control:admin', 'secrets:read', 'mcp:access'], now + 365 * 24 * 60 * 60 * 1000, now);
  const policy: OwnerPolicy = { schemaVersion: 1, ownerId: principal.ownerId, credentials: [issued.record] };
  const staged = path.join(configured.directory, `.owner-enrollment-${randomUUID()}`);
  const handle = await fs.open(staged, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL
    | (constants.O_NOFOLLOW ?? 0), 0o600);
  try {
    const opened = await handle.stat({ bigint: true });
    const named = await fs.lstat(staged, { bigint: true });
    if (!opened.isFile() || opened.nlink !== BigInt(1) || opened.dev !== named.dev || opened.ino !== named.ino) throw new Error();
    await handle.writeFile(JSON.stringify(policy)); await handle.sync();
    const current = await fs.lstat(configured.directory, { bigint: true });
    if (current.dev !== configured.stat.dev || current.ino !== configured.stat.ino
        || current.mode !== configured.stat.mode || current.uid !== configured.stat.uid || current.gid !== configured.stat.gid
        || await realpath(configured.directory) !== configured.directory
        || ownerPolicyRevision(await readOwnerPolicy(configured.bootstrap)) !== ownerPolicyRevision(configured.grant)
        || ownerPolicyRevision(await readOwnerPolicy(staged)) !== ownerPolicyRevision(policy)
        || !await isOwnerBootstrapAvailable(Math.max(now, Date.now()))) throw new Error();
    // No replacement: only one OS process can enroll the first owner.
    await fs.link(staged, configured.policy);
  } finally { await handle.close(); await fs.unlink(staged); }
  const committed = await readOwnerPolicy(configured.policy);
  if (ownerPolicyRevision(committed) !== ownerPolicyRevision(policy)) throw new Error();
  let cookie: string | undefined;
  try {
    cookie = await createOwnerSession(request, { ownerId: policy.ownerId, credentialId: issued.record.id,
      scopes: issued.record.scopes, expiresAt: issued.record.expiresAt, policyRevision: ownerPolicyRevision(policy) }, now);
  } catch { /* Enrollment remains committed; the one-time returned owner token can sign in. */ }
  return { token: issued.token, cookie };
}
