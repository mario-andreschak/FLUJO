import { act, fireEvent, render, screen } from '@testing-library/react';
import RenewedNotice from '@/frontend/components/NewVersion/RenewedNotice';
import { TextRow } from '@/frontend/components/Settings/SavedRow';
import { answeredBy } from '@/frontend/services/pageBuild';

let logged: jest.SpyInstance;
/** jsdom cannot load a page again and says so. */
const reloads = () => logged.mock.calls.filter(([error]) => String(error).includes('navigation')).length;
const answer = (build?: string) => act(async () => answeredBy(build));
const type = (text: string) => fireEvent.input(screen.getByRole('textbox', { name: 'Description' }), { target: { value: text } });

beforeEach(async () => {
  logged = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  render(<><RenewedNotice /><form><textarea aria-label="Description" /></form></>);
  await answer('3.51.4 one');
});
afterEach(() => logged.mockRestore());

it('loads the page again when another version of FLUJO answers, and only then', async () => {
  await answer(undefined);
  await answer('3.51.4 one');
  expect(reloads()).toBe(0);
  await answer('3.52.0 3.52.0-ab12cd');
  expect(reloads()).toBe(1);
  expect(screen.queryByRole('alert')).toBeNull();
});

it('keeps what somebody typed into a form that is not saved, and lets them load the page', async () => {
  type('The report I have been writing');
  await answer('3.52.0 3.52.0-ab12cd');
  expect(reloads()).toBe(0);
  expect(screen.getByRole('textbox')).toHaveValue('The report I have been writing');
  expect(screen.getByRole('alert')).toHaveTextContent('This page is from before FLUJO started again.');
  fireEvent.click(screen.getByRole('button', { name: 'Load again' }));
  expect(reloads()).toBe(1);
  await answer('3.51.4 one');
  expect(screen.queryByRole('alert')).toBeNull();
});

it('does not wait for a setting that is saved already', async () => {
  render(<TextRow name="FLUJO_PORT" label="Port" stored="4300" save={async () => undefined} />);
  const field = screen.getByRole('textbox', { name: 'Port' });
  fireEvent.input(field, { target: { value: '4310' } });
  await act(async () => { fireEvent.blur(field); });
  await answer('3.52.0 3.52.0-ab12cd');
  expect(reloads()).toBe(1);
});

it('does not wait for a field that is empty again, as after a message was sent', async () => {
  type('Hello');
  type('');
  await answer('3.52.0 3.52.0-ab12cd');
  expect(reloads()).toBe(1);
});

it('does not close the parts of the page that have the browser ask first', async () => {
  const warn = (event: Event) => event.preventDefault();
  window.addEventListener('beforeunload', warn);
  await answer('3.52.0 3.52.0-ab12cd');
  window.removeEventListener('beforeunload', warn);
  expect(reloads()).toBe(0);
  expect(screen.getByRole('alert')).toBeVisible();
});
