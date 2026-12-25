/** @jest-environment ./jest.environment.jsdom.cjs */
import { act, screen, within } from '@testing-library/react';
import { shortenedResultNote } from '@/shared/fleetModels';
import type { AnsweredBy } from '@/shared/types/chatPage';
import type { AgentState } from '@/frontend/chat/api';
import { installChangeStream } from '../../../helpers/changeStream';
import { standInSetup } from '../standInServer';
import { click, messageWith, openTalk, wait } from './openTalk';
import { answers, asks, calls, results } from './talkFixtures';

const opened = async (messages: Parameters<typeof openTalk>[0]) => {
  const page = await openTalk(messages);
  await click(/1 step/);
  await click(/^Read a\.ts/);
  return page;
};
const from = (machine?: string) => ({ mcpToolCalls: { c: { serverName: 'files', toolName: 'read_file', ...(machine ? { machine } : {}) } } });

describe('a step of the talk', () => {
  it('shows the last line its tool wrote, and is stopped alone', async () => {
    const { server } = await openTalk([asks('1'), answers('2')], on => on.callTool('chat', 'c', 'bash__run'));
    server.event('chat', { type: 'tool:progress', toolCallId: 'c', name: 'bash__run', progress: 1, message: 'Copied 3 of 9\nCopied 4 of 9\n' }, false);
    await wait(100);
    expect(screen.getByText('Copied 4 of 9')).toBeTruthy();
    await click(/Copied 4 of 9/);
    await click('Stop this step');
    expect(server.stoppedSteps).toEqual([['chat', 'c']]);
    server.finishTool('chat', 'c');
    await wait(100);
    expect(screen.queryByText('Copied 4 of 9')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Stop this step' })).toBeNull();
  });

  it('leads to the page where its tool is tried, with what it got', async () => {
    await opened([asks('1'), { ...calls('2', 'c'), ...from() }, results('3', 'c'), answers('4')]);
    const { searchParams } = new URL(screen.getByRole('link', { name: 'Try this tool' }).getAttribute('href')!, 'http://flujo');
    expect(Object.fromEntries(searchParams)).toMatchObject({ server: 'files', tool: 'read_file', args: '{"path":"a.ts"}' });
  });

  it('says what of its result stayed on another machine, in the words of the person', async () => {
    const fleetText = { code: 'result-shortened', machineName: 'Office', dropped: 1200 } as const;
    await opened([
      asks('1'), { ...calls('2', 'c'), ...from('Office') }, results('3', 'c', `begin${shortenedResultNote(1200)}`, { fleetText }), answers('4'),
    ]);
    expect(screen.getByText('begin')).toBeTruthy();
    expect(screen.getByText(/1,200.*Office|Office.*1,200/)).toBeTruthy();
    expect(screen.getByText('read_file · files · Office')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Try this tool' })).toBeNull();
  });
});

describe('who answers', () => {
  const run = { machineId: 'm', machineName: 'Office', conversationId: 'there', notice: 'quick-chat-off' } as const;

  it('says which machine answered, and once what is so on that machine all the time', async () => {
    await openTalk([
      asks('1'), { ...calls('2', 'c'), fleetRun: run }, results('3', 'c'), answers('4', 'Done', { fleetRun: run }),
      asks('5'), answers('6', 'Again', { fleetRun: run }),
    ]);
    expect(screen.getAllByRole('button', { name: 'Open on Office' })).toHaveLength(2);
    expect(screen.getAllByRole('note')).toHaveLength(1);
  });

  const record = (kind: AnsweredBy['kind'], name: string, steps?: AnsweredBy['steps']): AnsweredBy =>
    ({ kind, id: name, name, steps, ais: [], apps: [], level: 'never' });
  const crew = record('agent', 'Crew', { one: 'Writer', two: 'Checker' });
  const ai = (name: string) => record('ai', name);
  const namesAbove = (...ids: string[]) => ids.map(id => messageWith(id).querySelector('p[aria-hidden]')?.textContent);

  it('stands above an answer where somebody else goes on: a step of an agent, or an AI', async () => {
    await openTalk([
      asks('1'), answers('2', 'Draft', { answeredBy: crew, processNodeId: 'one' }), answers('3', 'Fine', { processNodeId: 'two' }),
      asks('4'), answers('5', 'Still fine', { answeredBy: crew, processNodeId: 'two' }),
      asks('6'), answers('7', 'Hello', { answeredBy: ai('Claude') }), asks('8'), answers('9', 'Hello', { answeredBy: ai('Claude') }),
      asks('10'), answers('11', 'Hi', { answeredBy: ai('Gemini') }),
    ], on => on.changeSetup('chat', { ...standInSetup, answerer: { kind: 'agent', id: 'another', name: 'Another' } }));
    expect(namesAbove('2', '3', '5', '7', '9', '11')).toEqual(['Writer', 'Checker', undefined, 'Claude', undefined, 'Gemini']);
  });

  it('never shows an id as a name', async () => {
    await openTalk([asks('1'), answers('2', 'Done', { processNodeId: '3f1c-node', flowId: '9a2b-flow' })]);
    expect(messageWith('2').textContent).toMatch(/^Agent, .*Done$/);
    expect(document.body.textContent).not.toMatch(/3f1c|9a2b/);
  });

  it.each<[AgentState, string, string]>([
    ['disabled', '“Anna” is turned off. Your messages wait until you turn it on.', 'Turn on'],
    ['error', 'Something went wrong with “Anna”. Your messages wait until it works again.', 'Get it going again'],
  ])('says that an agent with memory does not work now, and gets it going: %s', async (state, says, button) => {
    const changes = installChangeStream();
    const { server } = await openTalk(undefined, on => {
      on.changeSetup('chat', { ...standInSetup, answerer: { kind: 'memory', id: 'anna', name: 'Anna' } });
      on.agents.set('anna', state);
    });
    await click(button, within(screen.getByRole('region', { name: says })));
    expect(server.agents.get('anna')).toBe('idle');
    expect(screen.queryByRole('region', { name: says })).toBeNull();
    server.agents.set('anna', state);
    act(() => changes.changed('personas'));
    await wait(1_000);
    expect(screen.getByRole('region', { name: says })).toBeTruthy();
  });

  it('looks again by itself when it could not find out whether the agent works', async () => {
    const changes = installChangeStream();
    const { network } = await openTalk(undefined, on => {
      on.changeSetup('chat', { ...standInSetup, answerer: { kind: 'memory', id: 'anna', name: 'Anna' } });
      on.agents.set('anna', 'idle');
    });
    expect(screen.queryByRole('region', { name: /Anna/ })).toBeNull();
    network.refuseNext('stateOfAgent', 503);
    network.server.agents.set('anna', 'disabled');
    act(() => changes.changed('personas'));
    await wait(5_000);
    expect(screen.getByRole('region', { name: /“Anna” is turned off/ })).toBeTruthy();
  });
});
