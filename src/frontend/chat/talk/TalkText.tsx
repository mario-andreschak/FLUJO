'use client';

import { memo, useEffect, useMemo, useState } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { MARKDOWN_LINK_COMPONENTS } from '@/frontend/components/shared/MarkdownLink';
import { useLater } from '@/frontend/hooks/timing';
import { blocksOf, type TextBlock } from './textBlocks';
import styles from './TalkText.module.css';

const plugins = [remarkGfm];
const components: Components = {
  ...MARKDOWN_LINK_COMPONENTS,
  table: ({ children }) => <div className={styles.wide}><table>{children}</table></div>,
};

const pieceOfTable: Components = { ...components, table: ({ children }) => children };
const nextPieceOfTable: Components = { ...pieceOfTable, thead: () => null };

/** A piece brings its items without the list around them. Lists inside its items stay whole. */
const pieceOfList: Components = {
  ...components,
  ul: ({ node, children }) => node?.position?.start.offset ? <ul>{children}</ul> : children,
  ol: ({ node, children, start }) => node?.position?.start.offset ? <ol start={start}>{children}</ol> : children,
};

const Markdown = memo(function Markdown({ text, as = components }: { text: string; as?: Components }) {
  return <ReactMarkdown remarkPlugins={plugins} components={as}>{text}</ReactMarkdown>;
});

const CodePiece = memo(function CodePiece({ text }: { text: string }) {
  return <span>{text}</span>;
});

function Block({ block }: { block: TextBlock }) {
  if (block.kind === 'code') {
    return (
      <pre className={styles.block} data-text-block="" dir="ltr">
        <code>{block.pieces.map((piece, at) => <CodePiece key={at} text={piece} />)}</code>
      </pre>
    );
  }
  const List = block.kind === 'list' && block.start !== undefined ? 'ol' : 'ul';
  return (
    <div className={styles.block} data-text-block="" dir="auto">
      {block.kind === 'markdown' && <Markdown text={block.text} />}
      {block.kind === 'list' && (
        <List start={block.start}>
          {block.pieces.map((piece, at) => <Markdown key={at} text={piece} as={pieceOfList} />)}
        </List>
      )}
      {block.kind === 'table' && (
        <div className={styles.wide}>
          <table>
            {block.pieces.map((piece, at) => <Markdown key={at} text={piece} as={at ? nextPieceOfTable : pieceOfTable} />)}
          </table>
        </div>
      )}
    </div>
  );
}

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
      {blocks.map((block, index) => <Block key={index} block={block} />)}
    </div>
  );
});
