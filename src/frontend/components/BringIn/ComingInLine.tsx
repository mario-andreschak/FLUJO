import { useState } from 'react';
import { IconButton } from '@mui/material';
import CloseRounded from '@mui/icons-material/CloseRounded';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { isAtWork } from '@/shared/types/broughtChats';
import { BringInSheet } from './BringInSheet';
import { useWordsOf } from './Coming';
import { endBringingIn, useBringingIn } from './useBringingIn';
import styles from './BringIn.module.css';

/** One quiet line above the chats while others come in, and what came until the person has read it. */
export function ComingInLine() {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const wordsOf = useWordsOf();
  const { imports: [job], sending } = useBringingIn();
  return (
    <>
      {(job || sending) && (
        <div className={styles.coming}>
          <button type="button" onClick={() => setOpen(true)}>
            {sending ? t('settings.backup.sending', { name: sending.file.name }) : wordsOf(job)}
          </button>
          {!sending && !isAtWork(job) && (
            <IconButton size="small" aria-label={t('ui.close')} onClick={() => void endBringingIn(job)}><CloseRounded fontSize="small" /></IconButton>
          )}
        </div>
      )}
      <BringInSheet open={open} onClose={() => setOpen(false)} />
    </>
  );
}
