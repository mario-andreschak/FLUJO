'use client';

import { createContext, memo, useContext, useMemo, useState, type ComponentProps, type ComponentType } from 'react';
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- everything that draws Markdown goes through this file
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { MarkdownLink } from '@/frontend/components/shared/MarkdownLink';
import { useI18n } from '@/frontend/contexts/I18nContext';
import Picture from './Picture';
import QuietButton from './QuietButton';

/** How parts of a text look. Links have a property of their own, and pictures are the same everywhere. */
export type MarkdownParts = Omit<Components, 'a' | 'img'>;

const plugins = [remarkGfm];
const IsInLink = createContext(false);
/** What was asked for once may load again: its website has heard this address already. */
const wanted = new Set<string>();

function otherWebsiteOf(address: string): string | undefined {
  const here = globalThis.location?.origin;
  if (!URL.canParse(address, here)) return undefined;
  const { protocol, origin, host } = new URL(address, here);
  return /^https?:$/.test(protocol) && origin !== here ? host : undefined;
}

/**
 * Whoever wrote the text chose the address of the picture. Loading it is a request, which can carry words of the chat
 * to a stranger or give an agent of this FLUJO work. So a text only names its pictures, and one of another website
 * comes when the person asks for it.
 */
const PictureOfText: NonNullable<Components['img']> = ({ src, alt }) => {
  const { t } = useI18n();
  const isInLink = useContext(IsInLink);
  const address = String(src ?? '');
  const [isShown, setShown] = useState(() => wanted.has(address));
  const website = isInLink ? undefined : otherWebsiteOf(address);
  if (!website) return alt || address;
  if (isShown) return <Picture src={address} name={alt || website} />;
  const show = () => {
    wanted.add(address);
    setShown(true);
  };
  return (
    <QuietButton size="small" sx={{ textAlign: 'start', overflowWrap: 'anywhere' }} onClick={show}>
      {t('ui.picture.show', { picture: alt ? `${alt} (${website})` : website })}
    </QuietButton>
  );
};

/** Text of a person, an AI or a tool. Nothing in it is loaded by itself. */
const Markdown = memo(function Markdown({ text, link: LinkOfText = MarkdownLink, parts }: {
  text: string;
  link?: ComponentType<ComponentProps<'a'>>;
  parts?: MarkdownParts;
}) {
  const components = useMemo<Components>(() => ({
    ...parts,
    a: props => <IsInLink value><LinkOfText {...props} /></IsInLink>,
    img: PictureOfText,
  }), [LinkOfText, parts]);
  return <ReactMarkdown remarkPlugins={plugins} components={components}>{text}</ReactMarkdown>;
});

export default Markdown;
