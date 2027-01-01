/**
 * @jest-environment ./jest.environment.jsdom.cjs
 * @jest-environment-options {"customExportConditions": ["node", "node-addons"]}
 */
import '../../jest.setup.jsdom';
import { openPage } from '../helpers/pageBesideServer';
import { cleanup, configure, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { personasService } from '@/frontend/services/personas';
import { rolesService } from '@/frontend/services/roles';
import { letTheBrowserMeasure } from '../helpers/browserParts';
import { RealChatServer } from '../helpers/realChatServer';
import { waitUntil, wordsOfPage } from '../helpers/waitFor';

jest.setTimeout(180_000);
configure({ asyncUtilTimeout: 60_000 });

let flujo: RealChatServer;
const openWorld = () => openPage('app/world/page');
const reload = async () => {
  cleanup();
  await openWorld();
};
const pageSays = (words: string) => waitUntil(() => wordsOfPage().includes(words), { waitingFor: `the page to say ${words}` });
const press = async (name: string | RegExp, part: HTMLElement = document.body) => {
  await waitFor(() => expect(within(part).getByRole('button', { name })).toBeEnabled());
  fireEvent.click(within(part).getByRole('button', { name }));
};
const message = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Talk to me or write here…' });
const write = async (text: string) => {
  fireEvent.change(message(), { target: { value: text } });
  await press('Send');
};
const ask = async (address: string, method = 'GET', body?: unknown) => {
  const answer = await fetch(address, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  if (!answer.ok) throw new Error(`${method} ${address}: ${answer.status} ${await answer.text()}`);
  return answer;
};

beforeEach(async () => {
  letTheBrowserMeasure();
  global.IntersectionObserver = class { observe() {} disconnect() {} unobserve() {} } as unknown as typeof IntersectionObserver;
  Element.prototype.scrollTo = () => undefined;
  window.localStorage.clear();
  flujo = await RealChatServer.start();
});

afterEach(async () => {
  cleanup();
  await flujo.close();
});

describe('everyday work in the World', () => {
  it('begins without an AI, wakes up once one is connected, and keeps its chat over a reload and a restart', async () => {
    const [played] = await flujo.part<typeof import('@/backend/services/model')>('backend/services/model').modelService.loadModels();
    await ask('/api/model/played', 'DELETE');
    await openWorld();
    await screen.findByRole('heading', { name: 'A world waiting to wake.' });
    await write('Plan my garden');
    const connect = await screen.findByRole('dialog', { name: 'Connect your AI' });
    fireEvent.click(await within(connect).findByRole('button', { name: /More AI options/ }));
    expect((await screen.findByTitle('Open in FLUJO')).getAttribute('src')).toMatch(/^\/models\?/);

    await ask('/api/model', 'POST', { ...played, ApiKey: 'played' });
    fireEvent.click(within(screen.getByRole('region', { name: 'Open in FLUJO' })).getByRole('button', { name: 'Close' }));
    await screen.findByRole('heading', { name: 'What shall we do today?' });
    flujo.ai.thinks = true;
    await press('Send');
    await flujo.ai.goOn('Plan my garden', 'First we plant beans.');
    await pageSays('First we plant beans.');
    await press(/^See details/);
    expect(within(screen.getByLabelText('View chat')).getByText('Plan my garden')).toBeVisible();

    cleanup();
    await flujo.restart();
    await openWorld();
    await pageSays('First we plant beans.');
    await write('And then?');
    await flujo.ai.goOn('And then?', 'Then we water them.');
    await pageSays('Then we water them.');
    expect(screen.queryByRole('alert')).toBeNull();

    await reload();
    await pageSays('Then we water them.');
    await press('Options');
    await press('New chat');
    await screen.findByRole('heading', { name: 'What shall we do today?' });
  });

  it('takes an instruction while it works, and stopping it is no error', async () => {
    await openWorld();
    await screen.findByRole('heading', { name: 'What shall we do today?' });
    flujo.ai.thinks = true;
    await write('Count the trees');
    await flujo.ai.begin('Count the trees', 'One, two');
    await write('Only the apple trees');
    await waitUntil(() => message().value === '', { waitingFor: 'the instruction to be taken' });
    await press('Stop work');
    await pageSays('Here with you');
    expect(screen.queryByRole('alert')).toBeNull();
    await write('Go on');
    await flujo.ai.goOn('Go on', 'Seven apple trees.');
    await pageSays('Seven apple trees.');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('talks with an agent and with one that has a memory from their places, and says when one needs the person', async () => {
    const role = await rolesService.create({ name: 'Gardener', prompt: 'You know plants.' });
    await personasService.create({
      name: 'Maya', mission: 'Help with the garden', roleVersionId: role.currentVersionId, interruptionPolicy: 'queue',
      appRefs: [], behaviorFlowRefs: [], idempotencyKey: 'maya', initialMemories: [],
    });
    await openWorld();
    await press('Explore my world');
    await press(/^Agent Workshop/);
    await press(/^Talk · Agent/);
    await screen.findByRole('heading', { name: 'Agent' });
    flujo.ai.thinks = true;
    await write('Which day?');
    await flujo.ai.goOn('Which day?', [{ name: 'question', args: { questions: [{ prompt: 'Monday or Friday?', options: ['Monday', 'Friday'] }] } }]);
    await press(/^I need you/);
    expect((await screen.findByTitle('Open in FLUJO')).getAttribute('src')).toMatch(/^\/chat\?conversation=/);
    await press('Close', screen.getByRole('region', { name: 'Open in FLUJO' }));
    const { matters } = await flujo.api().needsYou();
    await flujo.api().answerMatter(matters[0].id, { action: 'answer', answers: [['Friday']] });
    await flujo.ai.goOn('Friday', 'We meet on Friday.');
    await pageSays('We meet on Friday.');

    await reload();
    await pageSays('We meet on Friday.');
    await press('Explore my world');
    await press(/^Homes/);
    await press(/^Talk · Maya/);
    await screen.findByRole('heading', { name: 'Maya' });
    await write('Hello Maya');
    await flujo.ai.goOn('Hello Maya', 'The roses bloom.');
    await pageSays('The roses bloom.');
    await reload();
    await pageSays('The roses bloom.');
    await press('Options');
    await press(/^Maya/);
    await screen.findByRole('heading', { name: 'What shall we do today?' });
  });

  it('works with the AI that is chosen for the World alone, also one that works in an order', async () => {
    const [played] = await flujo.part<typeof import('@/backend/services/model')>('backend/services/model').modelService.loadModels();
    await ask('/api/model', 'POST', { ...played, id: 'second', name: 'second', ApiKey: 'played' });
    await ask('/api/model', 'POST', { id: 'order', name: 'policy/order', displayName: 'First this, then that', ApiKey: '',
      fallbackPolicy: { modelIds: ['played', 'second'], triggers: ['timeout'] } });
    await openWorld();
    await press('Options');
    await press(/^played/);
    const connect = await screen.findByRole('dialog', { name: 'Connect your AI' });
    await press(/First this, then that/, connect);
    await press('Connect and verify', connect);
    await waitUntil(() => !screen.queryByRole('dialog'), { waitingFor: 'the connection to be tested' });
    await press('Options');
    await screen.findByRole('button', { name: /^First this, then that/ });
    await press(/Orbit/);
    fireEvent.change(screen.getByRole('combobox', { name: 'Language' }), { target: { value: 'de' } });
    await screen.findByRole('heading', { name: 'Was machen wir heute?' });
    await reload();
    await screen.findByRole('heading', { name: 'Was machen wir heute?' });
    await press('Optionen');
    await screen.findByRole('button', { name: /^First this, then that/ });
    expect(screen.getByRole('button', { name: /Orbit/ })).toHaveAttribute('aria-pressed', 'true');
  });

  it('shows a result it made in the archive, also a long one, and opens the chat it comes from', async () => {
    await openWorld();
    await screen.findByRole('heading', { name: 'What shall we do today?' });
    flujo.ai.thinks = true;
    await write('Write the plan');
    await flujo.ai.goOn('Write the plan', [{ name: 'write_resource', args: { name: 'world-result', content: `# Beans\n${'and water '.repeat(20_000)}` } }]);
    await flujo.ai.goOn('Write the plan', 'It is written.');
    await pageSays('It is written.');
    await press('Explore my world');
    await press(/^Archive/);
    await press(/world-result/);
    const result = await screen.findByRole('complementary', { name: 'world-result' });
    await within(result).findByText(/^# Beans/);
    await press(/^View chat/, result);
    expect((await screen.findByTitle('Open in FLUJO')).getAttribute('src')).toMatch(/^\/chat\?conversation=/);
  });
});
