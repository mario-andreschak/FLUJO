import { AgentDocument, AgentGone, AgentRefused, type SaveEdit } from '@/frontend/components/Agents/page/agentDocument';
import { changeStep, withValues } from '@/frontend/components/Agents/steps/stepEdits';
import { mergeFlows } from '@/shared/utils/mergeFlows';
import type { Flow } from '@/shared/types/flow';
import { simpleAgent, step } from './testAgent';

const text = (id: string, promptTemplate: string) => (agent: Flow) => changeStep(agent, id, data => withValues(data, { promptTemplate }));
const textOf = (agent: Flow, id: string) => agent.nodes.find(node => node.id === id)?.data.properties?.promptTemplate;

const always = () => true;

/** A server that keeps what is saved and lets others change it meanwhile. */
function server(first: Flow) {
  let stored = first;
  const save = jest.fn<Promise<Flow>, Parameters<SaveEdit>>(async (base, mine) => {
    stored = { ...mergeFlows(base, mine, stored).flow, updatedAt: (stored.updatedAt ?? 0) + 1 };
    return stored;
  });
  return { save, get stored() { return stored; }, byOthers: (edit: (agent: Flow) => Flow) => { stored = { ...edit(stored), updatedAt: (stored.updatedAt ?? 0) + 1 }; return stored; } };
}

const first = simpleAgent(step('look', 'process', { promptTemplate: 'a' }), step('write', 'process', { promptTemplate: 'b' }));

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

describe('An agent while a person works on it', () => {
  it('shows a change at once and saves by itself after a pause, several letters in one go', async () => {
    const { save } = server(first);
    const document = new AgentDocument(first, save, always);
    document.change(text('look', 'al'), 'look');
    document.change(text('look', 'all'), 'look');
    expect(textOf(document.getState().agent, 'look')).toBe('all');
    expect(document.getState().saving).toBe('saving');
    await jest.advanceTimersByTimeAsync(1_000);
    expect(save).toHaveBeenCalledTimes(1);
    expect(document.getState().saving).toBe('saved');
  });

  it('undoes and brings back, with letters typed one after the other as one change', () => {
    const document = new AgentDocument(first, server(first).save, always);
    document.change(text('look', 'al'), 'look');
    document.change(text('look', 'all'), 'look');
    document.change(text('write', 'c'), 'write');
    document.undo();
    expect(textOf(document.getState().agent, 'write')).toBe('b');
    document.undo();
    expect(textOf(document.getState().agent, 'look')).toBe('a');
    expect(document.getState()).toMatchObject({ canUndo: false, canRedo: true });
    document.redo();
    expect(textOf(document.getState().agent, 'look')).toBe('all');
  });

  it('takes back one earlier change and keeps what came after it', () => {
    const document = new AgentDocument(first, server(first).save, always);
    const takeBack = document.change(text('look', 'mine'));
    document.change(text('write', 'later'));
    takeBack?.();
    expect([textOf(document.getState().agent, 'look'), textOf(document.getState().agent, 'write')]).toEqual(['a', 'later']);
    takeBack?.();
    document.undo();
    expect(textOf(document.getState().agent, 'write')).toBe('b');
  });

  it('changes nothing for somebody who may only look, and still saves what they typed before', async () => {
    const { save } = server(first);
    let mayChange = true;
    const document = new AgentDocument(first, save, () => mayChange);
    const takeBack = document.change(text('look', 'typed in time'));
    mayChange = false;
    document.change(text('write', 'too late'));
    document.replace(() => ({ ...first, nodes: [] }));
    document.undo();
    document.redo();
    takeBack?.();
    await jest.advanceTimersByTimeAsync(1_000);
    expect([textOf(document.getState().agent, 'look'), textOf(document.getState().agent, 'write')]).toEqual(['typed in time', 'b']);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('takes in what others saved while its own change was on the way', async () => {
    let answer: (saved: Flow) => void = () => undefined;
    const document = new AgentDocument(first, () => new Promise(resolve => { answer = resolve; }), always);
    document.change(text('look', 'mine'));
    const saving = document.flush();
    const mine = document.getState().agent;
    document.learn({ ...text('write', 'theirs')(mine), updatedAt: 2 });
    answer({ ...mine, updatedAt: 1 });
    await saving;
    await Promise.resolve();
    expect([textOf(document.getState().agent, 'look'), textOf(document.getState().agent, 'write')]).toEqual(['mine', 'theirs']);
  });

  it('undoes only what this person did, not what somebody else saved meanwhile', () => {
    const { save, byOthers } = server(first);
    const document = new AgentDocument(first, save, always);
    document.change(text('look', 'mine'));
    document.learn(byOthers(text('write', 'theirs')));
    document.undo();
    expect([textOf(document.getState().agent, 'look'), textOf(document.getState().agent, 'write')]).toEqual(['a', 'theirs']);
  });

  it('keeps both when two people change different steps', async () => {
    const all = server(first);
    const document = new AgentDocument(first, all.save, always);
    all.byOthers(text('write', 'theirs'));
    document.change(text('look', 'mine'));
    await document.flush();
    expect([textOf(all.stored, 'look'), textOf(all.stored, 'write')]).toEqual(['mine', 'theirs']);
    expect(textOf(document.getState().agent, 'write')).toBe('theirs');
  });

  it('keeps what is typed while it saves, and saves that too', async () => {
    const { save } = server(first);
    const document = new AgentDocument(first, save, always);
    document.change(text('look', 'one'));
    const saving = document.flush();
    document.change(text('look', 'one two'));
    await saving;
    expect(textOf(document.getState().agent, 'look')).toBe('one two');
    expect(document.getState().saving).toBe('saving');
    await jest.advanceTimersByTimeAsync(1_000);
    expect(textOf(document.getState().agent, 'look')).toBe('one two');
    expect(document.getState().saving).toBe('saved');
  });

  it('keeps trying when the server does not answer', async () => {
    const { save } = server(first);
    save.mockRejectedValueOnce(new Error('offline'));
    const document = new AgentDocument(first, save, always);
    document.change(text('look', 'mine'));
    await document.flush();
    expect(document.getState()).toMatchObject({ saving: 'not-saved', refused: undefined, isGone: false });
    await jest.advanceTimersByTimeAsync(6_000);
    expect(document.getState().saving).toBe('saved');
  });

  it('says why the server does not take it, and tries again with the next change', async () => {
    const { save } = server(first);
    save.mockRejectedValueOnce(new AgentRefused(new Error('Two steps have the same id.')));
    const document = new AgentDocument(first, save, always);
    document.change(text('look', 'mine'));
    await document.flush();
    await jest.advanceTimersByTimeAsync(60_000);
    expect(save).toHaveBeenCalledTimes(1);
    expect(document.getState().refused?.message).toBe('Two steps have the same id.');
    document.change(text('look', 'better'));
    await jest.advanceTimersByTimeAsync(1_000);
    expect(document.getState()).toMatchObject({ saving: 'saved', refused: undefined });
  });

  it('saves what was typed before something takes its place, and asks for a version of it until that is saved', async () => {
    const { save } = server(first);
    const document = new AgentDocument(first, save, always);
    document.change(text('look', 'typed'), 'look');
    const undo = document.replace(text('look', 'by an AI'));
    save.mockRejectedValueOnce(new Error('offline'));
    await jest.advanceTimersByTimeAsync(7_000);
    expect(save.mock.calls.map(([, mine, keepsVersion]) => [textOf(mine, 'look'), keepsVersion])).toEqual([['typed', false], ['by an AI', true], ['by an AI', true]]);
    undo?.();
    await jest.advanceTimersByTimeAsync(1_000);
    expect(textOf(save.mock.calls.at(-1)![1], 'look')).toBe('typed');
    expect(save.mock.calls.at(-1)![2]).toBe(false);
  });

  it('knows when somebody deleted the agent, and that it is back', async () => {
    const all = server(first);
    all.save.mockRejectedValueOnce(new AgentGone('gone'));
    const document = new AgentDocument(first, all.save, always);
    document.change(text('look', 'mine'));
    await document.flush();
    expect(document.getState().isGone).toBe(true);
    document.learn(all.byOthers(agent => agent));
    expect(document.getState().isGone).toBe(false);
    expect(textOf(document.getState().agent, 'look')).toBe('mine');
  });

  describe('when somebody else writes in the same place at the same time', () => {
    const place = ['nodes', 'look', 'data', 'properties', 'promptTemplate'];

    it('says what was put aside once the other one counts', async () => {
      const all = server(first);
      const document = new AgentDocument(first, all.save, always);
      document.change(text('look', 'mine'));
      await document.flush();
      const { updatedAt } = all.stored;
      document.learn(all.byOthers(text('look', 'theirs')));
      expect(document.getState().putAside).toEqual([{ place, value: 'mine', savedWith: updatedAt }]);
      expect(textOf(document.getState().agent, 'look')).toBe('theirs');
    });

    it('says nothing about what others change elsewhere, or add to a text', async () => {
      const all = server(first);
      const document = new AgentDocument(first, all.save, always);
      document.change(text('look', 'Mine.'));
      await document.flush();
      document.learn(all.byOthers(text('write', 'theirs')));
      expect(document.getState().putAside).toEqual([]);
    });

    it('lets the server know that it replaces theirs, also when it has seen theirs before', async () => {
      const all = server(first);
      const document = new AgentDocument(first, all.save, always);
      document.change(text('look', 'mine'));
      document.learn(all.byOthers(agent => text('write', 'theirs too')(text('look', 'theirs')(agent))));
      await document.flush();
      const [base, mine] = all.save.mock.calls[0];
      expect([base, mine].map(flow => [textOf(flow, 'look'), textOf(flow, 'write')])).toEqual([['a', 'theirs too'], ['mine', 'theirs too']]);
      expect(document.getState()).toMatchObject({ saving: 'saved', putAside: [] });
      expect(textOf(all.stored, 'look')).toBe('mine');
    });

    it('goes back to theirs when the own change is undone', async () => {
      const all = server(first);
      const document = new AgentDocument(first, all.save, always);
      document.change(text('look', 'mine'));
      document.learn(all.byOthers(text('look', 'theirs')));
      document.undo();
      await document.flush();
      expect(textOf(document.getState().agent, 'look')).toBe('theirs');
      expect(textOf(all.stored, 'look')).toBe('theirs');
      expect(document.getState().saving).toBe('saved');
    });

    it('has every sentence once when the answer to a save got lost', async () => {
      const long = text('look', 'Be kind. Answer briefly.')(first);
      const all = server(long);
      const save = all.save.getMockImplementation()!;
      all.save.mockImplementationOnce(async (...edit) => { await save(...edit); throw new Error('no answer'); });
      const document = new AgentDocument(long, all.save, always);
      document.change(text('look', 'Be kind. Say hello. Answer briefly.'));
      await document.flush();
      document.change(text('look', 'Be kind. Say hello. Answer briefly. Use lists.'));
      await document.flush();
      expect(textOf(all.stored, 'look')).toBe('Be kind. Say hello. Answer briefly. Use lists.');
      expect(document.getState()).toMatchObject({ saving: 'saved', putAside: [] });
    });

    it('keeps the sentences of both', async () => {
      const long = text('look', 'One. Two. Three.')(first);
      const all = server(long);
      const document = new AgentDocument(long, all.save, always);
      document.change(text('look', 'One. Two. Three. Mine.'));
      all.byOthers(text('look', 'Theirs. Two. Three.'));
      await document.flush();
      expect(textOf(all.stored, 'look')).toBe('Theirs. Two. Three. Mine.');
      expect(textOf(document.getState().agent, 'look')).toBe('Theirs. Two. Three. Mine.');
    });
  });
});
