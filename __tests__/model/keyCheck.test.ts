import { checkKey } from '@/backend/services/model/keyCheck';
import { KEY_SERVICES } from '@/shared/types/model/keyCheck';

const answerWith = (status: number, body: unknown) => {
  global.fetch = jest.fn(async () => new Response(JSON.stringify(body), { status })) as typeof fetch;
};
const asked = () => {
  const [address, { headers, redirect }] = jest.mocked(fetch).mock.calls[0] as [string, { headers: Record<string, string>; redirect: string }];
  return { address, headers, redirect };
};

it.each([
  ['anthropic', 401, { error: { type: 'authentication_error' } }],
  ['openai', 401, { error: { code: 'invalid_api_key' } }],
  ['openrouter', 401, { error: { message: 'User not found.' } }],
  ['requesty', 403, { error: { message: 'Invalid authorization token' } }],
  ['gemini', 400, { error: { status: 'INVALID_ARGUMENT', details: [{ reason: 'API_KEY_INVALID' }] } }],
] as const)('hears that %s does not know a key', async (service, status, body) => {
  answerWith(status, body);
  expect(await checkKey(service, 'wrong')).toEqual({ isRefused: true, ais: [] });
});

it.each([
  ['openai', 403, { error: { message: 'You have insufficient permissions for this operation.' } }],
  ['openai', 401, { error: { message: 'You have insufficient permissions for this operation. Missing scopes: api.model.read.' } }],
  ['anthropic', 529, { error: { type: 'overloaded_error' } }],
  ['gemini', 400, { error: { status: 'FAILED_PRECONDITION' } }],
] as const)('does not call a key wrong when %s says something else (%s)', async (service, status, body) => {
  answerWith(status, body);
  expect(await checkKey(service, 'right')).toEqual({ isRefused: false, ais: [] });
});

it.each(KEY_SERVICES)('refuses a key for %s that was copied shortened, without asking', async service => {
  answerWith(200, {});
  for (const shortened of ['sk-ant…igAA', 'sk-••••••••']) {
    expect(await checkKey(service, shortened)).toEqual({ isRefused: true, ais: [] });
  }
  expect(fetch).not.toHaveBeenCalled();
});

it.each(KEY_SERVICES)('refuses nothing when %s cannot be reached', async service => {
  global.fetch = jest.fn(async () => { throw new TypeError('fetch failed'); });
  expect(await checkKey(service, 'right')).toEqual({ isRefused: false, ais: [] });
});

it('names the AIs a service lists', async () => {
  answerWith(200, { data: [{ id: 'claude-sonnet-5-6' }, { id: 'claude-haiku-5-5' }, {}] });
  expect(await checkKey('anthropic', 'right')).toEqual({ isRefused: false, ais: ['claude-sonnet-5-6', 'claude-haiku-5-5'] });
  answerWith(200, { models: [{ name: 'models/gemini-helium' }] });
  expect(await checkKey('gemini', 'right')).toEqual({ isRefused: false, ais: ['gemini-helium'] });
  answerWith(200, { data: { label: 'a key of OpenRouter' } });
  expect(await checkKey('openrouter', 'right')).toEqual({ isRefused: false, ais: [] });
});

it.each(KEY_SERVICES)('sends the key only to %s, in a header, and follows it nowhere else', async service => {
  answerWith(200, {});
  await checkKey(service, 'the-key');
  const { address, headers, redirect } = asked();
  expect(address).toMatch(/^https:\/\//);
  expect(address).not.toContain('the-key');
  expect(Object.values(headers).join(' ')).toContain('the-key');
  expect(redirect).toBe('error');
});
