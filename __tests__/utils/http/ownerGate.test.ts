import { noteContainerCallers } from '@/utils/http/callers';
import { assertLocalRequest, hasOwnerGateProof } from '@/utils/http/localRequest';

const GATE = 'gate-0123456789abcdefghijklmnopqrstuvwxyz';

/** A request as Caddy forwards it after the owner signed in: Host and Origin rewritten to localhost, forwarding headers added. */
function throughGate(headers: Record<string, string> = {}, method = 'GET') {
  return new Request('http://localhost:4200/api/factory-observatory?fleets', { method, headers: {
    host: 'localhost:4200', origin: 'http://localhost:4200', 'x-forwarded-for': '203.0.113.7', 'x-forwarded-host': 'flujo-harness.fly.dev',
    'x-forwarded-proto': 'https', ...headers } });
}

const saved = { ...process.env };
beforeEach(() => { process.env.FLUJO_OWNER_GATE_TOKEN = GATE; process.env.FLUJO_EXPOSURE_MODE = 'localhost'; });
afterEach(() => { process.env = { ...saved }; noteContainerCallers(undefined); });

test('through their own sign-in the owner counts as at the computer, except for what belongs to the computer itself', () => {
  const request = throughGate({ 'x-flujo-owner-gate': GATE, 'sec-fetch-site': 'same-origin' }, 'POST');
  expect(hasOwnerGateProof(request)).toBe(true);
  expect(assertLocalRequest(request, { strictLoopback: true })).toBeNull();
  expect(assertLocalRequest(request, { strictLoopback: true, thisComputerOnly: true })?.status).toBe(403);
});

test('in Docker, too, FLUJO says that the computer itself is needed, and not that it cannot see who is there', async () => {
  noteContainerCallers({ mark: 'mark' });
  const request = throughGate({ 'x-flujo-owner-gate': GATE, 'sec-fetch-site': 'same-origin' }, 'POST');
  const codeOf = async (asked: Request) => (await assertLocalRequest(asked, { strictLoopback: true, thisComputerOnly: true })?.json())?.code;
  await expect(codeOf(request)).resolves.toBe('THIS_COMPUTER_ONLY');
  await expect(codeOf(throughGate({}, 'POST'))).resolves.toBe('COMPUTER_UNKNOWN');
});

test('another website cannot use the sign-in a browser sends along', () => {
  const statusOf = (method: string, site?: string) => assertLocalRequest(
    throughGate({ 'x-flujo-owner-gate': GATE, ...(site && { 'sec-fetch-site': site }) }, method), { strictLoopback: true })?.status ?? 200;
  const answers = ['same-origin', 'none', undefined, 'same-site', 'cross-site'].map(site => [site, statusOf('GET', site), statusOf('POST', site)]);
  expect(answers).toEqual([['same-origin', 200, 200], ['none', 200, 403], [undefined, 200, 403], ['same-site', 403, 403], ['cross-site', 403, 403]]);
});

test('without the right proof, a forwarded request stays refused', () => {
  for (const headers of [{} as Record<string, string>, { 'x-flujo-owner-gate': `${GATE.slice(0, -1)}x` }, { 'x-flujo-owner-gate': GATE.slice(1) }]) {
    expect(assertLocalRequest(throughGate(headers), { strictLoopback: true })?.status).toBe(403);
  }
  // A token shorter than 32 characters is not a token.
  process.env.FLUJO_OWNER_GATE_TOKEN = 'short-gate';
  expect(hasOwnerGateProof(throughGate({ 'x-flujo-owner-gate': 'short-gate' }))).toBe(false);
  delete process.env.FLUJO_OWNER_GATE_TOKEN;
  expect(hasOwnerGateProof(throughGate({ 'x-flujo-owner-gate': '' }))).toBe(false);
});

test('the proof does not stretch the exposure rules: localhost mode and a loopback Host and Origin', () => {
  const proof = { 'x-flujo-owner-gate': GATE };
  expect(assertLocalRequest(throughGate({ ...proof, host: 'flujo-harness.fly.dev' }), { strictLoopback: true })?.status).toBe(403);
  expect(assertLocalRequest(throughGate({ ...proof, origin: 'https://evil.example' }), { strictLoopback: true })?.status).toBe(403);
  process.env.FLUJO_EXPOSURE_MODE = 'public';
  expect(assertLocalRequest(throughGate(proof), { strictLoopback: true })?.status).toBe(403);
});
