'use client';

import { createContext, memo, startTransition, useContext, useDeferredValue, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import sumBy from 'lodash/sumBy';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { MARKDOWN_LINK_COMPONENTS } from '@/frontend/components/shared/MarkdownLink';
import { knowsWhatIsNear, whenNear } from '@/frontend/hooks/whenNear';
import { CodeBlock } from './CodeBlock';
import { blocksOf, type TextBlock } from './textBlocks';
import { sectionsOf, type TextSection } from './textSections';
import styles from './RichText.module.css';

const plugins = [remarkGfm];

/** Together they are longer than any window. */
const SECTIONS_AT_ONCE = 3;

const codeIn: NonNullable<Components['pre']> = ({ node, children }) => {
  const [code] = node?.children ?? [];
  if (code?.type !== 'element') return <pre>{children}</pre>;
  const [language] = [code.properties.className ?? []].flat().map(String);
  return (
    <CodeBlock
      language={language?.replace(/^language-/, '') ?? ''}
      pieces={code.children.flatMap(child => child.type === 'text' ? child.value : [])}
    />
  );
};

const components: Components = {
  ...MARKDOWN_LINK_COMPONENTS,
  pre: codeIn,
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

const ShowsPictures = createContext(true);
const pictureInWords: NonNullable<Components['img']> = ({ alt, src }) => alt || String(src ?? '');

const Markdown = memo(function Markdown({ text, as = components }: { text: string; as?: Components }) {
  const showsPictures = useContext(ShowsPictures);
  return <ReactMarkdown remarkPlugins={plugins} components={showsPictures ? as : { ...as, img: pictureInWords }}>{text}</ReactMarkdown>;
});

function Block({ block }: { block: Exclude<TextBlock, { kind: 'code' }> }) {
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

/**
 * One of many stands there as plain text until somebody comes near it. The browser may leave out what is not seen, but
 * counts a guessed height for a moment when that begins. So the one that is being written keeps its real height until
 * it is far away: a talk that is shorter for a moment would look as if the person had scrolled up.
 */
const Section = memo(function Section({ text, lines, isInCode, wholeCode, targets, isOneOfMany, isLast }: TextSection & {
  isOneOfMany: boolean;
  isLast: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [isDrawn, setDrawn] = useState(isLast || !knowsWhatIsNear());
  const [mayBeLeftOut, setMayBeLeftOut] = useState(!isLast);
  useEffect(() => isDrawn && mayBeLeftOut ? undefined : whenNear(box.current!, isNear => {
    if (isNear) startTransition(() => setDrawn(true));
    else setMayBeLeftOut(true);
  }), [isDrawn, mayBeLeftOut]);
  const blocks = useMemo(() => isDrawn ? blocksOf(text, targets) : [], [isDrawn, text, targets]);
  return (
    <div
      ref={box}
      className={[styles.section, isOneOfMany && mayBeLeftOut ? styles.oneOfMany : '', isDrawn ? '' : styles.asWritten].join(' ')}
      style={isOneOfMany ? { containIntrinsicBlockSize: `auto ${lines}lh` } : undefined}
      dir={isDrawn ? undefined : 'auto'}
    >
      {isDrawn ? blocks.map((block, at) => block.kind === 'code' ? (
        <CodeBlock
          key={at}
          pieces={block.pieces}
          language={block.language}
          whole={at === blocks.length - 1 ? wholeCode : undefined}
          isInCode={at === 0 && isInCode}
        />
      ) : <Block key={at} block={block} />) : text}
    </div>
  );
});

/**
 * Markdown, finished or still being written, of any length. Blocks that are finished stay as they are, and of a long
 * text only what is near the window is read and drawn. Its end is there at once, the rest follows between two frames.
 * Without `pictures` nothing is loaded from the addresses in the text: a picture is named by its words.
 */
export const RichText = memo(function RichText({ text, pictures = true }: { text: string; pictures?: boolean }) {
  const sections = useMemo(() => sectionsOf(text), [text]);
  const from = useDeferredValue(0, Math.max(0, sections.length - SECTIONS_AT_ONCE));
  return (
    <ShowsPictures value={pictures}>
      <div className={styles.text}>
        {from > 0 && (
          <div className={`${styles.section} ${styles.follows}`} style={{ '--lines': sumBy(sections.slice(0, from), 'lines'), '--gaps': from - 1 } as CSSProperties} />
        )}
        {sections.map((section, at) => at >= from && (
          <Section key={at} {...section} isOneOfMany={sections.length > 1} isLast={at === sections.length - 1} />
        ))}
      </div>
    </ShowsPictures>
  );
});
