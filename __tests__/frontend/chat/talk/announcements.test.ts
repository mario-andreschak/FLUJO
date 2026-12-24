import { createAnnouncements } from '@/frontend/chat/talk/announcements';

const said = (at: number, text: string, isFinished = false) => ({ id: `${at}`, at, text, isFinished });

function listener() {
  const { take, ...rest } = createAnnouncements();
  return { ...rest, take: (messages: Parameters<typeof take>[0], endedAt = 0) => take(messages, endedAt) };
}

describe('what a screen reader reads out', () => {
  it('is new text only, in finished sentences, each once', () => {
    const { take, next, hasNews } = listener();
    take([said(1, 'Old answer.', true)]);
    expect(hasNews()).toBe(false);
    take([said(1, 'Old answer.', true), said(2, 'I look at the build. Then I')]);
    expect(next()).toBe('I look at the build.');
    take([said(1, 'Old answer.', true), said(2, 'I look at the build. Then I change')]);
    expect(next()).toBe('');
    take([said(1, 'Old answer.', true), said(2, 'I look at the build. Then I change it! And')]);
    expect(next()).toBe('Then I change it!');
    take([said(1, 'Old answer.', true), said(2, 'I look at the build. Then I change it! And done', true)]);
    expect(next()).toBe('And done');
    expect(hasNews()).toBe(false);
  });

  it('goes on in the middle when the person joins in the middle', () => {
    const { take, next } = listener();
    take([said(1, 'The first sentence. The sec')]);
    take([said(1, 'The first sentence. The second. And')]);
    expect(next()).toBe('ond.');
  });

  it('leaves out the signs of Markdown', () => {
    const { take, next } = listener();
    take([]);
    take([said(1, '## Found\n\n- **One** of [them](https://example.com).\n- `two_`\n\n| a | b |\n| --- | --- |\n| 1 | 2 |', true)]);
    expect(next()).toBe('Found One of them. two a b 1 2');
  });

  it('reads several finished messages in one go', () => {
    const { take, next } = listener();
    take([]);
    take([said(1, 'One.', true), said(2, 'Two.', true)]);
    expect(next()).toBe('One. Two.');
  });

  it('never is an older message that was loaded later', () => {
    const { take, next, hasNews } = listener();
    take([], 5);
    take([said(3, 'Old.', true)], 5);
    expect(hasNews()).toBe(false);
    take([said(1, 'Older.', true), said(3, 'Old.', true), said(6, 'New.', true)], 6);
    expect(next()).toBe('New.');
  });

  it('is nothing while the end of the talk is not loaded, and nothing of what was there when the person comes back to it', () => {
    const { take, next, hasNews } = listener();
    take([said(1, 'One.', true)]);
    take(undefined, 1);
    take([said(5, 'Five.', true), said(6, 'Six. And')], 5);
    expect(hasNews()).toBe(false);
    take([said(5, 'Five.', true), said(6, 'Six. And more.', true)], 6);
    expect(next()).toBe('more.');
  });
});
