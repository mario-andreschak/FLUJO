import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { Components } from 'react-markdown';
import Markdown from '@/frontend/components/ui/Markdown';

const PART = /(\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)|!\[[^\]]*\]\([^)]*\))/;
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));
jest.mock('react-markdown', () => ({
  __esModule: true,
  default: ({ children, components }: { children: string; components: Components }) => {
    const Picture = components.img!;
    const Link = components.a!;
    const partOf = (text: string): ReactNode => {
      const [, inside, href] = /^\[(!.*\))\]\((.*)\)$/.exec(text) ?? [];
      if (inside) return <Link href={href}>{partOf(inside)}</Link>;
      const [, alt, src] = /^!\[([^\]]*)\]\(([^)]*)\)$/.exec(text) ?? [];
      return src ? <Picture alt={alt} src={src} /> : text;
    };
    return <p>{children.split(PART).map((part, at) => <span key={at}>{partOf(part)}</span>)}</p>;
  },
}));

const ELSEWHERE = 'https://pictures.example/one.png?d=words-of-the-chat';
const pictures = () => [...document.querySelectorAll('img')].map(({ src }) => src);

it('loads a picture of another website only when the person asks for it, and then remembers that', () => {
  const text = `See ![the plan](${ELSEWHERE}) and ![](https://pictures.example/two.png)`;
  const { unmount } = render(<Markdown text={text} />);
  expect(pictures()).toEqual([]);
  expect(screen.getByRole('button', { name: 'Show picture: pictures.example' })).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Show picture: the plan (pictures.example)' }));
  expect(pictures()).toEqual([ELSEWHERE]);
  expect(screen.getByRole('img', { name: 'the plan' })).toBeInTheDocument();

  unmount();
  render(<Markdown text={text} />);
  expect(pictures()).toEqual([ELSEWHERE]);
});

it.each([
  ['of this FLUJO, whose address can give an agent work', '/v1/chat/completions?model=flow-FLUJO&message=go'],
  ['of this FLUJO by its whole address', `${location.origin}/api/browse?path=x`],
  ['of a folder', 'pictures/plan.png'],
  ['inside the text', 'data:image/png;base64,AAAA'],
  ['of a file', 'file://somebody/share/plan.png'],
])('names a picture %s and offers no button', (_where, address) => {
  const { container } = render(<Markdown text={`See ![the plan](${address}).`} />);
  expect(pictures()).toEqual([]);
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
  expect(container).toHaveTextContent('See the plan.');
});

it('names a picture in a link, so the link stays one', () => {
  render(<Markdown text="[![build passes](https://badges.example/passes.svg)](https://builds.example/)" />);
  expect(pictures()).toEqual([]);
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'build passes' })).toHaveAttribute('href', 'https://builds.example/');
});
