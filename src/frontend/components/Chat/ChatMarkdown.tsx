"use client";

import { Children, memo, type ReactNode } from 'react';
import { Box, Typography } from '@mui/material';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { MarkdownLink } from '@/frontend/components/shared/MarkdownLink';

/**
 * react-markdown puts "\n" text nodes between list items and between the blocks
 * of a loose list item. Under the `pre-line` a list item passes down to its
 * nested lists, each one renders as an empty line, so drop them.
 */
function withoutBlockSeparators(children: ReactNode): ReactNode[] {
  return Children.toArray(children).filter(
    (child) => typeof child !== 'string' || !child.includes('\n') || child.trim() !== '',
  );
}

const headingSx = { mt: 1, mb: 0.25, fontWeight: 700, lineHeight: 1.35 } as const;

// Shared by ChatMessages and meeting logs so both surfaces render the same
// headings, links, lists, quotes, and code without duplicating chat markup.
const CHAT_MARKDOWN_COMPONENTS: Components = {
  p: (props) => <Typography variant="body2" sx={{ mb: 0.5, whiteSpace: 'pre-line', '&:last-child': { mb: 0 } }}>{props.children}</Typography>,
  h1: (props) => <Typography variant="h6" sx={headingSx}>{props.children}</Typography>,
  h2: (props) => <Typography variant="subtitle1" sx={headingSx}>{props.children}</Typography>,
  h3: (props) => <Typography variant="subtitle2" sx={headingSx}>{props.children}</Typography>,
  h4: (props) => <Typography variant="body2" sx={headingSx}>{props.children}</Typography>,
  h5: (props) => <Typography variant="body2" sx={headingSx}>{props.children}</Typography>,
  h6: (props) => <Typography variant="body2" sx={{ ...headingSx, color: 'text.secondary' }}>{props.children}</Typography>,
  ul: (props) => <Box component="ul" sx={{ pl: 2.25, my: 0, mb: 0.5, typography: 'body2', '&:last-child': { mb: 0 } }}>{withoutBlockSeparators(props.children)}</Box>,
  ol: (props) => <Box component="ol" sx={{ pl: 2.5, my: 0, mb: 0.5, typography: 'body2', '&:last-child': { mb: 0 } }}>{withoutBlockSeparators(props.children)}</Box>,
  li: (props) => (
    <Box component="li" sx={{ mb: 0.15, whiteSpace: 'pre-line', '& > p': { mb: 0.15 }, '& > ul, & > ol': { mt: 0.15, mb: 0 } }}>
      {withoutBlockSeparators(props.children)}
    </Box>
  ),
  a: MarkdownLink,
  blockquote: (props) => <Box component="blockquote" sx={{ borderLeft: '3px solid', borderColor: 'divider', pl: 1.25, py: 0.25, my: 0.5, mx: 0, bgcolor: 'action.hover', borderRadius: '4px' }}>{props.children}</Box>,
  code: ({ className, children }: { className?: string; children?: ReactNode }) => {
    const match = /language-(\w+)/.exec(className || '');
    const isInline = !match && !className;
    return isInline
      ? <Typography component="code" sx={{ bgcolor: 'action.hover', px: 0.4, py: 0.1, borderRadius: '4px', fontFamily: 'var(--font-geist-mono), monospace', fontSize: '0.88em', wordBreak: 'break-all' }}>{children}</Typography>
      : <Box component="pre" sx={{ bgcolor: 'action.hover', px: 1.25, py: 0.75, borderRadius: '6px', overflowX: 'auto', fontFamily: 'var(--font-geist-mono), monospace', fontSize: '0.75rem', lineHeight: 1.5, my: 0.5, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{children}</Box>;
  },
};

export const ChatMarkdownContent = memo(function ChatMarkdownContent({ children }: { children: string }) {
  return <ReactMarkdown remarkPlugins={[remarkGfm]} components={CHAT_MARKDOWN_COMPONENTS}>{children}</ReactMarkdown>;
});
