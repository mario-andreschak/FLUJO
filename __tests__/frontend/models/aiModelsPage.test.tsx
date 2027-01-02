/** @jest-environment ./jest.environment.jsdom.cjs */

import { act, configure, fireEvent, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { machineChangeUndone } from '@/frontend/components/MachineChanges/machineChanges';
import type { Flow } from '@/shared/types/flow';
import { getModelService } from '@/frontend/services/model';
import { reach } from '@/frontend/services/reach';
import { DEFAULT_FLUJO_AGENT_ID } from '@/shared/flujoAgent';
import { installChangeStream } from '../../helpers/changeStream';
import { entry } from '../automations/automations';
import { model, renderPage, rowNames, rows, startAfresh } from './aiModelsPage';
import { recentlyDeleted } from '../../helpers/missingThings';

jest.mock('next/navigation', () => {
  let navigation: ReturnType<typeof import('../navigationOfTheWindow').navigationOfTheWindow> | undefined;
  const get = () => navigation ??= jest.requireActual<typeof import('../navigationOfTheWindow')>('../navigationOfTheWindow').navigationOfTheWindow();
  return {
    useRouter: () => get().useRouter(), usePathname: () => get().usePathname(), useSearchParams: () => get().useSearchParams(),
  };
});
jest.mock('@/frontend/contexts/AskFlujoContext', () => ({ useAskFlujoPage: jest.fn() }));

const three = () => [model('Claude', { standInId: undefined }), model('GPT'), model('Qwen')];
const details = () => screen.getByRole('region', { name: /./ });
const click = (element: HTMLElement) => { fireEvent.click(element); };
const openChoices = (element: HTMLElement) => { fireEvent.mouseDown(element); };
const type = (element: HTMLElement, value: string) => { fireEvent.change(element, { target: { value } }); };
const menuOf = (name: string) => { click(screen.getByRole('button', { name: `More for ${name}` })); };
const arrange = (by: string) => {
  click(screen.getByRole('button', { name: 'Sort and group' }));
  click(screen.getByRole('radio', { name: by }));
  fireEvent.keyDown(screen.getByRole('dialog', { name: 'Sort and group' }), { key: 'Escape' });
};
const choose = (name: string) => click(screen.getByRole('menuitem', { name }));

// jsdom knows no container widths, so it shows one pane at a time. A person at a computer sees both.
configure({ defaultHidden: true });

beforeAll(() => {
  global.IntersectionObserver = class { observe() {} disconnect() {} unobserve() {} } as unknown as typeof IntersectionObserver;
  global.ResizeObserver = class { observe() {} disconnect() {} unobserve() {} } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView = () => {};
});
beforeEach(startAfresh);
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it.each([[true, 1], [false, 0]])('says that the AIs could not be read only while FLUJO can be reached (%s)', async (isReached, count) => {
  jest.spyOn(reach, 'is').mockReturnValue(isReached);
  renderPage([], { readModels: async () => { throw new Error('gone'); } });
  await act(async () => {});
  expect(screen.queryAllByRole('button', { name: 'Try again' })).toHaveLength(count);
});

it('says where one is before the AIs are read', async () => {
  renderPage(three());
  expect(screen.queryByText('Claude')).not.toBeInTheDocument();
  expect(screen.getByRole('heading', { level: 1, name: 'AI models' })).toBeInTheDocument();
  expect(screen.queryByText('Your chats and agents use these.')).toBeNull();
  expect(await screen.findByRole('heading', { level: 2, name: 'Claude' })).toBeInTheDocument();
});

it('says once above the list when every AI runs here for free', async () => {
  const local = (name: string) => model(name, { provider: 'ollama', baseUrl: 'http://localhost:11434/v1', ApiKey: 'ollama' });
  renderPage([local('Llama'), local('Qwen')]);
  await screen.findByRole('heading', { level: 2, name: 'Llama' });
  expect(rows().filter(row => row.textContent?.includes('Runs on this computer, costs nothing'))).toHaveLength(0);
  expect(screen.getByText('Runs on this computer, costs nothing', { selector: '[data-models-common-fact]' })).toBeInTheDocument();
});

it('shows one sentence and one button while there is no AI', async () => {
  renderPage([]);
  expect(await screen.findByText('No AI is connected yet.')).toBeInTheDocument();
  click(screen.getByRole('button', { name: 'Add an AI' }));
  expect(await screen.findByRole('dialog', { name: 'Add an AI' })).toBeInTheDocument();
  expect(window.location.search).toBe('?add=1');
});

it('shows the first AI beside the list, and the one a person clicks in the address', async () => {
  renderPage(three());
  expect(await screen.findByRole('heading', { level: 2, name: 'Claude' })).toBeInTheDocument();
  expect(window.location.search).toBe('');
  click(rows()[1]);
  expect(screen.getByRole('heading', { level: 2, name: 'GPT' })).toBeInTheDocument();
  expect(window.location.search).toBe('?edit=GPT');
  act(() => window.history.back());
  await waitFor(() => expect(window.location.search).toBe(''));
});

it('opens the AI an old address names, and says so when it is gone', async () => {
  const first = renderPage(three(), { address: '/models?edit=Qwen' });
  expect(await screen.findByRole('heading', { level: 2, name: 'Qwen' })).toBeInTheDocument();
  first.unmount();
  renderPage(three(), { address: '/models?edit=gone' });
  expect(await screen.findByRole('heading', { level: 2, name: 'This AI does not exist any more.' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Bring it back' })).not.toBeInTheDocument();
});

it('leads to the automations that ask an AI without an agent', async () => {
  renderPage(three(), { address: '/models?edit=GPT', automations: [entry('news', { name: 'Daily news', modelId: 'GPT', flowId: '' })] });
  expect(await screen.findByRole('link', { name: 'Daily news' })).toHaveAttribute('href', '/automation/triggers?automation=news');
  expect(screen.getByText('Used in 1 place')).toBeInTheDocument();
});

it('saves a new name by itself, also one that another AI has', async () => {
  const { flujo } = renderPage(three());
  const name = await screen.findByRole('textbox', { name: 'Name' });
  fireEvent.change(name, { target: { value: 'Mine' } });
  expect(rowNames()[0]).toBe('Mine');
  await waitFor(() => expect(flujo.models[0].displayName).toBe('Mine'));
  fireEvent.change(name, { target: { value: 'GPT' } });
  await waitFor(() => expect(flujo.models[0].displayName).toBe('GPT'));
  expect(new Set(rowNames()).size).toBe(3);
  expect(rowNames().slice(0, 2).every(shown => shown?.includes('GPT'))).toBe(true);
  expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
});

it('chooses which other AI answers when this one cannot', async () => {
  const { flujo } = renderPage(three());
  openChoices(await screen.findByRole('combobox', { name: 'When it cannot answer' }));
  expect(screen.queryByRole('option', { name: 'Use Claude instead' })).not.toBeInTheDocument();
  click(screen.getByRole('option', { name: 'Use GPT instead' }));
  await waitFor(() => expect(flujo.models[0].standInId).toBe('GPT'));
});

it('says when AIs replace each other in a circle', async () => {
  const { flujo } = renderPage([model('Claude', { standInId: undefined }), model('GPT', { standInId: 'Claude' })]);
  openChoices(await screen.findByRole('combobox', { name: 'When it cannot answer' }));
  expect(screen.queryByText(/in a circle/)).not.toBeInTheDocument();
  click(screen.getByRole('option', { name: 'Use GPT instead' }));
  expect(await screen.findByText('Claude and GPT replace each other in a circle. When none of them can answer, the run waits.')).toBeInTheDocument();
  await waitFor(() => expect(flujo.models[0].standInId).toBe('GPT'));
});

it('tells AIs with the same name apart where one is chosen', async () => {
  renderPage([...three(), model('other', { displayName: 'GPT' })]);
  openChoices(await screen.findByRole('combobox', { name: 'When it cannot answer' }));
  const names = screen.getAllByRole('option').map(({ textContent }) => textContent).filter(name => name?.includes('GPT'));
  expect(names).toHaveLength(2);
  expect(new Set(names).size).toBe(2);
});

it('makes another AI answer new chats from the menu and with the keyboard', async () => {
  const { flujo } = renderPage(three(), { address: '/models?edit=Qwen' });
  await screen.findByRole('heading', { level: 2, name: 'Qwen' });
  menuOf('Qwen');
  choose('Use for new chats');
  expect(rowNames()).toEqual(['Qwen', 'Claude', 'GPT']);
  await waitFor(() => expect(flujo.models.map(({ id }) => id)).toEqual(['Qwen', 'Claude', 'GPT']));
  menuOf('Qwen');
  expect(screen.queryByRole('menuitem', { name: 'Use for new chats' })).not.toBeInTheDocument();
  fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
  rows()[1].focus();
  fireEvent.keyDown(rows()[1], { key: 'ArrowUp', altKey: true });
  await waitFor(() => expect(flujo.models[0].id).toBe('Claude'));
});

const flujoAgent = (boundModel: string) => ({ id: DEFAULT_FLUJO_AGENT_ID, name: 'FLUJO', edges: [], nodes: [{ id: 'step', type: 'process', position: { x: 0, y: 0 }, data: { type: 'process', label: '', properties: { boundModel } } }] }) as unknown as Flow;
const answering = () => screen.getAllByText('Answers new chats').map(mark => mark.closest('[data-model-id]')?.getAttribute('data-model-id'));

it('marks the AI that really answers new chats, and lets the one at the top take over', async () => {
  const page = renderPage(three(), { address: '/models?edit=Claude', agents: [flujoAgent('GPT')] });
  await waitFor(() => expect(answering()).toEqual(['GPT']));
  menuOf('Claude');
  page.flujo.agents = [flujoAgent('Claude')];
  choose('Use for new chats');
  await waitFor(() => expect(page.changeModel).toHaveBeenCalledWith('Claude', { before: 'Claude' }));
  await waitFor(() => expect(answering()).toEqual(['Claude']));
  expect(page.services.forgetLastAnswerer).toHaveBeenCalled();
});

it('says that an AI without apps does not answer new chats, and does not offer it', async () => {
  renderPage([model('Pictures', { supportsTools: false }), model('GPT')], { address: '/models?edit=Pictures' });
  await waitFor(() => expect(answering()).toEqual(['GPT']));
  menuOf('Pictures');
  expect(screen.queryByRole('menuitem', { name: 'Use for new chats' })).not.toBeInTheDocument();
  fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
  click(screen.getByRole('button', { name: 'Sign-in and technical details' }));
  expect(screen.getByText(/does not answer new chats/)).toBeInTheDocument();
});

it('keeps the details beside the list open while a new name or place moves the row', async () => {
  const first = renderPage(three());
  await screen.findByRole('searchbox', { name: 'Search' });
  arrange('Name');
  type(screen.getByRole('textbox', { name: 'Name' }), 'Zoe');
  expect(rowNames()).toEqual(['GPT', 'Qwen', 'Zoe']);
  expect(screen.getByRole('heading', { level: 2, name: 'Zoe' })).toBeInTheDocument();
  first.unmount();

  startAfresh();
  const { flujo } = renderPage(three());
  await screen.findByRole('heading', { level: 2, name: 'Claude' });
  for (const order of ['GPT,Claude,Qwen', 'GPT,Qwen,Claude']) {
    menuOf('Claude');
    choose('Move down');
    await waitFor(() => expect(flujo.models.map(({ id }) => id).join()).toBe(order));
  }
});

it('leads to the key again at every click, also when the details are open already', async () => {
  renderPage([model('GPT', { ApiKey: '' })], { address: '/models?edit=GPT' });
  const repair = () => click(within(details()).getByRole('button', { name: 'Enter the key' }));
  await screen.findByRole('heading', { level: 2, name: 'GPT' });
  for (let time = 0; time < 2; time += 1) {
    repair();
    expect(await screen.findByLabelText('Key')).toHaveFocus();
    act(() => (document.activeElement as HTMLElement).blur());
  }
});

it('signs the same AI in again instead of adding others', async () => {
  const mine = model('My Opus', { name: 'claude-opus-4-8', provider: 'claude-subscription', adapter: 'claude-cli', ApiKey: '' });
  const { flujo, addModel } = renderPage([model('GPT'), mine], {
    address: '/models?edit=GPT', setup: { subscriptions: async () => [{ provider: 'claude-subscription', found: true, ready: false, next: 'sign-in' }] },
  });
  click(await screen.findByRole('button', { name: 'Sign in again' }));
  const sheet = await screen.findByRole('dialog', { name: 'Sign in again' });
  click(await within(sheet).findByRole('button', { name: 'FLUJO runs on another computer' }));
  expect(within(sheet).queryByRole('button', { name: /Claude Console/ })).toBeNull();
  type(within(sheet).getByLabelText('Token that “claude setup-token” gave you'), 'typed');
  click(within(sheet).getByRole('button', { name: 'Connect' }));
  await waitFor(() => expect(flujo.models.map(({ id, ApiKey }) => [id, ApiKey])).toEqual([['GPT', 'saved'], ['My Opus', 'typed']]));
  expect(addModel).not.toHaveBeenCalled();
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(screen.getByRole('heading', { level: 2, name: 'My Opus' })).toBeInTheDocument();
});

it('closes only "Add an AI" above an open one', async () => {
  renderPage(three(), { address: '/models?edit=GPT' });
  await screen.findByRole('heading', { level: 2, name: 'GPT' });
  click(screen.getByRole('button', { name: 'Add an AI' }));
  fireEvent.keyDown(await screen.findByRole('dialog', { name: 'Add an AI' }), { key: 'Escape' });
  await waitFor(() => expect(window.location.search).toBe('?edit=GPT'));
});

it('shows an AI that another window added', async () => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] });
  const stream = installChangeStream();
  const { flujo } = renderPage([model('Claude')]);
  await waitFor(() => expect(rowNames()).toEqual(['Claude']));
  flujo.models = [...flujo.models, model('GPT')];
  stream.changed('models');
  await waitFor(() => expect(rowNames()).toEqual(['Claude', 'GPT']));
});

it('says that a changed AI was deleted somewhere else, and where to find it', async () => {
  const { flujo } = renderPage(three(), { address: '/models?edit=GPT' });
  const name = await screen.findByRole('textbox', { name: 'Name' });
  recentlyDeleted.push({ kind: 'ai', id: 'GPT', name: 'GPT', trashId: 'trash-GPT' });
  flujo.models = flujo.models.filter(({ id }) => id !== 'GPT');
  jest.spyOn(getModelService(), 'changeModel').mockResolvedValue({ success: false, isGone: true, error: 'Model not found' });
  type(name, 'Mine');
  expect(await screen.findByText(/^“GPT” was deleted somewhere else/)).toBeInTheDocument();
  expect(rowNames()).toEqual(['Claude', 'Qwen']);
  expect(screen.queryByText(/Model not found/)).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Recently deleted' })).toBeInTheDocument();
  expect(await screen.findByRole('heading', { level: 2, name: '“GPT” was deleted.' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Bring it back' })).toBeInTheDocument();
});

it('moves an AI far up a long list in one step, and back with Undo', async () => {
  const many = Array.from({ length: 300 }, (_, index) => model(`AI ${index}`, index === 7 ? { folder: 'Trials' } : {}));
  const { flujo } = renderPage(many, { address: '/models?edit=AI%20290' });
  await screen.findByRole('heading', { level: 2, name: 'AI 290' });
  menuOf('AI 290');
  choose('Move to another place');
  const sheet = within(await screen.findByRole('dialog', { name: 'Where should AI 290 go?' }));
  type(sheet.getByRole('searchbox', { name: 'Search' }), 'ai 12');
  expect(sheet.queryByRole('button', { name: 'AI 3' })).not.toBeInTheDocument();
  click(sheet.getByRole('button', { name: 'AI 12' }));
  const places = () => flujo.models.map(({ id }) => id);
  await waitFor(() => expect(places().indexOf('AI 290')).toBe(13));
  expect(places().slice(12, 15)).toEqual(['AI 12', 'AI 290', 'AI 13']);
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  click(await screen.findByRole('button', { name: 'Undo' }));
  await waitFor(() => expect(places()).toEqual(many.map(({ id }) => id)));
});

it('puts the focus on the next row after deleting, where the list stands, and on the row that Undo brings back', async () => {
  const goBack = jest.spyOn(window.history, 'back');
  renderPage(three());
  await waitFor(() => expect(rowNames()).toHaveLength(3));
  click(rows()[1]);
  await screen.findByRole('heading', { level: 2, name: 'GPT' });
  menuOf('GPT');
  choose('Delete');
  expect(rowNames()).toEqual(['Claude', 'Qwen']);
  await waitFor(() => expect(rows()[1]).toHaveFocus());
  expect(goBack).not.toHaveBeenCalled();
  expect(window.location.search).toBe('');
  click(await screen.findByRole('button', { name: 'Undo' }));
  await waitFor(() => expect(rowNames()).toEqual(['Claude', 'GPT', 'Qwen']));
  await waitFor(() => expect(rows()[1]).toHaveFocus());
});

it('keeps a typed address while the person looks at another AI', async () => {
  renderPage(three(), { address: '/models?edit=GPT' });
  click(await screen.findByRole('button', { name: 'Sign-in and technical details' }));
  type(screen.getByRole('textbox', { name: 'Address' }), 'https://openrouter.ai/api/v2');
  click(rows()[0]);
  await waitFor(() => expect(screen.getByRole('textbox', { name: 'Address' })).toHaveValue('https://openrouter.ai/api/v1'));
  click(rows()[1]);
  await waitFor(() => expect(screen.getByRole('textbox', { name: 'Address' })).toHaveValue('https://openrouter.ai/api/v2'));
});

it('keeps an unsaved connection when a large deletion is cancelled', async () => {
  const models = Array.from({ length: 11 }, (_item, index) => model(`AI ${index}`));
  renderPage(models, { address: '/models?edit=AI 0' });
  click(await screen.findByRole('button', { name: 'Sign-in and technical details' }));
  type(screen.getByRole('textbox', { name: 'Address' }), 'https://openrouter.ai/changed');
  click(screen.getByRole('button', { name: 'More for this list' }));
  click(await screen.findByRole('menuitem', { name: 'Choose several' }));
  const bar = screen.getByRole('toolbar', { name: 'For the chosen ones' });
  click(within(bar).getByRole('button', { name: 'Choose all' }));
  click(within(bar).getByRole('button', { name: 'Delete' }));
  click(await screen.findByRole('button', { name: 'Keep them' }));
  click(rows()[0]);
  expect(screen.getByRole('textbox', { name: 'Address' })).toHaveValue('https://openrouter.ai/changed');
});

it('deletes at once and brings it back to its place with Undo', async () => {
  const { flujo } = renderPage(three(), { address: '/models?edit=GPT' });
  await screen.findByRole('heading', { level: 2, name: 'GPT' });
  menuOf('GPT');
  choose('Delete');
  await waitFor(() => expect(rowNames()).toEqual(['Claude', 'Qwen']));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  click(await screen.findByRole('button', { name: 'Undo' }));
  await waitFor(() => expect(rowNames()).toEqual(['Claude', 'GPT', 'Qwen']));
  expect(flujo.models).toHaveLength(3);
});

it('brings back a name that was typed just before deleting', async () => {
  const { flujo } = renderPage(three(), { address: '/models?edit=GPT' });
  type(await screen.findByRole('textbox', { name: 'Name' }), 'Mine');
  menuOf('Mine');
  choose('Delete');
  await waitFor(() => expect(flujo.models).toHaveLength(2));
  click(await screen.findByRole('button', { name: 'Undo' }));
  await waitFor(() => expect(flujo.models.map(({ displayName }) => displayName)).toEqual(['Claude', 'Mine', 'Qwen']));
});

it('says below the row that another machine changed an AI, and reads the AIs again once that is taken back', async () => {
  const { flujo } = renderPage(three(), { answer: async address => ({ ok: true, status: 200, json: async () => (address.endsWith('/changes') ? {
    changes: [{ id: 'model-1', kind: 'model', itemId: 'GPT', name: 'GPT', what: 'changed', by: [{ machineId: 'm', name: 'Studio PC', at: Date.now() }] }],
  } : {}) }) });
  const mark = await screen.findByRole('button', { name: /^Changed by Studio PC/ });
  expect(mark.closest('[data-model-id]')).toHaveAttribute('data-model-id', 'GPT');
  flujo.models = [model('Claude'), model('GPT', { displayName: 'GPT as before' })];
  act(() => machineChangeUndone('model'));
  await waitFor(() => expect(rowNames()).toEqual(['Claude', 'GPT as before']));
});

it('does one thing with several chosen ones', async () => {
  const { flujo } = renderPage(three());
  await screen.findByRole('heading', { level: 2, name: 'Claude' });
  click(screen.getByRole('button', { name: 'More for this list' }));
  choose('Choose several');
  const boxes = screen.getAllByRole('checkbox');
  click(boxes[1]);
  click(screen.getByText('Qwen'));
  expect(boxes.map(box => box.getAttribute('aria-checked'))).toEqual(['false', 'true', 'true']);
  const bar = screen.getByRole('toolbar', { name: 'For the chosen ones' });
  expect(within(bar).getByText('2 chosen')).toBeInTheDocument();
  click(within(bar).getByRole('button', { name: 'Star' }));
  await waitFor(() => expect(flujo.models.map(({ favorite }) => favorite)).toEqual([undefined, true, true]));
  click(within(bar).getByRole('button', { name: 'Unstar' }));
  await waitFor(() => expect(flujo.models.map(({ favorite }) => favorite)).toEqual([undefined, undefined, undefined]));
  click(within(bar).getByRole('button', { name: 'Choose all' }));
  expect(within(bar).getByText('3 chosen')).toBeInTheDocument();
  click(boxes[0]);
  click(within(bar).getByRole('button', { name: 'Delete' }));
  await waitFor(() => expect(flujo.models).toHaveLength(1));
  click(await screen.findByRole('button', { name: 'Undo' }));
  await waitFor(() => expect(flujo.models.map(({ id }) => id)).toEqual(['Claude', 'GPT', 'Qwen']));
});

it('finds an AI by its name or its service and remembers what the list shows', async () => {
  const first = renderPage([...three(), model('Own', { baseUrl: 'http://workshop:8000/v1', provider: 'openai' })]);
  const search = await screen.findByRole('searchbox', { name: 'Search' });
  type(search, 'workshop');
  expect(rowNames()).toEqual(['Own']);
  type(search, '');
  arrange('Connection');
  expect(screen.getByRole('heading', { name: /^Your OpenRouter key/ })).toBeInTheDocument();
  first.unmount();
  renderPage(three());
  expect(await screen.findByRole('heading', { name: /^Your OpenRouter key/ })).toBeInTheDocument();
});

it('opens with 2,000 AIs without making them all', async () => {
  renderPage(Array.from({ length: 2_000 }, (_item, index) => model(`AI ${index}`)), { address: '/models?edit=AI 150' });
  expect(await screen.findByRole('heading', { level: 2, name: 'AI 150' })).toBeInTheDocument();
  expect(rows().length).toBeLessThan(400);
  expect(rowNames()).toContain('AI 150');
});

it('leads to the missing key and saves the connection only with its button', async () => {
  const { flujo } = renderPage([model('GPT', { ApiKey: '' })]);
  click((await screen.findAllByRole('button', { name: 'Enter the key' }))[0]);
  const key = await screen.findByLabelText('Key');
  expect(key).toHaveFocus();
  type(key, 'typed');
  expect(flujo.models[0].ApiKey).toBe('');
  click(within(details()).getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(flujo.models[0].ApiKey).toBe('typed'));
  await waitFor(() => expect(screen.getByText('The connection is saved.')).toHaveFocus());
});

it('adds an AI found on this computer with one click and opens it', async () => {
  const found = model('Claude', { provider: 'claude-subscription', adapter: 'claude-cli', ApiKey: '' });
  const { flujo } = renderPage([model('GPT')], {
    address: '/models?add=1',
    setup: {
      subscriptions: async () => [{ provider: 'claude-subscription', found: true, ready: true }],
      connectSubscription: async () => { flujo.models = [...flujo.models, found]; return found; },
    },
  });
  click(await screen.findByRole('button', { name: 'Claude: Use' }));
  expect(await screen.findByRole('heading', { level: 2, name: 'Claude' })).toBeInTheDocument();
  expect(window.location.search).toBe('?edit=Claude');
  await waitFor(() => expect(rows().find(row => row.textContent?.includes('Claude'))).toHaveFocus());
  expect(await screen.findByText('Claude is connected')).toBeInTheDocument();
});

it('adds any other service by address and key', async () => {
  const { addModel } = renderPage([model('GPT')], { address: '/models?add=manual' });
  const sheet = await screen.findByRole('dialog', { name: 'Add an AI' });
  click(within(sheet).getByRole('button', { name: 'Add' }));
  expect(within(sheet).getByText('Choose a model.')).toBeInTheDocument();
  expect(addModel).not.toHaveBeenCalled();
  type(within(sheet).getByRole('combobox', { name: 'Model at this service' }), 'some-model');
  type(within(sheet).getByLabelText('Key'), 'typed');
  click(within(sheet).getByRole('button', { name: 'Add' }));
  await waitFor(() => expect(addModel).toHaveBeenCalledWith(expect.objectContaining({ name: 'some-model', displayName: 'some-model', ApiKey: 'typed' })));
});

it('offers more AIs for an order whose first one was deleted, moves them and takes that one out', async () => {
  const order = model('Order', { name: 'policy/order', ApiKey: '', provider: undefined, fallbackPolicy: { modelIds: ['deleted', 'GPT'] } });
  const { flujo } = renderPage([model('GPT'), model('Claude'), order], { address: '/models?edit=Order' });
  expect(await screen.findByText('An AI that was deleted')).toBeInTheDocument();
  fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Add one more' }));
  click(await screen.findByRole('option', { name: 'Claude' }));
  await waitFor(() => expect(flujo.models[2].fallbackPolicy?.modelIds).toEqual(['deleted', 'GPT', 'Claude']));
  click(screen.getByRole('button', { name: 'Move Claude up' }));
  click(screen.getByRole('button', { name: 'Take An AI that was deleted out' }));
  await waitFor(() => expect(flujo.models[2].fallbackPolicy?.modelIds).toEqual(['Claude', 'GPT']));
});
