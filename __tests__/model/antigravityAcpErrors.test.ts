import notices from './fixtures/agyAcp/error-notices.json';
import authenticate from './fixtures/agyAcp/authenticate.json';
import configOptions from './fixtures/agyAcp/config-options.json';
import { ANTIGRAVITY_PROBLEM_CODES } from '@/shared/types/model/antigravityProblems';
import {
  AntigravityProblem, antigravityProblem, antigravityTextProblem, authenticateProblem, googleAnswer, isAgentNotice, isAntigravityProblem,
  mentionsGoogleSignIn, requestProblem, runtimeProblem, selectionProblem,
} from '@/backend/services/model/adapters/antigravityAcpErrors';
import { isPlanUsedUp, planAutomaticRetry, usageLimitResetAt } from '@/backend/execution/flow/retryAfter';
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

const unauthenticated = '\n⚠ agent executor error: Error 401, Message: Request had invalid authentication credentials., Status: UNAUTHENTICATED\n';
test.each([
  ['an expired or revoked sign-in', unauthenticated, true, 'sign_in_required'],
  ['a key that stopped working', unauthenticated, false, 'api_key_rejected'],
  ['a tool schema Google refuses', '\n⚠ agent executor error: Error 400, Message: Invalid JSON payload received. Unknown name "x" at function_declarations[0].parameters, Status: INVALID_ARGUMENT\n', false, 'request_rejected'],
  ['a tool name that is too long', '\n⚠ agent executor error: Error 400, Message: function_declarations[3].name: Invalid function name. Must be at most 64 characters, Status: INVALID_ARGUMENT\n', true, 'request_rejected'],
  ['the Gemini API turned off for the key\'s project', '\n⚠ agent executor error: Error 403, Message: Generative Language API has not been used in project 123 before or it is disabled., Status: PERMISSION_DENIED, Details: [reason:SERVICE_DISABLED]\n', false, 'access_denied'],
  ['a notice FLUJO does not know', '\n⚠ agent executor error: something new went wrong\n', true, 'google_refused'],
  ['Google not serving this country', '\n⚠ agent executor error: Error 400, Message: User location is not supported for the API use., Status: FAILED_PRECONDITION\n', false, 'google_refused'],
  ['a free tier not offered here', '\n⚠ agent executor error: Error 400, Message: Gemini API free tier is not available in your country. Please enable billing on your project., Status: FAILED_PRECONDITION\n', true, 'google_refused'],
])('%s is told as such, not as a passing outage', (_name, text, account, code) => {
  const problem = antigravityTextProblem(text, account);
  expect(problem).toMatchObject({ code, transient: false });
  expect(problem.message).not.toMatch(/project 123|Error \d{3}|executor|Status/);
  if (code !== 'sign_in_required' && code !== 'api_key_rejected') expect(problem.message).toContain(`Google's answer: "${googleAnswer(text)}"`);
});

test('Google\'s answer is its own sentence, without what can name the account', () => {
  expect(googleAnswer('\n⚠ agent executor error: generating and executing: transport error (InvalidArgument, HTTP 400): Request contains an invalid argument.: INVALID_ARGUMENT (code 400): Request contains an invalid argument.\n'))
    .toBe('Request contains an invalid argument.');
  expect(googleAnswer('⚠ agent executor error: Error 400, Message: The input token count exceeds the maximum number of tokens allowed (1048576)., Status: INVALID_ARGUMENT'))
    .toBe('The input token count exceeds the maximum number of tokens allowed (1048576).');
  const answer = googleAnswer('⚠ agent executor error: Error 403, Message: someone@example.com may not use projects/my-app-42 (project 123456789012), request 0b45fc7f-877f-4ca3-9c11-d6ee04524da8.\nSee https://console.cloud.google.com/x?project=my-app-42, Status: PERMISSION_DENIED');
  expect(answer).toBe('… may not use projects/… (project …), request ….  See …'.replace('  ', ' '));
  expect(googleAnswer(`⚠ agent executor error: ${'long '.repeat(200)}`)!.length).toBeLessThanOrEqual(301);
  expect(googleAnswer('nothing from Google')).toBeUndefined();
});

test('a Google sign-in address is told by its parsed host name', () => {
  expect(mentionsGoogleSignIn('Open https://accounts.google.com/o/oauth2/auth?client_id=x to sign in')).toBe(true);
  expect(mentionsGoogleSignIn('Open https://accounts.google.com.example.net/o/oauth2 to sign in')).toBe(false);
  expect(mentionsGoogleSignIn('See http://accounts.google.com/ or https://example.net/accounts.google.com/')).toBe(false);
});

test('the two recorded 429 notices are told apart: quota used up, or too many requests', () => {
  const [quota, rate] = notices.notices.filter(text => text.includes('Error 429'));
  expect(antigravityTextProblem(quota, false)).toMatchObject({ code: 'quota_exhausted' });
  expect(antigravityTextProblem(rate, false)).toMatchObject({ code: 'rate_limited' });
});

describe('an allowance that is used up', () => {
  const words = 'Individual quota reached. Please upgrade your subscription to increase your limits. Resets in';
  const now = Date.UTC(2026, 11, 29, 3, 14, 20);
  beforeEach(() => { jest.spyOn(Date, 'now').mockReturnValue(now); });
  afterEach(() => { jest.restoreAllMocks(); });

  test.each([
    ['the short notice of the chat', `\n⚠ ${words} 50m9s.\n`, '2026-12-29 at 04:05 UTC'],
    ['the long one with codes', `\n⚠ agent executor error: generating and executing: transport error (ResourceExhausted, HTTP 429): ${words} 50m9s.: RESOURCE_EXHAUSTED (code 429): ${words} 50m9s.\n`, '2026-12-29 at 04:05 UTC'],
    ['seconds', `⚠ ${words} 15s.`, '2026-12-29 at 03:15 UTC'],
    ['hours', `⚠ ${words} 4h59m0s.`, '2026-12-29 at 08:14 UTC'],
    ['a week', `⚠ ${words} 167h0m0s.`, '2027-01-05 at 02:15 UTC'],
    ['days', `⚠ ${words} 6d 3h.`, '2027-01-04 at 06:15 UTC'],
  ])('is no refusal, and says when it starts anew: %s', (_name, text, starts) => {
    const problem = antigravityTextProblem(text, true);
    expect(problem).toMatchObject({ code: 'quota_exhausted', status: 429, transient: false });
    expect(problem.message).toBe(`Google reports the Antigravity quota for this account or key is used up for now. It starts anew on ${starts}.`);
    const failure = { details: { status: 429, code: 'quota_exhausted', transient: false, message: problem.message }, message: problem.message };
    expect(planAutomaticRetry(failure)).toBeUndefined();
    expect(isPlanUsedUp(failure)).toBe(true);
    expect(usageLimitResetAt(problem.message)).toBe(Date.parse(`${starts.replace(' at ', 'T').replace(' UTC', '')}:00Z`));
  });

  test('is told without a time when Google names none', () => {
    expect(antigravityTextProblem('⚠ You have exhausted your quota on this model.', true)).toMatchObject({
      code: 'quota_exhausted', message: 'Google reports the Antigravity quota for this account or key is used up for now.',
    });
  });
});

test('a short notice FLUJO does not know keeps Google\'s own words instead of a guess', () => {
  expect(antigravityTextProblem('\n⚠ Something new happened to someone@example.com.\n', true)).toMatchObject({
    code: 'google_refused',
    message: 'Google\'s Antigravity service refused this request. Google\'s answer: "Something new happened to …"',
  });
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
  // agy waited for a browser sign-in on this computer that never came.
  for (const message of ['timed out waiting for authentication', 'Sign-in timed out. Try again.', 'couldn\'t open a web browser: exec: "xdg-open": not found']) {
    expect(authenticateProblem({ code: -32603, message }, true)).toMatchObject({ code: 'sign_in_required', transient: false });
  }
  expect(authenticateProblem(authenticate.missingKey.reply.error, false)).toMatchObject({ code: 'api_key_missing' });
  // A key profile never signs in to Google: "Authentication required" there is about the key.
  expect(authenticateProblem(before, false)).toMatchObject({ code: 'api_key_missing' });
  const unknown = authenticate.authenticate.find(entry => 'error' in entry.reply)!.reply as { error: { code: number; message: string } };
  expect(authenticateProblem(unknown.error, false)).toMatchObject({ code: 'agy_start_failed' });
  expect(authenticateProblem(new Error('socket closed'), false)).toMatchObject({ code: 'agy_start_failed' });
});

test('model and effort refusals from session/set_config_option', () => {
  expect(selectionProblem(configOptions.unknownModel.reply.error, undefined, [], true)).toMatchObject({ code: 'model_unavailable',
    message: 'The Antigravity CLI does not know this model. Reload the model list and choose a listed model.' });
  expect(selectionProblem(configOptions.unofferedLevel.reply.error, 'max', ['low', 'high'], false)).toMatchObject({ code: 'effort_unavailable',
    message: 'This Antigravity model has no "max" effort level. It offers low, high. Choose one of them in the model settings.' });
  expect(selectionProblem({ code: -32000, message: 'Authentication required' }, undefined, [], true)).toMatchObject({ code: 'sign_in_required' });
  expect(selectionProblem({ code: -32000, message: 'Authentication required' }, undefined, [], false)).toMatchObject({ code: 'agy_stopped' });
});

test('other request failures: signed out elsewhere, suspension, or FLUJO\'s fallback', () => {
  expect(requestProblem({ code: -32000, message: 'Authentication required' }, true, 'agy_stopped')).toMatchObject({ code: 'sign_in_required' });
  expect(requestProblem({ code: -32000, message: 'Authentication required' }, false, 'agy_start_failed')).toMatchObject({ code: 'agy_stopped' });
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
