import { assertLocalRequest, hasOwnerGateProof } from '@/utils/http/localRequest';

const GATE = 'gate-0123456789abcdefghijklmnopqrstuvwxyz';

/** A request as Caddy forwards it after the owner signed in: Host and Origin rewritten to localhost, forwarding headers added. */
function throughGate(headers: Record<string, string> = {}) {
  return new Request('http://localhost:4200/api/factory-observatory?fleets', { headers: {
    host: 'localhost:4200', origin: 'http://localhost:4200', 'x-forwarded-for': '203.0.113.7', 'x-forwarded-host': 'flujo-harness.fly.dev',
    'x-forwarded-proto': 'https', ...headers } });
}

const saved = { ...process.env };
beforeEach(() => { process.env.FLUJO_OWNER_GATE_TOKEN = GATE; process.env.FLUJO_EXPOSURE_MODE = 'localhost'; });
afterEach(() => { process.env = { ...saved }; });

test('a request through the owner gate opens only routes that opt in', () => {
  const request = throughGate({ 'x-flujo-owner-gate': GATE });
  expect(hasOwnerGateProof(request)).toBe(true);
  expect(assertLocalRequest(request, { strictLoopback: true, ownerGate: true })).toBeNull();
  expect(assertLocalRequest(request, { strictLoopback: true })?.status).toBe(403);
});

test('without the right proof, a forwarded request stays refused', () => {
  for (const headers of [{} as Record<string, string>, { 'x-flujo-owner-gate': `${GATE.slice(0, -1)}x` }, { 'x-flujo-owner-gate': GATE.slice(1) }]) {
    expect(assertLocalRequest(throughGate(headers), { strictLoopback: true, ownerGate: true })?.status).toBe(403);
  }
  // A token shorter than 32 characters is not a token.
  process.env.FLUJO_OWNER_GATE_TOKEN = 'short-gate';
  expect(hasOwnerGateProof(throughGate({ 'x-flujo-owner-gate': 'short-gate' }))).toBe(false);
  delete process.env.FLUJO_OWNER_GATE_TOKEN;
  expect(hasOwnerGateProof(throughGate({ 'x-flujo-owner-gate': '' }))).toBe(false);
});

test('the proof does not stretch the exposure rules: localhost mode and a loopback Host and Origin', () => {
  const proof = { 'x-flujo-owner-gate': GATE };
  expect(assertLocalRequest(throughGate({ ...proof, host: 'flujo-harness.fly.dev' }), { strictLoopback: true, ownerGate: true })?.status).toBe(403);
  expect(assertLocalRequest(throughGate({ ...proof, origin: 'https://evil.example' }), { strictLoopback: true, ownerGate: true })?.status).toBe(403);
  process.env.FLUJO_EXPOSURE_MODE = 'public';
  expect(assertLocalRequest(throughGate(proof), { strictLoopback: true, ownerGate: true })?.status).toBe(403);
});
