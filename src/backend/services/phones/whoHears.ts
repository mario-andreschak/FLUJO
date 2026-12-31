import { activeUser, listAccessibleWorkspaces } from '@/backend/services/accounts/access';
import { currentAccountPrincipal } from '@/backend/services/accounts/context';
import { readSessionToken } from '@/backend/services/accounts/sessions';
import { AccountsDamagedError, loadAccountsState } from '@/backend/services/accounts/store';
import type { MatterViewer } from '@/backend/services/pendingInputs/matterNews';
import { isOwnerPolicyConfigured, resolveOwnerRequest } from '@/backend/services/security/ownerAccess';
import { readOwnerPolicy } from '@/backend/services/security/ownerPolicy';
import { ownerSessionToken } from '@/backend/services/security/ownerSession';
import type { AccountPrincipal } from '@/shared/types/accounts';
import { listKnownWorkspaceNames } from '@/utils/workspace';
import { digestOf } from './seal';

type SessionPrincipal = Extract<AccountPrincipal, { kind: 'session' }>;

/** Whose phone it is, and what let them in when they turned the messages on. */
export interface PhoneOwner {
  /** With several people: who signed in. */
  account?: SessionPrincipal;
  /** With one owner who signs in: the credential they did it with. */
  credential?: string;
  /** The session of the browser. Signing out there ends the messages; that it runs out by itself does not. */
  session?: string;
  sees: MatterViewer;
}

/** What a person may hear of at this moment. */
export interface Hearing {
  account?: SessionPrincipal;
  personas: boolean;
  machines: boolean;
  /** `onlyOwn`: others work here too, so only the chats this person takes part in count. */
  workspaces: { name: string; onlyOwn: boolean }[];
}

export const EVERYBODY = 'everybody';
export const personOf = ({ account }: Pick<PhoneOwner, 'account'>): string => account?.userId ?? EVERYBODY;

/** The person who sends this request. */
export const personNow = (): string => currentAccountPrincipal()?.userId ?? EVERYBODY;

function sessionOf(request: Request): string | undefined {
  const token = readSessionToken(request) ?? ownerSessionToken(request);
  return token ? digestOf(token) : undefined;
}

/** Whoever asks from a program, without a browser that signed in, has no phone here. */
export async function phoneOwnerOf(request: Request, sees: MatterViewer): Promise<PhoneOwner | undefined> {
  const session = sessionOf(request);
  const account = currentAccountPrincipal();
  if (account) return account.kind === 'session' ? { account, session, sees } : undefined;
  if (!isOwnerPolicyConfigured()) return { sees };
  const signedIn = await resolveOwnerRequest(request);
  return signedIn.ok && session ? { credential: signedIn.authorization.principal.credentialId, session, sees } : undefined;
}

/** Whether this is the browser session whose phone it is, for the moment it signs out. */
export function isSessionOf(request: Request): (owner: PhoneOwner) => boolean {
  const session = sessionOf(request);
  return (owner) => session !== undefined && owner.session === session;
}

/** The same for a browser that is somewhere else, by the digest FLUJO keeps of its session. */
export const isSessionWith = (digest: string) => ({ session }: PhoneOwner): boolean => session === Buffer.from(digest, 'hex').toString('base64url');

async function isCredentialValid(id: string, now: number): Promise<boolean> {
  const { credentials } = await readOwnerPolicy(process.env.FLUJO_OWNER_AUTH_FILE!.trim());
  const credential = credentials.find((candidate) => candidate.id === id);
  return credential !== undefined && credential.revokedAt === null && credential.expiresAt > now;
}

/**
 * What the owner of a phone may hear of now, or undefined when they may not hear anything any more. Throws when that
 * cannot be said right now, so that nobody loses their messages over a file that is busy.
 */
export async function hearingOf({ account, credential, sees }: PhoneOwner, now = Date.now()): Promise<Hearing | undefined> {
  const accounts = await loadAccountsState();
  if (accounts.mode === 'damaged') throw new AccountsDamagedError(accounts.problem);
  const all = await listKnownWorkspaceNames();
  if (accounts.mode === 'off') {
    if (account) return undefined;
    if (isOwnerPolicyConfigured() && !(credential && await isCredentialValid(credential, now))) return undefined;
    return { ...sees, workspaces: all.map((name) => ({ name, onlyOwn: false })) };
  }
  const user = activeUser(accounts.accounts, account, now);
  const entries = listAccessibleWorkspaces(accounts.accounts, account, all, now);
  if (!user || !account || typeof entries === 'string') return undefined;
  return {
    account,
    personas: sees.personas,
    machines: sees.machines && user.role === 'admin',
    workspaces: entries.filter(({ grant, assigned }) => grant !== 'installation-admin' || !assigned)
      .map(({ workspace, grant }) => ({ name: workspace, onlyOwn: grant.startsWith('team-') })),
  };
}
