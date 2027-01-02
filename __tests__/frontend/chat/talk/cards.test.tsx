/** @jest-environment ./jest.environment.jsdom.cjs */
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import { PERMISSION_ANSWERS } from '@/shared/agentPermissions';
import { FLEET_UNREACHABLE_STATUS } from '@/shared/fleetModels';
import { FLUJO_TOOLS, isAskedFlujoTool } from '@/shared/flujoTools';
import { UNATTENDED_QUESTION_REPLY } from '@/shared/questionTool';
import { COMPACTION_SUMMARY_MARKER } from '@/shared/summaryMarker';
import { withoutWayBack } from '@/shared/utils/changedFilesInTalk';
import { refusalText } from '@/shared/utils/refusalText';
import type { SecondOpinion } from '@/frontend/chat/api';
import { chatService } from '@/frontend/services/chat';
import type { Translator } from '@/frontend/i18n/core';
import { translate } from '@/frontend/i18n/messages';
import { mcpService } from '@/frontend/services/mcp';
import { personasService } from '@/frontend/services/personas';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { ConversationListItem, Matter } from '@/shared/types/chatPage';
import type { MemoryItem } from '@/shared/types/enduringAgent';
import { SEND_KEYS } from '@/shared/types/fleet';
import { HUMAN_STEP_MESSAGE_RESULT, HUMAN_STEP_TOOL_NAME } from '@/utils/shared/humanStep';
import type { UltrateamView } from '@/shared/types/ultrateam';
import type { WorkflowRunView } from '@/shared/types/workflow';
import { showDetails } from '../../../helpers/showDetails';
import { standInSetup, type StandInServer } from '../standInServer';
import { aWhile } from '../chatWindow';
import { choose, click, fieldOf, messageWith, openTalk, wait, withMatter, write } from './openTalk';
import { answers, asks, calls, results, says } from './talkFixtures';
import { toolRequestOf, toolWithApp } from '@/frontend/chat/talk/cards/request';

const mayRun = { kind: 'approval', text: 'bash__run', actions: ['approve', 'reject'] } satisfies Partial<Matter>;

describe('the words for a tool request', () => {
  it('uses the Apps page name and says what creating a folder does', () => {
    const t: Translator = (key, values) => translate('de', key, values);
    const call = { tool: 'create_directory', app: 'filesystem', arguments: '{"path":"new"}' };
    expect(toolWithApp(call, t)).toBe('Dateien · create_directory');
    expect(toolWithApp({ tool: 'read_file', app: 'filesystem · Laptop' }, t)).toBe('Dateien · Laptop · read_file');
    expect(toolWithApp({ ...call, tool: 'filesystem__create_directory', app: undefined }, t)).toBe('Dateien · create_directory');
    const request = toolRequestOf(call, t);
    expect(t(request.key, request.values)).toBe('Diesen Ordner erstellen?');
    const unknown = toolRequestOf({ tool: 'unpack', app: 'filesystem · Laptop' }, t);
    expect(unknown.values).toMatchObject({ app: 'Dateien · Laptop' });
  });
});

describe('what waits for the person', () => {
  it('takes one choice, or own words instead of it', async () => {
    const { given } = await withMatter({ options: [{ prompt: 'Which one?', options: ['A', 'B', 'Type your own answer'] }] });
    expect(screen.getAllByRole('radio')).toHaveLength(2);
    await click('Send');
    expect(screen.getByRole('alert').textContent).toBe('This question still needs an answer.');
    fireEvent.click(screen.getByLabelText('A'));
    write('Or in your own words', 'C');
    expect((screen.getByLabelText('A') as HTMLInputElement).checked).toBe(false);
    await click('Send');
    expect(given()).toEqual({ action: 'answer', answers: [['C']] });
    expect(screen.queryByRole('radio')).toBeNull();
  });

  it('shows what an agent wants to remember, and the person keeps it or not', async () => {
    const note = { kind: 'note', text: 'The mill delivers on Wednesdays.', actions: ['keep', 'drop'], options: { agent: 'Mira', instead: 'The mill delivers on Tuesdays.' } } as const;
    const { given } = await withMatter({ ...note, actions: [...note.actions] });
    const card = screen.getByRole('region', { name: 'Mira wants to remember:' });
    expect(within(card).getByText('The mill delivers on Wednesdays.')).toBeTruthy();
    expect(within(card).getByText('Instead of: The mill delivers on Tuesdays.')).toBeTruthy();
    expect(within(card).getByRole('button', { name: 'Don\'t keep' })).toBeTruthy();
    await click('Keep');
    expect(given()).toEqual({ action: 'keep' });
  });

  it('says what the agent remembers because the person asked for it, and takes it back', async () => {
    const note = { id: 'note-1', personaId: 'anna', content: 'Invoices go to Peter.', status: 'active' } as MemoryItem;
    let now = note;
    jest.spyOn(personasService, 'memory').mockImplementation(async () => now);
    jest.spyOn(personasService, 'forgetMemory').mockImplementation(async () => (now = { ...note, status: 'forgotten' }));
    jest.spyOn(personasService, 'restoreMemory').mockImplementation(async () => (now = note));
    await openTalk([
      asks('1', 'Remember: Invoices go to Peter.'), calls('2', 'kept', 'remember'),
      results('3', 'kept', JSON.stringify({ outcome: 'kept', memory: note })), calls('4', 'waits', 'remember'),
      results('5', 'waits', JSON.stringify({ outcome: 'waits_for_review', memory: { ...note, id: 'note-2' } })), answers('6'),
    ]);
    await wait();
    expect(screen.getAllByText(/^Remembered, from you/).map(({ textContent }) => textContent)).toEqual(['Remembered, from you: Invoices go to Peter.']);
    await click('Undo');
    expect(screen.getByText('No longer remembered: Invoices go to Peter.')).toBeTruthy();
    await click('Bring back');
    expect(screen.getByText('Remembered, from you: Invoices go to Peter.')).toBeTruthy();
    expect(personasService.restoreMemory).toHaveBeenCalledWith('anna', 'note-1');
  });

  it('takes several choices of several questions, and says each of them once', async () => {
    const { given } = await withMatter({
      text: 'Which?\nHow?',
      options: [{ prompt: 'Which?', options: ['A', 'B'], multiple: true }, { prompt: 'How?', options: ['Fast'], custom: false }],
    });
    expect(screen.getByRole('region', { name: 'The AI has some questions' })).toBeTruthy();
    expect(screen.getAllByText(/Which\?/)).toHaveLength(1);
    fireEvent.click(screen.getByLabelText('B'));
    fireEvent.click(screen.getByLabelText('A'));
    write('Or in your own words', 'D');
    fireEvent.click(screen.getByLabelText('Fast'));
    await click('Send');
    expect(given()).toEqual({ action: 'answer', answers: [['A', 'B', 'D'], ['Fast']] });
  });

  it('says what a tool wants to do, all of it, and lets the person say no with a word to the AI', async () => {
    const { given } = await withMatter({
      kind: 'approval', text: 'run', actions: ['approve', 'reject'], takesReason: true,
      options: {
        tool: 'run', app: 'bash', arguments: '{"cwd":"/shop","command":"rm -rf old"}',
        asks: { tool: 'run', app: 'bash', reason: 'delete', about: '/shop/old' },
      },
    });
    const card = screen.getByRole('region', { name: 'Run this command?' });
    expect(within(card).getByText('This deletes /shop/old. It does not lie inside this chat’s folder.')).toBeTruthy();
    expect(card.querySelector('pre')?.textContent).toBe('rm -rf old\ncwd: /shop');
    expect(within(card).queryByRole('button', { name: 'Always allow here' })).toBeNull();
    await click('Don’t allow');
    write('What should the AI do instead?', 'Move it');
    await click('Don’t allow');
    expect(given()).toEqual({ action: 'reject', reason: 'Move it' });
  });

  it.each([
    [{ tool: 'github__delete_file', arguments: '{"path":"README.md","branch":"main"}' }, 'Delete this?', 'github · delete_file'],
    [{ tool: 'delete_file', app: 'github', arguments: '{"path":"README.md"}' }, 'Delete this?', 'github · delete_file'],
    [{ tool: 'mcp__remote-shell__exec', arguments: '{"command":"rm -rf /srv"}' }, 'Run this command?', 'remote-shell · exec'],
  ])('says which app will do it', async (options, question, by) => {
    await withMatter({ ...mayRun, options });
    expect(within(screen.getByRole('region', { name: question })).getByText(by)).toBeTruthy();
  });

  const mondays = { name: 'Open invoices', cron: '0 9 * * 1', prompt: 'Which invoices are open?' };
  it.each([
    [{ tool: 'create_planned_execution', arguments: JSON.stringify(mondays) }],
    [{ tool: 'call_mcp_tool', arguments: JSON.stringify({ server: 'flujo', tool: 'create_planned_execution', args: mondays }) }],
  ])('asks before FLUJO changes itself what a person can answer, with the exact request under the details', async (call) => {
    const asks = { tool: 'create_planned_execution', app: 'flujo', reason: 'flujo', about: 'Open invoices', own: 'create_planned_execution', who: 'Writer', start: { type: 'schedule', cron: '0 9 * * 1' } } as const;
    const { given } = await withMatter({ ...mayRun, text: call.tool, options: { ...call, app: 'flujo', asks } });
    const card = screen.getByRole('region', { name: 'Every Monday at 9:00 AM: should FLUJO take care of “Open invoices” by itself from now on?' });
    expect(within(card).getByText('Which invoices are open?')).toBeTruthy();
    expect(within(card).getByText('Who answers: Writer')).toBeTruthy();
    expect(card.textContent).not.toMatch(/planned_execution|\* \*|\{|flujo ·/);
    await click('Show details');
    expect(within(card).getByText(`FLUJO itself · ${call.tool}`)).toBeTruthy();
    expect(card.querySelector('pre')?.textContent).toContain('0 9 * * 1');
    await click('Yes');
    expect(given()).toEqual({ action: 'approve' });
  });

  it.each([
    ['update_planned_execution', { execution: 'x', enabled: false }, 'Should FLUJO switch off the automation “News”? It does not start by itself then.'],
    ['update_planned_execution', { execution: 'x', cron: '0 8 * * *', enabled: true }, 'Should FLUJO change the automation “News”?'],
    ['set_mcp_server_enabled', { server: 'x', enabled: false }, 'Should FLUJO switch off the app “News”? Agents and automations cannot use it then.'],
    ['fleet_copy', { machine: 'x', items: [{ kind: 'agent', name: 'Writer' }, { kind: 'app', name: 'Mail' }] }, 'Should FLUJO copy Writer and Mail to the machine “News”?'],
    ['fleet_remove', { machine: 'x', kind: 'agent', name: 'Writer' }, 'Should FLUJO delete Writer on the machine “News”? It can be brought back there.'],
  ] as const)('says what changes: %s %j', async (own, args, title) => {
    await withMatter({ ...mayRun, options: { tool: own, app: 'flujo', arguments: JSON.stringify(args), asks: { tool: own, app: 'flujo', reason: 'flujo', about: 'News', own } } });
    expect(screen.getByRole('region', { name: title })).toBeTruthy();
  });

  it('has a question for every tool of FLUJO, whatever an AI wrote into the call', async () => {
    const wrong = { trigger: { type: 'flow-event' }, cron: 5, items: 'all', flowId: '0b0c7a56', spec: [] };
    for (const own of Object.keys(FLUJO_TOOLS).filter(isAskedFlujoTool)) {
      for (const args of [{}, wrong]) {
        await withMatter({ ...mayRun, options: { tool: own, app: 'flujo', arguments: JSON.stringify(args), asks: { tool: own, app: 'flujo', reason: 'flujo', own } } });
        expect(screen.getByRole('button', { name: 'Yes' })).toBeTruthy();
        expect(screen.getAllByRole('region').map(({ textContent }) => textContent).join()).not.toContain('0b0c7a56');
        cleanup();
      }
    }
  });

  it('asks in the words of the person what an agent may do, and one click answers it', async () => {
    const { given } = await withMatter({
      text: 'This agent wants to use a browser on this computer.',
      options: [{ prompt: 'This agent wants to use a browser on this computer.', options: Object.values(PERMISSION_ANSWERS), permission: 'browser' }],
    });
    const card = screen.getByRole('region', { name: 'This agent wants to use a browser.' });
    expect(within(card).getByText('It opens web pages in its own window on this computer.')).toBeTruthy();
    expect(screen.queryByRole('radio')).toBeNull();
    await click('Always allow');
    expect(given()).toEqual({ action: 'answer', answers: [[PERMISSION_ANSWERS.everyone]] });
  });

  it.each([['Allow in this chat', 'Yes, use it'], ['Do not allow', 'No']])('asks whether an agent may use a skill: %s', async (button, answer) => {
    const { given } = await withMatter({
      options: [{ prompt: 'English', options: ['Yes, use it', 'No'], skill: { name: 'Invoices', description: 'Writes invoices.' } }],
    });
    const card = screen.getByRole('region', { name: 'The agent wants to use the skill “Invoices”.' });
    expect(within(card).getByText(/^Writes invoices\. A skill is a set of instructions/)).toBeTruthy();
    await click(button);
    expect(given()).toEqual({ action: 'answer', answers: [[answer]] });
  });

  it('names every key that would go to another machine', async () => {
    const { given } = await withMatter({
      ...mayRun,
      options: {
        tool: SEND_KEYS,
        arguments: JSON.stringify({ machine: 'Office', keys: [{ of: 'Claude', key: 'API key' }, { of: 'github', key: 'Header Authorization' }] }),
      },
    });
    const card = screen.getByRole('region', { name: 'Send keys to Office?' });
    expect(within(card).getAllByRole('listitem').map(({ textContent }) => textContent)).toEqual(['Claude: API key', 'github: Header Authorization']);
    await click('Send the keys');
    expect(given()).toEqual({ action: 'approve' });
  });

  it('asks for no word to the AI where nobody would read it', async () => {
    const { given } = await withMatter(mayRun);
    await click('Don’t allow');
    expect(given()).toEqual({ action: 'reject' });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('tells a workflow and a team as a plan, with the whole request behind it', async () => {
    const script = `export const meta = {
      name: 'Check the shop', description: 'Looks at every page', phases: [{ title: 'Look', detail: 'Two helpers' }, { title: 'Report' }],
    }
    return await agent('Look')`;
    const { server } = await withMatter({ ...mayRun, options: { tool: 'run_workflow', arguments: JSON.stringify({ script }) } });
    const plan = within(screen.getByRole('region', { name: 'Let several helpers do this job?' }));
    expect(plan.getByText('Check the shop')).toBeTruthy();
    expect(plan.getByText('Looks at every page')).toBeTruthy();
    expect(plan.getAllByRole('listitem').map(item => item.textContent)).toEqual(['Look · Two helpers', 'Report']);
    expect(plan.queryByText(/await agent/)).toBeNull();
    await click('Show the whole request');
    expect(plan.getByText(/await agent/)).toBeTruthy();

    server.ask('chat', 'team', { ...mayRun, options: { tool: 'team_start', arguments: JSON.stringify({
      goal: 'A new shop', members: [{ name: 'Anna', role: 'lead', instructions: 'Decide' }, { name: 'Ben', role: 'builder' }],
    }) } });
    await wait();
    const team = within(screen.getByRole('region', { name: /team/ }));
    expect(team.getByText('A new shop')).toBeTruthy();
    expect(team.getAllByRole('listitem').map(item => item.textContent)).toEqual(['Anna · lead · Decide', 'Ben · builder']);
  });

  it('allows once or always', async () => {
    const { given } = await withMatter({ kind: 'approval', text: 'mail__send', actions: ['approve', 'always', 'reject'] });
    expect(screen.getByRole('region', { name: 'Use send in mail?' })).toBeTruthy();
    await click('Always allow here');
    expect(given()).toEqual({ action: 'always' });
  });

  it.each([
    [{ reason: 'appUnknown', always: { reason: 'appUnknown', place: { chat: 'chat' } } }, 'Mail does not say whether send only reads or also changes something.',
      '“Always allow here” means: Tools of an app that does not say whether they only read (send · Mail), in this chat. You can take it back in the settings.'],
    [{ reason: 'publish', about: 'git push', always: { reason: 'publish', only: 'git push', place: { folder: '/shop' } } },
      '“git push” puts something where other people see or use it, and that is hard to take back.',
      '“Always allow here” means: Publishing something (git push), in the folder /shop. You can take it back in the settings.'],
    [{ reason: 'delete', about: '/old', always: { reason: 'delete', only: '/old', place: { folder: '/shop' } } },
      'This deletes /old. It does not lie inside this chat’s folder.',
      /^“Always allow here” means: .*\(\/old and everything in it\), in the folder \/shop\./],
  ] as const)('says why it asks and what "always" would allow, with the name of the app people see', async (asks, why, always) => {
    const call = { tool: 'send', app: 'mail-7f3a' };
    await withMatter({
      kind: 'approval', text: 'send', actions: ['approve', 'always', 'reject'], takesReason: true,
      options: { tool: 'send', app: 'Mail', asks: { ...call, ...asks, always: { ...call, ...asks.always } } },
    });
    expect(screen.getByText(why)).toBeTruthy();
    expect(screen.getByText(always)).toBeTruthy();
    await click('Don’t allow');
    expect(screen.queryByText(always)).toBeNull();
  });

  it.each([
    [{ reason: 'publish', about: 'git push', isDemanded: true }, '“git push” puts something where other people see or use it, and that is hard to take back. This computer asks about it in every chat. That is set in Settings, under “Privacy and access”.'],
    [{ reason: 'computer' }, 'This computer asks before every use of a tool, in every chat. That is set in Settings, under “Privacy and access”.'],
  ] as const)('says when it is this computer that asks, not the chat', async (asks, why) => {
    await withMatter({
      kind: 'approval', text: 'run', actions: ['approve', 'reject'],
      options: { tool: 'run', app: 'bash', asks: { tool: 'run', app: 'bash', ...asks } },
    });
    expect(screen.getByText(why)).toBeTruthy();
  });

  it('shows the form of an app and what is still missing in it', async () => {
    const { given } = await withMatter({
      kind: 'form', text: 'Where to?', actions: ['submit', 'decline', 'cancel'], options: { app: 'Parcels' },
      schema: {
        type: 'object', required: ['street'],
        properties: { street: { type: 'string', title: 'Street' }, gift: { type: 'boolean', title: 'Gift' } },
      },
    });
    expect(screen.getByRole('region', { name: 'Parcels needs something from you' })).toBeTruthy();
    await click('Send');
    expect(given()).toBeUndefined();
    expect(screen.getByRole('alert')).toBeTruthy();
    write(/^Street/, 'Main 1');
    fireEvent.click(screen.getByLabelText('Gift'));
    await click('Send');
    expect(given()).toEqual({ action: 'submit', content: { street: 'Main 1', gift: true } });
    expect(screen.queryByText(/already answered/)).toBeNull();
  });

  it('opens the page an app asks for only after a click, and then waits until the person is finished', async () => {
    const { given } = await withMatter({
      kind: 'form', text: 'Sign in', actions: ['done', 'decline', 'cancel'], options: { app: 'Parcels', url: 'https://example.com/in' },
    });
    const link = screen.getByRole('link', { name: 'Open the page' });
    expect(link.getAttribute('href')).toBe('https://example.com/in');
    expect(screen.queryByRole('button', { name: 'I’ve finished' })).toBeNull();
    fireEvent.click(link);
    await click('I’ve finished');
    expect(given()).toEqual({ action: 'done' });
  });

  it('never offers to open an address that is not a web page', async () => {
    await withMatter({ kind: 'form', text: 'Go', actions: ['done', 'decline'], options: { app: 'X', url: 'javascript:alert(1)' } });
    expect(screen.queryByRole('link', { name: 'Open the page' })).toBeNull();
    expect(screen.getByText(/not a safe web address/)).toBeTruthy();
  });

  it('answers a step of an agent with the text the person changed', async () => {
    const { given } = await withMatter({
      kind: 'task', title: 'Check the letter', text: 'Is it right?', actions: ['submit', 'decline'], helper: 'helper',
      options: { requestId: 'r', nodeId: 'n', mode: 'edit', title: '', prompt: '', candidate: 'Dear', digest: 'd1', expiresAt: '2030-05-04T10:00:00Z' },
    });
    expect(screen.getByText(/^Answer by May 4, 2030/)).toBeTruthy();
    expect(screen.getByText('A helper asks')).toBeTruthy();
    write(/^You can change this text/, 'Dear Anna');
    await click('Send');
    expect(given()).toEqual({ action: 'submit', digest: 'd1', value: 'Dear Anna' });
  });

  it('asks with the no to a step what should be different, and sends these words', async () => {
    const { given } = await withMatter({
      kind: 'task', title: 'Check the letter', text: 'Is it right?', actions: ['approve', 'reject'], takesReason: true,
      options: { requestId: 'r', nodeId: 'n', mode: 'approval', title: '', prompt: '', candidate: 'Dear Ben', digest: 'd1' },
    });
    await click('Reject');
    expect(screen.getByText('If you leave this empty, the agent ends here.')).toBeTruthy();
    write('What should be different?', 'Friendlier');
    await click('Reject');
    expect(given()).toEqual({ action: 'reject', reason: 'Friendlier' });
  });

  it('shows a message written instead of deciding neither as a yes nor as a no', async () => {
    await openTalk([asks('1'), calls('2', 'q', HUMAN_STEP_TOOL_NAME, { title: 'Is it right?' }), results('3', 'q', HUMAN_STEP_MESSAGE_RESULT), asks('4', 'Yes, send it.')]);
    expect(screen.getByText('You wrote a message and have not decided yet: Is it right?')).toBeTruthy();
    expect(screen.queryByText(/You declined/)).toBeNull();
  });

  it.each([
    ['There is no such AI at this address', { message: 'No such model.', code: 'model_not_found', httpStatus: 400, errorClass: 'configuration' }],
    ['This AI asks itself', { message: 'It asks itself.', code: 'asks_itself', httpStatus: 400, errorClass: 'configuration' }],
  ] as const)('leads to the settings of the AI, not to its key: %s', async (name, error) => {
    await withMatter({ kind: 'decision', text: 'Failed', actions: ['retry'], options: { error, ai: { id: 'm 1', name: 'My AI' } } });
    const card = screen.getByRole('region', { name });
    expect(within(card).getByRole('link', { name: 'Open the AI' }).getAttribute('href')).toBe('/models?edit=m%201');
  });

  it('leads to the step of the agent that has to be changed', async () => {
    const error = { message: 'Subflow node has no flow selected.', code: 'step-without-agent', nodeId: 's1' };
    const { server } = await openTalk(undefined, standIn => { standIn.changeSetup('chat', { ...standInSetup, answerer: { kind: 'agent', id: 'a1', name: 'Kim' } }); });
    server.ask('chat', 'matter', { kind: 'decision', text: 'Failed', actions: ['retry'], options: { error } });
    await wait();
    const card = screen.getByRole('region', { name: /^A step of this agent should call a helper/ });
    expect(within(card).getByRole('link', { name: 'Open the agent' }).getAttribute('href')).toBe('/flows?flow=a1&mode=edit&step=s1');
    expect(within(card).getAllByRole('button').map(button => button.textContent)).toEqual(['Details', 'Try again']);
    expect(within(card).queryByText(/Try again\./)).toBeNull();
  });

  it('says that a step of the agent lacks something, not that the AI did not understand', async () => {
    const error = { message: '• Process node "Write it" has no model bound.', code: 'flow_invalid', errorClass: 'validation', httpStatus: 400 };
    await withMatter({ kind: 'decision', text: 'Failed', actions: ['retry'], options: { error, agent: 'a2' } });
    const card = screen.getByRole('region', { name: /^This agent cannot start yet: one of its steps lacks something/ });
    expect(within(card).getByRole('link', { name: 'Open the agent' }).getAttribute('href')).toBe('/flows?flow=a2&mode=edit');
    expect(within(card).queryByText(/another AI/)).toBeNull();
  });

  it('says what an error means and what the person can do', async () => {
    const { given } = await withMatter({
      kind: 'decision', text: 'Failed', actions: ['retry'],
      options: { error: { message: '401 bad key', errorClass: 'authentication', httpStatus: 401, details: { type: 'invalid_api_key' } }, ai: { id: 'm 1', name: 'Claude' } },
    });
    const card = screen.getByRole('region', { name: 'The AI did not accept your sign-in' });
    expect(within(card).getByRole('link', { name: 'Open the AI' }).getAttribute('href')).toBe('/models?edit=m%201&repair=key');
    expect(within(card).queryByText(/401 bad key/)).toBeNull();
    await click('Details');
    expect(within(card).getByText(/401 bad key/)).toBeTruthy();
    const writeText = jest.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    await click('Copy');
    expect(writeText).toHaveBeenCalledWith(expect.stringMatching(/401 bad key[^]*HTTP 401[^]*invalid_api_key/));
    expect(within(card).getByRole('button', { name: 'Copied' })).toBeTruthy();
    await click('Try again');
    expect(given()).toEqual({ action: 'retry' });
  });

  it.each([
    [undefined, 'FLUJO does not know what went wrong'],
    ['flow_error', 'The agent could not go on'],
  ])('shows the last line the program said where there are no words for the reason: %s', async (providerType, title) => {
    await withMatter({
      kind: 'decision', text: 'Failed', actions: ['retry'],
      options: { error: { message: 'Reading the page\nThe page has no table', providerType, errorClass: 'unknown' } },
    });
    const card = screen.getByRole('region', { name: title });
    expect(within(card).getByText('The page has no table')).toBeTruthy();
    await click('Details');
    expect(within(card).getByText(/Reading the page/)).toBeTruthy();
  });

  it('sends nobody to another AI, or to try again, for what only others may start', async () => {
    await withMatter({
      kind: 'decision', text: 'Failed', actions: ['retry'],
      options: { error: { message: 'raw words', code: 'HOST_ACCESS_REQUIRED', errorClass: 'authorization' } },
    });
    const card = screen.getByRole('region', { name: /^Only someone who may use the computer FLUJO runs on can do this/ });
    expect(within(card).getAllByRole('button').map(button => button.textContent)).toEqual(['Details', 'Try again']);
    expect(within(card).queryByRole('link')).toBeNull();
    expect(within(card).queryByText(/Try again\./)).toBeNull();
  });

  it.each([
    ['authorization', /^Check your plan with the provider/, true],
    ['context_limit', /^Use an AI that can read more/, true],
    ['network', /^Check the internet connection, then try again/, false],
  ] as const)('says what helps against "%s" where one cannot try again, unless the help is to try again', async (errorClass, help, isSaid) => {
    await withMatter({ kind: 'decision', text: 'Failed', actions: ['put-away'], options: { error: { message: 'raw words', errorClass } } });
    expect(screen.queryByText(help) !== null).toBe(isSaid);
  });

  it('asks for a helper by its name, not by the name of a tool', async () => {
    const asks = { tool: 'call_subflow_k_che', reason: 'every' as const, helper: 'Köche' };
    await withMatter({
      ...mayRun, options: { tool: asks.tool, arguments: '{"task":"Say one word."}', asks: { ...asks, always: { ...asks, place: { chat: 'chat' } } } },
    });
    const card = screen.getByRole('region', { name: 'Ask helper Köche?' });
    expect(within(card).getByText(/Say one word\./)).toBeTruthy();
    expect(card.textContent).not.toContain('call_subflow');
  });

  it('says which app could not be prepared and leads to it', async () => {
    await withMatter({
      kind: 'decision', text: 'Failed', actions: ['retry'],
      options: { error: { message: 'The app "files" does not answer.', code: 'app-silent', httpStatus: 409, app: { kind: 'app-silent', app: 'files', agentId: 'letters' } } },
    });
    const card = screen.getByRole('region', { name: 'App files does not answer' });
    expect(within(card).getByRole('link', { name: 'Open files' }).getAttribute('href')).toBe('/mcp?server=files');
  });

  it('shows what is known of a call FLUJO was closed in, before the person says whether it happened', async () => {
    const { given } = await withMatter({
      kind: 'decision', text: 'run', actions: ['happened', 'again', 'stop'],
      options: { tool: 'run', app: 'bash', arguments: '{"command":"npm publish"}', startedAt: 1000, output: 'sending 2 of 3', files: ['/shop/a.txt'], fileCount: 70 },
    });
    const card = screen.getByRole('region', { name: 'This was cut off while it ran. Did it happen?' });
    await click('What it showed last');
    expect(within(card).getByText('sending 2 of 3')).toBeTruthy();
    await click('70 files have changed since this step began');
    expect(within(card).getByText(/^\/shop\/a\.txt\s…$/)).toBeTruthy();
    await click('It happened, go on');
    expect(given()).toEqual({ action: 'happened' });
  });

  it('lets one answer count for every step that was cut off, and for nothing else that asks', async () => {
    const cutOff = { kind: 'decision', text: 'run', actions: ['happened', 'again', 'stop'], options: { tool: 'run', startedAt: 1000 } } satisfies Partial<Matter>;
    const { server } = await withMatter(cutOff);
    expect(screen.queryByRole('checkbox')).toBeNull();
    for (const id of ['other', 'third']) {
      server.addChat({ id });
      server.ask(id, `${id} matter`, cutOff);
    }
    server.ask('other', 'question');
    await wait();
    fireEvent.click(screen.getByRole('checkbox', { name: 'The same answer for all 3 steps that were cut off' }));
    await click('It happened, go on');
    expect(server.openMatters()).toEqual(['question']);
    expect([...server.given.values()].map(({ action }) => action)).toEqual(['happened', 'happened', 'happened']);
  });

  it('takes the second click of a double click for the same answer, not for the card that moves up', async () => {
    const { server } = await withMatter({ ...mayRun, options: { tool: 'run', arguments: '{"command":"ls"}' } });
    server.ask('chat', 'second', { ...mayRun, options: { tool: 'run', arguments: '{"command":"git push --force"}' } });
    await wait();
    fireEvent.click(screen.getAllByRole('button', { name: 'Allow' })[0], { detail: 1 });
    await wait();
    const allowNext = screen.getByRole('button', { name: 'Allow' });
    fireEvent.click(allowNext, { detail: 2 });
    await wait();
    expect(server.openMatters()).toEqual(['second']);
    fireEvent.click(allowNext, { detail: 1 });
    await wait();
    expect(server.openMatters()).toEqual([]);
  });

  it('says in the language of the person what is wrong with another machine', async () => {
    await withMatter({
      kind: 'decision', text: 'Failed', actions: ['retry'],
      options: { error: { message: 'raw words', errorClass: 'server', fleet: { code: 'run-failed', machineName: 'Office', said: 'No room' } } },
    });
    const card = screen.getByRole('region', { name: /Office/ });
    expect(within(card).getByText(/No room/)).toBeTruthy();
  });

  it.each([['PEER_UNREACHABLE', 'Office cannot be reached right now.', 'Show Office', '/fleet?machine=m_office'], ['NOT_LINKED', 'Office is not connected.', 'Connect again', '/fleet?add=choose']] as const)('names the machine and leads to what helps: %s', async (problem, name, button, href) => {
    await withMatter({
      kind: 'decision', text: 'Failed', actions: ['retry'],
      options: { error: { message: 'raw words', errorClass: 'server', fleet: { code: 'fleet-problem', problem, machineId: 'm_office', machineName: 'Office', said: 'English' } } },
    });
    expect(within(screen.getByRole('region', { name })).getByRole('link', { name: button }).getAttribute('href')).toBe(href);
  });

  it.each([['PEER_UNREACHABLE', 'Show Office'], ['DISK_FULL', 'Try again']] as const)('puts first what helps: %s', async (problem, first) => {
    await withMatter({
      kind: 'decision', text: 'Failed', actions: ['retry'],
      options: { error: { message: 'raw words', errorClass: 'server', fleet: { code: 'fleet-problem', problem, machineId: 'm_office', machineName: 'Office', said: 'English' } } },
    });
    const both = [screen.getByRole('link', { name: 'Show Office' }), screen.getByRole('button', { name: 'Try again' })];
    expect(both.filter(button => button.classList.contains('MuiButton-contained')).map(({ textContent }) => textContent)).toEqual([first]);
  });

  it('goes on with another AI after an error, once the server has the change', async () => {
    const { server, given } = await withMatter({
      kind: 'decision', text: 'Failed', actions: ['retry'], options: { error: { message: 'No', errorClass: 'rate_limit' } },
    });
    server.answerers = [{ kind: 'ai', id: 'model-2', name: 'Gemini' }];
    await click('Use another AI');
    choose(/Who answers from here on/, 'Gemini');
    await click('Go on');
    expect(given()).toEqual({ action: 'retry' });
    expect(server.openChat('chat', {}).setup.answerer.name).toBe('Gemini');
  });

  it('is one thing everywhere: answered in another window it goes, and the answer that was too late says so', async () => {
    const { server, network } = await withMatter({ kind: 'approval', text: 'bash__run', actions: ['approve', 'reject'] });
    network.held = [];
    await click('Allow');
    server.answer('matter', { action: 'reject' });
    act(() => network.release());
    network.held = undefined;
    await wait(1000);
    expect(screen.queryByRole('region', { name: /Run this command/ })).toBeNull();
    expect(screen.getByText('This was already answered in another window. That answer counts.')).toBeTruthy();
    await click('Close');
    expect(screen.queryByText(/already answered/)).toBeNull();
  });

  it('keeps what was typed when the server says no, and says that it did', async () => {
    const { network } = await withMatter({ options: [{ prompt: 'Which one?', options: [] }] });
    write('Your answer', 'The blue one');
    network.refuseNext('answerMatter', 400);
    await click('Send');
    expect(screen.getByRole('alert').textContent).toMatch(/^Your answer was not taken/);
    expect(fieldOf('Your answer').value).toBe('The blue one');
  });

  it('hands the focus to the next card that asks, and after the last one to the last message', async () => {
    const { server } = await withMatter(mayRun);
    server.ask('chat', 'second', { ...mayRun, text: 'mail__send' });
    await wait();
    const [first] = screen.getAllByRole('button', { name: 'Allow' });
    act(() => first.focus());
    fireEvent.click(first);
    await wait();
    const second = screen.getByRole('region', { name: 'Use send in mail?' });
    expect(document.activeElement).toBe(second);
    act(() => within(second).getByRole('button', { name: 'Allow' }).focus());
    await click('Allow');
    expect(document.activeElement).toBe(messageWith('2'));
  });

  it('says that an answer is still on its way', async () => {
    const { server, network } = await withMatter(mayRun);
    network.offline = true;
    await click('Allow');
    expect(screen.queryByRole('region', { name: /Run this command/ })).toBeNull();
    expect(screen.getByText('Not saved yet. FLUJO keeps trying.')).toBeTruthy();
    network.offline = false;
    await wait(aWhile);
    expect(server.openMatters()).toEqual([]);
    expect(screen.queryByText('Not saved yet. FLUJO keeps trying.')).toBeNull();
  });

  it('says that nobody waits for an answer any more', async () => {
    const { server, network } = await withMatter(mayRun);
    network.held = [];
    await click('Allow');
    network.refuseNext('answerMatter', 404);
    server.answer('matter', { action: 'reject' });
    act(() => network.release());
    await wait(1000);
    expect(screen.getByText('Nobody waits for this answer any more. Your answer was not used.')).toBeTruthy();
  });

  it('keeps what was typed when the page is loaded again, but no passwords, and forgets it with the answer', async () => {
    const page = await withMatter({
      kind: 'form', text: 'Where to?', actions: ['submit', 'decline'], options: { app: 'Parcels' },
      schema: { type: 'object', properties: { street: { type: 'string', title: 'Street' }, password: { type: 'string', title: 'Password' } } },
    });
    write(/^Street/, 'Main 1');
    write(/^Password/, 'secret');
    const { device } = await page.reload();
    expect([fieldOf(/^Street/).value, fieldOf(/^Password/).value]).toEqual(['Main 1', '']);
    expect(JSON.stringify([...device.drafts])).not.toContain('secret');
    await click('Send');
    await wait(2000);
    expect(page.given()).toEqual({ action: 'submit', content: { street: 'Main 1' } });
    expect([...device.drafts]).toEqual([]);
  });

  it('hides a password while it is typed, and keeps it when the server says no', async () => {
    const { network } = await withMatter({
      kind: 'form', text: 'Sign in', actions: ['submit', 'decline'], options: { app: 'Parcels' },
      schema: { type: 'object', properties: { password: { type: 'string', title: 'Password' }, keywords: { type: 'string', title: 'Keywords' } } },
    });
    expect([/^Password/, /^Keywords/].map(label => (fieldOf(label) as HTMLInputElement).type)).toEqual(['password', 'text']);
    write(/^Password/, 'secret');
    network.refuseNext('answerMatter', 400);
    await click('Send');
    expect(screen.getByRole('alert').textContent).toMatch(/^Your answer was not taken/);
    expect(fieldOf(/^Password/).value).toBe('secret');
  });

  it('remembers that the page of an app was opened when this page is loaded again', async () => {
    const page = await withMatter({
      kind: 'form', text: 'Sign in', actions: ['done', 'decline'], options: { app: 'Parcels', url: 'https://example.com/in' },
    });
    fireEvent.click(screen.getByRole('link', { name: 'Open the page' }));
    await page.reload();
    await click('I’ve finished');
    expect(page.given()).toEqual({ action: 'done' });
  });
});

describe('what is finished', () => {
  const question = calls('2', 'q', 'question', { questions: [{ prompt: 'Which one?', options: ['A', 'B'] }] });

  it('says what the person answered, and shows the question on demand', async () => {
    await openTalk([
      asks('1'), question,
      results('3', 'q', 'User has answered your questions: "Which one?" = "A, "the big one"". You can now continue with the user\'s answers in mind.'),
      answers('4'),
    ]);
    expect(screen.queryByText('Which one?')).toBeNull();
    await click('You answered: A, "the big one"');
    expect(screen.getByText('Which one?')).toBeTruthy();
  });

  it('says what the person did not allow', async () => {
    await openTalk([asks('1'), calls('2', 'd', 'bash__run', { command: 'rm -rf old' }), results('3', 'd', 'tool denied'), answers('4')]);
    expect(screen.getByRole('button', { name: 'You did not allow: rm -rf old' })).toBeTruthy();
  });

  it.each([refusalText('Only the empty ones.'), 'tool denied\nThe person said: Only the empty ones.'])('says what the person did not allow and what they wrote with it: %j', async (result) => {
    await openTalk([asks('1'), calls('2', 'd', 'bash__run', { command: 'rm -rf old' }), results('3', 'd', result, { toolFailed: true }), answers('4')]);
    await click('You did not allow: rm -rf old');
    expect(screen.getByText('Only the empty ones.')).toBeTruthy();
    expect(screen.queryByText(/did not work/)).toBeNull();
  });

  it('keeps one to-do list in its newest state', async () => {
    const list = (id: string, status: string) => calls(id, `t${id}`, 'TodoWrite', { todos: [{ content: 'Read', status: 'completed' }, { content: 'Write', status }] });
    const { server } = await openTalk(
      [asks('1'), list('2', 'pending'), results('3', 't2'), list('4', 'in_progress'), results('5', 't4'), answers('6')],
      on => on.startRun('chat'),
    );
    await click('1 of 2 done: Write');
    expect(within(screen.getByRole('list', { name: 'Tasks' })).getAllByRole('listitem').map(item => item.textContent))
      .toEqual(['Readdone', 'Writein progress']);
    server.finishRun('chat');
    await wait();
    expect(screen.getByRole('button', { name: '1 of 2 done' })).toBeTruthy();
  });

  it('leaves the text the agent writes above the to-do list, before and after it is finished', async () => {
    const { server } = await openTalk(
      [asks('1'), calls('2', 't', 'TodoWrite', { todos: [{ content: 'Write', status: 'in_progress' }] }), results('3', 't')],
      on => on.startRun('chat'),
    );
    const isAboveList = () => Boolean(screen.getByText('Written now.')
      .compareDocumentPosition(screen.getByRole('button', { name: /0 of 1 done/ })) & Node.DOCUMENT_POSITION_FOLLOWING);
    server.write('chat', 'm-4', 'Written now.');
    await wait();
    expect(isAboveList()).toBe(true);
    server.addMessage('chat', answers('m-4', 'Written now.'));
    await wait();
    expect(isAboveList()).toBe(true);
  });

  it('lists the files of the turn and opens one beside the talk', async () => {
    const files = Array.from({ length: 8 }, (_, index) => ({ path: `f${index}.ts`, file: `/work/f${index}.ts`, call: index, status: index ? 'M' : 'A' }));
    const { onShow } = await openTalk([asks('1'), answers('2', 'Done', { changedFiles: files })]);
    const list = within(screen.getByRole('list', { name: '8 files changed' }));
    expect(list.getAllByRole('listitem')).toHaveLength(6);
    await click('Show 2 more files');
    await click('Changed: f7.ts');
    expect(onShow).toHaveBeenCalledWith({ kind: 'file', path: '/work/f7.ts' });
    onShow.mockClear();
    await click('Show changes: f1.ts');
    expect(onShow).toHaveBeenCalledWith({ kind: 'file', path: '/work/f1.ts' });
    const made = within(list.getAllByRole('listitem')[0]);
    expect(made.getByRole('button', { name: 'New file: f0.ts' })).toBeTruthy();
    expect(made.queryByRole('button', { name: /^Show changes/ })).toBeNull();
    expect(made.getByRole('link', { name: 'Open: f0.ts' }).getAttribute('href')).toContain(`/chat/files/content?path=${encodeURIComponent('/work/f0.ts')}`);
  });

  it('says how many files were really changed when it names only the first, and leads to all of them', async () => {
    const files = Array.from({ length: 8 }, (_, index) => ({ path: `f${index}.ts`, file: `/work/f${index}.ts`, call: 1, status: 'D', ...(index === 7 ? { others: { count: 1300 } } : {}) }));
    const { onShow } = await openTalk([asks('1'), calls('c', 'call', 'run'), results('r', 'call'), answers('2', 'Done', { changedFiles: files })]);
    expect(screen.getByRole('button', { name: /1,308 files changed$/ })).toBeTruthy();
    expect(within(screen.getByRole('list', { name: '1,308 files changed' })).getAllByRole('listitem')).toHaveLength(6);
    await click(/^Show 1.?302 more files$/);
    expect(onShow).toHaveBeenCalledWith({ kind: 'files' });
  });

  it('says that an earlier answer left its files changed, and takes them back without asking', async () => {
    const back = jest.spyOn(chatService, 'bringFilesBack').mockResolvedValue({ id: 9, files: [{ path: '/work/a.ts', shown: 'a.ts', outcome: 'back' }] });
    const { server } = await openTalk([
      asks('1', 'Try this again', { answerAgainFiles: [{ path: 'a.ts', file: '/work/a.ts', status: 'M', call: 7 }] }),
      answers('2', 'A new answer'),
    ]);
    expect(screen.getByText('The files changed by the earlier answer are still changed.')).toBeTruthy();
    await click('Undo');
    expect(back).toHaveBeenLastCalledWith('chat', undefined, [7], undefined);
    server.event('chat', { type: 'files:back', files: ['/work/a.ts'], calls: [7], by: 9 });
    await wait();
    expect(screen.getByText('The files changed by the earlier answer were taken back.')).toBeTruthy();
    await click('Redo');
    expect(back).toHaveBeenLastCalledWith('chat', undefined, [9], undefined);
  });

  it('takes everything back that a turn changed, and that back in turn', async () => {
    const back = jest.spyOn(chatService, 'bringFilesBack').mockResolvedValue({ id: 9, files: [{ path: '/work/a.ts', shown: 'a.ts', outcome: 'back' }, { path: '/work/b.ts', shown: 'b.ts', outcome: 'stays' }] });
    const { server } = await openTalk([asks('1'), answers('2', 'Done', { changedFiles: ['a.ts', 'b.ts'].map((path, call) => ({ path, file: `/work/${path}`, status: 'M', call })) })]);
    await click('Undo all');
    expect(back).toHaveBeenLastCalledWith('chat', undefined, [0, 1], undefined);
    expect(screen.getByText('b.ts was changed since then, so it stays as it is.')).toBeTruthy();
    server.event('chat', { type: 'files:back', files: ['/work/a.ts', '/work/b.ts'], calls: [0, 1], by: 9 });
    await wait();
    await click('Redo all');
    expect(back).toHaveBeenLastCalledWith('chat', undefined, [9], undefined);
  });

  it('says which files stay because the person may have changed them, and takes those back too when asked again', async () => {
    const back = jest.spyOn(chatService, 'bringFilesBack')
      .mockResolvedValueOnce({ id: 9, files: [{ path: '/work/a.ts', shown: 'a.ts', outcome: 'back' }, { path: '/work/late.txt', shown: 'late.txt', outcome: 'unsure' }] })
      .mockResolvedValueOnce({ id: 9, files: [{ path: '/work/late.txt', shown: 'late.txt', outcome: 'back' }] });
    const { server } = await openTalk([asks('1'), answers('2', 'Done', { changedFiles: ['a.ts', 'late.txt'].map((path, call) => ({ path, file: `/work/${path}`, status: 'M', call })) })]);
    await click('Undo all');
    server.event('chat', { type: 'files:back', files: ['/work/a.ts'], calls: [0], by: 9, left: { files: ['/work/late.txt'], calls: [0, 1] } });
    await wait();
    expect(screen.getByText('You may have changed late.txt yourself, so it stays as it is.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Undo: late.txt' })).toBeTruthy();
    const all = screen.getByRole('button', { name: 'Redo all' });

    await click('Undo anyway');
    expect(back).toHaveBeenLastCalledWith('chat', ['/work/late.txt'], [0, 1], 9);
    server.event('chat', { type: 'files:back', files: ['/work/late.txt'], calls: [1], by: 9 });
    await wait();
    expect(screen.queryByText(/^You may have changed/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Undo anyway' })).toBeNull();
    expect(document.activeElement).toBe(all);
    await click('Redo all');
    expect(back).toHaveBeenLastCalledWith('chat', undefined, [9], undefined);
  });

  it('says no more that a file stays once it was taken back at its own button', async () => {
    jest.spyOn(chatService, 'bringFilesBack')
      .mockResolvedValueOnce({ id: 9, files: [{ path: '/work/a.ts', shown: 'a.ts', outcome: 'back' }, { path: '/work/late.txt', shown: 'late.txt', outcome: 'unsure' }] })
      .mockResolvedValueOnce({ id: 10, files: [{ path: '/work/late.txt', shown: 'late.txt', outcome: 'back' }] });
    const { server } = await openTalk([asks('1'), answers('2', 'Done', { changedFiles: ['a.ts', 'late.txt'].map((path, call) => ({ path, file: `/work/${path}`, status: 'M', call })) })]);
    await click('Undo all');
    server.event('chat', { type: 'files:back', files: ['/work/a.ts'], calls: [0], by: 9, left: { files: ['/work/late.txt'], calls: [0, 1] } });
    await wait();
    await click('Undo: late.txt');
    server.event('chat', { type: 'files:back', files: ['/work/late.txt'], calls: [1], by: 10 });
    await wait();
    expect(screen.queryByText(/^You may have changed/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Undo anyway' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Redo all' })).toBeTruthy();
  });

  it('takes a file back again as soon as the talk says that it is back, also before FLUJO is through with it', async () => {
    const ends: (() => void)[] = [];
    const back = jest.spyOn(chatService, 'bringFilesBack').mockImplementation(() => new Promise(resolve => {
      ends.push(() => resolve({ id: 9, files: [{ path: '/work/a.ts', shown: 'a.ts', outcome: 'back' }] }));
    }));
    back.mockClear();
    const { server } = await openTalk([
      asks('1'), calls('c', 'call', 'write_file'), results('r', 'call'),
      answers('2', 'Done', { changedFiles: [{ path: 'a.ts', file: '/work/a.ts', status: 'A', call: 3 }, { path: 'old.ts', status: 'M' }] }),
    ]);
    await click('Undo: a.ts');
    await click('Undo: a.ts');
    server.event('chat', { type: 'files:back', files: ['/work/a.ts'], calls: [3], by: 9 });
    await wait();
    await click('Redo: a.ts');
    expect(back.mock.calls).toEqual([['chat', ['/work/a.ts'], [3], undefined]]);

    ends[0]();
    await wait();
    expect(back.mock.calls).toEqual([['chat', ['/work/a.ts'], [3], undefined], ['chat', ['/work/a.ts'], [9], undefined]]);
  });

  it('takes one file back from the talk, and that back again, with the keyboard always at the same button', async () => {
    const back = jest.spyOn(chatService, 'bringFilesBack').mockResolvedValue({ id: 9, files: [{ path: '/work/a.ts', shown: 'a.ts', outcome: 'back' }] });
    const { server } = await openTalk([
      asks('1'), calls('c', 'call', 'write_file'), results('r', 'call'),
      answers('2', 'Done', { changedFiles: [{ path: 'a.ts', file: '/work/a.ts', status: 'A', call: 3 }, { path: 'old.ts', status: 'M' }] }),
    ]);
    expect(screen.getByRole('button', { name: /2 files changed$/ })).toBeTruthy();
    const undo = screen.getByRole('button', { name: 'Undo: a.ts' });
    undo.focus();
    await click('Undo: a.ts');
    expect(back).toHaveBeenLastCalledWith('chat', ['/work/a.ts'], [3], undefined);
    server.event('chat', { type: 'files:back', files: ['/work/a.ts'], calls: [3], by: 9 });
    await wait();
    expect(screen.getByRole('button', { name: 'Undone: a.ts' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /1 file changed$/ })).toBeTruthy();
    expect(screen.queryByRole('link', { name: /^Open/ })).toBeNull();
    expect(document.activeElement).toBe(undo);
    expect(undo.getAttribute('aria-label')).toBe('Redo: a.ts');
    await wait(aWhile);
    expect(screen.getAllByRole('status').map(({ textContent }) => textContent)).toContain('Undone: a.ts');
    await click('Redo: a.ts');
    expect(back).toHaveBeenLastCalledWith('chat', ['/work/a.ts'], [9], undefined);
    server.event('chat', { type: 'files:back', files: ['/work/a.ts'], calls: [9], by: 10 });
    await wait();
    expect(screen.getByRole('button', { name: 'New file: a.ts' })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: /^Undo/ })).toEqual([undo]);
    expect(document.activeElement).toBe(undo);
  });

  it('only says what was done where the way back is kept with another chat', async () => {
    const changedFiles = withoutWayBack({ ...answers('2'), changedFiles: [{ path: 'a.txt', file: '/work/a.txt', status: 'M', call: 3 }] }).changedFiles;
    const { onShow } = await openTalk([asks('1'), answers('2', 'Done', { changedFiles })]);
    expect(screen.queryByRole('button', { name: /^(Undo|Show changes)/ })).toBeNull();
    await click('Changed: a.txt');
    expect(onShow).toHaveBeenCalledWith({ kind: 'file', path: 'a.txt' });
  });

  it('names where a moved file was', async () => {
    await openTalk([asks('1'), answers('2', 'Done', { changedFiles: [{ path: 'Alt/a.txt', from: 'a.txt', file: '/work/Alt/a.txt', status: 'R', call: 3 }] })]);
    expect(screen.getByRole('button', { name: 'Moved: a.txt to Alt/a.txt' })).toBeTruthy();
  });

  it('says beside the file when it could not simply come back', async () => {
    const back = jest.spyOn(chatService, 'bringFilesBack').mockResolvedValueOnce({ id: 9, files: [{ path: '/work/a.docx', shown: 'a.docx', outcome: 'held' }] });
    await openTalk([asks('1'), answers('2', 'Done', { changedFiles: [{ path: 'a.docx', file: '/work/a.docx', status: 'M', call: 3 }] })]);
    await click('Undo: a.docx');
    expect(screen.getByText(/^Another program has a\.docx open/)).toBeTruthy();
    back.mockRejectedValueOnce(new Error('offline'));
    await click('Undo: a.docx');
    await click('Details');
    expect(screen.getByText(/offline/)).toBeTruthy();
  });

  it('says that nobody could be asked in a run without a person', async () => {
    await openTalk([asks('1'), question, results('3', 'q', UNATTENDED_QUESTION_REPLY), answers('4')]);
    expect(screen.getByRole('button', { name: 'Nobody could be asked: Which one?' })).toBeTruthy();
  });

  it('gives the person the files the agent saved with the chat', async () => {
    const saved = JSON.stringify({ written: true, name: 'report.md', uri: 'flujo://run/chat/r-1', mimeType: 'text/markdown', size: 4 });
    await openTalk([asks('1'), calls('2', 's', 'write_resource', { name: 'report.md' }), results('3', 's', saved), answers('4')]);
    const [file, download] = within(screen.getByRole('list', { name: 'Files saved with this chat' })).getAllByRole('link');
    expect(file.textContent).toBe('report.md');
    expect(file.getAttribute('href')).toMatch(/^\/v1\/chat\/conversations\/chat\/resources\/r-1\/content/);
    expect(download.getAttribute('download')).toBe('report.md');
  });

  it('stands for older messages with one line, and says when the setup changed', async () => {
    await openTalk([
      answers('1', `${COMPACTION_SUMMARY_MARKER}\n\nThe shop has two servers.`), asks('2'), answers('3'),
      { ...says('user', '4', ''), role: 'system', setupChange: { answerer: { name: 'Gemini' }, folder: null, apps: ['Mail', 'Files'] } } as FlujoChatMessage,
    ]);
    expect(screen.getByText('From here on: Gemini answers · no folder · apps: Mail and Files')).toBeTruthy();
    await click('What came before is a summary for the AI from here on. You still see everything.');
    expect(screen.getByText('The shop has two servers.')).toBeTruthy();
  });

  it('shows an automatic summary as one quiet line that does not open', async () => {
    await openTalk([{ ...answers('1', COMPACTION_SUMMARY_MARKER), contextSummary: { boundaryId: 'before-1' } } as FlujoChatMessage]);
    const line = screen.getByText('What came before is a summary for the AI from here on. You still see everything.');
    expect(line.closest('button')).toBeNull();
  });

  const run = (facts: Partial<WorkflowRunView>): WorkflowRunView => ({
    runId: 'wf', conversationId: 'chat', name: 'Check', phases: [], enteredPhases: [], status: 'running', helperCount: 2,
    helpers: [{ position: 1, kind: 'agent', state: 'completed', label: 'Look' }, { position: 2, kind: 'agent', state: 'running' }],
    usage: { inputTokens: 0, outputTokens: 0 }, logs: [], createdAt: 2000, updatedAt: 2000, ...facts,
  });
  const asked = (state: SecondOpinion['state'], at = 9000): SecondOpinion =>
    ({ id: 'o', participantNames: ['Gemini'], state, at });
  const started = [asks('1'), calls('2', 'w', 'run_workflow'), results('3', 'w', '{"runId":"wf"}'), answers('4')];

  it('follows a workflow while it works, and asks for it only when the server says that it moved', async () => {
    const { server, network, onShow } = await openTalk(started, on => on.workflows.set('chat', [run({})]));
    await click(/^Job: Check Working · 1 of 2 helpers finished/);
    expect(screen.getByText('Helper 2')).toBeTruthy();
    await click('Pause');
    expect(server.workflows.get('chat')![0].status).toBe('paused');
    expect(screen.getByRole('button', { name: /Paused/ })).toBeTruthy();
    await click('Go on');
    expect(server.workflows.get('chat')![0].status).toBe('running');
    await click('Show everything');
    expect(onShow).toHaveBeenCalledWith({ kind: 'workflow', runId: 'wf' });
    server.setWork('chat', { workflows: [run({ status: 'completed' })] });
    await wait();
    expect(screen.getByRole('button', { name: /Finished · 1 of 2/ })).toBeTruthy();
    const asked = network.count('workflows');
    await wait(60_000);
    expect(network.count('workflows')).toBe(asked);
  });

  it('asks once for all workflows of a chat, never twice at the same time, and rests while none of them moves', async () => {
    const many = Array.from({ length: 12 }, (_, index) => [
      calls(`${2 * index + 2}`, `w${index}`, 'run_workflow'), results(`${2 * index + 3}`, `w${index}`, `{"runId":"wf-${index}"}`),
    ]).flat();
    const { server, network } = await openTalk([asks('1'), ...many], on =>
      on.workflows.set('chat', many.map((_, index) => run({ runId: `wf-${index}`, name: `Check ${index}`, status: index ? 'completed' : 'running' }))));
    expect(screen.getAllByText(/^Job: Check/)).toHaveLength(12);
    const first = network.count('workflows');
    expect(first).toBeLessThanOrEqual(2);
    await wait(60_000);
    expect(network.count('workflows')).toBe(first);
    network.held = [];
    for (let step = 0; step < 5; step += 1) {
      server.setWork('chat', { workflows: server.workflows.get('chat') });
      await wait(100);
    }
    expect(network.count('workflows')).toBe(first + 1);
    act(() => network.release());
    await wait(1000);
    expect(network.count('workflows')).toBe(first + 2);
  });

  it('says who was asked and did not answer, and asks again', async () => {
    const { server } = await openTalk(undefined, on => { on.opinions.set('chat', [asked('failed')]); });
    await click('No answer from Gemini');
    await click('Ask again');
    expect(server.opinions.get('chat')).toMatchObject([{ state: 'asking' }]);
    expect(screen.getByText('Asking Gemini')).toBeTruthy();
    await click('Stop');
    expect(screen.queryByText(/Gemini/)).toBeNull();
  });

  it('goes on with another AI’s answer in a meeting, or puts its line away', async () => {
    const { server, onShow } = await openTalk(undefined, on => { on.opinions.set('chat', [asked('answered')]); });
    await click('Answer from Gemini');
    await click('Open as meeting');
    expect(onShow).toHaveBeenCalledWith({ kind: 'meeting', id: 'o' });
    server.setWork('chat', { opinions: [asked('answered')] });
    await wait(1000);
    await click('Put away');
    expect(screen.queryByText('Answer from Gemini')).toBeNull();
  });

  it('shows no answer from before the last message of the person', async () => {
    await openTalk(undefined, on => {
      on.opinions.set('chat', [asked('answered', 1)]);
      on.changeRow('chat', { lastUserMessageAt: 2 });
    });
    expect(screen.queryByText('Answer from Gemini')).toBeNull();
  });

  it('does not ask again after a real no', async () => {
    const { server, network } = await openTalk(started, on => { on.opinions.set('chat', [asked('asking')]); });
    expect(screen.getByText('Asking Gemini')).toBeTruthy();
    network.refuseNext('secondOpinions', 403);
    server.setWork('chat', { opinions: [] });
    await wait(1000);
    network.calls.secondOpinions = 0;
    await wait(60_000);
    expect(network.count('secondOpinions')).toBe(0);
  });

  it('shows the last known state of a workflow while the server does not answer', async () => {
    const { server, network } = await openTalk(started, on => on.workflows.set('chat', [run({})]));
    network.refuseNext('workflows', 503);
    server.setWork('chat', { workflows: [run({ status: 'completed' })] });
    await wait(100);
    expect(screen.getByRole('button', { name: /^Job: Check Working/ })).toBeTruthy();
    await wait(aWhile);
    expect(screen.getByRole('button', { name: /^Job: Check Finished/ })).toBeTruthy();
  });
});

describe('work that ended before it was done', () => {
  const failed = { status: 'error', lastError: { message: '401 bad key', errorClass: 'authentication' } } as const;

  it('says why, and goes on when the person wants that, also where nobody is asked', async () => {
    const { server } = await openTalk(undefined, on => on.changeRow('chat', failed));
    const card = within(screen.getByRole('region', { name: 'The AI did not accept your sign-in' }));
    expect(card.getByRole('link', { name: 'Open the AI' }).getAttribute('href')).toBe(`/models?edit=${server.openChat('chat', {}).setup.answerer.id}&repair=key`);
    expect(card.queryByRole('button', { name: 'Put away' })).toBeNull();
    await click('Try again');
    expect(server.row('chat')).toMatchObject({ status: 'running' });
    expect(screen.queryByRole('region', { name: /sign-in/ })).toBeNull();
  });

  const inTalk = () => within(screen.getByTestId('talk-scroller'));
  const asksItself = (on: StandInServer) => {
    on.changeRow('chat', { ...failed, recovery: { classification: 'permanent_failure' } as ConversationListItem['recovery'] });
    on.ask('chat', 'chat~ended', { kind: 'decision', text: '401 bad key', actions: ['retry', 'put-away'], options: { error: failed.lastError } });
  };
  const wasStopped = (on: StandInServer) => on.changeRow('chat', {
    status: 'completed', recovery: { classification: 'cancelled' } as ConversationListItem['recovery'],
  });

  it('is one card when the chat asks about it itself, and can be put away', async () => {
    const { server } = await openTalk(undefined, asksItself);
    expect(screen.getAllByRole('region', { name: 'The AI did not accept your sign-in' })).toHaveLength(1);
    await click('Put away');
    expect(server.row('chat')).toMatchObject({ status: 'completed', recovery: { classification: 'cancelled' } });
    const stopped = screen.getByRole('region', { name: 'Stopped' });
    expect(within(stopped).getByRole('button', { name: 'Go on' })).toBeTruthy();
    expect(stopped.matches('[data-asks]')).toBe(false);
  });

  /** The stand-in lives in 1970, so what it says it began has been silent for long. */
  const aiWorks = /^(Thinking$|Nothing new for)/;

  it.each([
    ['Try again', asksItself, aiWorks],
    ['Go on', wasStopped, aiWorks],
    ['Put away', asksItself, undefined],
  ])('shows what "%s" does while the answer is on its way, and after it', async (button, prepare, words) => {
    const { server, network } = await openTalk(undefined, prepare);
    const cards = () => screen.queryAllByRole('region').map(card => card.getAttribute('aria-label') ?? within(card).queryAllByRole('heading')[0]?.textContent);
    const isShown = () => {
      expect(screen.queryByRole('button', { name: button })).toBeNull();
      expect(screen.queryByRole('region', { name: /sign-in/ })).toBeNull();
      if (words) expect(inTalk().getByText(words)).toBeTruthy();
      else expect(screen.getByRole('region', { name: 'Stopped' })).toBeTruthy();
    };
    network.held = [];
    await click(button);
    isShown();
    const before = cards();
    await wait(20_000);
    isShown();
    expect(network.held).toHaveLength(1);
    act(() => network.release());
    await wait();
    isShown();
    expect(cards()).toEqual(before);
    expect(server.row('chat').status).toBe(words ? 'running' : 'completed');
  });

  it('says that it waits when FLUJO has no room for the work', async () => {
    const { server } = await openTalk(undefined, on => { asksItself(on); on.isFull = true; });
    await click('Try again');
    const words = 'FLUJO has a lot to do right now. This chat goes on as soon as there is room, or when you stop another one.';
    expect(inTalk().getByText(words)).toBeTruthy();
    expect(screen.queryByRole('region', { name: /sign-in/ })).toBeNull();
    server.startRun('chat');
    await wait();
    expect(inTalk().queryByText(words)).toBeNull();
    expect(inTalk().getByText(aiWorks)).toBeTruthy();
  });

  it('goes on once when the connection breaks after the click, also when the work ends early again meanwhile', async () => {
    const { server, network } = await openTalk(undefined, asksItself);
    const begins = jest.spyOn(server, 'startRun');
    network.loseNextAnswer('answerMatter');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await act(async () => {});
    server.failRun('chat', failed.lastError);
    await wait(aWhile);
    expect(network.count('answerMatter')).toBe(2);
    expect(begins).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('says that FLUJO was closed, and that a step may have been done already', async () => {
    await openTalk(undefined, on => on.changeRow('chat', {
      status: 'error', recovery: { classification: 'interrupted', sideEffectWarning: 'English' } as ConversationListItem['recovery'],
    }));
    const card = within(screen.getByRole('region', { name: 'FLUJO was closed while this chat worked' }));
    expect(card.getByText('A step may have been done already. Have a look before you try again.')).toBeTruthy();
    expect(card.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it.each(['interrupted', 'retryable_failure'] as const)('leads to the meeting when it ended, and says its reason under "Details", also when it was %s', async (classification) => {
    await openTalk(undefined, on => on.changeRow('chat', {
      source: 'meeting', status: 'error', lastError: { message: 'The plan has no goal.' }, recovery: { classification } as ConversationListItem['recovery'],
    }));
    const card = within(screen.getByRole('region', { name: 'The meeting could not go on' }));
    expect(card.getByText(/In the meeting you see what happened/)).toBeTruthy();
    await click('Details', card);
    expect(card.getByText(/The plan has no goal\./)).toBeTruthy();
  });

  it('says the reason a linked computer had in a short sentence, and leads to no sign-in', async () => {
    const lastError = {
      message: 'English', errorClass: 'authentication', fleet: { code: 'fleet-problem', problem: 'CLOCK_SKEW', machineName: 'Laptop', clockAheadMs: 3_600_000, said: 'The caller\'s time was 12:00.' },
    } as const;
    await openTalk(undefined, on => on.changeRow('chat', {
      status: 'error', lastError, recovery: { classification: 'retryable_failure' } as ConversationListItem['recovery'],
    }));
    const card = within(screen.getByRole('region', { name: 'Laptop: The clocks of the two machines are too far apart.' }));
    expect(card.queryByRole('link', { name: 'Open the AI' })).toBeNull();
    expect(card.getByText(/^Laptop is 1 hour ahead of this computer\. Let both computers/)).toBeTruthy();
    expect(card.queryByText(/caller's time/)).toBeNull();
    await click('Details', card);
    expect(card.getByText(/The caller's time was 12:00/)).toBeTruthy();
  });

  it('goes on after Stop', async () => {
    const { server } = await openTalk(undefined, wasStopped);
    await click('Go on', within(screen.getByRole('region', { name: 'Stopped' })));
    expect(server.row('chat')).toMatchObject({ status: 'running' });
  });

  it('leaves a helper to the chat it helps, and says why it ended', async () => {
    await openTalk(undefined, on => on.changeRow('chat', { ...failed, parentConversationId: 'other' }));
    const card = within(screen.getByRole('region', { name: 'The AI did not accept your sign-in' }));
    expect(card.queryByRole('button', { name: 'Try again' })).toBeNull();
  });
});

describe('an AI that does not answer', () => {
  it.each([
    ['its AI failed', { code: 'run-failed', machineId: 'm_laptop', machineName: 'Laptop', said: 'Overloaded' }, 'Laptop stopped with an error before it answered.'],
    ['its disk is full', { code: 'fleet-problem', problem: 'DISK_FULL', machineId: 'm_laptop', machineName: 'Laptop', said: 'Overloaded' }, 'Laptop: '],
  ])('on a machine that is there says what the matter is and when it is asked again: %s', async (_case, fleet, begin) => {
    const { server } = await openTalk(undefined, on => on.startRun('chat'));
    server.event('chat', { type: 'recovery:retry', attempt: 2, retryAt: Date.now() + 60_000, failure: { message: 'Overloaded', fleet: fleet as never } });
    await wait();
    const line = screen.getByText(/The AI does not answer\. Next try: /).textContent!;
    expect(line.startsWith(begin)).toBe(true);
    expect(line).not.toContain('when it is back');
    await click('Details');
    expect(screen.getByText('Overloaded')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Show Laptop' })).toBeTruthy();
  });

  it('can be left for another one, and the choice stays open while FLUJO asks the first one again', async () => {
    const { server } = await openTalk(undefined, on => on.startRun('chat'));
    server.answerers = [{ kind: 'ai', id: 'model-2', name: 'Gemini' }];
    expect(screen.queryByRole('button', { name: 'Use another AI' })).toBeNull();
    server.event('chat', { type: 'recovery:retry', attempt: 2, retryAt: Date.now() + 60_000, failure: { message: 'Unknown test: sequence' } });
    await wait();
    expect(screen.getByText(/The AI does not answer\. Next try: /)).toBeTruthy();
    await click('Details');
    expect(screen.getByText('Unknown test: sequence')).toBeTruthy();
    await click('Use another AI');
    server.event('chat', { type: 'model:start' });
    await wait();
    expect(screen.queryByText('Unknown test: sequence')).toBeNull();
    choose(/Who answers from here on/, 'Gemini');
    await click('Go on');
    expect(server.openChat('chat', {}).setup.answerer.name).toBe('Gemini');
    expect(screen.queryByRole('button', { name: 'Use another AI' })).toBeNull();
  });

  it('is left alone when only a tool of it waits for a linked computer', async () => {
    const { server } = await openTalk(undefined, on => on.startRun('chat'));
    const isAway = { type: 'model:status', kind: FLEET_UNREACHABLE_STATUS, state: 'waiting', app: 'Laptop' } as const;
    server.event('chat', { ...isAway, toolCallId: 'ask' });
    await wait();
    expect(screen.getAllByText('Laptop cannot be reached. FLUJO goes on when it is back.')[0]).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Use another AI' })).toBeNull();
    server.event('chat', { type: 'model:start' });
    server.event('chat', isAway);
    await wait();
    expect(screen.getByRole('button', { name: 'Use another AI' })).toBeTruthy();
  });

  it.each([
    [{ code: 'fleet-problem', problem: 'CLOCK_SKEW', machineId: 'm_laptop', machineName: 'Laptop', clockAheadMs: 3_600_000, said: 'English' },
      'Laptop: The clocks of the two machines are too far apart. Laptop is 1 hour ahead of this computer. FLUJO goes on by itself as soon as that is solved.'],
    [{ code: 'locked', machineId: 'm_laptop', machineName: 'Laptop' }, 'Laptop: FLUJO is locked there. FLUJO goes on by itself as soon as that is solved.'],
  ] as const)('says why it waits for a machine that is on: %o', async (there, words) => {
    const { server } = await openTalk(undefined, on => on.startRun('chat'));
    server.event('chat', { type: 'model:status', kind: FLEET_UNREACHABLE_STATUS, state: 'waiting', app: 'Laptop', there });
    await wait();
    expect(screen.getAllByText(words)[0]).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Show Laptop' }).getAttribute('href')).toBe('/fleet?machine=m_laptop');
    expect(screen.queryByText(/cannot be reached/)).toBeNull();
  });

  it('says that the machine of the AI is away, and that FLUJO goes on when it is back', async () => {
    const { server } = await openTalk(undefined, on => on.startRun('chat'));
    server.event('chat', { type: 'recovery:retry', attempt: 2, retryAt: Date.now() + 60_000, failure: {
      message: 'English', fleet: { code: 'fleet-problem', problem: 'PEER_UNREACHABLE', machineId: 'm_laptop', machineName: 'Laptop', said: 'English' },
    } });
    await wait();
    expect(screen.getByText('Laptop cannot be reached right now. FLUJO goes on when it is back.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Show Laptop' }).getAttribute('href')).toBe('/fleet?machine=m_laptop');
    expect(screen.getByRole('button', { name: 'Use another AI' })).toBeTruthy();
    expect(screen.queryByText('English')).toBeNull();
  });
});

describe('work that the person holds before a step', () => {
  it('waits without a clock, and goes on from the talk', async () => {
    const { server, onShow } = await openTalk(undefined, on => on.callTool('chat', 'one', 'read_file'));
    server.event('chat', { type: 'run:paused', reason: 'debug' });
    await wait(5_000);
    const card = within(screen.getByRole('region', { name: 'Paused before the next step' }));
    expect(screen.getByText('waits').closest('li')!.textContent).not.toMatch(/\ds/);
    expect(screen.queryByText('still working')).toBeNull();
    await click('Look at it', card);
    expect(onShow).toHaveBeenCalledWith({ kind: 'test' });
    const goesOn = jest.spyOn(chatService, 'debugContinue').mockImplementationOnce(async () => {
      server.endRun('chat');
      server.startRun('chat');
      return undefined as never;
    });
    await click('Go on', card);
    expect(goesOn).toHaveBeenCalledWith('chat');
    expect(screen.queryByRole('region', { name: 'Paused before the next step' })).toBeNull();
  });
});

describe('a plan that is used up', () => {
  it('says when the chat goes on by itself', async () => {
    const { server } = await openTalk(undefined, on => on.changeRow('chat', { resumesAt: Date.now() + 3 * 24 * 3600_000 }));
    const card = within(screen.getByRole('region', { name: 'The plan of Claude is used up for now' }));
    expect(card.getByText(/^The chat goes on by itself: \w+, \d+:\d+/)).toBeTruthy();
    expect(card.getByRole('button', { name: 'Use another AI' })).toBeTruthy();
    server.changeRow('chat', { resumesAt: undefined });
    await wait();
    expect(screen.queryByRole('region', { name: /plan of Claude/ })).toBeNull();
  });

  it('names no time that is over when the chat could not go on', async () => {
    await openTalk(undefined, on => on.changeRow('chat', { resumesAt: Date.now() - 3600_000 }));
    expect(screen.getByText('The chat goes on by itself as soon as it can.')).toBeTruthy();
  });
});

it('names each app it works without and why, in the words of the person, with a way to the app', async () => {
  await openTalk([asks('1'), asks('2', 'The app does not start.', { flujoNotice: 'missing_app', missingApps: [{ name: 'Notes', why: 'off' }, { name: 'Mail', why: 'values', values: ['MAIL_KEY'] }, { name: 'Lost', why: 'not_here' }] })]);
  expect(screen.getByText('Works without Notes: it is switched off.')).toBeTruthy();
  expect(screen.getByText('Works without Mail: it needs MAIL_KEY.')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Show the app Mail' }).getAttribute('href')).toContain('/mcp?server=Mail');
  expect(screen.getByRole('link', { name: 'Apps' }).getAttribute('href')).toContain('/mcp?server=Lost');
  expect(screen.queryByText('The app does not start.')).toBeNull();
});

it('lets the person allow an app where the chat says that it waits for that, until the app is allowed', async () => {
  jest.spyOn(mcpService, 'loadServerConfigs').mockResolvedValue([{ name: 'Notes', transport: 'stdio', command: 'npx', args: [], env: {}, disabled: false }] as never);
  const status = jest.spyOn(mcpService, 'loadStatuses').mockResolvedValue({ Notes: { status: 'requires_approval', errorCode: 'HOST_CONSENT_REQUIRED' } } as never);
  jest.spyOn(mcpService, 'loadUsage').mockResolvedValue({});
  const { unmount } = await openTalk([asks('1'), asks('2', 'away', { flujoNotice: 'missing_app', missingApps: [{ name: 'Notes', why: 'approval' }] })]);
  await wait(1000);
  expect(screen.getByText('Works without Notes: somebody has to allow it first.')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Allow this app…' })).toBeTruthy();
  unmount();
  status.mockResolvedValue({ Notes: { status: 'connected' } } as never);
  await openTalk([asks('1'), asks('2', 'away', { flujoNotice: 'missing_app', missingApps: [{ name: 'Notes', why: 'approval' }] })]);
  await wait(1000);
  expect(screen.queryByRole('button', { name: 'Allow this app…' })).toBeNull();
});

it('names the computer an app is on when that one is away, with a way to it', async () => {
  const away = { machineId: 'm_laptop', app: 'Notes · Laptop', machine: 'Laptop', code: 'PEER_UNREACHABLE' as const, said: 'away', since: '2026-11-02T08:00:00.000Z' };
  await openTalk([asks('1'), asks('2', 'away', { flujoNotice: 'missing_app', missingApps: [{ name: 'Notes', why: 'away', away }] })]);
  expect(screen.getByText('Works without Notes · Laptop. Laptop cannot be reached right now.')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Show Laptop' }).getAttribute('href')).toBe('/fleet?machine=m_laptop');
});

it('still says which app it worked without when the work is folded into one line', async () => {
  await openTalk([
    asks('1'),
    { ...asks('2', 'Notes is off.'), flujoNotice: 'missing_app', missingApps: [{ name: 'Notes', why: 'off' }] },
    { id: '3', role: 'assistant', content: null, timestamp: 3, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'look', arguments: '{}' } }] },
    { id: '4', role: 'tool', tool_call_id: 'c1', content: 'seen', timestamp: 4 },
    { id: '5', role: 'assistant', content: 'Done.', timestamp: 5 },
  ] as FlujoChatMessage[]);
  expect(screen.getByText('Works without Notes: it is switched off.')).toBeTruthy();
  expect(screen.getByText(/1 action/)).toBeTruthy();
});

describe('work that goes on step by step', () => {
  it('says in the chat what comes next, and goes on from there', async () => {
    let answerStep = () => {};
    const step = jest.spyOn(chatService, 'debugStep').mockRejectedValueOnce(new Error('It broke'))
      .mockImplementationOnce(() => new Promise(resolve => { answerStep = () => resolve(undefined as never); }));
    const { server } = await openTalk([asks('1')]);
    act(() => {
      server.startRun('chat');
      server.event('chat', {
        type: 'run:paused', reason: 'debug',
        held: { does: 'uses', step: 'Check them', call: { tool: 'run', app: 'bash', arguments: '{"command":"npm test"}' } },
      });
    });
    await wait();
    const card = screen.getByRole('region', { name: 'Next, “Claude” uses Commands · run' });
    expect(card.querySelector('pre')?.textContent).toBe('npm test');
    expect(within(card).getByRole('button', { name: 'Go on' })).toBeTruthy();
    await click('Next step');
    expect(step).toHaveBeenCalledWith('chat');
    await click('Details', within(card));
    expect(within(card).getByRole('alert').textContent).toContain('It broke');
    await click('Next step');
    act(() => { server.event('chat', { type: 'run:paused', reason: 'debug', held: { does: 'answered', step: 'Check them' } }); });
    await wait();
    const next = screen.getByRole<HTMLButtonElement>('button', { name: 'Next step' });
    expect(next.disabled).toBe(true);
    await act(async () => answerStep());
    expect(next.disabled).toBe(false);
    act(() => { server.event('chat', { type: 'run:start', flowId: 'flow-1' }); });
    await wait();
    expect(screen.queryByRole('button', { name: 'Next step' })).toBeNull();
  });

  it('asks nothing any more once the work is over, also while the list still says that it is held', async () => {
    const { server } = await openTalk([asks('1')]);
    act(() => {
      server.startRun('chat');
      server.event('chat', { type: 'run:paused', reason: 'debug', held: { does: 'answered', step: 'Check them' } });
      server.changeRow('chat', { status: 'paused_debug' });
    });
    await wait();
    expect(screen.getByRole('button', { name: 'Go on' })).toBeTruthy();
    act(() => { server.event('chat', { type: 'run:done', status: 'completed' }); });
    await wait();
    expect(server.row('chat').status).toBe('paused_debug');
    expect(screen.queryByRole('button', { name: 'Go on' })).toBeNull();
  });
});

describe('a team of this chat', () => {
  const team = (status: UltrateamView['status']): UltrateamView => ({
    teamId: 't-1', conversationId: 'chat', title: 'Guide team', goal: 'Write a guide', status, createdAt: 1, ...(status === 'stopped' ? { finishedAt: Date.now() } : {}),
    members: [{ name: 'boss', role: 'lead', state: 'working', childConversationId: 'c-boss', turns: 1, unread: 0 }],
    tasks: ['done', 'doing'].map((column, index) => ({ taskId: `${index}`, title: 'Part', reviewer: 'rita', status: 'x', column: column as 'done' | 'doing' })),
  });
  const talk = [asks('1'), calls('2', 'team', 'team_start'), results('3', 'team', '{"teamId":"t-1"}'), answers('4', 'The team is at work.')];

  it('says last how it stands after Stop, and goes on with Undo and with its button', async () => {
    const { server } = await openTalk(talk, prepared => { prepared.teams.set('chat', [team('working')]); });
    const acted = () => server.teams.get('chat')![0].status;
    await wait();
    expect(screen.getByText('Working · 1 of 2 tasks done')).toBeTruthy();
    await click(/AI team: Guide team/);
    await click('Stop');
    await wait();
    expect(acted()).toBe('stopped');
    expect(screen.getByRole('heading', { name: 'AI team: Stopped. 1 of 2 tasks done' })).toBeTruthy();
    await click('Undo');
    await wait();
    expect(acted()).toBe('working');
    expect(screen.queryByRole('heading', { name: /AI team: Stopped/ })).toBeNull();
    await click('Pause');
    await wait();
    expect(screen.getByText('finishes this step')).toBeTruthy();
    const last = screen.getByRole('heading', { name: 'AI team: Paused. 1 of 2 tasks done' }).closest('section')!;
    await click('Go on', within(last as HTMLElement));
    await wait();
    expect(acted()).toBe('working');
  });
});
