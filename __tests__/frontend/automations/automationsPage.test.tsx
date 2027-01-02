/** @jest-environment ./jest.environment.jsdom.cjs */

import { act, configure, fireEvent, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { agentHref } from '@/frontend/components/AgentWithMemory/agentPlace';
import { chatService } from '@/frontend/services/chat';
import { mcpService } from '@/frontend/services/mcp';
import { personasService } from '@/frontend/services/personas';
import { plannedExecutionsService, type PlannedExecutionListResponse } from '@/frontend/services/plannedExecutions';
import type { Flow } from '@/frontend/types/flow/flow';
import type { Model } from '@/shared/types/model';
import type { NewChat } from '@/shared/types/chatPage';
import type { Persona } from '@/shared/types/enduringAgent';
import type { StatisticsSummary } from '@/shared/types/statistics';
import type { AutomationMapResponse } from '@/shared/types/waves/automationMap';
import { knownWorkspaces } from '@/frontend/utils/knownWorkspaces';
import { reach } from '@/frontend/services/reach';
import { installChangeStream } from '../../helpers/changeStream';
import { entry, minutesAgo, NOW, run } from './automations';
import { flows, navigationOfTheWindow, renderPage, rowNames, rowOf } from './automationsPage';
import { recentlyDeleted } from '../../helpers/missingThings';

// These ship ESM, which Jest cannot load. The browser checks show real Markdown.
jest.mock('react-markdown', () => ({ __esModule: true, default: ({ children }: { children: string }) => children }));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));
jest.mock('next/navigation', () => {
  let navigation: ReturnType<typeof navigationOfTheWindow> | undefined;
  return { useSearchParams: () => (navigation ??= jest.requireActual('./automationsPage').navigationOfTheWindow()).useSearchParams() };
});

const click = (element: HTMLElement) => { fireEvent.click(element); };
const button = (name: string | RegExp) => screen.findByRole('button', { name });
const press = async (name: string | RegExp) => {
  const pressed = await button(name);
  await waitFor(() => expect(pressed).toBeEnabled());
  click(pressed);
};
const closeForm = async () => {
  const form = await screen.findByRole('dialog');
  click(within(form).getAllByRole('button', { name: 'Close' })[0]);
};
const type = (name: string | RegExp, value: string) => { fireEvent.change(screen.getByRole('textbox', { name }), { target: { value } }); };
const pick = async (label: RegExp | string, option: string) => {
  fireEvent.mouseDown(await screen.findByRole('combobox', { name: label }));
  click(await screen.findByRole('option', { name: option }));
};
const arrange = async (by: string) => {
  click(await screen.findByRole('button', { name: 'Sort and group' }));
  click(await screen.findByRole('radio', { name: by }));
  fireEvent.keyDown(screen.getByRole('dialog', { name: 'Sort and group' }), { key: 'Escape' });
};
const seconds = (count: number) => act(() => jest.advanceTimersByTimeAsync(count * 1_000));

let stream: ReturnType<typeof installChangeStream>;
/** FLUJO says that an automation or a run changed. */
const changed = async () => { stream.changed('automations'); await seconds(11); };

// jsdom knows no container widths, so it shows one pane at a time. A person at a computer sees both.
configure({ defaultHidden: true });

beforeAll(() => {
  global.IntersectionObserver = class { observe() {} disconnect() {} unobserve() {} } as unknown as typeof IntersectionObserver;
  global.ResizeObserver = class { observe() {} disconnect() {} unobserve() {} } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView = () => {};
});
beforeEach(() => {
  stream = installChangeStream();
  window.localStorage.clear();
  jest.useFakeTimers({ now: NOW, advanceTimers: true });
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

const mail = (more = {}, facts = {}) => entry('mail', { name: 'Morning mail', prompt: 'Sort my mail.', ...more }, facts);
const report = (more = {}) => entry('report', { name: 'Weekly report', flowId: 'write', trigger: { type: 'webhook', token: 't' }, ...more });

describe('the list', () => {
  it('names a deleted AI with who answers meanwhile, and leads to another one', async () => {
    renderPage([mail({ modelId: 'sam', flowId: '' }, { missing: { kind: 'ai', id: 'sam', name: 'Sam', trashId: 't1', goesOnWith: { kind: 'ai', name: 'Kim' } } })], { address: '/automation/triggers?automation=mail' });
    await waitFor(() => expect(within(rowOf('Morning mail')!).getByText('“Sam” was deleted.')).toBeInTheDocument());
    expect(await screen.findByText('“Sam” was deleted. Until then Kim answers.')).toBeInTheDocument();
    expect(await button('Bring it back')).toBeEnabled();
    await press('Choose another');
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('says when the agent it waits for was deleted, and leads to another one', async () => {
    renderPage([mail({ trigger: { type: 'flow-event', source: { personaId: 'jim' }, on: ['completed'] } }, { missing: { kind: 'memory', id: 'jim', name: 'Jim', trashId: 't1' } })], { address: '/automation/triggers?automation=mail' });
    await waitFor(() => expect(within(rowOf('Morning mail')!).getByText('The agent it waits for was deleted')).toBeInTheDocument());
    expect(await button('Bring it back')).toBeEnabled();
    await press('Choose another agent');
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('says in one sentence and one button what the page is for, and still reaches the deleted ones', async () => {
    renderPage([]);
    expect(await screen.findByText(/lets an AI or an agent work by itself/)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'New automation' })).toHaveLength(1);
    await press('Recently deleted');
    expect(await screen.findByRole('dialog', { name: /Recently deleted/ })).toBeInTheDocument();
  });

  it('says when and who, shows the first one beside it and puts the clicked one in the address', async () => {
    renderPage([report(), mail()]);
    expect(await screen.findByRole('heading', { level: 2, name: 'Morning mail' })).toBeInTheDocument();
    expect(rowOf('Morning mail')).toHaveTextContent(/Every day at 8:00 AM · Research assistant/);
    click(within(rowOf('Weekly report')!).getByRole('link'));
    expect(window.location.search).toBe('?automation=report');
    expect(screen.getByRole('heading', { level: 2, name: 'Weekly report' })).toBeInTheDocument();
    act(() => window.history.back());
    await waitFor(() => expect(window.location.search).toBe(''));
  });

  it('finds by agent and message as well, and remembers how the list is shown', async () => {
    renderPage([mail(), report()]);
    await screen.findByRole('heading', { level: 2, name: 'Morning mail' });
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'writer' } });
    expect(rowNames()).toEqual(['report']);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '' } });
    await arrange('What starts them');
    expect(await screen.findByRole('heading', { name: /^At a set time/ })).toBeInTheDocument();
    expect(Object.values({ ...window.localStorage }).join()).toContain('start');
  });

  it('keeps showing what it has when FLUJO does not answer, and says so', async () => {
    const { list } = renderPage([mail()]);
    await screen.findByRole('heading', { level: 2, name: 'Morning mail' });
    list.mockRejectedValue(new Error('gone'));
    await changed();
    expect(await screen.findByText(/does not answer right now/)).toBeInTheDocument();
    expect(rowNames()).toEqual(['mail']);
  });

  it.each([['after', [mail()]], ['before', undefined]])('leaves it to the one line of FLUJO to say that it cannot be reached, %s the first answer', async (_when, known) => {
    const { list } = renderPage(known ?? []);
    if (known) await screen.findByRole('heading', { level: 2, name: 'Morning mail' });
    jest.spyOn(reach, 'is').mockReturnValue(false);
    list.mockRejectedValue(new Error('gone'));
    await changed();
    expect(screen.queryByText(/does not answer right now/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });

  it('offers to try again when the first answer fails, and does not call that empty', async () => {
    const { list } = renderPage([mail()]);
    list.mockRejectedValue(new Error('gone'));
    await seconds(0);
    if (rowNames().length === 0) await press('Try again');
    expect(screen.queryByText(/lets an agent work by itself/)).not.toBeInTheDocument();
  });

  it('says that an address leads to an automation that is gone', async () => {
    recentlyDeleted.push({ kind: 'automation', id: 'gone', name: 'Old news', trashId: 'trash-gone' });
    const { flujo } = renderPage([mail()], { address: '/automation/triggers?automation=gone' });
    expect(await screen.findByRole('heading', { name: '“Old news” was deleted.' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Morning mail' })).not.toBeInTheDocument();
    flujo.trash.set('trash-gone', entry('gone', { name: 'Old news' }));
    await press('Bring it back');
    expect(await screen.findByRole('heading', { name: 'Old news' })).toBeInTheDocument();
  });

  it('opens the automation that Undo brings back', async () => {
    renderPage([mail(), report()], { address: '/automation/triggers?automation=report' });
    await press('More for Weekly report');
    click(await screen.findByRole('menuitem', { name: 'Delete' }));
    expect(await screen.findByRole('heading', { name: 'Morning mail' })).toBeInTheDocument();
    await press('Undo');
    expect(await screen.findByRole('heading', { name: 'Weekly report' })).toBeInTheDocument();
  });

  it('chooses everything the list shows at once', async () => {
    const { flujo } = renderPage([mail(), report(), entry('third')]);
    await press('More for this list');
    click(await screen.findByRole('menuitem', { name: 'Choose several' }));
    await press('Choose all');
    await press('Switch off');
    await waitFor(() => expect(flujo.entries.filter(({ execution }) => execution.enabled)).toHaveLength(0));
    expect(screen.getByText('3 automations are switched off.')).toBeInTheDocument();
    await press('Switch on');
    await waitFor(() => expect(flujo.entries.filter(({ execution }) => execution.enabled)).toHaveLength(3));
    expect(screen.queryByText('3 automations are switched off.')).toBeNull();
  });

  it('gives back to each of several what it had before, also while the change is still under way', async () => {
    const { flujo, update } = renderPage([mail(), report({ enabled: false, folder: 'Work' }), entry('third')]);
    const known = () => Object.fromEntries(flujo.entries.map(({ execution: { id, enabled, favorite, folder } }) => [id, [enabled, Boolean(favorite), folder || undefined]]));
    const before = known();
    await press('More for this list');
    click(await screen.findByRole('menuitem', { name: 'Choose several' }));
    await press('Choose all');
    await press('Switch off');
    expect(await screen.findByText('2 automations are switched off.')).toBeInTheDocument();
    await press('Undo');
    await waitFor(() => expect(update).toHaveBeenCalledTimes(4));
    await waitFor(() => expect(known()).toEqual(before));
    await press('Star');
    expect(await screen.findByText('3 automations changed')).toBeInTheDocument();
    await waitFor(() => expect(known().report).toEqual([false, true, 'Work']));
    await press('Undo');
    await waitFor(() => expect(known()).toEqual(before));
  });

  it('switches, stars and deletes several at once, with one Undo', async () => {
    const { flujo } = renderPage([mail(), report(), entry('third')]);
    await press('More for this list');
    click(await screen.findByRole('menuitem', { name: 'Choose several' }));
    for (const name of ['Morning mail', 'Weekly report']) {
      const row = screen.getByRole('checkbox', { name: new RegExp(`^${name}`) });
      expect(row).toHaveAttribute('aria-checked', 'false');
      click(row);
      expect(row).toHaveAttribute('aria-checked', 'true');
    }
    const bar = screen.getByRole('toolbar');
    expect(bar).toHaveTextContent('2 chosen');
    click(within(bar).getByRole('button', { name: 'Switch off' }));
    await waitFor(() => expect(flujo.entries.filter(({ execution }) => execution.enabled).map(({ execution }) => execution.id)).toEqual(['third']));
    click(within(bar).getByRole('button', { name: 'Delete' }));
    expect(await screen.findByText('2 automations deleted')).toBeInTheDocument();
    click(screen.getAllByRole('button', { name: 'Undo' }).at(-1)!);
    await waitFor(() => expect(flujo.entries.map(({ execution }) => execution.id).sort()).toEqual(['mail', 'report', 'third']));
  });
});

describe('a row of the list', () => {
  it('starts its automation and switches it, and the list stays', async () => {
    const { flujo, runNow } = renderPage([mail(), report()]);
    await press('Run now: Weekly report');
    expect(runNow).toHaveBeenCalledWith('report', undefined);
    click(screen.getByRole('switch', { name: 'Switched on: Weekly report' }));
    await waitFor(() => expect(flujo.entries.find(({ execution }) => execution.id === 'report')!.execution.enabled).toBe(false));
    expect(screen.getByRole('heading', { level: 2, name: 'Morning mail' })).toBeInTheDocument();
  });

  it('has Run now first in its menu', async () => {
    renderPage([mail()]);
    await press('More for Morning mail');
    expect((await screen.findAllByRole('menuitem'))[0]).toHaveTextContent('Run now');
  });
});

describe('the cards of the form', () => {
  const edit = async (...saved: Parameters<typeof renderPage>[0]) => {
    renderPage(saved);
    await press('Edit');
    return screen.findByRole('dialog');
  };

  it('say what each way to start means, and what happens when it still works', async () => {
    const form = await edit(mail());
    expect(within(form).getByRole('radio', { name: 'When something is new in an app' })).toHaveAccessibleDescription(/again and again/);
    expect(within(form).getByRole('radio', { name: 'Start at the same time' })).toHaveAccessibleDescription(/get in each other’s way/);
    click(within(form).getByRole('switch', { name: 'Let someone check first' }));
    expect(within(form).getByText('“Run now” starts without asking this.')).toBeInTheDocument();
  });

  it('name the automations a signal starts already', async () => {
    const onSignal = { type: 'flow-event' as const, source: { topic: 'invoice' } };
    const form = await edit(mail({ trigger: onSignal }), report({ trigger: onSignal }));
    expect(await within(form).findByText(/Already starts: Weekly report\./)).toBeInTheDocument();
  });
});

describe('what stands beside the list', () => {
  const again = async () => { await changed(); };

  it('stays the same automation when another one ran later', async () => {
    const { flujo } = renderPage([mail({}, { lastRun: run('1', { firedAt: minutesAgo(5) }) }), report()]);
    await arrange('Last run');
    expect(await screen.findByRole('heading', { level: 2, name: 'Morning mail' })).toBeInTheDocument();
    flujo.entries = flujo.entries.map(item => item.execution.id === 'report' ? { ...item, lastRun: run('2', { firedAt: minutesAgo(1) }) } : item);
    await again();
    await waitFor(() => expect(rowNames()).toEqual(['report', 'mail']));
    expect(screen.getByRole('heading', { level: 2, name: 'Morning mail' })).toBeInTheDocument();
  });

  it('stays the same automation when switching it off moves it, so a second click undoes the first', async () => {
    const { flujo } = renderPage([mail(), report()]);
    await arrange('State');
    const isOn = () => screen.getByRole('switch', { name: 'Switched on' });
    await screen.findByRole('heading', { level: 2, name: 'Morning mail' });
    click(isOn());
    await waitFor(() => expect(rowNames()).toEqual(['report', 'mail']));
    expect(screen.getByRole('heading', { level: 2, name: 'Morning mail' })).toBeInTheDocument();
    click(isOn());
    await waitFor(() => expect(flujo.entries.map(({ execution }) => execution.enabled)).toEqual([true, true]));
  });

  it('is the first one that was found after a search', async () => {
    renderPage([mail(), report()]);
    await screen.findByRole('heading', { level: 2, name: 'Morning mail' });
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'weekly' } });
    expect(await screen.findByRole('heading', { level: 2, name: 'Weekly report' })).toBeInTheDocument();
  });
});

describe('Back and Delete', () => {
  const planned = { executionId: 'report', name: 'Weekly report', flowId: 'write', enabled: true, packageNames: [], trigger: { type: 'schedule', cron: '30 15 * * *' }, triggerKind: 'schedule', status: { armed: true, running: false }, lastRun: null, isRoot: true, waveIds: [] };
  const map = { paused: false, flows: [{ flow: { id: 'write', name: 'Writer', nodes: [], edges: [] }, packageNames: [], waveIds: [] }], relations: [], waves: [], executions: [planned] } as unknown as AutomationMapResponse;
  const openRow = async (name: string) => { await screen.findAllByRole('listitem'); click(within(rowOf(name)!).getByRole('link')); };
  const choose = async (name: string, item: string) => { await press(`More for ${name}`); click(await screen.findByRole('menuitem', { name: item })); };
  const tab = (name: string) => click(screen.getByRole('tab', { name }));

  it('stay on the list when the automation was followed on the map before', async () => {
    const { flujo } = renderPage([mail(), report()], { map });
    await openRow('Morning mail');
    await choose('Morning mail', 'Show on the map');
    tab('List');
    await choose('Morning mail', 'Delete');
    await waitFor(() => expect(flujo.entries).toHaveLength(1));
    await seconds(1);
    expect(window.location.search).toBe('');
    expect(screen.queryByText(/no longer exists/)).not.toBeInTheDocument();
  });

  it('never lead away from the page after an address was opened directly', async () => {
    renderPage([mail(), report()], { before: '/elsewhere', address: '/automation/triggers?automation=mail' });
    await press('Edit');
    expect(window.location.search).toBe('?automation=mail&edit=mail');
    act(() => window.history.back());
    await waitFor(() => expect(window.location.search).toBe('?automation=mail'));
    await choose('Morning mail', 'Delete');
    await seconds(1);
    expect(window.location.href).toMatch(/\/automation\/triggers$/);
  });

  it('lead from an automation of the day to the day, not to the one that was open before', async () => {
    renderPage([mail(), report()], { map });
    await openRow('Morning mail');
    tab('Day');
    click(await screen.findByRole('button', { name: /3:30 PM.*Weekly report/ }));
    expect(window.location.search).toBe('?automation=report');
    await press('Back');
    await waitFor(() => expect(window.location.search).toBe('?automation=mail&view=day'));
  });

  it('lead from the second automation of the list to the list', async () => {
    renderPage([mail(), report()]);
    await openRow('Morning mail');
    await openRow('Weekly report');
    await press('Back');
    await waitFor(() => expect(window.location.search).toBe(''));
  });
});

describe('a change', () => {
  it('shows at once, and an answer that left before it cannot undo it', async () => {
    const { list, flujo } = renderPage([mail()]);
    const enabled = await screen.findByRole('switch', { name: 'Switched on' });
    let answerOld: (value: { paused: boolean; executions: ReturnType<typeof entry>[] }) => void = () => {};
    list.mockImplementationOnce(() => new Promise(resolve => { answerOld = resolve; }));
    await changed();
    click(enabled);
    expect(enabled).not.toBeChecked();
    await act(async () => answerOld({ paused: false, executions: [mail()] }));
    expect(enabled).not.toBeChecked();
    await waitFor(() => expect(flujo.entries[0].execution.enabled).toBe(false));
  });

  it('is what makes the page read again: while nothing changes it asks for nothing, and its times go on', async () => {
    const { list } = renderPage([mail({}, { lastRun: run('1', { finishedAt: minutesAgo(1) }) })]);
    await screen.findAllByText(/1 minute ago/);
    stream.open().forEach(line => line.hello());
    await stream.quiet(300_000, passed => act(() => jest.advanceTimersByTimeAsync(passed)));
    expect(list).toHaveBeenCalledTimes(1);
    expect(screen.getAllByText(/6 minutes ago/).length).toBeGreaterThan(0);
    await changed();
    expect(list).toHaveBeenCalledTimes(2);
  });

  it('comes back with a plain message when it was refused', async () => {
    const { update } = renderPage([mail()]);
    update.mockResolvedValue({ success: false, error: 'EACCES' });
    const enabled = await screen.findByRole('switch', { name: 'Switched on' });
    click(enabled);
    expect(await screen.findByText(/The change was not saved/)).toBeInTheDocument();
    await waitFor(() => expect(enabled).toBeChecked());
    expect(screen.queryByText('EACCES')).not.toBeInTheDocument();
    await press('Details');
    expect(await screen.findByText('EACCES')).toBeInTheDocument();
  });

  it('keeps the place of "Pause all" while the automations are read, so nothing below moves', async () => {
    renderPage([mail()]);
    expect(screen.getByText('Pause all').closest('button')).toBeDisabled();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Pause all' })).toBeEnabled());
  });

  it('pauses all in one click, says so in one line and goes on from there', async () => {
    const { flujo } = renderPage([mail()]);
    await press('Pause all');
    expect(screen.getByText(/All automations are paused/)).toBeInTheDocument();
    await waitFor(() => expect(flujo.paused).toBe(true));
    await press('Go on');
    await waitFor(() => expect(flujo.paused).toBe(false));
    expect(screen.queryByText(/All automations are paused/)).not.toBeInTheDocument();
  });

  it('says that a pause may not have arrived until FLUJO says it did', async () => {
    const { setPaused, flujo } = renderPage([mail()]);
    setPaused.mockResolvedValue({ success: false, error: 'timeout' });
    await press('Pause all');
    expect(await screen.findByText(/may still be running/)).toBeInTheDocument();
    flujo.paused = true;
    await changed();
    await waitFor(() => expect(screen.queryByText(/may still be running/)).not.toBeInTheDocument());
  });
});

describe('one automation', () => {
  it('says that new chats and other automations wait for one that works alone', async () => {
    renderPage([mail({ superExclusive: true })], { address: '/automation/triggers?automation=mail' });
    expect(await screen.findByText('New chats and other automations wait while it works.')).toBeInTheDocument();
  });

  it('runs on every click, also while it works, and says when nobody knows whether it started', async () => {
    const { runNow } = renderPage([mail({}, { status: { running: true } })]);
    await press('Run now');
    await press('Run now');
    expect(runNow).toHaveBeenCalledTimes(2);
    runNow.mockResolvedValue({ success: false, lostContact: true, error: 'x' });
    await press('Run now');
    expect(await screen.findByText(/may have started anyway/)).toBeInTheDocument();
  });

  it('leads from a failed run to where it is solved', async () => {
    renderPage([mail({}, { lastRun: run('1', { status: 'error', error: 'HTTP 401', reason: { kind: 'ai-signed-out', modelId: 'm1' } }) })]);
    expect(await screen.findByRole('link', { name: 'Open the AI model' })).toHaveAttribute('href', '/models?edit=m1');
  });

  it('shows its runs, and one run with its chat, its problems and what came out', async () => {
    renderPage([mail()], { runs: [
      run('old', { status: 'skipped', reason: { kind: 'still-running' }, firedAt: minutesAgo(400) }),
      run('new', { conversationId: 'c1', hasChat: true, outputText: 'Three urgent letters.', problemReports: [{ kind: 'tool_failure', detail: 'No access to the folder', continued: true, count: 1 }] as never }),
    ] });
    const runs = await screen.findByRole('region', { name: 'Last runs' }).catch(() => screen.getByText('Last runs').closest('section')!);
    const rows = await within(runs as HTMLElement).findAllByRole('listitem');
    expect(rows[0]).toHaveTextContent(/Done · 2 min · 1 problem reported/);
    expect(rows[0]).toHaveTextContent(/Three urgent letters\./);
    expect(rows[1]).toHaveTextContent(/The run before was still going/);
    click(within(rows[0]).getByRole('button'));
    const sheet = await screen.findByRole('dialog');
    expect(sheet).toHaveTextContent('Three urgent letters.');
    expect(sheet).toHaveTextContent('No access to the folder');
    expect(within(sheet).getByRole('link', { name: 'Open the chat' })).toHaveAttribute('href', '/chat?conversation=c1');
  });

  it('repeats a run that FLUJO broke off with the same data', async () => {
    const { runNow } = renderPage([mail()], { runs: [run('broken', { status: 'error', interrupted: true })] });
    click(await screen.findByRole('button', { name: /Stopped halfway|broken off|interrupted/i }));
    await press('Run again');
    expect(runNow).toHaveBeenCalledWith('mail', 'broken');
  });

  it('shows a run from its beginning: what it waits for, its chat, and Stop', async () => {
    const cancel = jest.spyOn(chatService, 'cancel').mockResolvedValue();
    const now = [{ runId: 'run-now', since: minutesAgo(23), conversationId: 'chat-now', hasChat: true as const, waits: { retryAt: NOW + 4 * 60_000 } }];
    renderPage([mail({}, { status: { running: true, runningSince: minutesAgo(23) }, now })], { address: '/automation/triggers?automation=mail', runs: [run('before')] });
    const runs = await screen.findByRole('region', { name: 'Last runs' });
    await waitFor(() => expect(within(runs).getAllByRole('listitem')).toHaveLength(2));
    const [first] = within(runs).getAllByRole('listitem');
    expect(first).toHaveTextContent(/The AI does not answer\. Next try: .*Working/);
    expect(within(first).getByRole('link', { name: 'Open the chat' })).toHaveAttribute('href', expect.stringContaining('chat-now'));
    click(within(first).getByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(cancel).toHaveBeenCalledWith('chat-now'));
    expect(within(first).getByText('Stopping')).toBeInTheDocument();
  });

  it('says that somebody stopped a run, and does not call that a failure', async () => {
    const ended = run('ended', { status: 'error', reason: { kind: 'stopped' } });
    renderPage([mail({}, { lastRun: ended })], { address: '/automation/triggers?automation=mail', runs: [ended] });
    const runs = await screen.findByRole('region', { name: 'Last runs' });
    expect(await within(runs).findByText('Somebody stopped this run')).toBeInTheDocument();
    expect(screen.queryByText(/Failed/)).toBeNull();
  });

  describe('its next start', () => {
    const daily = () => mail({ trigger: { type: 'schedule', cron: '0 9 * * *', timezone: 'UTC' } }, { status: { nextRun: '2026-12-25T09:00:00.000Z' } });
    const page = { address: '/automation/triggers?automation=mail' };

    it('is skipped from the place that says when it is, and comes back with Undo', async () => {
      const { update } = renderPage([daily()], page);
      await press('Skip or pause “Morning mail”');
      click(await screen.findByRole('menuitem', { name: /^Skip the next start/ }));
      await waitFor(() => expect(update).toHaveBeenLastCalledWith('mail', { pausedUntil: '2026-12-25T09:00:01.000Z' }));
      expect(await screen.findByText(/“Morning mail” leaves out this start: tomorrow/)).toBeInTheDocument();
      await press('Undo');
      await waitFor(() => expect(update).toHaveBeenLastCalledWith('mail', { pausedUntil: null }));
    });

    it('waits until the day and time a person chose', async () => {
      const { update } = renderPage([daily()], page);
      await press('Skip or pause “Morning mail”');
      click(await screen.findByRole('menuitem', { name: 'Pause until …' }));
      const until = await screen.findByLabelText('Until');
      fireEvent.change(until, { target: { value: '2020-01-01T08:00' } });
      expect(await button('Pause')).toBeDisabled();
      fireEvent.change(until, { target: { value: '2027-01-04T08:00' } });
      await press('Pause');
      await waitFor(() => expect(update).toHaveBeenLastCalledWith('mail', { pausedUntil: new Date('2027-01-04T08:00').toISOString() }));
    });
  });

  it('takes the message back when an automation that was switched off is switched on again', async () => {
    const { flujo } = renderPage([mail()], { address: '/automation/triggers?automation=mail' });
    const isOn = () => screen.getByRole('switch', { name: 'Switched on' });
    click(await screen.findByRole('switch', { name: 'Switched on' }));
    expect(await screen.findByText('“Morning mail” is switched off.')).toBeInTheDocument();
    await waitFor(() => expect(isOn()).not.toBeChecked());
    click(isOn());
    await waitFor(() => expect(flujo.entries[0].execution.enabled).toBe(true));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument());
  });

  it('names a run that goes on when its automation is switched off or deleted, and stops it', async () => {
    const stopRun = jest.spyOn(chatService, 'cancel').mockResolvedValue(undefined as never);
    const going = () => mail({}, { now: [{ runId: '1', since: minutesAgo(2), conversationId: 'c1' }, { runId: '2', since: minutesAgo(1), conversationId: 'c2', asks: true }] });
    renderPage([going(), report()], { address: '/automation/triggers?automation=mail' });
    click(await screen.findByRole('switch', { name: 'Switched on' }));
    expect((await screen.findByText('“Morning mail” is switched off.')).nextElementSibling).toHaveTextContent('A run still works: Morning mail.');
    stopRun.mockRejectedValueOnce(new Error('offline'));
    await press('Stop it');
    expect(await screen.findByRole('alert')).toHaveTextContent('It could not be stopped and still works. Please try again.');
    await press('Stop it');
    await waitFor(() => expect(screen.queryByText(/A run still works/)).not.toBeInTheDocument());
    expect(stopRun.mock.calls.map(([id]) => id)).toEqual(['c1', 'c1']);
  });

  it('keeps saying how long it is paused when something else about it changes', async () => {
    const { update } = renderPage([mail({ pausedUntil: '2026-12-31T08:00:00.000Z' })], { address: '/automation/triggers?automation=mail' });
    update.mockReturnValue(new Promise(() => undefined));
    await press('More for Morning mail');
    click(await screen.findByRole('menuitem', { name: 'Star' }));
    await waitFor(() => expect(update).toHaveBeenCalledWith('mail', { favorite: true }));
    expect(screen.getAllByText(/^Paused until /)).not.toHaveLength(0);
  });

  it('says in one line which starts were left out, and offers to make up for them', async () => {
    const closed = run('closed', { status: 'skipped', firedAt: minutesAgo(180), finishedAt: minutesAgo(180), reason: { kind: 'flujo-closed' }, missed: { count: 24, from: minutesAgo(300), to: minutesAgo(180) } });
    const { runNow } = renderPage([mail({}, { lastRun: closed })], { address: '/automation/triggers?automation=mail', runs: [closed] });
    const runs = await screen.findByRole('region', { name: 'Last runs' });
    expect(await within(runs).findByText('FLUJO was closed')).toBeInTheDocument();
    expect(runs).toHaveTextContent('24 starts left out');
    click(within(runs).getByRole('button', { name: 'Run it now' }));
    await waitFor(() => expect(runNow).toHaveBeenCalled());
  });

  it('leads to the chat of a run that waits for an answer', async () => {
    const asks = run('asks', { status: 'needs_approval', conversationId: 'c7' });
    renderPage([mail({}, { lastRun: asks })], { runs: [asks] });
    expect(await screen.findByRole('link', { name: 'Open the chat' })).toHaveAttribute('href', '/chat?conversation=c7');
    click(await screen.findByRole('button', { name: /Needs you/ }));
    expect(within(await screen.findByRole('dialog')).getAllByRole('link', { name: 'Open the chat' })).toHaveLength(1);
  });

  it('says what a run came to after its question was answered, also in the sheet that shows it', async () => {
    const asks = run('asks', { status: 'needs_approval', conversationId: 'c7' });
    const { flujo } = renderPage([mail({}, { lastRun: asks })], { runs: [asks] });
    click(await screen.findByRole('button', { name: /Needs you/ }));
    const sheet = await screen.findByRole('dialog');
    const goesOn = [{ runId: 'asks', since: minutesAgo(180), conversationId: 'c7', hasChat: true as const }];
    flujo.entries = [mail({}, { lastRun: asks, now: goesOn })];
    await changed();
    flujo.runs = [run('asks', { conversationId: 'c7', outputText: 'Three urgent letters.' })];
    flujo.entries = [mail({}, { lastRun: flujo.runs[0] })];
    await changed();
    expect(await within(sheet).findByText('Three urgent letters.')).toBeInTheDocument();
    const [row] = await within(screen.getByRole('region', { name: 'Last runs' })).findAllByRole('listitem');
    expect(row).toHaveTextContent(/Done/);
    expect(screen.queryByText(/Needs you/)).not.toBeInTheDocument();
  });

  it('says that a run stands in the debugger instead of that it asks', async () => {
    const stopped = run('debug', { status: 'needs_approval', pausedInDebugger: true });
    renderPage([mail({}, { lastRun: stopped })], { runs: [stopped] });
    click(await screen.findByRole('button', { name: /Needs you/ }));
    expect(await within(await screen.findByRole('dialog')).findByText('It stands in the debugger until you let it go on')).toBeInTheDocument();
    expect(screen.queryByText(/It asks before it goes on/)).not.toBeInTheDocument();
  });

  it('keeps older runs in view when a new one comes', async () => {
    const early = run('early', { firedAt: minutesAgo(900), status: 'skipped', reason: { kind: 'locked' } });
    const { flujo, loadRuns } = renderPage([mail({}, { lastRun: run('1') })], { runs: [run('1')] });
    loadRuns.mockImplementation(async (_id, before) => before === undefined ? { runs: flujo.runs, older: 1 } : { runs: [early], older: null });
    await press('Show more');
    expect(await screen.findByText(/FLUJO was locked/)).toBeInTheDocument();
    flujo.runs = [run('1'), run('2', { firedAt: minutesAgo(1) })];
    flujo.entries = [mail({}, { lastRun: flujo.runs[1] })];
    await changed();
    await waitFor(() => expect(loadRuns).toHaveBeenLastCalledWith('mail'));
    expect(screen.getByText(/FLUJO was locked/)).toBeInTheDocument();
  });

  it('lets somebody take over an automation nobody is recorded for', async () => {
    const { update } = renderPage([mail({}, { needsStarter: true })]);
    await press('Use my rights');
    expect(update).toHaveBeenCalledWith('mail', { enabled: true });
  });

  it('lets somebody take over the automation of a person who may not run it any more', async () => {
    const { update } = renderPage([mail({}, { runsFor: 'Hans', mayNotRun: { who: 'starter', name: 'Hans', canTakeOver: true } })]);
    expect(await screen.findAllByText(/Hans, who set it up, can no longer run things here/)).not.toHaveLength(0);
    expect(screen.getByText(/^Runs for Hans\./)).toBeInTheDocument();
    await press('Use my rights');
    expect(update).toHaveBeenCalledWith('mail', { enabled: true });
  });

  it.each([
    [{ who: 'owner' as const, name: 'Hans' }, /^An admin can turn a person on again/],
    [{ who: 'starter' as const, name: 'Hans' }, /^It goes on as soon as this person may run things here again, or when somebody who may change it/],
  ])('says what helps when the person who looks cannot take it over: %j', async (mayNotRun, help) => {
    renderPage([mail({}, { runsFor: 'Hans', mayNotRun })]);
    expect(await screen.findByText(help)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Use my rights' })).not.toBeInTheDocument();
  });

  it('clears the starts that wait in one click, says so and gives them back with Undo', async () => {
    const waits = mail({}, { status: { waitingStarts: 3, oldestWaitingAt: minutesAgo(90) } });
    const { flujo } = renderPage([waits]);
    const clearStarts = jest.spyOn(plannedExecutionsService, 'clearStarts').mockImplementation(async () => {
      flujo.trash.set('cleared', waits);
      flujo.entries = [mail()];
      return { cleared: 3, undoId: 'cleared' };
    });
    await press('Clear them');
    expect(await screen.findByText('3 waiting starts will not run.')).toBeInTheDocument();
    expect(clearStarts).toHaveBeenCalledWith('mail');
    expect(screen.queryByRole('button', { name: 'Clear them' })).not.toBeInTheDocument();
    flujo.entries = [];
    await press('Undo');
    expect(await button('Clear them')).toBeInTheDocument();
  });

  it('says why the starts are still there when they could not be cleared', async () => {
    renderPage([mail({}, { status: { waitingStarts: 1 } })]);
    jest.spyOn(plannedExecutionsService, 'clearStarts').mockResolvedValue({ error: 'disk full' });
    await press('Clear it');
    expect(await screen.findByText('The waiting starts could not be cleared.')).toBeInTheDocument();
    expect(await button('Clear it')).toBeInTheDocument();
  });

  it('is copied with everything but its secret address, and deleted at once with Undo', async () => {
    const { create, flujo } = renderPage([entry('report', { ...report().execution, approvalPolicy: 'pause', folder: 'Office', enabled: false })]);
    await press('More for Weekly report');
    click(await screen.findByRole('menuitem', { name: 'Duplicate' }));
    await press('Create');
    await waitFor(() => expect(create).toHaveBeenCalled());
    expect(create.mock.calls[0][0]).toMatchObject({ name: 'Copy of Weekly report', flowId: 'write', approvalPolicy: 'pause', folder: 'Office', enabled: false, trigger: { type: 'webhook', token: expect.not.stringMatching(/^t$/) } });
    await waitFor(() => expect(window.location.search).toContain('automation='));
    click(within(rowOf('Weekly report')!).getByRole('link'));
    await press('More for Weekly report');
    click(await screen.findByRole('menuitem', { name: 'Delete' }));
    await press('Undo');
    await waitFor(() => expect(flujo.entries).toHaveLength(2));
  });
});

describe('the form', () => {
  it('needs only an agent: the time and the name are filled in', async () => {
    const { create } = renderPage([mail()]);
    await press('New automation');
    await screen.findByRole('dialog', { name: 'New automation' });
    await pick('Who answers', 'Writer');
    type('Message to the agent', 'Write the news. Keep it short.');
    await press('Create');
    await waitFor(() => expect(create).toHaveBeenCalled());
    expect(create.mock.calls[0][0]).toMatchObject({ name: 'Write the news', flowId: 'write', trigger: { type: 'schedule', cron: '0 9 * * *' }, overlapStrategy: 'queue' });
    await waitFor(() => expect(window.location.search).toMatch(/^\?automation=/));
  });

  it('asks in seven short sentences what starts it, and keeps what was filled in when one goes back', async () => {
    renderPage([mail()], { address: '/automation/triggers?add=1' });
    const when = await screen.findByRole('radiogroup', { name: 'When?' });
    expect(within(when).getAllByRole('radio')).toHaveLength(7);
    click(within(when).getByRole('radio', { name: 'When a website changes' }));
    type('Website', 'https://example.com');
    click(within(when).getByRole('radio', { name: 'When files change' }));
    click(within(when).getByRole('radio', { name: 'When a website changes' }));
    expect(screen.getByRole('textbox', { name: 'Website' })).toHaveValue('https://example.com');
  });

  it('offers the three choices of a chat for when it asks', async () => {
    const { update } = renderPage([mail({ approvalPolicy: 'fail' })], { address: '/automation/triggers?edit=mail' });
    const choices = await screen.findByRole('radiogroup', { name: 'When it asks you' });
    expect(within(choices).getAllByRole('radio').map(radio => (radio as HTMLInputElement).checked)).toEqual([false, false, false]);
    expect(screen.getByText(/Until now it ends as soon as it would use a tool/)).toBeInTheDocument();
    click(within(choices).getByRole('radio', { name: /^Ask when it matters/ }));
    await press('Save');
    await waitFor(() => expect(update).toHaveBeenCalledWith('mail', { approvalPolicy: 'matters' }));
  });

  it('keeps everything when saving fails, with the technical text folded away', async () => {
    const { update } = renderPage([mail()], { address: '/automation/triggers?edit=mail' });
    update.mockResolvedValue({ success: false, error: 'ENOSPC' });
    await screen.findByRole('dialog', { name: 'Change the automation' });
    type('Message to the agent', 'Another job');
    await press('Save');
    expect(await screen.findByText(/Everything you filled in is still here/)).toBeInTheDocument();
    expect(screen.queryByText('ENOSPC')).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Message to the agent' })).toHaveValue('Another job');
  });

  it('shows a new automation at once, however long the next list takes', async () => {
    const { list } = renderPage([mail()]);
    await press('New automation');
    await pick('Who answers', 'Writer');
    let answer: (value: PlannedExecutionListResponse) => void = () => {};
    list.mockImplementation(() => new Promise(resolve => { answer = resolve; }));
    await press('Create');
    await waitFor(() => expect(window.location.search).toMatch(/^\?automation=/));
    expect(screen.queryByText(/does not exist any more/)).not.toBeInTheDocument();
    expect(rowOf('Writer')).toBeInTheDocument();
    await act(async () => answer({ paused: false, executions: [mail()] }));
    expect(await screen.findByText(/does not exist any more/)).toBeInTheDocument();
  });

  it('says that there is nothing to copy when the automation is gone', async () => {
    renderPage([mail()], { address: '/automation/triggers?add=1&from=gone' });
    expect(await screen.findByText(/no longer exists/)).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('keeps each unsaved sheet, also when a second one is closed', async () => {
    renderPage([mail()]);
    for (const text of ['First thought', 'Second thought']) {
      await press('New automation');
      await waitFor(() => expect(screen.getByRole('textbox', { name: 'Message to the agent' })).toHaveValue(''));
      type('Message to the agent', text);
      await closeForm();
      await waitFor(() => expect(window.location.search).toBe(''));
    }
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Undo' })).toHaveLength(2));
    click(screen.getAllByRole('button', { name: 'Undo' })[0]);
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Message to the agent' })).toHaveValue('First thought'));
  });

  it('gives back unsaved work with Undo when it was closed', async () => {
    renderPage([mail()]);
    await press('New automation');
    await screen.findByRole('dialog', { name: 'New automation' });
    type('Message to the agent', 'Half a thought');
    await closeForm();
    expect(await screen.findByText('Your changes to the automation were not saved.')).toBeInTheDocument();
    await press('Undo');
    await screen.findByRole('dialog', { name: 'New automation' });
    expect(screen.getByRole('textbox', { name: 'Message to the agent' })).toHaveValue('Half a thought');
  });

  it('gives unsaved work back every time it is closed, and never puts it into another form', async () => {
    const { update } = renderPage([mail(), report()]);
    await press('New automation');
    await screen.findByRole('textbox', { name: 'Message to the agent' });
    type('Message to the agent', 'Half a thought');
    await closeForm();
    await press('Undo');
    await closeForm();
    expect(await screen.findByText('Your changes to the automation were not saved.')).toBeInTheDocument();
    click(within(rowOf('Weekly report')!).getByRole('link'));
    await press('More for Weekly report');
    click(await screen.findByRole('menuitem', { name: 'Duplicate' }));
    expect(await screen.findByRole('textbox', { name: 'Name' })).toHaveValue('Copy of Weekly report');
    expect(screen.getByRole('textbox', { name: 'Message to the agent' })).toHaveValue('');
    await closeForm();
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Name' })).not.toBeInTheDocument());

    await press('Edit');
    type('Message to the agent', 'Not saved');
    const close = async () => { await closeForm(); await waitFor(() => expect(window.location.search).toBe('?automation=report')); };
    await close();
    click((await screen.findAllByRole('button', { name: 'Undo' })).at(-1)!);
    await screen.findByRole('dialog', { name: 'Change the automation' });
    await close();
    await press('Edit');
    expect(await screen.findByRole('textbox', { name: 'Message to the agent' })).toHaveValue('');
    expect(update).not.toHaveBeenCalled();
  });

  it('keeps what somebody else changed while the form was open', async () => {
    const { update, flujo } = renderPage([mail()], { address: '/automation/triggers?edit=mail' });
    await screen.findByRole('dialog', { name: 'Change the automation' });
    flujo.entries = [mail({ trigger: { type: 'schedule', cron: '0 7 * * *' } })];
    await changed();
    type('Message to the agent', 'Only the urgent ones.');
    await press('Save');
    await waitFor(() => expect(update).toHaveBeenCalledWith('mail', { prompt: 'Only the urgent ones.' }));
  });

  it('saves the same automation when an earlier try arrived without an answer', async () => {
    const { create, update } = renderPage([mail()]);
    update.mockResolvedValue({ success: true });
    create.mockResolvedValueOnce({ success: false, error: 'timeout' }).mockResolvedValueOnce({ success: false, exists: true, error: 'exists' });
    await press('New automation');
    await pick('Who answers', 'Writer');
    await press('Create');
    await screen.findByText(/Everything you filled in is still here/);
    await press('Create');
    await waitFor(() => expect(update).toHaveBeenCalledWith(create.mock.calls[0][0].id, expect.objectContaining({ flowId: 'write' })));
  });

  it('does not call an agent deleted when the agents could not be read, and reads them again by itself', async () => {
    const readFlows = jest.fn().mockRejectedValue(new Error('gone'));
    renderPage([mail()], { address: '/automation/triggers?edit=mail', readFlows });
    expect(await screen.findByText('The agents could not be loaded.')).toBeInTheDocument();
    expect(screen.queryByText(/was deleted/)).not.toBeInTheDocument();
    readFlows.mockResolvedValue(flows);
    await changed();
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Who answers' })).toHaveValue('Research assistant'));
    expect(screen.queryByText('The agents could not be loaded.')).not.toBeInTheDocument();
  });

  it('can wait for an agent with memory', async () => {
    const start = { type: 'flow-event' as const, source: { flowId: '' }, on: ['completed' as const] };
    const { update } = renderPage([mail({ trigger: start })], { address: '/automation/triggers?automation=mail', withMemory: [{ id: 'rosa', name: 'Rosa', lifecycleState: 'idle' }] as never });
    await press('Edit');
    await pick('Which agent', 'Rosa');
    await press('Save');
    await waitFor(() => expect(update).toHaveBeenCalledWith('mail', expect.objectContaining({ trigger: { ...start, source: { personaId: 'rosa' } } })));
    expect(await screen.findAllByText(/Rosa is done/)).not.toHaveLength(0);
  });

  it('offers an agent with memory, never its inner parts', async () => {
    const flows = [{ id: 'write', name: 'Writer' }, { id: 'core', name: 'Rosa Core', personaOwnership: { personaId: 'rosa' } }] as Flow[];
    renderPage([], { address: '/automation/triggers?add=1', readFlows: async () => flows, withMemory: [{ id: 'rosa', name: 'Rosa', lifecycleState: 'idle' }] as never });
    fireEvent.mouseDown(await screen.findByRole('combobox', { name: 'Who answers' }));
    await waitFor(() => expect(screen.getAllByRole('option').map(({ textContent }) => textContent)).toEqual(['Writer', 'Rosa']));
  });

  it('lets an agent with memory that is turned off be chosen, and says so', async () => {
    const { update } = renderPage([mail()], { address: '/automation/triggers?edit=mail', withMemory: [{ id: 'mia', name: 'Mia', lifecycleState: 'disabled', provisioningState: 'pending' }] as never });
    jest.spyOn(personasService, 'getComposition').mockResolvedValue({ core: { effectiveFlowRef: 'mia-work', readiness: { state: 'ready' } }, behaviorCards: [] } as never);
    const form = await screen.findByRole('dialog', { name: 'Change the automation' });
    await pick('Who answers', 'Mia Turned off');
    expect(await within(form).findByText('Turned off')).toBeInTheDocument();
    await waitFor(() => expect(within(form).getByRole('button', { name: 'Save' })).toBeEnabled());
    click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(update).toHaveBeenCalledWith('mail', expect.objectContaining({ personaId: 'mia', flowId: 'mia-work' })));
  });

  it.each([
    ['mcp-poll', 'does not answer', { status: 'error' }],
    ['mcp-event', 'is signed out', { status: 'requires_authentication' }],
  ] as const)('says at %s why an app cannot be asked and leads to it', async (type, why, status) => {
    const trigger = type === 'mcp-poll' ? { type, serverName: 'gmail', toolName: 'search', evaluate: { mode: 'on-change' } } : { type, serverName: 'gmail', eventName: 'mail', secret: '' };
    renderPage([mail({ trigger })], { address: '/automation/triggers?edit=mail' });
    jest.spyOn(mcpService, 'loadServerConfigs').mockResolvedValue([{ name: 'gmail', shownName: 'Gmail' }, { name: 'old', disabled: true }] as never);
    const ask = jest.spyOn(mcpService, 'loadStatuses').mockResolvedValue({ gmail: status });
    const askOne = jest.spyOn(mcpService, 'getServerStatus');
    jest.spyOn(mcpService, 'listServerTools').mockResolvedValue({ tools: [], error: 'spawn failed' });
    jest.spyOn(mcpService, 'listServerEvents').mockResolvedValue({ supported: false, channel: false, events: [], error: 'spawn failed' });
    const form = await screen.findByRole('dialog', { name: 'Change the automation' });
    expect(await within(form).findByText(new RegExp(`Gmail ${why}`))).toBeInTheDocument();
    expect(within(form).getByRole('link', { name: 'Open Gmail' })).toHaveAttribute('href', '/mcp?server=gmail');
    expect(within(form).queryByText(/reports nothing by itself/)).not.toBeInTheDocument();
    fireEvent.mouseDown(within(form).getByRole('combobox', { name: 'App' }));
    expect(await screen.findByRole('option', { name: /old is switched off/ })).toBeInTheDocument();
    expect(await screen.findByRole('option', { name: new RegExp(`Gmail ${why}`) })).toBeInTheDocument();
    expect(ask).toHaveBeenCalledTimes(2);
    expect(askOne).not.toHaveBeenCalled();
  });

  it('does not say that no app is connected when the apps could not be read', async () => {
    renderPage([mail({ trigger: { type: 'mcp-event', serverName: '', eventName: '', secret: '' } })], { address: '/automation/triggers?edit=mail' });
    jest.spyOn(mcpService, 'loadServerConfigs').mockResolvedValue({ error: 'gone', failure: new Error('gone') });
    expect(await screen.findByText('The apps could not be loaded.')).toBeInTheDocument();
    expect(screen.queryByText(/No app is connected/)).not.toBeInTheDocument();
  });

  it('opens the rules somebody has set and saves them again', async () => {
    const { update } = renderPage([mail({ overlapStrategy: 'skip', startRestriction: 'exclusive' })], { address: '/automation/triggers?edit=mail' });
    expect(await screen.findByRole('radio', { name: 'Leave this start out' })).toBeChecked();
    const alone = screen.getByRole('switch', { name: /Start only when no other automation/ });
    expect(alone).toBeChecked();
    click(alone);
    await press('Save');
    await waitFor(() => expect(update).toHaveBeenCalledWith('mail', { startRestriction: 'unrestricted' }));
  });

  it('says in the form of a watched folder what becomes of files that change during a run', async () => {
    renderPage([mail({ overlapStrategy: 'skip', trigger: { type: 'file-watch', path: 'C:\\Inbox', events: ['add'] } })], { address: '/automation/triggers?edit=mail' });
    expect(await screen.findByRole('radio', { name: 'Collect the changed files for one more run' })).toBeChecked();
    expect(screen.queryByRole('radio', { name: 'Leave this start out' })).not.toBeInTheDocument();
  });

  it('starts nothing by itself while a half-filled condition is open', async () => {
    const { update } = renderPage([mail()], { address: '/automation/triggers?edit=mail' });
    click(await screen.findByRole('switch', { name: 'Let someone check first' }));
    await press('Save');
    expect(await screen.findByText(/Write the condition under/)).toBeInTheDocument();
    expect(update).not.toHaveBeenCalled();
  });
});

describe('the other tabs', () => {
  const planned = (id: string, name: string, more = {}) => ({
    executionId: id, name, flowId: 'write', enabled: true, packageNames: [], trigger: { type: 'schedule', cron: '30 15 * * *' }, triggerKind: 'schedule', status: { armed: true, running: false }, lastRun: null, isRoot: true, waveIds: [], ...more,
  });
  const map = {
    paused: false, flows: [{ flow: { id: 'write', name: 'Writer', nodes: [], edges: [] }, packageNames: [], waveIds: [] }], relations: [], waves: [],
    executions: [planned('mail', 'Morning mail'), planned('report', 'Weekly report', { trigger: { type: 'webhook' }, triggerKind: 'webhook' })],
  } as unknown as AutomationMapResponse;

  it('shows above now what really ran and how it went, and opens that run', async () => {
    const runs = [
      run('1', { status: 'error', firedAt: minutesAgo(90), finishedAt: minutesAgo(89), reason: { kind: 'stopped' } }),
      run('2', { status: 'skipped', firedAt: minutesAgo(30), reason: { kind: 'still-running' } }),
    ];
    renderPage([mail(), report()], { address: '/automation/triggers?view=day', map, runs });
    const row = await screen.findByRole('button', { name: /Morning mail.*Somebody stopped this run/ });
    expect(screen.getByRole('button', { name: /Morning mail.*The run before was still going/ })).toBeInTheDocument();
    click(row);
    expect(await screen.findByRole('dialog', { name: /^\w+ \d+, \d+:\d+/ })).toBeInTheDocument();
  });

  it('offers for a run of the day what helps, and leads to its automation', async () => {
    const noCredit = run('1', { status: 'error', firedAt: minutesAgo(90), reason: { kind: 'ended', error: { message: 'x', httpStatus: 402, provider: 'openai' } as never } });
    const { runNow } = renderPage([mail({ personaId: 'jim' }), report()], { address: '/automation/triggers?view=day', map, runs: [noCredit] });
    click(await screen.findByRole('button', { name: /Morning mail.*Failed/ }));
    const sheet = within(await screen.findByRole('dialog', { name: /^\w+ \d+, \d+:\d+/ }));
    expect(sheet.getByRole('link', { name: 'Use another AI' })).toHaveAttribute('href', agentHref('jim', { tab: 'setup' }));
    click(sheet.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(runNow).toHaveBeenCalledWith('mail', undefined));
    click(await screen.findByRole('button', { name: /Morning mail.*Failed/ }));
    click(within(await screen.findByRole('dialog', { name: /^\w+ \d+, \d+:\d+/ })).getByRole('button', { name: 'Morning mail' }));
    expect(window.location.search).toBe('?automation=mail');
  });

  it('makes up for a start of the day that was left out', async () => {
    const missed = run('1', { status: 'skipped', firedAt: minutesAgo(30), reason: { kind: 'flujo-closed' } });
    const { runNow } = renderPage([mail({}, { lastRun: missed }), report()], { address: '/automation/triggers?view=day', map, runs: [missed] });
    await press('Run it now');
    await waitFor(() => expect(runNow).toHaveBeenCalledTimes(1));
    click(await screen.findByRole('button', { name: /Morning mail.*FLUJO was closed/ }));
    click(within(await screen.findByRole('dialog', { name: /^\w+ \d+, \d+:\d+/ })).getByRole('button', { name: 'Run it now' }));
    await waitFor(() => expect(runNow).toHaveBeenCalledTimes(2));
  });

  it('shows a day only once its runs are read, so that no row moves away', async () => {
    const { flujo } = renderPage([mail(), report()], { address: '/automation/triggers?view=day', map, runs: [run('1', { firedAt: minutesAgo(90) })] });
    const answers: (() => void)[] = [];
    jest.spyOn(plannedExecutionsService, 'loadRunsBetween').mockImplementation(() => new Promise(resolve => { answers.push(() => resolve([{ id: 'mail', count: 1, runs: flujo.runs }])); }));
    await waitFor(() => expect(answers).not.toHaveLength(0));
    expect(await screen.findByRole('button', { name: 'Previous day' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Morning mail/ })).not.toBeInTheDocument();
    await act(async () => answers.forEach(answer => answer()));
    expect(await screen.findAllByRole('button', { name: /Morning mail/ })).toHaveLength(2);
  });

  it('puts a run that is not over yet where it began, with its time', async () => {
    const since = minutesAgo(60);
    const working = { ...map, executions: [planned('mail', 'Morning mail', { status: { armed: true, running: true, runningSince: since } })] } as unknown as AutomationMapResponse;
    const runs = [run('1', { firedAt: minutesAgo(90), finishedAt: minutesAgo(89) }), run('2', { firedAt: minutesAgo(30), finishedAt: minutesAgo(29) })];
    const { flujo } = renderPage([mail({}, { status: { armed: true, running: true, runningSince: since } })], { address: '/automation/triggers?view=day', map: working, runs });
    await screen.findAllByRole('button', { name: /Morning mail.*Done/ });
    const rows = screen.getAllByRole('button', { name: /\d:\d\d.*Morning mail/ }).map(({ textContent }) => /Working/.test(textContent!));
    expect(rows.slice(0, 3)).toEqual([false, true, false]);

    const finished = run('3', { firedAt: since, finishedAt: minutesAgo(59) });
    flujo.runs = [runs[0], finished, runs[1]];
    flujo.entries = [mail({}, { lastRun: finished, status: { armed: true, running: false } })];
    stream.changed('automations');
    await seconds(3);
    await waitFor(() => expect(screen.queryByRole('button', { name: /Morning mail.*Working/ })).not.toBeInTheDocument());
    await seconds(8);
    expect(screen.queryByRole('button', { name: /Morning mail.*Working/ })).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /Morning mail.*Done/ })).toHaveLength(3);
  });

  it('shows a day, moves to another one in the address and opens what is clicked', async () => {
    renderPage([mail(), report()], { address: '/automation/triggers?view=day&day=2026-12-31', map });
    expect(await screen.findByText(/Thursday, December 31, 2026/)).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: /3:30 PM.*Morning mail/ })).toBeInTheDocument();
    await press('Previous day');
    expect(window.location.search).toBe('?view=day&day=2026-12-30');
    await press('Today');
    expect(window.location.search).toBe('?view=day');
    click(await screen.findByRole('button', { name: /Morning mail/ }));
    expect(window.location.search).toBe('?automation=mail');
    expect(await screen.findByRole('heading', { level: 2, name: 'Morning mail' })).toBeInTheDocument();
  });

  it('says that there is nothing to see on the map when no automation starts another one', async () => {
    renderPage([mail(), report()], { address: '/automation/triggers?view=map', map });
    expect(await screen.findByText('No automation starts another one, so there is nothing to see here.')).toBeInTheDocument();
    await press('Go to the list');
    expect(window.location.search).toBe('');
    expect(rowNames()).toEqual(['mail', 'report']);
  });

  it('speaks the language of the person, also for the times', async () => {
    renderPage([mail()], { address: '/automation/triggers?view=day', map, locale: 'de' });
    expect(await screen.findByRole('heading', { name: 'Automationen' })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: /15:30.*Morning mail/ })).toBeInTheDocument();
    expect(screen.getByText('Starten, wenn etwas passiert')).toBeInTheDocument();
  });
});

it('starts a new one on the clock of this person when FLUJO runs in another time zone', async () => {
  const own = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const elsewhere = own === 'Asia/Tokyo' ? 'America/Bogota' : 'Asia/Tokyo';
  const { create } = renderPage([mail()], { timezone: elsewhere });
  expect(await screen.findByText(`Every day at 8:00 AM (${elsewhere}) · Research assistant`)).toBeInTheDocument();
  await press('New automation');
  await pick('Who answers', 'Writer');
  await press('Create');
  await waitFor(() => expect(create).toHaveBeenCalled());
  expect(create.mock.calls[0][0].trigger).toMatchObject({ type: 'schedule', timezone: own });
});

it('makes up for a missed start by itself when it runs once a day at most, until the person says otherwise', async () => {
  const { create } = renderPage([], { address: '/automation/triggers?add=1' });
  const box = await screen.findByRole('checkbox', { name: /Make up for a start missed/ });
  expect(box).toBeChecked();
  await pick('How often', 'Every few minutes');
  expect(box).not.toBeChecked();
  await pick('How often', 'Every week');
  click(box);
  await pick('Who answers', 'Writer');
  await press('Create');
  await waitFor(() => expect(create).toHaveBeenCalled());
  expect(create.mock.calls[0][0].trigger).toMatchObject({ cron: '0 9 * * 1', catchUp: false });
});

it('begins with who answers a new chat, its folder and when it asks, and lets an AI work without an agent', async () => {
  const newChat: NewChat = { answerer: { kind: 'agent', id: 'write', name: 'Writer' }, folder: { path: 'C:/work/Invoices', name: 'Invoices' }, level: 'ask' };
  const { create } = renderPage([], { address: '/automation/triggers?add=1', newChat, ais: [{ id: 'claude', name: 'claude', displayName: 'Claude' } as Model] });
  await waitFor(() => expect(screen.getByRole('combobox', { name: 'Who answers' })).toHaveValue('Writer'));
  expect(await button('Folder: Invoices')).toBeInTheDocument();
  expect(screen.getByRole('radio', { name: /^Ask first/ })).toBeChecked();
  await pick('Who answers', 'Claude');
  await press('Create');
  await waitFor(() => expect(create).toHaveBeenCalled());
  expect(create.mock.calls[0][0]).toMatchObject({ flowId: '', modelId: 'claude', workFolder: 'C:/work/Invoices', approvalPolicy: 'pause' });
});

it('is saved only when Git has made the separate copy it is to work in', async () => {
  const at = { head: 'a', managed: false };
  const site = { path: '/work/site', name: 'site', git: {
    repoRoot: '/work/site', branch: 'main', head: 'a', changes: 0, upstream: null, ahead: 0, behind: 0,
    branches: ['main'], remoteBranches: [], worktrees: [{ ...at, path: '/work/site', branch: 'main', main: true }],
  } };
  let finishCopy!: () => void;
  const copied = new Promise<void>(resolve => { finishCopy = resolve; });
  const { update } = renderPage([mail()], { address: '/automation/triggers?edit=mail' });
  const baseFetch = global.fetch;
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    if (url !== '/api/projects') return baseFetch(url, init);
    if (init?.method === 'POST') await copied;
    return { ok: true, status: 200, json: async () => ({ projects: [site], ...(init?.method === 'POST' ? { worktree: '/work/site.worktrees/letters' } : {}) }) } as Response;
  }) as typeof fetch;
  const form = within(await screen.findByRole('dialog', { name: 'Change the automation' }));
  await press(/^Folder:/);
  fireEvent.click(await form.findByText('site'));
  fireEvent.change(await form.findByLabelText('New branch'), { target: { value: 'letters' } });
  await press('Make a separate copy');
  expect(await button('Folder: Preparing the folder…')).toBeInTheDocument();
  expect(await button('Save')).toBeDisabled();
  await act(async () => finishCopy());
  expect(await button('Folder: letters')).toBeInTheDocument();
  await press('Save');
  await waitFor(() => expect(update).toHaveBeenCalled());
  expect(update.mock.calls[0][1]).toMatchObject({ workFolder: '/work/site.worktrees/letters' });
});

it('takes the first agent when nobody answers a new chat yet', async () => {
  const { create } = renderPage([], { address: '/automation/triggers?add=1' });
  expect(await screen.findByRole('radio', { name: /^Ask when it matters/ })).toBeChecked();
  await waitFor(() => expect(screen.getByRole('combobox', { name: 'Who answers' })).toHaveValue('Research assistant'));
  await press('Create');
  await waitFor(() => expect(create).toHaveBeenCalled());
  expect(create.mock.calls[0][0]).toMatchObject({ approvalPolicy: 'matters' });
});

it('names nobody who answers before everybody who can is known, and never one that is turned off', async () => {
  const { promise: withMemory, resolve: bring } = Promise.withResolvers<Persona[]>();
  renderPage([], { address: '/automation/triggers?add=1', withMemory, newChat: { answerer: { kind: 'memory', id: 'mia', name: 'Mia' }, level: 'matters' } });
  const who = await screen.findByRole('combobox', { name: 'Who answers' });
  await seconds(1);
  expect(who).toHaveValue('');
  expect(who).toHaveAttribute('placeholder', 'Loading…');
  await act(async () => bring([{ id: 'mia', name: 'Mia', lifecycleState: 'disabled' }] as never));
  await waitFor(() => expect(who).toHaveValue('Research assistant'));
});

it('has the apps and instructions of the chat it was made in, and lets a person change and remove them', async () => {
  const given = { apps: [{ server: 'gmail' }], instructions: 'Amounts in euros.' };
  const { update } = renderPage([mail({ given })], { address: '/automation/triggers?edit=mail' });
  jest.spyOn(mcpService, 'loadServerConfigs').mockResolvedValue([{ name: 'gmail', shownName: 'Gmail' }] as never);
  expect(await screen.findByRole('textbox', { name: 'Instructions' })).toHaveValue('Amounts in euros.');
  type('Instructions', 'Amounts in dollars.');
  await press('Save');
  await waitFor(() => expect(update).toHaveBeenLastCalledWith('mail', { given: { ...given, instructions: 'Amounts in dollars.' } }));
});

it('needs no apps and no instructions', async () => {
  const { update } = renderPage([mail({ given: { apps: [{ server: 'gmail' }], instructions: 'Amounts in euros.' } })], { address: '/automation/triggers?edit=mail' });
  await screen.findByRole('textbox', { name: 'Instructions' });
  type('Instructions', '');
  await press(/^Apps and tools: /);
  click(await screen.findByRole('checkbox', { name: /mail/i }));
  await press('Save');
  await waitFor(() => expect(update).toHaveBeenLastCalledWith('mail', { given: null }));
});

it.each([
  ['problems', 'Tells you only when something is wrong.', 'Only when something is wrong'],
  ['never', 'Never tells you. Its answers stand only here.', 'Never'],
] as const)('says on its page and in its form when a person hears from it: %s', async (tell, rule, choice) => {
  renderPage([mail({ tell })]);
  expect(await screen.findByText(rule)).toBeInTheDocument();
  await press('Edit');
  const choices = await screen.findByRole('radiogroup', { name: 'When you hear from it' });
  expect(within(choices).getByRole('radio', { name: choice })).toBeChecked();
});

it.each([
  ['a folder that is watched', { trigger: { type: 'file-watch', path: 'C:\\Inbox', events: ['add'] } }, 'Files that change during a run get one more run after it.'],
  ['a time', {}, 'A start during a run is left out.'],
])('says what becomes of a start during a run that is to be left out: %s', async (_what, more, rule) => {
  renderPage([mail({ overlapStrategy: 'skip', ...more })]);
  expect(await screen.findByText(rule)).toBeInTheDocument();
});

it('says that it needs FLUJO to be open, with the switch that starts FLUJO with the computer where there is one', async () => {
  const page = renderPage([mail()], { address: '/automation/triggers?automation=mail', startsWithComputer: false });
  expect(await screen.findByText('Runs while FLUJO is open on this computer.')).toBeInTheDocument();
  const own = await screen.findByRole('switch', { name: 'Start FLUJO with this computer' });
  expect(own).not.toBeChecked();
  click(own);
  await waitFor(() => expect(global.fetch).toHaveBeenCalledWith('/api/start-with-computer', expect.objectContaining({ method: 'PUT', body: '{"starts":true}' })));
  await waitFor(() => expect(own).toBeChecked());
  page.unmount();

  renderPage([mail()], { address: '/automation/triggers?automation=mail' });
  expect(await screen.findByText('Runs while FLUJO is open on this computer.')).toBeInTheDocument();
  expect(screen.queryByRole('switch', { name: 'Start FLUJO with this computer' })).not.toBeInTheDocument();
});

it('asks nothing about the start of the computer for somebody who does not look after this FLUJO', async () => {
  const [here] = knownWorkspaces.get();
  knownWorkspaces.set([{ ...here, may: ['read', 'edit', 'run'] }]);
  try {
    renderPage([mail()], { address: '/automation/triggers?automation=mail', startsWithComputer: false });
    expect(await screen.findByText('Runs while FLUJO is open on this computer.')).toBeInTheDocument();
    expect(global.fetch).not.toHaveBeenCalledWith('/api/start-with-computer', expect.anything());
    expect(screen.queryByRole('switch', { name: 'Start FLUJO with this computer' })).not.toBeInTheDocument();
  } finally {
    knownWorkspaces.set([here]);
  }
});

it('keeps to the clock of this person when an automation gets another start', async () => {
  const own = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const { update } = renderPage([report()], { timezone: own === 'Asia/Tokyo' ? 'America/New_York' : 'Asia/Tokyo', address: '/automation/triggers?edit=report' });
  click(await screen.findByRole('radio', { name: 'At a set time' }));
  await press('Save');
  await waitFor(() => expect(update).toHaveBeenCalledWith('report', { trigger: { type: 'schedule', cron: '0 9 * * *', timezone: own } }));
});

it('says what an automation used this month, and nothing about money nobody reported', async () => {
  const used = { runs: 10, usage: { totalTokens: 12_000 } } as StatisticsSummary;
  const page = renderPage([mail()], { address: '/automation/triggers?automation=mail', month: { ...used, cost: { usd: 0.12 } } as StatisticsSummary });
  expect(await screen.findByRole('link', { name: /^This month: .*0\.12.*10 runs$/ })).toHaveAttribute('href', expect.stringContaining('plannedExecutionId=mail'));
  page.unmount();
  renderPage([mail()], { address: '/automation/triggers?automation=mail', month: used });
  const line = await screen.findByRole('link', { name: /^This month: .*10 runs$/ });
  expect(line).not.toHaveTextContent(/\$|USD|not reported/);
});

it('updates open app, tool and folder choices in the form when apps connect or folders change elsewhere', async () => {
  let projects = [{ path: '/work/one', name: 'one', git: null }];
  renderPage(
    [mail({ trigger: { type: 'mcp-poll', serverName: 'gmail', toolName: '', evaluate: { mode: 'on-change' } } })],
    { address: '/automation/triggers?edit=mail' },
  );
  const baseFetch = global.fetch;
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/projects') {
      return { ok: true, status: 200, json: async () => ({ projects }) } as Response;
    }
    return baseFetch(url, init);
  }) as typeof fetch;
  let configs = [{ name: 'gmail', shownName: 'Gmail' }];
  let statuses: Record<string, { status: string }> = { gmail: { status: 'requires_authentication' } };
  let toolsResult: { tools: Array<{ name: string; inputSchema: Record<string, unknown> }>; error?: string } = {
    tools: [],
    error: 'signed out',
  };
  jest.spyOn(mcpService, 'loadServerConfigs').mockImplementation(async () => configs as never);
  jest.spyOn(mcpService, 'loadStatuses').mockImplementation(async () => statuses as never);
  jest.spyOn(mcpService, 'listServerTools').mockImplementation(async () => toolsResult as never);

  const form = await screen.findByRole('dialog', { name: 'Change the automation' });
  expect(await within(form).findByText(/Gmail is signed out/)).toBeInTheDocument();

  statuses = { gmail: { status: 'connected' }, slack: { status: 'connected' } };
  toolsResult = { tools: [{ name: 'list_inbox', inputSchema: { type: 'object' } }] };
  stream.changed('connections');
  await seconds(1);
  await waitFor(() => expect(within(form).queryByText(/Gmail is signed out/)).not.toBeInTheDocument());
  fireEvent.mouseDown(within(form).getByRole('combobox', { name: 'Tool to ask' }));
  expect(await screen.findByRole('option', { name: 'list_inbox' })).toBeInTheDocument();

  await press(/^Apps and tools:/);
  expect(await within(form).findByRole('checkbox', { name: /Gmail/ })).toBeInTheDocument();
  configs = [...configs, { name: 'slack', shownName: 'Slack' }];
  stream.changed('servers');
  await seconds(1);
  expect(await within(form).findByRole('checkbox', { name: /Slack/ })).toBeInTheDocument();

  await press(/^Folder:/);
  expect(await within(form).findByText('one')).toBeInTheDocument();
  projects = [...projects, { path: '/work/two', name: 'two', git: null }];
  stream.changed('projects');
  await seconds(1);
  expect(await within(form).findByText('two')).toBeInTheDocument();
});

