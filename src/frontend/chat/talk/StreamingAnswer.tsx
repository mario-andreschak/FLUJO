"use client";

import { memo } from 'react';
import { ChatMarkdownContent } from '@/frontend/components/Chat/ChatMarkdown';
import { splitStreamingMarkdown } from './streamingBlocks';
import styles from './ReadingColumn.module.css';

function needsMarkdown(text: string): boolean {
  const inlineMarks = ['*', '_', '`', '\\', '[', ']', '<', '>', '|'];
  return inlineMarks.some(mark => text.includes(mark))
    || /(?:^|\n)\s{0,3}(?:#{1,6}\s|>\s?|[-+]\s|\d+[.)]\s|~{3})/.test(text);
}

const MarkdownBlock = memo(function MarkdownBlock({ text }: { text: string }) {
  return needsMarkdown(text)
    ? <ChatMarkdownContent>{text}</ChatMarkdownContent>
    : <p className={styles.plainStreamingBlock}>{text.trimEnd()}</p>;
});

export const StreamingAnswer = memo(function StreamingAnswer({
  text,
  streaming,
}: {
  text: string;
  streaming: boolean;
}) {
  if (!streaming) return <ChatMarkdownContent>{text}</ChatMarkdownContent>;

  const blocks = splitStreamingMarkdown(text);
  return (
    <div>
      {blocks.finished.map((block, index) => (
        <MarkdownBlock key={`${index}:${block}`} text={block} />
      ))}
      {blocks.open && <MarkdownBlock text={blocks.open} />}
    </div>
  );
});
