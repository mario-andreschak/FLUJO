import { groupSentence, groupSteps } from '@/frontend/chat/talk/stepGroups';
import type { StepGap, TalkStep } from '@/frontend/chat/talk/types';

let count = 0;
const step = (toolName: string, args: object = {}, more: Partial<TalkStep> = {}): TalkStep => {
  count += 1;
  return { id: `s${count}`, toolName, arguments: JSON.stringify(args), startedAt: 0, endedAt: 1, state: 'done', helpers: [], ...more };
};
const read = (path: string, more?: Partial<TalkStep>) => step('read_file', { path }, more);
const sizes = (steps: TalkStep[], gaps?: StepGap[]) => groupSteps(steps, gaps).map(group => [group.at, group.steps.length]);

describe('steps of the same kind that follow each other', () => {
  it('stand together, whichever program did them', () => {
    const steps = [read('a.ts'), step('Read', { file_path: 'b.ts' }), step('edit_file', { path: 'a.ts' }), step('Write', { file_path: 'c.ts' }), read('a.ts')];
    expect(sizes(steps)).toEqual([[0, 2], [2, 2], [4, 1]]);
    expect(groupSentence(steps.slice(0, 2))).toEqual({ key: 'chat.step.many.read', count: 2 });
    expect(groupSentence(steps.slice(2, 4))).toEqual({ key: 'chat.step.many.changed', count: 2 });
  });

  it('stay apart when one failed, still goes on, is a helper, or messages are missing between them', () => {
    expect(sizes([read('a'), read('b', { state: 'failed' }), read('c'), read('d', { state: 'working', endedAt: undefined })]))
      .toEqual([[0, 1], [1, 1], [2, 1], [3, 1]]);
    expect(sizes([step('call_subflow_tester'), step('call_subflow_tester')])).toEqual([[0, 1], [1, 1]]);
    expect(sizes([read('a'), read('b'), read('c')], [{ at: 1, steps: 4, beside: [['said', 'a'], ['b', 'c', 'said']] }])).toEqual([[0, 1], [1, 2]]);
  });

  it('count files and not how often they were read, and say it when it was the same one each time', () => {
    expect(groupSentence([read('a'), read('b'), read('a')])).toEqual({ key: 'chat.step.many.read', count: 2 });
    expect(groupSentence([read('a'), read('a'), read('a')])).toEqual({
      again: { key: 'chat.step.read', values: { target: 'a' } }, count: 3,
    });
  });

  it('stay together over missing messages when a whole page beside them did the same', () => {
    const [a, b, c, d] = ['a', 'b', 'c', 'd'].map(name => read(name, { messageId: name }));
    const other = step('run_command', { command: 'npm test' }, { messageId: 'd' });
    const beside = [['question', 'a'], ['b', 'c']];
    expect(groupSteps([a, b, c, d], [{ at: 1, steps: 4, beside }])).toMatchObject([{ at: 0, steps: [a, b, c, d], gaps: [{ at: 1, steps: 4 }] }]);
    expect(sizes([a, b, c, d, other], [{ at: 1, steps: 4, beside: [['question', 'a'], ['b', 'c', 'd']] }])).toEqual([[0, 1], [1, 3], [4, 1]]);
  });

  it('count files of the same name in different folders apart', () => {
    const pages = ['/work/shop/src/a/page.tsx', '/work/shop/src/b/page.tsx', '/elsewhere/c/page.tsx', '/elsewhere/d/page.tsx'].map(path => read(path));
    expect(groupSentence(pages, '/work/shop')).toEqual({ key: 'chat.step.many.read', count: 4 });
    expect(groupSentence(pages)).toEqual({ key: 'chat.step.many.read', count: 4 });
    expect(groupSentence([pages[0], read('src/a/page.tsx')], '/work/shop')).toEqual({
      again: { key: 'chat.step.read', values: { target: 'src/a/page.tsx' } }, count: 2,
    });
  });

  it('name the file when it was written and then changed, and count nothing they do not know', () => {
    expect(groupSentence([step('Write', { file_path: '/shop/a.ts' }), step('Edit', { file_path: '/shop/a.ts' })])).toEqual({
      again: { key: 'chat.step.changed', values: { target: 'a.ts' } }, count: 2,
    });
    expect(groupSentence([read('a'), step('read_multiple_files', { paths: ['b', 'c'] })])).toEqual({
      again: { key: 'chat.step.readFiles' }, count: 2,
    });
  });

  it('of an app stand together by app, and so do tools that are only called "a tool"', () => {
    const steps = [step('mail__count'), step('mail__send'), step('shop__count'), step('list_flows'), step('list_flows'), step('list_models')];
    expect(sizes(steps)).toEqual([[0, 2], [2, 1], [3, 3]]);
    expect(groupSentence(steps.slice(0, 2))).toEqual({ key: 'chat.step.many.usedInApp', count: 2, app: 'mail' });
    expect(groupSentence(steps.slice(3))).toEqual({ again: { key: 'chat.step.usedTool' }, count: 3 });
  });
});
