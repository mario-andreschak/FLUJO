/** @jest-environment ./jest.environment.jsdom.cjs */
import { createSetupServices } from '@/frontend/chat/setup/services';
import { readEncryptionStatus } from '@/frontend/utils/encryptionStatus';

type Answers = Record<string, () => unknown>;

/** The server of FLUJO as far as these requests need it. A way without an answer is a lost connection. */
const answerWith = (answers: Answers) => {
  global.fetch = jest.fn(async (url: string) => {
    const answer = (answers[url] ?? answers[url.split('?')[0]])?.();
    if (answer === undefined) throw new TypeError('Failed to fetch');
    return { ok: true, status: 200, headers: new Map([['content-type', 'application/json']]), json: async () => answer };
  }) as unknown as typeof fetch;
};

const step = (id: string, type: string) => ({ id, type, data: { type, label: `Step ${id}` }, position: { x: 0, y: 0 } });
const mail = { id: 'mail', name: 'Mail helper', nodes: [step('s', 'start'), step('a', 'finish'), step('b', 'process'), { ...step('c', 'subflow'), data: { type: 'subflow', label: 'Subflow Node' } }], edges: [] };
const chatgpt = { id: 'chatgpt', name: 'gpt', displayName: 'ChatGPT', provider: 'codex', adapter: 'codex-cli', ApiKey: '' };

test('agents that cannot be read are not taken for none, also when they were read before', async () => {
  const services = createSetupServices();
  const chosen = { kind: 'agent', id: 'mail', name: 'Mail helper' } as const;
  answerWith({});
  await expect(services.agents()).rejects.toThrow();
  answerWith({ '/api/flow': () => [mail] });
  expect(await services.agents()).toEqual([{ id: 'mail', name: 'Mail helper', description: undefined }]);
  expect(await services.startsOf(chosen)).toEqual([{ id: 'b', name: 'Step b', kind: 'process' }, { id: 'c', name: '', kind: 'subflow' }]);
  answerWith({});
  await expect(services.agents()).rejects.toThrow();
  await expect(services.startsOf(chosen)).rejects.toThrow();
});

test('the parts an agent with memory works with are no agents one can choose', async () => {
  answerWith({ '/api/flow': () => [mail, { ...mail, id: 'inner', name: 'Core', personaOwnership: { personaId: 'anna', kind: 'core' } }] });
  expect((await createSetupServices().agents()).map(({ id }) => id)).toEqual(['mail']);
});

test('what other machines share is asked only when there are some, without what is used here already', async () => {
  answerWith({ '/api/fleet/linked': () => ({ machines: [] }) });
  expect(await createSetupServices().sharedByMachines()).toEqual([]);
  const offers = { models: [{ id: '1', name: 'Brain', callAs: 'model-Brain', payment: 'chatgpt' }, { id: '2', name: 'Painter', callAs: 'model-Painter' }], agents: [{ id: '3', name: 'Shop', callAs: 'flow-Shop' }], tools: [] };
  const usedHere = [{ kind: 'model', id: 'model-Brain', offered: 'Brain', localId: 'fleet:x', name: 'Brain · Laptop' }];
  answerWith({
    '/api/fleet/linked': () => ({ machines: [{ machineId: 'm', name: 'Laptop' }] }),
    '/api/fleet/directory': () => ({ machines: [
      { machineId: 'm', name: 'Laptop', scopesHeld: ['models'], offers, usedHere },
      { machineId: 'n', name: 'Attic', scopesHeld: ['read'], offers, usedHere: [] },
      { machineId: 'o', name: 'Asleep', scopesHeld: ['models'], usedHere: [] },
    ] }),
  });
  expect(await createSetupServices().sharedByMachines()).toEqual([
    { kind: 'model', name: 'Painter', callAs: 'model-Painter', machineId: 'm', machineName: 'Laptop' },
    { kind: 'agent', name: 'Shop', callAs: 'flow-Shop', machineId: 'm', machineName: 'Laptop' },
  ]);
});

test('an agent made of a chat keeps what was chosen for its AI', async () => {
  answerWith({ '/api/flow/model-agent': () => ({ flowId: 'new', name: 'Travel' }) });
  const setup = { answerer: { kind: 'ai', id: 'claude', name: 'Claude' }, apps: [], level: 'ask', options: { effort: 'high' } } as const;
  expect(await createSetupServices().saveAsAgent('id', 'Travel', { ...setup, apps: [] })).toEqual({ id: 'new', name: 'Travel' });
  const [, { body }] = (fetch as jest.Mock).mock.calls[0];
  expect(JSON.parse(body)).toMatchObject({ modelId: 'claude', name: 'Travel', options: { effort: 'high' } });
});

test.each([
  ['uninitialized', false, false],
  ['legacy-default', true, true],
  ['legacy-default', false, false],
  ['passphrase', true, false],
  ['operator-file', true, false],
  ['os-store', true, false],
  ['migration-pending', false, false],
])('whether the saved keys need a password of the person: %s, real keys: %s', async (protection, holdsKeys, needsOne) => {
  answerWith({ '/api/encryption/secure': () => ({ initialized: true, locked: false, protection, ...(holdsKeys && { holdsKeys }) }) });
  expect(await createSetupServices().keysHaveNoPassword()).toBe(needsOne);
});

test('the page asks once whether FLUJO is locked and has a password, and again later or on another page', async () => {
  const services = createSetupServices();
  const lock = { initialized: true, locked: false, protection: 'legacy-default', holdsKeys: true };
  answerWith({ '/api/encryption/secure': () => lock });
  await readEncryptionStatus('default-workspace');
  expect(await services.keysHaveNoPassword()).toBe(true);
  expect(fetch).toHaveBeenCalledTimes(1);

  answerWith({ '/api/encryption/secure': () => ({ ...lock, protection: 'passphrase' }) });
  expect(await services.keysHaveNoPassword()).toBe(false);

  await readEncryptionStatus('default-workspace');
  window.history.pushState(null, '', '/another-page');
  answerWith({ '/api/encryption/secure': () => lock });
  expect(await services.keysHaveNoPassword()).toBe(true);
});

test('an agent that was renamed elsewhere has its new name', async () => {
  const services = createSetupServices();
  answerWith({ '/api/flow': () => [mail] });
  await services.agents();
  answerWith({ '/api/flow': () => [{ ...mail, name: 'Post helper' }] });
  expect(await services.agents()).toMatchObject([{ name: 'Post helper' }]);
});

test('AIs, apps and folders that cannot be read are not taken for none', async () => {
  const services = createSetupServices();
  answerWith({});
  await expect(services.ais()).rejects.toThrow();
  await expect(services.apps()).rejects.toThrow();
  await expect(services.projects()).rejects.toThrow();
});

test('a server that says no is told apart from one that does not answer', async () => {
  global.fetch = jest.fn(async () => ({ ok: false, status: 403, json: async () => ({ error: 'No' }) })) as unknown as typeof fetch;
  await expect(createSetupServices().projects()).rejects.toMatchObject({ message: 'No', status: 403 });
});

test('what the program of an AI lists is asked for apart from what is saved', async () => {
  const services = createSetupServices();
  answerWith({ '/api/model': () => [chatgpt] });
  expect((await services.optionsOf('chatgpt')).effortLevels).toEqual(expect.arrayContaining(['low', 'medium', 'high']));
  await expect(services.listedOptionsOf('chatgpt')).rejects.toThrow();
  answerWith({
    '/api/model': () => [chatgpt],
    '/api/model/provider': () => ({ models: [{ id: 'gpt', name: 'gpt', reasoningEfforts: ['low', 'high'], serviceTiers: ['priority'] }] }),
  });
  expect(await services.listedOptionsOf('chatgpt')).toMatchObject({ effortLevels: ['low', 'high'], priority: true });
});

test('apps have the names people see', async () => {
  answerWith({
    '/api/mcp/servers': () => [{ name: 'desk__files', shownName: 'Files · Desk' }, { name: 'mail' }, { name: 'off', disabled: true }],
    '/api/mcp/status': () => ({ desk__files: { status: 'connected' }, mail: { status: 'requires_authentication' }, off: { status: 'disconnected' } }),
  });
  expect(await createSetupServices().apps()).toEqual([
    { server: 'desk__files', name: 'Files · Desk', needsAttention: false },
    { server: 'mail', name: 'mail', needsAttention: true },
  ]);
});
