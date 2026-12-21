import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLogger } from '@/utils/logger';
import { inspectClaudeRuntime, inspectCodexRuntime } from '@/backend/services/avatar/connectionDiscovery';
import { isComputerClaudeLoginReady } from './adapters/claudeComputerLogin';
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
/** Asking Claude Code whether it is signed in starts it, which can take longer when it starts cold. */
const CLAUDE_LOGIN_MS = 20_000;

type Runtime = Awaited<ReturnType<typeof inspectCodexRuntime>>;
type CodexLogin = Awaited<ReturnType<typeof inspectCodexLogin>>;

/**
 * What the detector looks at. No probe signs in or returns a credential. All
 * only read, except `claudeLogin`, which asks Claude Code itself
 * (`claude auth status`); it runs only where Claude is used and may be used.
 */
export interface SubscriptionProbes {
  hosted: () => boolean;
  mayStartPrograms: () => Promise<boolean>;
  mayUseComputerSignIn: () => Promise<boolean>;
  codexRuntime: () => Promise<Runtime>;
  codexLogin: () => Promise<Pick<CodexLogin, 'authentication'>>;
  claudeRuntime: () => Promise<Runtime>;
  claudeCodeUsed: () => Promise<boolean>;
  /** Whether a Claude model without a token runs on the computer's `claude` login. */
  claudeLogin: () => Promise<boolean>;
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
  claudeLogin: () => isComputerClaudeLoginReady(),
  antigravityInstalled: isAntigravityCliInstalled,
};

async function probe<T>(name: string, read: () => T | Promise<T>, fallback: T, ms = PROBE_MS): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(read),
      new Promise<T>(resolve => {
        timer = setTimeout(() => {
          log.debug(`The ${name} check took longer than ${ms} ms; counted as not found`);
          resolve(fallback);
        }, ms);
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
 * - Claude is found when Claude Code's settings folder exists, and ready when
 *   Claude Code reports a Claude subscription login that a model without a
 *   token can run on. Otherwise a token from `claude setup-token` is needed.
 * - Antigravity is found when agy is installed. agy owns its Google sign-in
 *   and FLUJO may not look at it, so whether it is signed in is only known by
 *   listing agy's models, which adding a model for it does.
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
    const claudeLogin = claudeUsed && programs && signIn && claudeRuntime === 'available'
      && await probe('Claude login', probes.claudeLogin, false, CLAUDE_LOGIN_MS);
    return [
      subscription('codex', codexFound, !programs || !signIn ? 'not-allowed'
        : codexRuntime !== 'available' || codexLogin.authentication !== 'login-detected' ? 'repair' : undefined),
      subscription('claude-subscription', claudeUsed, !programs ? 'not-allowed'
        : claudeRuntime !== 'available' ? 'repair' : claudeLogin ? undefined : 'paste-token'),
      subscription('antigravity-cli', agyInstalled, !programs || !signIn ? 'not-allowed' : 'check-sign-in'),
    ];
  } catch {
    log.debug('Subscription detection failed; nothing counted as found');
    return nothingFound();
  }
}
