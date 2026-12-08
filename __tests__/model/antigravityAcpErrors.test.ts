import notices from './fixtures/agyAcp/error-notices.json';
import authenticate from './fixtures/agyAcp/authenticate.json';
import configOptions from './fixtures/agyAcp/config-options.json';
import { ANTIGRAVITY_PROBLEM_CODES } from '@/shared/types/model/antigravityProblems';
import {
  AntigravityProblem, antigravityProblem, antigravityTextProblem, authenticateProblem, isAgentNotice, isAntigravityProblem,
  requestProblem, runtimeProblem, selectionProblem,
} from '@/backend/services/model/adapters/antigravityAcpErrors';
import { antigravitySignInRunCount, assertAntigravitySignInUse, _resetAntigravitySignInForTests } from '@/backend/services/model/adapters/antigravitySignIn';

jest.mock('@/backend/services/accounts/hostAccess', () => ({ mayUseComputerSignIn: jest.fn(async () => true) }));

const recorded = (status: string) => notices.notices.find(text => text.includes(`Error ${status}`))!;

beforeEach(() => _resetAntigravitySignInForTests());

test('every code has a fixed text, a status and its transient flag', () => {
  for (const code of ANTIGRAVITY_PROBLEM_CODES) {
    const problem = antigravityProblem(code);
    expect(problem).toBeInstanceOf(AntigravityProblem);
    expect(isAntigravityProblem(problem)).toBe(true);
    expect(problem.message.length).toBeGreaterThan(10);
    expect(problem.status).toBeGreaterThanOrEqual(400);
  }
  expect(antigravityProblem('sign_in_required')).toMatchObject({ status: 401, transient: false });
  expect(antigravityProblem('agy_stopped')).toMatchObject({ status: 503, transient: true });
  expect(antigravityProblem('model_unavailable')).toMatchObject({ status: 400 });
  expect(antigravityProblem('quota_exhausted')).toMatchObject({ status: 429 });
  expect(antigravityProblem('google_unavailable')).toMatchObject({ status: 502, transient: true });
  expect(antigravityProblem('effort_unavailable', { effort: 'max', levels: ['low', 'high'] }).message)
    .toBe('This Antigravity model has no "max" effort level. It offers low, high. Choose one of them in the model settings.');
  expect(antigravityProblem('agy_outdated', { version: '1.4.8' }).message).toMatch(/1\.4\.8 is too old for FLUJO\. Run "agy update" to get 1\.5\.22/);
});

test('agent notices are recognised after the newlines agy puts first', () => {
  for (const text of notices.notices) expect(isAgentNotice(text)).toBe(true);
  expect(isAgentNotice('An answer that mentions ⚠ later')).toBe(false);
});

test.each([
  ['400', 'api_key_rejected'],
  ['404', 'model_unavailable'],
  ['500', 'google_unavailable'],
  ['503', 'google_unavailable'],
])('the recorded %s notice becomes %s, without agy\'s text', (status, code) => {
  const problem = antigravityTextProblem(recorded(status), false);
  expect(problem).toMatchObject({ code });
  expect(problem.message).not.toMatch(/Error \d{3}|Details|googleapis|INVALID_ARGUMENT/);
});

test('the two recorded 429 notices are told apart: quota used up, or too many requests', () => {
  const [quota, rate] = notices.notices.filter(text => text.includes('Error 429'));
  expect(antigravityTextProblem(quota, false)).toMatchObject({ code: 'quota_exhausted' });
  expect(antigravityTextProblem(rate, false)).toMatchObject({ code: 'rate_limited' });
});

test('a network notice and a broken agent configuration are named', () => {
  expect(antigravityTextProblem(notices.notices.find(text => text.includes('network issue'))!, false)).toMatchObject({ code: 'network', transient: true });
  expect(antigravityTextProblem('\n⚠ failed to construct executor: unknown component: tool "x" not found in registry\n', false)).toMatchObject({ code: 'agy_incompatible' });
  expect(antigravityTextProblem('\n⚠ agent executor error: SUBSCRIPTION_REQUIRED for this account\n', true)).toMatchObject({ code: 'subscription_required' });
  expect(antigravityTextProblem('Please verify your account before continuing.', true)).toMatchObject({ code: 'verification_required' });
});

test('a terms suspension goes through PR 1 first: an account run stops the sign-in, a key run is only reported', async () => {
  const tos = recorded('403');
  const keyed = antigravityTextProblem(tos, false);
  expect(keyed).toMatchObject({ code: 'antigravity_sign_in_suspended', status: 403 });
  expect(keyed.message).toContain('Google says: "This service has been disabled in this account for violation of Terms of Service."');
  await expect(assertAntigravitySignInUse()).resolves.toBeUndefined();
  const account = antigravityTextProblem(tos, true);
  expect(account).toMatchObject({ code: 'antigravity_sign_in_suspended' });
  await expect(assertAntigravitySignInUse()).rejects.toMatchObject({ code: 'antigravity_sign_in_suspended' });
  expect(antigravitySignInRunCount()).toEqual({ running: 0, waiting: 0 });
});

test('authenticate refusals: not signed in, missing key, anything else', () => {
  const before = authenticate.sessionNewBeforeAuthenticate.reply.error;
  expect(authenticateProblem(before, true)).toMatchObject({ code: 'sign_in_required' });
  expect(authenticateProblem({ code: -32603, message: 'No browser is available here. Open https://accounts.google.com/o/oauth2/auth?x on another device.' }, true))
    .toMatchObject({ code: 'sign_in_required' });
  expect(authenticateProblem(authenticate.missingKey.reply.error, false)).toMatchObject({ code: 'api_key_missing' });
  const unknown = authenticate.authenticate.find(entry => 'error' in entry.reply)!.reply as { error: { code: number; message: string } };
  expect(authenticateProblem(unknown.error, false)).toMatchObject({ code: 'agy_start_failed' });
  expect(authenticateProblem(new Error('socket closed'), false)).toMatchObject({ code: 'agy_start_failed' });
});

test('model and effort refusals from session/set_config_option', () => {
  expect(selectionProblem(configOptions.unknownModel.reply.error, undefined, [])).toMatchObject({ code: 'model_unavailable',
    message: 'The Antigravity CLI does not know this model. Reload the model list and choose a listed model.' });
  expect(selectionProblem(configOptions.unofferedLevel.reply.error, 'max', ['low', 'high'])).toMatchObject({ code: 'effort_unavailable',
    message: 'This Antigravity model has no "max" effort level. It offers low, high. Choose one of them in the model settings.' });
});

test('other request failures: signed out elsewhere, suspension, or FLUJO\'s fallback', () => {
  expect(requestProblem({ code: -32000, message: 'Authentication required' }, true, 'agy_stopped')).toMatchObject({ code: 'sign_in_required' });
  expect(requestProblem({ code: -32603, message: 'violation of Terms of Service' }, false, 'agy_stopped')).toMatchObject({ code: 'antigravity_sign_in_suspended' });
  expect(requestProblem({ code: -32603, message: 'Internal error: something about user@example.com' }, true, 'agy_stopped'))
    .toMatchObject({ code: 'agy_stopped', message: expect.not.stringContaining('example.com') });
  const problem = antigravityProblem('protocol');
  expect(requestProblem(problem, true, 'agy_stopped')).toBe(problem);
});

test('runtime refusals keep only their code and version', () => {
  expect(runtimeProblem(Object.assign(new Error('raw'), { code: 'AGY_OUTDATED', version: '1.4.8' }))).toMatchObject({ code: 'agy_outdated',
    message: expect.stringContaining('1.4.8 is too old') });
  expect(runtimeProblem(Object.assign(new Error('raw'), { code: 'AGY_MISSING' }))).toMatchObject({ code: 'agy_missing' });
  expect(runtimeProblem(new Error('installer said something private'))).toMatchObject({ code: 'agy_start_failed',
    message: expect.not.stringContaining('private') });
});
