import { memo, useEffect, useRef, useState } from 'react';
import { IconButton, Tooltip } from '@mui/material';
import { visuallyHidden } from '@mui/utils';
import CheckRounded from '@mui/icons-material/CheckRounded';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { whenNear } from '@/frontend/hooks/whenNear';
import { copyText } from '@/frontend/utils/copyText';
import { colourCode } from './codeColours';
import styles from './RichText.module.css';

const CodePiece = memo(function CodePiece({ text }: { text: string }) {
  return <span>{text}</span>;
});

function CopyCode({ code }: { code: string }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState<string>();
  const isCopied = copied === code;
  return (
    <>
      <Tooltip disableInteractive title={t(isCopied ? 'ui.copied' : 'ui.copyCode')}>
        <IconButton size="small" aria-label={t('ui.copyCode')} onClick={() => void copyText(code).then(done => setCopied(done ? code : undefined))}>
          {isCopied ? <CheckRounded /> : <ActionIcon.Copy />}
        </IconButton>
      </Tooltip>
      <span role="status" style={visuallyHidden}>{isCopied && t('ui.copied')}</span>
    </>
  );
}

interface CodeBlockProps {
  pieces: readonly string[];
  language: string;
  /** The code these pieces are the beginning of, when they are not all of it. */
  whole?: string;
  /** They go on with code whose beginning stands above. */
  isInCode?: boolean;
}

/** Its colours lie over the text only while somebody can see them. */
export function CodeBlock({ pieces, language, whole, isInCode = false }: CodeBlockProps) {
  const shown = useRef<HTMLElement>(null);
  const code = pieces.join('');
  useEffect(() => {
    const element = shown.current!;
    let takeAway: (() => void) | undefined;
    const stop = whenNear(element, (isNear) => {
      takeAway?.();
      takeAway = isNear ? colourCode(element, language) : undefined;
    });
    return () => {
      stop();
      takeAway?.();
    };
  }, [code, language]);

  return (
    <div className={`${styles.block} ${styles.code}`} data-goes-on={isInCode || undefined} dir="ltr">
      {!isInCode && (
        <div className={styles.codeHead}>
          <span>{language}</span>
          <CopyCode code={(whole ?? code).replace(/\n$/, '')} />
        </div>
      )}
      <pre data-text-block="">
        <code ref={shown}>{pieces.map((piece, at) => <CodePiece key={at} text={piece} />)}</code>
      </pre>
    </div>
  );
}
