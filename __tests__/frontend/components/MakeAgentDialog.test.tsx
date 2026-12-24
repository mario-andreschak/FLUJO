/** @jest-environment ./jest.environment.jsdom.cjs */
import '@testing-library/jest-dom';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import MakeAgentDialog from '@/frontend/components/models/page/MakeAgentDialog';
import { showPart } from '../chat/setup/setupPage';

const push = jest.fn();
jest.mock('next/navigation', () => ({ useRouter: () => ({ push }), usePathname: () => '/models' }));

const claude = { id: 'claude', name: 'claude-sonnet', displayName: 'Claude Sonnet' };
const press = async (role: 'button' | 'checkbox', name: string | RegExp) => fireEvent.click(await screen.findByRole(role, { name }));
const write = async (field: string, value: string) => (
  fireEvent.change(await screen.findByRole('textbox', { name: field }), { target: { value } })
);

async function open(saveAsAgent = jest.fn(async (_id: string, name: string) => ({ id: 'made', name }))) {
  const onClose = jest.fn();
  await showPart(<MakeAgentDialog model={claude} onClose={onClose} />, { services: { saveAsAgent } });
  return { saveAsAgent, onClose };
}

beforeEach(() => push.mockClear());

it('makes an agent with this AI, the chosen apps and some of their tools, and opens it', async () => {
  const { saveAsAgent, onClose } = await open();
  await write('Instructions', ' Write in German. ');
  await press('checkbox', /^Files/);
  await press('checkbox', /^Mail/);
  await press('button', 'Choose tools of Mail');
  await press('checkbox', /^send_message/);
  await press('button', 'Back');
  await press('button', 'Save and open');

  await waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(saveAsAgent).toHaveBeenCalledWith(expect.any(String), 'Claude Sonnet agent', {
    answerer: { kind: 'ai', id: 'claude', name: 'Claude Sonnet' },
    apps: [{ server: 'files' }, { server: 'mail', tools: ['search_files', 'read_file', 'write_file'] }],
    instructions: 'Write in German.',
  });
  expect(push).toHaveBeenCalledWith(expect.stringMatching(/^\/flows\?.*made/));
});

it('asks for the name when it is empty', async () => {
  const { saveAsAgent } = await open();
  await write('Name of the agent', '');
  await press('button', 'Save and open');
  expect(await screen.findByText('This is still missing.')).toBeVisible();
  expect(saveAsAgent).not.toHaveBeenCalled();
});

it('keeps everything when it could not be saved, and trying again makes the same agent', async () => {
  const saveAsAgent = jest.fn(async (_id: string, name: string) => ({ id: 'made', name }))
    .mockRejectedValueOnce(new Error('The disk is full.'));
  const { onClose } = await open(saveAsAgent);
  await press('button', 'Save and open');
  expect(await screen.findByText('The agent was not saved. Try again.')).toBeVisible();
  expect(onClose).not.toHaveBeenCalled();
  await press('button', 'Save and open');
  await waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(saveAsAgent.mock.calls[1]).toEqual(saveAsAgent.mock.calls[0]);
});
