/** @jest-environment ./jest.environment.jsdom.cjs */
import { act, fireEvent, screen, within } from '@testing-library/react';
import { shortenedResultNote } from '@/shared/fleetModels';
import type { AnsweredBy } from '@/shared/types/chatPage';
import type { AgentState } from '@/frontend/chat/api';
import { reach } from '@/frontend/services/reach';
import { wordsOfStoredResult } from '@/shared/utils/storedResult';
import { installChangeStream } from '../../../helpers/changeStream';
import { standInSetup, type StandInServer } from '../standInServer';
import { click, messageWith, openTalk, wait } from './openTalk';
import { answers, asks, calls, results } from './talkFixtures';

const opened = async (messages: Parameters<typeof openTalk>[0]) => {
  const page = await openTalk(messages);
  await click(/1 action/);
  await click(/^Read a\.ts/);
  return page;
};
const from = (machine?: string) => ({ mcpToolCalls: { c: { serverName: 'files', toolName: 'read_file', ...(machine ? { machine } : {}) } } });

describe('a step of the talk', () => {
  it('shows a command with its output, and what the programs wrote only on demand', async () => {
    const answer = JSON.stringify({ content: [{ type: 'text', text: JSON.stringify({ exitCode: 0, shell: 'bash', output: 'one\ntwo' }) }] });
    await openTalk([asks('1'), calls('2', 'c', 'bash__run', { command: 'ls "my files"' }), results('3', 'c', answer), answers('4')]);
    await click(/1 action/);
    await click(/^Ran ls/);
    expect(screen.getByLabelText('The command').textContent).toBe('ls "my files"');
    expect(screen.getByLabelText('What came back').textContent).toBe('one\ntwo');
    expect(screen.queryByText(/exitCode/)).toBeNull();
    await click('Show details');
    expect(screen.getByText(/exitCode/)).toBeTruthy();
    expect(screen.getByText('bash__run')).toBeTruthy();
  });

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

  it('shows the newest lines of a running command when it is opened, which stand still while somebody reads further up in them', async () => {
    const { server } = await openTalk([asks('1'), answers('2')], on => on.callTool('chat', 'c', 'bash__run'));
    const writes = async (message: string) => {
      server.event('chat', { type: 'tool:progress', toolCallId: 'c', name: 'bash__run', progress: 1, message }, false);
      await wait(100);
    };
    await writes('one\ntwo\n');
    await click(/two/);
    const lines = screen.getByLabelText('What came back');
    expect(lines.textContent).toBe('one\ntwo\n');
    Object.defineProperties(lines, { scrollHeight: { value: 900 }, clientHeight: { value: 300 } });
    await writes('three\n');
    expect(lines.textContent).toBe('one\ntwo\nthree\n');
    expect(lines.scrollTop).toBe(900);

    fireEvent.scroll(lines, { target: { scrollTop: 100 } });
    await writes('four\n');
    expect(lines.textContent).toBe('one\ntwo\nthree\n');
    expect(lines.scrollTop).toBe(100);
    fireEvent.scroll(lines, { target: { scrollTop: 600 } });
    expect(lines.textContent).toBe('one\ntwo\nthree\nfour\n');
    expect(lines.scrollTop).toBe(900);

    server.finishTool('chat', 'c');
    await wait(100);
    expect(lines.isConnected).toBe(false);
  });

  it('says how large the whole result is that the AI did not get, and copies its address', async () => {
    const writeText = jest.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    const address = 'flujo://run/chat/res-1';
    await openTalk([
      asks('1'), calls('2', 'c', 'bash__run', { command: 'ls -R' }),
      results('3', 'c', `first\n[${wordsOfStoredResult(300_000, 20, address)} call read_resource]\nlast`), answers('4'),
    ]);
    await click(/1 action/);
    await click(/^Ran ls/);
    expect(screen.queryByText(/The whole result is stored/)).toBeNull();
    await click('Show details');
    expect(screen.getByText(/^The whole result is stored: 293 KB\./)).toBeTruthy();
    await click('Copy address');
    expect(writeText).toHaveBeenCalledWith(address);
    expect(screen.getByRole('button', { name: 'Copied' })).toBeTruthy();
  });

  it.each([-10, 10])('counts by the clock of the server when the one of the device is %i minutes off', async minutes => {
    jest.spyOn(reach, 'is').mockReturnValue(true);
    const { server } = await openTalk([asks('1'), answers('2')], on => { on.clockAhead = minutes * 60_000; });
    server.startRun('chat');
    server.event('chat', { type: 'tool:call', toolCallId: 'c', name: 'bash__run', args: '{}', timestamp: Date.now() + server.clockAhead });
    await wait(42_000);
    expect(screen.getByRole('button', { name: /4[12] sec/ })).toBeTruthy();
    server.clockAhead = 0;
    await wait(2 * server.pingEvery);
  });

  it('says by its name to which step the work went on, and leaves out the final handoff', async () => {
    const goesOn = (id: string, tool: string, step?: string) => [
      calls(id, `c${id}`, tool), results(`${id}r`, `c${id}`, JSON.stringify({ status: 'Handoff processed', targetNodeId: 'n', step })),
    ];
    await openTalk([asks('1'), ...goesOn('2', 'handoff_to_pr_fen', 'Prüfen'), ...goesOn('3', 'handoff_to_finish_node'), answers('4')]);
    await click(/1 action/);
    expect(screen.getByText('Went on to Prüfen')).toBeTruthy();
    expect(screen.queryByText('Went on to the next step')).toBeNull();
  });

  it('says the app of another machine by the name it is listed with', async () => {
    const call = { mcpToolCalls: { c: { serverName: 'filesystem-laptop', toolName: 'note', shownAs: 'filesystem · Laptop' } } };
    await openTalk([asks('1'), { ...calls('2', 'c', 'filesystem-laptop_note'), ...call }, results('3', 'c'), answers('4')]);
    await click(/1 action/);
    expect(screen.getByText('Used note in Files · Laptop')).toBeTruthy();
  });

  it('says that name also for many steps in one line', async () => {
    const used = (id: string) => [
      { ...calls(id, `c${id}`, 'filesystem-laptop_note', { text: id }), mcpToolCalls: { [`c${id}`]: { serverName: 'filesystem-laptop', toolName: `note_${id}`, shownAs: 'filesystem · Laptop' } } },
      results(`${id}r`, `c${id}`),
    ];
    await openTalk([asks('1'), ...used('2'), ...used('3'), answers('4')]);
    await click(/2 actions/);
    expect(screen.getByText('Used Files · Laptop 2 times')).toBeTruthy();
    expect(screen.queryByText(/filesystem/)).toBeNull();
  });

  it('uses the Apps page name for a built-in app', async () => {
    const call = { mcpToolCalls: { c: { serverName: 'filesystem', toolName: 'unpack' } } };
    await openTalk([asks('1'), { ...calls('2', 'c', 'filesystem_unpack'), ...call }, results('3', 'c'), answers('4')]);
    await click(/1 action/);
    expect(screen.getByText('Used unpack in Files')).toBeTruthy();
    expect(screen.queryByText(/filesystem/)).toBeNull();
  });

  it('leads to the page where its tool is tried, with what it got', async () => {
    await opened([asks('1'), { ...calls('2', 'c'), ...from() }, results('3', 'c'), answers('4')]);
    const { searchParams, hash } = new URL(screen.getByRole('link', { name: 'Try this tool' }).getAttribute('href')!, 'http://flujo');
    expect(Object.fromEntries(searchParams)).toMatchObject({ server: 'files', tool: 'read_file' });
    expect(new URLSearchParams(hash.slice(1)).get('args')).toBe('{"path":"a.ts"}');
  });

  it('says what of its result stayed on another machine, in the words of the person', async () => {
    const fleetText = { code: 'result-shortened', machineName: 'Office', dropped: 1200 } as const;
    await opened([
      asks('1'), { ...calls('2', 'c'), ...from('Office') }, results('3', 'c', `begin${shortenedResultNote(1200)}`, { fleetText }), answers('4'),
    ]);
    expect(screen.getByText('begin')).toBeTruthy();
    expect(screen.getByText(/1,200.*Office|Office.*1,200/)).toBeTruthy();
    expect(screen.getByText('files · Office')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Try this tool' })).toBeNull();
  });
});

describe('steps of the same kind', () => {
  const reads = ['a', 'b', 'c', 'd', 'e'].flatMap((file, at) => [
    calls(`${2 * at + 2}`, file, 'read_file', { path: `${file}.ts` }), results(`${2 * at + 3}`, file, `the words of ${file}`),
  ]);

  it('are one line that opens to each of them, with what was given and what came back', async () => {
    await openTalk([asks('1'), ...reads, answers('20')]);
    await click(/5 actions/);
    expect(screen.queryByText('Read a.ts')).toBeNull();
    await click(/^Read 5 files/);
    await click(/^Read c\.ts/);
    expect(screen.getByText('the words of c')).toBeTruthy();
    await click(/^Read 5 files/);
    expect(screen.queryByText(/^Read c\.ts/)).toBeNull();
  });

  it('are still open after a reload', async () => {
    const page = await openTalk([asks('1'), ...reads, answers('20')]);
    await click(/5 actions/);
    await click(/^Read 5 files/);
    await click(/^Read c\.ts/);
    const after = await page.reload();
    expect(screen.getByText('the words of c')).toBeTruthy();
    await click(/5 actions/);
    await after.reload();
    expect(screen.queryByText('the words of c')).toBeNull();
    expect(screen.getByRole('button', { name: /5 actions/, expanded: false })).toBeTruthy();
  });

  it('come together while the AI works, and leave the one alone that the person is at', async () => {
    const page = await openTalk([asks('1'), ...reads.slice(0, 2)], on => on.startRun('chat'));
    const step = screen.getByRole('button', { name: /^Read a\.ts/ });
    act(() => step.focus());
    fireEvent.click(step);
    await wait();
    const words = screen.getByText('the words of a');
    for (const message of reads.slice(2, 6)) {
      page.server.addMessage('chat', message);
      await wait();
      expect(document.activeElement).toBe(step);
      expect(screen.getByText('the words of a')).toBe(words);
    }
    expect(screen.getByRole('button', { name: /^Read 2 files/, expanded: false })).toBeTruthy();
    await page.reload();
    expect(screen.getByRole('button', { name: /^Read 3 files/, expanded: true })).toBeTruthy();
    expect(screen.getByText('the words of a')).toBeTruthy();
  });

  it('keep the one that is open in view, whatever else is done after it', async () => {
    const { server } = await openTalk([asks('1'), ...reads.slice(0, 2)], on => on.startRun('chat'));
    await click(/^Read a\.ts/);
    ['write_file', 'run_command', 'read_file', 'write_file', 'run_command'].forEach((tool, at) => {
      server.addMessage('chat', calls(`${2 * at + 10}`, `other${at}`, tool, { path: 'x.ts', command: 'npm test' }));
      server.addMessage('chat', results(`${2 * at + 11}`, `other${at}`));
    });
    await wait();
    expect(screen.getByRole('button', { name: /earlier action/ })).toBeTruthy();
    expect(screen.getByText('the words of a')).toBeTruthy();
  });

  it('are lines of their own for whoever wants to see everything', async () => {
    window.localStorage.setItem('flujo-ui:chat:shown-work', JSON.stringify('everything'));
    await openTalk([asks('1'), ...reads, answers('20')]);
    window.localStorage.clear();
    expect(screen.getAllByRole('button', { name: /^Read .\.ts/ })).toHaveLength(5);
  });
});

describe('helpers that count their tools from the same number', () => {
  const helper = (id: string, file: string) => ({
    id, title: id, source: 'subflow' as const, parentConversationId: 'chat', rootConversationId: 'chat',
    messages: [asks('1'), calls('2', 'c', 'read_file', { path: file }), results('3', 'c', `the words of ${file}`)],
  });
  const prepare = (server: StandInServer) => {
    server.addChat(helper('one', 'one.ts'));
    server.addChat(helper('two', 'two.ts'));
  };

  it('each show what their own tool answered, while they work and afterwards', async () => {
    const asked = [asks('1'), calls('2', 'c', 'call_subflow_tester', {})];
    const opensOnlyTheFirst = async () => {
      await click(/helper one/i);
      await click(/^Read one\.ts/);
      expect(screen.getByText('the words of one.ts')).toBeTruthy();
      expect(screen.queryByText('the words of two.ts')).toBeNull();
    };
    const working = await openTalk(asked, prepare);
    working.server.startRun('chat');
    working.server.event('chat', { type: 'tool:call', toolCallId: 'c', name: 'call_subflow_tester', args: '{}' });
    ['one', 'two'].forEach((id, laneIndex) => working.server.event('chat', {
      type: 'subflow:start', subflowId: 'tester', depth: 1, laneRun: 'c', laneIndex, laneConversationId: id, laneTitle: id,
    }));
    await wait();
    await opensOnlyTheFirst();
    working.unmount();
    const lanes = ['one', 'two'].map(id => ({ conversationId: id, laneTitle: id }));
    await openTalk([...asked, results('3', 'c', JSON.stringify({ lanes })), answers('4')], prepare);
    await click(/1 action/);
    await opensOnlyTheFirst();
  });

  it('leave a step of the chat above in the talk while one of them asks for its own', async () => {
    const { server } = await openTalk([asks('1'), calls('2', 'c')], on => {
      prepare(on);
      on.startRun('chat');
    });
    server.ask('chat', 'one~c', { kind: 'approval', helper: 'one', options: { tool: 'read_file' }, actions: ['approve', 'reject'] });
    await wait();
    expect(screen.getByText(/^Reading a\.ts/)).toBeTruthy();
    server.ask('chat', 'chat~c', { kind: 'approval', options: { tool: 'read_file' }, actions: ['approve', 'reject'] });
    await wait();
    expect(screen.queryByText(/^Reading a\.ts/)).toBeNull();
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

  it('is known in a chat from before FLUJO wrote it down, as far as somebody gave the step a name', async () => {
    await openTalk([
      asks('1'), answers('2', 'Draft', { processNodeId: 'one', stepName: 'Writer' }), answers('3', 'Fine', { processNodeId: 'two', stepName: 'Checker' }),
      answers('4', 'Sent', { processNodeId: 'three', stepName: 'Process Node' }),
    ]);
    expect(namesAbove('2', '3', '4')).toEqual(['Writer', 'Checker', undefined]);
  });

  it('stands above every text with its time and its tokens for whoever wants to see everything, and the helpers are open', async () => {
    window.localStorage.setItem('flujo-ui:chat:shown-work', JSON.stringify('everything'));
    const used = { usage: { promptTokens: 900, completionTokens: 300, totalTokens: 1_200 } };
    const helper = (id: string, at: number) => answers(`${at + 3}`, `Result of ${id}`, {
      processNodeId: 'two', subflowResult: { subflowId: 'w', laneTitle: id, laneIndex: at, laneCount: 2, status: 'completed', conversationId: id },
    });
    await openTalk([
      asks('1'), answers('2', 'Draft', { answeredBy: crew, processNodeId: 'one', ...used }), helper('Ann', 0), helper('Ben', 1), answers('5', 'Fine', { processNodeId: 'one' }),
    ], on => ['Ann', 'Ben'].forEach(id => on.addChat({
      id, title: id, source: 'subflow', parentConversationId: 'chat', rootConversationId: 'chat', messages: [asks('1'), answers('2', `Words of ${id}`, used)],
    })));
    await wait();
    expect(namesAbove('2', '5')).toEqual([expect.stringMatching(/^Writer · .+ · 1,200 tokens$/), expect.stringMatching(/^Writer · [^·]+$/)]);
    expect(screen.getByText(/^Ann, 1 of 2 · /)).toBeTruthy();
    expect(screen.getByText('Words of Ben').closest('div[class*=helperWords]')!.textContent).toMatch(/1,200 tokens/);
    await click(/Ann/);
    expect(screen.queryByText('Words of Ann')).toBeNull();
    expect(screen.getByText('Words of Ben')).toBeTruthy();
    window.localStorage.clear();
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
