/** @jest-environment jsdom */
import React from 'react';
import { render } from '@testing-library/react';

import { ChatMarkdownContent } from '@/frontend/components/Chat/ChatMarkdown';

// `react-markdown` ships ESM this Jest setup does not transform. The stand-in
// hands the chat renderers the children react-markdown builds for a loose
// nested list: "\n" text between list items and between the blocks of an item.
jest.mock('react-markdown', () => ({
  __esModule: true,
  default: ({ components }: { components: Record<string, React.ElementType> }) => {
    const { ul: Ul, ol: Ol, li: Li, p: P, strong: Strong = 'strong', em: Em = 'em' } = components;
    return (
      <Ol>
        {'\n'}
        <Li>{'\n'}<P>Clone the repos.</P>{'\n'}</Li>
        {'\n'}
        <Li>
          {'\n'}
          <P>Change each workflow:</P>
          {'\n'}
          <Ul>
            {'\n'}
            <Li>add the permission;</Li>
            {'\n'}
            <Li><Strong>publish</Strong>{' '}<Em>without</Em> a token.</Li>
            {'\n'}
          </Ul>
          {'\n'}
        </Li>
        {'\n'}
      </Ol>
    );
  },
}));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));

function lineBreakTextNodes(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll('ul, ol, li')).flatMap((element) =>
    Array.from(element.childNodes)
      .filter((node) => node.nodeType === Node.TEXT_NODE && node.textContent?.includes('\n') && node.textContent.trim() === '')
      .map(() => element.tagName),
  );
}

describe('chat markdown lists', () => {
  it('keeps no line-break text between list items, which pre-line would show as empty lines', () => {
    const { container } = render(<ChatMarkdownContent>{'list'}</ChatMarkdownContent>);

    expect(container.querySelectorAll('li')).toHaveLength(4);
    expect(lineBreakTextNodes(container)).toEqual([]);
  });

  it('keeps the spaces between words inside a list item', () => {
    const { container } = render(<ChatMarkdownContent>{'list'}</ChatMarkdownContent>);

    expect(container.querySelectorAll('li')[3].textContent).toBe('publish without a token.');
  });
});
