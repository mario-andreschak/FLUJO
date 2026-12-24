import { createAnnouncements } from '@/frontend/chat/talk/announcements';

const said = (id: string, text: string, isFinished = false) => ({ id, text, isFinished });

describe('what a screen reader reads out', () => {
  it('is new text only, in finished sentences, each once', () => {
    const { take, next, hasNews } = createAnnouncements();
    take([said('1', 'Old answer.', true)]);
    expect(hasNews()).toBe(false);
    take([said('1', 'Old answer.', true), said('2', 'I look at the build. Then I')]);
    expect(next()).toBe('I look at the build.');
    take([said('1', 'Old answer.', true), said('2', 'I look at the build. Then I change')]);
    expect(next()).toBe('');
    take([said('1', 'Old answer.', true), said('2', 'I look at the build. Then I change it! And')]);
    expect(next()).toBe('Then I change it!');
    take([said('1', 'Old answer.', true), said('2', 'I look at the build. Then I change it! And done', true)]);
    expect(next()).toBe('And done');
    expect(hasNews()).toBe(false);
  });

  it('goes on in the middle when the person joins in the middle', () => {
    const { take, next } = createAnnouncements();
    take([said('1', 'The first sentence. The sec')]);
    take([said('1', 'The first sentence. The second. And')]);
    expect(next()).toBe('ond.');
  });

  it('leaves out the signs of Markdown', () => {
    const { take, next } = createAnnouncements();
    take([]);
    take([said('1', '## Found\n\n- **One** of [them](https://example.com).\n- `two_`\n\n| a | b |\n| --- | --- |\n| 1 | 2 |', true)]);
    expect(next()).toBe('Found One of them. two a b 1 2');
  });

  it('reads several finished messages in one go', () => {
    const { take, next } = createAnnouncements();
    take([]);
    take([said('1', 'One.', true), said('2', 'Two.', true)]);
    expect(next()).toBe('One. Two.');
  });
});
