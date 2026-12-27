import { act, render } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { RichText } from '@/frontend/components/ui/RichText';
import { sectionsOf } from '@/frontend/components/ui/textSections';

jest.mock('react-markdown', () => ({ __esModule: true, default: ({ children }: { children: string }) => <p>{children}</p> }));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));

const text = Array.from({ length: 4_000 }, (_, at) => `This is sentence number${at} of a very long answer.`).join('\n\n');

it('shows the end of an enormous text first and keeps the room of what follows', () => {
  const first = document.createElement('div');
  first.innerHTML = renderToStaticMarkup(<RichText text={text} />);
  const boxes = [...first.firstElementChild!.children];

  expect(first.textContent).toContain('number3999 ');
  expect(first.textContent).not.toContain('number0 ');
  expect(boxes).toHaveLength(4);
  expect(first.innerHTML).toContain(`--lines:${sectionsOf(text).slice(0, -3).reduce((sum, { lines }) => sum + lines, 0)}`);
});

it('has the whole text right after that', async () => {
  const { container } = render(<RichText text={text} />);
  await act(async () => undefined);
  expect(container.textContent).toContain('number0 ');
  expect(container.firstElementChild!.children).toHaveLength(sectionsOf(text).length);
});
