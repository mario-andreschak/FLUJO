import { lastLines, LiveToolOutputStore } from '@/frontend/components/Chat/liveToolOutput';

describe('live output of a running tool call', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('collects output per call and keeps one still-running line instead of piling them up', () => {
    const store = new LiveToolOutputStore();
    store.record({ toolCallId: 'a', name: 'run_tool_script › bash.run', message: 'step 1\n' });
    store.record({ toolCallId: 'a', name: 'run_tool_script › bash.run', message: '[command still running: 10s]' });
    store.record({ toolCallId: 'a', name: 'run_tool_script › bash.run', message: '[command still running: 20s]' });
    store.record({ toolCallId: 'b', name: 'other', message: 'unrelated' });
    store.record({ toolCallId: 'a', name: 'run_tool_script › bash.run', message: 'step 2' });

    expect(store.get('a')?.text).toBe('step 1\n[command still running: 20s]\nstep 2');
    expect(store.get('b')?.text).toBe('unrelated');
  });

  it('keeps only the newest output and tells only that call\'s card, at most a few times a second', () => {
    const store = new LiveToolOutputStore();
    const seenA = jest.fn();
    const seenB = jest.fn();
    store.subscribe('a', seenA);
    store.subscribe('b', seenB);

    for (let index = 0; index < 500; index++) store.record({ toolCallId: 'a', name: 'tool', message: `${'x'.repeat(20)} ${index}\n` });

    expect(seenA).not.toHaveBeenCalled();
    jest.advanceTimersByTime(300);
    expect(seenA).toHaveBeenCalledTimes(1);
    expect(seenB).not.toHaveBeenCalled();
    expect(store.get('a')!.text.length).toBeLessThanOrEqual(4_000);
    expect(store.get('a')!.text).toContain('x 499');
    expect(lastLines(store.get('a')!.text, 2)).toBe(`${'x'.repeat(20)} 498\n${'x'.repeat(20)} 499`);
  });

  it('forgets everything when the run\'s stream closes', () => {
    const store = new LiveToolOutputStore();
    const seen = jest.fn();
    store.subscribe('a', seen);
    store.record({ toolCallId: 'a', name: 'tool', message: 'hello' });
    store.clear();
    jest.advanceTimersByTime(300);
    expect(store.get('a')).toBeUndefined();
    expect(seen).toHaveBeenCalled();
  });
});
