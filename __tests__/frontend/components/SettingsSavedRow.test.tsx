import { act, fireEvent, render, screen } from '@testing-library/react';
import { ChoiceRow, SwitchRow, TextRow } from '@/frontend/components/Settings/SavedRow';
import { chooseOption } from '../../helpers/chooseOption';
import { showDetails } from '../../helpers/showDetails';
import { RequestError } from '@/frontend/utils/request';

beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); });

const pass = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
const refusal = (status: number, code?: string) => new RequestError({ error: 'Too long.', code }, status);

it('saves a switch at once, says so where it stands, and stops saying it after a moment', async () => {
  const save = jest.fn().mockResolvedValue(undefined);
  render(<SwitchRow name="a" label="Sound" stored={false} save={save} />);
  fireEvent.click(screen.getByRole('switch', { name: 'Sound' }));
  await pass(0);
  expect(save).toHaveBeenCalledWith(true);
  expect(screen.getByRole('status')).toHaveTextContent('Saved');
  await pass(3_000);
  expect(screen.getByRole('status')).toBeEmptyDOMElement();
});

it('goes back to what counts and says why when a choice was refused', async () => {
  const save = jest.fn().mockRejectedValue(refusal(403, 'WORKSPACE_ADMIN_REQUIRED'));
  render(<ChoiceRow name="b" label="Colours" stored="light" save={save} options={[{ value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }]} />);
  await chooseOption('Colours', 'Dark');
  expect(screen.getByRole('alert')).toHaveTextContent(/Only the owner or an admin/);
  expect(screen.getByRole('combobox', { name: 'Colours' })).toHaveTextContent('Light');
});

it('keeps a choice and tries again while FLUJO does not answer', async () => {
  const save = jest.fn().mockRejectedValueOnce(new TypeError('offline')).mockResolvedValue(undefined);
  render(<SwitchRow name="c" label="Sound" stored={false} save={save} />);
  fireEvent.click(screen.getByRole('switch', { name: 'Sound' }));
  await pass(0);
  expect(screen.getByRole('switch', { name: 'Sound' })).toBeChecked();
  expect(screen.getByRole('alert')).toHaveTextContent('Not saved yet. FLUJO keeps trying.');
  await pass(6_000);
  expect(save).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

it('saves typed text only when the person is finished with it', async () => {
  const save = jest.fn().mockResolvedValue(undefined);
  const { unmount } = render(<TextRow name="typed" label="Address" stored="" save={save} />);
  const field = screen.getByRole('textbox', { name: 'Address' });
  fireEvent.change(field, { target: { value: 'https://mine' } });
  await pass(60_000);
  expect(save).not.toHaveBeenCalled();
  fireEvent.keyDown(field, { key: 'Enter' });
  await pass(0);
  expect(save).toHaveBeenLastCalledWith('https://mine');
  fireEvent.change(field, { target: { value: 'https://mine.example.com' } });
  unmount();
  await pass(0);
  expect(save).toHaveBeenLastCalledWith('https://mine.example.com');
});

it('keeps typed text that was refused, so it can be corrected', async () => {
  const save = jest.fn().mockRejectedValue(refusal(400));
  render(<TextRow name="d" label="Address" stored="" save={save} />);
  const field = screen.getByRole('textbox', { name: 'Address' });
  fireEvent.change(field, { target: { value: 'nonsense' } });
  fireEvent.blur(field);
  await pass(0);
  expect(field).toHaveValue('nonsense');
  expect(field).toBeInvalid();
  await showDetails();
  expect(screen.getByRole('alert')).toHaveTextContent(/^Not saved\..*Too long\.$/);
});
