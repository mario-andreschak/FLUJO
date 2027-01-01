/** @jest-environment ./jest.environment.jsdom.cjs */

/** Two agents that work differently never look the same: what a file or a program saved is shown, and can be changed here. */
import { configure, fireEvent, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import type { Flow } from '@/shared/types/flow';
import { installChangeStream } from '../../helpers/changeStream';
import { startAfresh } from '../models/aiModelsPage';
import type { navigationOfTheWindow } from '../navigationOfTheWindow';
import { renderAgents } from './agentsPage';
import { simpleAgent, step } from './testAgent';

jest.mock('next/navigation', () => {
  let navigation: ReturnType<typeof navigationOfTheWindow> | undefined;
  const get = () => navigation ??= jest.requireActual('../navigationOfTheWindow').navigationOfTheWindow();
  return { useRouter: () => get().useRouter(), usePathname: () => '/flows', useSearchParams: () => get().useSearchParams() };
});
jest.mock('@/frontend/contexts/AskFlujoContext', () => ({ useAskFlujoPage: jest.fn() }));
jest.mock('@/frontend/services/personas/summary', () => ({ listPersonaSummaries: async () => ({ items: [], nextCursor: null, hasMore: false }) }));

configure({ defaultHidden: true });

const agentWith = (properties: object, more: object = {}): Flow => {
  const flow = simpleAgent(step('write', 'process', { boundModel: 'Claude', promptTemplate: 'Write it.', ...properties }, 'Write'));
  return { ...flow, id: 'report', name: 'Weekly report', ...more } as Flow;
};
const propertiesIn = ({ agents: [agent] }: { agents: Flow[] }) => agent.nodes.find(({ id }) => id === 'write')!.data.properties as Record<string, unknown>;
const theWindow = () => screen.findByRole('dialog');

beforeAll(() => {
  global.IntersectionObserver = class { observe() {} disconnect() {} unobserve() {} } as unknown as typeof IntersectionObserver;
  global.ResizeObserver = class { observe() {} disconnect() {} unobserve() {} } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView = () => {};
});
beforeEach(() => { startAfresh(); installChangeStream(); });
afterEach(() => jest.restoreAllMocks());

async function openStep(properties: object) {
  const { flujo } = renderAgents({ agents: [agentWith(properties)], address: '/flows?flow=report&mode=edit&step=write' });
  const [button] = await screen.findAllByRole('button', { name: 'All settings' });
  fireEvent.click(button);
  return { flujo, shown: within(await theWindow()) };
}

describe('the window of a step', () => {
  it('shows a setting FLUJO does not know, changes it, takes it out and brings it back', async () => {
    const { flujo, shown } = await openStep({ houseRule: 'quiet' });
    fireEvent.change(shown.getByLabelText('properties.houseRule'), { target: { value: 'loud' } });
    await waitFor(() => expect(propertiesIn(flujo).houseRule).toBe('loud'));
    fireEvent.click(shown.getByRole('button', { name: /^Take out properties\.houseRule|Remove properties\.houseRule/ }));
    await waitFor(() => expect(propertiesIn(flujo)).not.toHaveProperty('houseRule'));
    fireEvent.click(shown.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(propertiesIn(flujo).houseRule).toBe('loud'));
  });

  it('says of a setting that it has no effect at this step, and offers it nowhere else', async () => {
    const { shown } = await openStep({ personaTools: ['memory'] });
    const idle = within(shown.getByRole('group', { name: 'Has no effect right now' }));
    expect(idle.getByLabelText('properties.personaTools')).toHaveValue('memory');
    fireEvent.click(shown.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('offers what only files could set before', async () => {
    const { flujo, shown } = await openStep({});
    expect(shown.queryByRole('group', { name: 'Has no effect right now' })).toBeNull();
    fireEvent.change(shown.getByLabelText('Ask me before it uses these tools'), { target: { value: 'send_mail\ndelete_file' } });
    await waitFor(() => expect(propertiesIn(flujo).requireApprovalFor).toEqual(['send_mail', 'delete_file']));
  });
});

it('the window of an agent says which AIs may work for it, and shows its rules', async () => {
  const { flujo } = renderAgents({
    agents: [agentWith({}, { allowedModels: ['gone'], behaviorRules: [{ effect: 'deny', action: 'write', resource: '*' }] })],
    address: '/flows?flow=report&mode=edit&settings=1',
  });
  const shown = within(await theWindow());
  expect(await shown.findByRole('checkbox', { name: /no longer there \(gone\)/ })).toBeChecked();
  expect((shown.getByLabelText('What it may and may not do') as HTMLTextAreaElement).value).toContain('"deny"');
  fireEvent.click(shown.getByRole('checkbox', { name: 'Claude' }));
  await waitFor(() => expect(flujo.agents[0].allowedModels).toEqual(['gone', 'Claude']));
});
