'use client';

import { memo, useEffect, useMemo, useState } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { MARKDOWN_LINK_COMPONENTS } from '@/frontend/components/shared/MarkdownLink';
import { useLater } from '@/frontend/hooks/timing';
import { blocksOf } from './textBlocks';
import styles from './TalkText.module.css';

const plugins = [remarkGfm];
const components: Components = {
  ...MARKDOWN_LINK_COMPONENTS,
  table: ({ children }) => <div className={styles.wide}><table>{children}</table></div>,
};

const MarkdownBlock = memo(function MarkdownBlock({ text }: { text: string }) {
  return (
    <div className={styles.block} dir="auto">
      <ReactMarkdown remarkPlugins={plugins} components={components}>{text}</ReactMarkdown>
    </div>
  );
});

const CodePiece = memo(function CodePiece({ text }: { text: string }) {
  return <span>{text}</span>;
});

/** The newest value, at most once per picture of the screen. */
function useOncePerFrame<Value>(value: Value): Value {
  const [shown, setShown] = useState(value);
  const later = useLater();
  useEffect(() => later(() => setShown(value), 'frame'), [later, value]);
  return shown;
}

/** Markdown, finished or still being written. Blocks that are finished stay as they are. */
export const TalkText = memo(function TalkText({ text }: { text: string }) {
  const shown = useOncePerFrame(text);
  const blocks = useMemo(() => blocksOf(shown), [shown]);
  return (
    <div className={styles.text}>
      {blocks.map((block, index) => block.kind === 'markdown'
        ? <MarkdownBlock key={index} text={block.text} />
        : (
            <pre key={index} className={styles.block} dir="ltr">
              <code>{block.pieces.map((piece, at) => <CodePiece key={at} text={piece} />)}</code>
            </pre>
          ))}
    </div>
  );
});
