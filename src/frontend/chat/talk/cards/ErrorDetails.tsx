import { useState } from 'react';
import InfoOutlined from '@mui/icons-material/InfoOutlined';
import { copyText } from '@/frontend/components/shared/CopyLinkButton';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { LineCard, Mark } from './Card';
import styles from './Cards.module.css';

/** What an AI or a service said itself, word for word, on demand. */
export function ErrorDetails({ id, text }: { id: string; text: string }) {
  const { t } = useI18n();
  const [isCopied, setIsCopied] = useState(false);
  return (
    <div>
      <LineCard id={`details:${id}`} mark={<Mark icon={InfoOutlined} />} words={t('chat.page.errorDetails')}>
        <pre className={styles.code}>{text}</pre>
        <QuietButton onClick={() => void copyText(text).then(setIsCopied)}>
          {t(isCopied ? 'chat.talk.copied' : 'chat.talk.copy')}
        </QuietButton>
      </LineCard>
    </div>
  );
}
