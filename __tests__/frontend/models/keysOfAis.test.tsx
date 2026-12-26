/** @jest-environment ./jest.environment.jsdom.cjs */
import { act, configure, fireEvent, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { getModelService } from '@/frontend/services/model';
import type { KeyAnswer } from '@/shared/types/model/keyCheck';
import { MASKED_API_KEY } from '@/shared/types/constants';
import { model, renderPage, startAfresh } from './aiModelsPage';

jest.mock('next/navigation', () => {
  let navigation: ReturnType<typeof import('../navigationOfTheWindow').navigationOfTheWindow> | undefined;
  const get = () => navigation ??= jest.requireActual<typeof import('../navigationOfTheWindow')>('../navigationOfTheWindow').navigationOfTheWindow();
  return {
    useRouter: () => get().useRouter(), usePathname: () => get().usePathname(), useSearchParams: () => get().useSearchParams(),
  };
});
jest.mock('@/frontend/contexts/AskFlujoContext', () => ({ useAskFlujoPage: jest.fn() }));
configure({ asyncUtilTimeout: 5_000 });

const saysAboutKeys = (answer: KeyAnswer) => jest.spyOn(getModelService(), 'checkSavedKey').mockResolvedValue(answer);
const field = () => screen.findByLabelText('Key');
const typeKey = async (key: string) => { fireEvent.change(await field(), { target: { value: key } }); };
const save = () => { fireEvent.click(screen.getByRole('button', { name: 'Save the connection' })); };

beforeEach(() => {
  jest.restoreAllMocks();
  startAfresh();
  Element.prototype.scrollIntoView = jest.fn();
});

it('leads from a refused key in a chat to the field for the key', async () => {
  renderPage([model('Claude'), model('GPT')], { address: '/models?edit=GPT&repair=key' });
  await waitFor(async () => expect(await field()).toHaveFocus());
});

it('shows a key its service refused in the list and beside the AI, and leads to the field', async () => {
  renderPage([model('GPT', { ApiKey: MASKED_API_KEY, keyRefused: true })]);
  expect((await screen.findAllByText('The key was refused')).length).toBeGreaterThan(1);
  fireEvent.click(screen.getAllByRole('button', { name: 'Enter another key' })[0]);
  expect(await field()).toHaveFocus();
  expect(screen.getByRole('alert')).toHaveTextContent('OpenRouter refused this key.');
});

it('says after saving that the key works', async () => {
  const asked = saysAboutKeys('works');
  const { flujo } = renderPage([model('GPT')], { address: '/models?edit=GPT&repair=key' });
  await typeKey('new');
  save();
  expect(await screen.findByText('The key works.')).toBeInTheDocument();
  expect(asked).toHaveBeenCalledWith('GPT');
  expect(flujo.models[0].ApiKey).toBe('new');
});

it('keeps a refused key, says who refused it and goes back to the field', async () => {
  saysAboutKeys('refused');
  const { flujo } = renderPage([model('GPT')], { address: '/models?edit=GPT&repair=key' });
  await typeKey('new');
  save();
  expect(await screen.findByText('OpenRouter refused this key.')).toBeInTheDocument();
  expect(flujo.models[0].ApiKey).toBe('new');
  await waitFor(async () => expect(await field()).toHaveFocus());
});

it('asks nobody about a key when only something else of the connection was changed', async () => {
  const asked = saysAboutKeys('works');
  const { changeModel } = renderPage([model('GPT', { ApiKey: MASKED_API_KEY })], { address: '/models?edit=GPT&repair=key' });
  await field();
  fireEvent.change(within(screen.getByRole('region', { name: 'GPT' })).getByRole('combobox', { name: 'Model at this service' }), { target: { value: 'other' } });
  save();
  await waitFor(() => expect(changeModel).toHaveBeenCalled());
  await screen.findByText('The connection is saved.');
  expect(asked).not.toHaveBeenCalled();
});

it('says when it could not find out whether the key works', async () => {
  saysAboutKeys('unknown');
  renderPage([model('GPT')], { address: '/models?edit=GPT&repair=key' });
  await typeKey('new');
  save();
  expect(await screen.findByText('The key is saved. FLUJO could not find out whether it works.')).toBeInTheDocument();
});

it('never puts a half typed key in the place of the working one: it waits as typed, and FLUJO says so', async () => {
  const saved = [model('GPT', { ApiKey: MASKED_API_KEY })];
  const { changeModel, unmount } = renderPage(saved, { address: '/models?edit=GPT&repair=key' });
  await typeKey('go');
  expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false);
  window.dispatchEvent(new Event('pagehide'));
  unmount();
  await act(async () => undefined);
  expect(changeModel).not.toHaveBeenCalled();
  renderPage(saved, { address: '/models?edit=GPT' });
  expect(await field()).toHaveValue('go');
  expect(screen.getAllByText(/Not saved yet/).length).toBeGreaterThan(1);
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(await field()).toHaveValue(MASKED_API_KEY);
  expect(screen.queryByText(/Not saved yet/)).toBeNull();
  expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(true);
});
