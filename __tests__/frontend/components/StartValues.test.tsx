import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import LeftOutNotice from '@/frontend/components/LeftOutNotice';
import AddressSettings from '@/frontend/components/Settings/AddressSettings';
import RuntimeEnvironmentSettings from '@/frontend/components/Settings/RuntimeEnvironmentSettings';
import type { StartValues } from '@/frontend/components/Settings/useStartValues';
import { installChangeStream } from '../../helpers/changeStream';

const originalFetch = global.fetch;
let values: StartValues;
let sent: unknown[];
let refusal: string | undefined;

const answer = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body });

beforeEach(() => {
  installChangeStream();
  refusal = undefined;
  sent = [];
  values = {
    configured: {}, active: {}, file: '/home/me/.flujo/.env.local', isWindows: false,
    start: { port: '4200', folder: '/home/me/.flujo', usualFolder: '/home/me/.flujo', given: [], leftOut: [], waiting: [] },
  };
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/update') return answer({ currentVersion: '3.52.0', canStartAgain: true, working: 0, stopping: 0 });
    if (init?.method !== 'PATCH') return answer(values);
    const { name, value } = JSON.parse(String(init.body));
    sent.push({ name, value });
    if (refusal) return answer({ error: 'No.', code: `value-${refusal}` }, 400);
    values = { ...values, start: { ...values.start, leftOut: [], waiting: [name] } };
    return answer({ success: true });
  }) as never;
});

afterAll(() => { global.fetch = originalFetch; });

const type = async (name: string, value: string) => {
  const field = await screen.findByRole('textbox', { name });
  fireEvent.change(field, { target: { value } });
  fireEvent.blur(field);
  return field;
};

it('says at the field what is wrong with a value, and saves nothing', async () => {
  const address = render(<AddressSettings />);
  await type('Port', '80a');
  expect(await screen.findByText('A port is a number from 1 to 65535.')).toBeInTheDocument();
  address.unmount();
  render(<RuntimeEnvironmentSettings open />);
  await type('CODEX_HOME', 'my codex');
  expect(await screen.findByText('This is not the whole path of a folder.')).toBeInTheDocument();
  expect(sent).toEqual([]);
});

it('says what only the computer can tell in the same words', async () => {
  refusal = 'taken';
  render(<AddressSettings />);
  await type('Port', '5000');
  expect(await screen.findByText(/Another program on this computer uses this port\. Take another number\./)).toBeInTheDocument();
  expect(screen.queryByText('Saved')).toBeNull();
});

it.each([
  [{ name: 'FLUJO_PORT', value: '99999', why: 'invalid' }, 'FLUJO cannot use “99999” as its port, so it runs on port 4200.', '4200'],
  [{ name: 'FLUJO_DATA_DIR', value: '/disk', why: 'gone' }, 'The folder /disk is not there now. Perhaps its disk is not connected. FLUJO uses /home/me/.flujo for now.', ''],
  [{ name: 'NODE_OPTIONS', value: '--no', why: 'notStarted' }, 'FLUJO did not start with what was typed for NODE_OPTIONS, so it runs without it. The next start tries it again.', ''],
] as const)('says once on every page that %j was left out, and the person can stay with that', async (left, words, kept) => {
  values.start.leftOut = [left];
  render(<LeftOutNotice />);
  expect(await screen.findByText(words)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Stay with this' }));
  await waitFor(() => expect(sent).toEqual([{ name: left.name, value: kept }]));
});

it('says only at the value in question that it could not be saved', async () => {
  values.start.leftOut = [{ name: 'FLUJO_PORT', value: '99999', why: 'invalid' }, { name: 'NODE_OPTIONS', value: '--no', why: 'notStarted' }];
  refusal = 'taken';
  render(<LeftOutNotice />);
  fireEvent.click((await screen.findAllByRole('button', { name: 'Stay with this' }))[0]);
  expect(await screen.findAllByRole('alert')).toHaveLength(1);
});

it('goes as soon as FLUJO knows of the decision', async () => {
  values.start.leftOut = [{ name: 'FLUJO_PORT', value: '99999', why: 'invalid' }];
  const stream = installChangeStream();
  render(<LeftOutNotice />);
  fireEvent.click(await screen.findByRole('button', { name: 'Stay with this' }));
  await waitFor(() => expect(sent).toHaveLength(1));
  stream.open()[0].hello();
  stream.changed('versions');
  await waitFor(() => expect(screen.queryByRole('note')).toBeNull());
});
