import { assertOwnerWriteRequest } from '@/utils/http/localRequest';

/**
 * #1817: the swarm fleets' controls are the first route that CHANGES something and accepts the owner's sign-in gate.
 * The gate (Caddy with basic auth) rewrites Host and Origin to localhost and a browser sends its sign-in along with a
 * request another site starts, so only what the browser itself says (Sec-Fetch-Site) and a JSON body with FLUJO's
 * own header let a write through.
 */
const GATE = 'gate-0123456789abcdefghijklmnopqrstuvwxyz';
const OWN_PAGE = { 'content-type': 'application/json', 'x-flujo-owner-action': '1', 'sec-fetch-site': 'same-origin' };

/** As Caddy forwards it after the owner signed in. */
function throughGate(headers: Record<string, string>) {
  return new Request('http://localhost:4200/api/factory-observatory/fleets', { method: 'POST', body: '{}', headers: {
    host: 'localhost:4200', origin: 'http://localhost:4200', 'x-forwarded-for': '203.0.113.7', 'x-forwarded-host': 'flujo-harness.fly.dev',
    'x-forwarded-proto': 'https', 'x-flujo-owner-gate': GATE, ...headers } });
}
/** Straight to FLUJO on this machine. */
function onMachine(headers: Record<string, string>) {
  return new Request('http://localhost:4200/api/factory-observatory/fleets', { method: 'POST', body: '{}', headers: { host: 'localhost:4200', ...headers } });
}
const without = (headers: Record<string, string>, name: string) => Object.fromEntries(Object.entries(headers).filter(([key]) => key !== name));

const saved = { ...process.env };
beforeEach(() => { process.env.FLUJO_OWNER_GATE_TOKEN = GATE; process.env.FLUJO_EXPOSURE_MODE = 'localhost'; });
afterEach(() => { process.env = { ...saved }; });

test('the owner\'s own page through the sign-in gate may change the fleets', () => {
  expect(assertOwnerWriteRequest(throughGate(OWN_PAGE))).toBeNull();
  expect(assertOwnerWriteRequest(throughGate({ ...OWN_PAGE, 'content-type': 'application/json; charset=utf-8' }))).toBeNull();
});

test('another site cannot use the owner\'s sign-in to change the fleets', () => {
  // The gate rewrote Origin to localhost, but the browser says where the request really came from.
  for (const site of ['cross-site', 'same-site', 'none']) {
    expect(assertOwnerWriteRequest(throughGate({ ...OWN_PAGE, 'sec-fetch-site': site }))?.status).toBe(403);
  }
  // A browser that does not say (or a script through the gate) is not trusted behind the gate.
  expect(assertOwnerWriteRequest(throughGate(without(OWN_PAGE, 'sec-fetch-site')))?.status).toBe(403);
  // A form post (no CORS preflight) cannot send JSON or FLUJO's header.
  for (const contentType of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data']) {
    expect(assertOwnerWriteRequest(throughGate({ ...OWN_PAGE, 'content-type': contentType }))?.status).toBe(403);
  }
  expect(assertOwnerWriteRequest(throughGate(without(OWN_PAGE, 'x-flujo-owner-action')))?.status).toBe(403);
  expect(assertOwnerWriteRequest(throughGate({ ...OWN_PAGE, 'x-flujo-owner-action': 'yes' }))?.status).toBe(403);
});

test('the gate proof must be right, and only counts in localhost mode with a loopback Host and Origin', () => {
  expect(assertOwnerWriteRequest(throughGate({ ...OWN_PAGE, 'x-flujo-owner-gate': `${GATE.slice(0, -1)}x` }))?.status).toBe(403);
  expect(assertOwnerWriteRequest(throughGate({ ...OWN_PAGE, 'x-flujo-owner-gate': '' }))?.status).toBe(403);
  expect(assertOwnerWriteRequest(throughGate({ ...OWN_PAGE, host: 'flujo-harness.fly.dev' }))?.status).toBe(403);
  expect(assertOwnerWriteRequest(throughGate({ ...OWN_PAGE, origin: 'https://evil.example' }))?.status).toBe(403);
  delete process.env.FLUJO_OWNER_GATE_TOKEN;
  expect(assertOwnerWriteRequest(throughGate(OWN_PAGE))?.status).toBe(403);
  process.env.FLUJO_OWNER_GATE_TOKEN = GATE;
  for (const mode of ['network', 'public']) {
    process.env.FLUJO_EXPOSURE_MODE = mode;
    expect(assertOwnerWriteRequest(throughGate(OWN_PAGE))?.status).toBe(403);
  }
});

test('on the machine itself: FLUJO\'s own page, or a native client, under the strict loopback rule', () => {
  expect(assertOwnerWriteRequest(onMachine({ ...OWN_PAGE, origin: 'http://localhost:4200' }))).toBeNull();
  // A native client (curl) sends no Sec-Fetch-Site and no Origin.
  expect(assertOwnerWriteRequest(onMachine(without(OWN_PAGE, 'sec-fetch-site')))).toBeNull();
  expect(assertOwnerWriteRequest(onMachine({ ...OWN_PAGE, 'sec-fetch-site': 'cross-site', origin: 'https://evil.example' }))?.status).toBe(403);
  expect(assertOwnerWriteRequest(onMachine({ ...OWN_PAGE, 'sec-fetch-site': 'same-site' }))?.status).toBe(403);
  expect(assertOwnerWriteRequest(onMachine({ ...OWN_PAGE, origin: 'https://evil.example' }))?.status).toBe(403);
  expect(assertOwnerWriteRequest(onMachine({ ...OWN_PAGE, host: 'flujo.example.com' }))?.status).toBe(403);
  // Forwarded by a proxy without the gate proof: not on the machine.
  expect(assertOwnerWriteRequest(onMachine({ ...OWN_PAGE, 'x-forwarded-for': '203.0.113.7' }))?.status).toBe(403);
  expect(assertOwnerWriteRequest(onMachine({ ...OWN_PAGE, 'content-type': 'text/plain' }))?.status).toBe(403);
  process.env.FLUJO_EXPOSURE_MODE = 'network';
  expect(assertOwnerWriteRequest(onMachine(OWN_PAGE))?.status).toBe(403);
});
