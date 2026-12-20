import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLogger } from '@/utils/logger';
import { inspectClaudeRuntime, inspectCodexRuntime } from '@/backend/services/avatar/connectionDiscovery';
import { mayStartHostProgram, mayUseComputerSignIn } from '@/backend/services/accounts/hostAccess';
import { isHostedCustomer } from '@/backend/services/security/hostedCustomer';
import {
  SUBSCRIPTION_PROVIDERS,
  type DetectedSubscription,
  type SubscriptionNextStep,
} from '@/shared/types/model/subscriptions';
import { inspectCodexLogin } from './adapters/codexAuth';
import { isAntigravityCliInstalled } from './adapters/antigravityAcpProfile';

const log = createLogger('backend/services/model/subscriptionDetection');

/** One look at the computer that takes longer counts as "not found". */
const PROBE_MS = 5_000;

type Runtime = Awaited<ReturnType<typeof inspectCodexRuntime>>;
type CodexLogin = Awaited<ReturnType<typeof inspectCodexLogin>>;

/**
 * What the detector looks at. Every probe only reads: none starts a program,
 * signs in, refreshes a token or returns a credential.
 */
export interface SubscriptionProbes {
  hosted: () => boolean;
  mayStartPrograms: () => Promise<boolean>;
  mayUseComputerSignIn: () => Promise<boolean>;
  codexRuntime: () => Promise<Runtime>;
  codexLogin: () => Promise<Pick<CodexLogin, 'authentication'>>;
  claudeRuntime: () => Promise<Runtime>;
  claudeCodeUsed: () => Promise<boolean>;
  antigravityInstalled: () => boolean | Promise<boolean>;
}

/** Claude Code keeps its settings in this folder. Only whether it exists is checked; nothing in it is read. */
export async function isClaudeCodeUsed(): Promise<boolean> {
  const folder = process.env.CLAUDE_CONFIG_DIR?.trim() || path.join(os.homedir(), '.claude');
  return fs.stat(folder).then(stat => stat.isDirectory(), () => false);
}

const COMPUTER_PROBES: SubscriptionProbes = {
  hosted: isHostedCustomer,
  mayStartPrograms: () => mayStartHostProgram(),
  mayUseComputerSignIn: () => mayUseComputerSignIn(),
  codexRuntime: inspectCodexRuntime,
  codexLogin: () => inspectCodexLogin(),
  claudeRuntime: inspectClaudeRuntime,
  claudeCodeUsed: isClaudeCodeUsed,
  antigravityInstalled: isAntigravityCliInstalled,
};

async function probe<T>(name: string, read: () => T | Promise<T>, fallback: T): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(read),
      new Promise<T>(resolve => {
        timer = setTimeout(() => {
          log.debug(`The ${name} check took longer than ${PROBE_MS} ms; counted as not found`);
          resolve(fallback);
        }, PROBE_MS);
        timer.unref?.();
      }),
    ]);
  } catch {
    log.debug(`The ${name} check failed; counted as not found`);
    return fallback;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function subscription(provider: DetectedSubscription['provider'], found: boolean, next?: SubscriptionNextStep): DetectedSubscription {
  if (!found) return { provider, found: false, ready: false };
  return { provider, found: true, ready: !next, ...(next ? { next } : {}) };
}

const nothingFound = (): DetectedSubscription[] => SUBSCRIPTION_PROVIDERS.map(provider => subscription(provider, false));

/**
 * Which AI subscriptions the person already uses on the computer running
 * FLUJO, and whether FLUJO can use each one right now. Fast and read-only;
 * a check that fails or takes too long counts as "not found", so this never
 * throws.
 *
 * - Codex is ready when the host Codex login is a file-backed ChatGPT login
 *   (the same check the Codex model list and runs use) and the runtime is there.
 * - Claude is found when Claude Code's settings folder exists. It is never
 *   ready by itself: FLUJO runs Claude with a token from `claude setup-token`,
 *   not with the Claude Code login.
 * - Antigravity is found when agy is installed. agy owns its Google sign-in
 *   and FLUJO may not look at it, so whether it is signed in is only known by
 *   starting agy, which the wizard step does.
 */
export async function detectSubscriptions(probes: SubscriptionProbes = COMPUTER_PROBES): Promise<DetectedSubscription[]> {
  try {
    if (await probe('hosted FLUJO', probes.hosted, true)) return nothingFound();
    const [programs, signIn, codexRuntime, codexLogin, claudeRuntime, claudeUsed, agyInstalled] = await Promise.all([
      probe('host access', probes.mayStartPrograms, false),
      probe('computer sign-in access', probes.mayUseComputerSignIn, false),
      probe('Codex runtime', probes.codexRuntime, 'missing' as Runtime),
      probe('Codex login', probes.codexLogin, { authentication: 'unknown' } as Pick<CodexLogin, 'authentication'>),
      probe('Claude runtime', probes.claudeRuntime, 'missing' as Runtime),
      probe('Claude Code', probes.claudeCodeUsed, false),
      probe('Antigravity CLI', probes.antigravityInstalled, false),
    ]);
    const codexFound = codexLogin.authentication === 'login-detected' || codexLogin.authentication === 'incompatible';
    return [
      subscription('codex', codexFound, !programs || !signIn ? 'not-allowed'
        : codexRuntime !== 'available' || codexLogin.authentication !== 'login-detected' ? 'repair' : undefined),
      subscription('claude-subscription', claudeUsed, !programs ? 'not-allowed'
        : claudeRuntime !== 'available' ? 'repair' : 'paste-token'),
      subscription('antigravity-cli', agyInstalled, !programs || !signIn ? 'not-allowed' : 'check-sign-in'),
    ];
  } catch {
    log.debug('Subscription detection failed; nothing counted as found');
    return nothingFound();
  }
}
