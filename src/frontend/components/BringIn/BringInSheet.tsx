'use client';

import { useRef } from 'react';
import { Typography } from '@mui/material';
import { useMay } from '@/frontend/access/rights';
import { QuietButton, Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { mayWorkLater } from '@/frontend/services/personas/unsavedValues';
import { isAtWork } from '@/shared/types/broughtChats';
import { ChooseChats, useOtherChats } from './ChooseChats';
import { Coming, Sending } from './Coming';
import { bringInFile, useBringingIn } from './useBringingIn';
import styles from './BringIn.module.css';

function FromFile() {
  const { t } = useI18n();
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <QuietButton changes onClick={() => input.current?.click()}>{t('bringIn.fromFile')}</QuietButton>
      <input
        ref={input}
        type="file"
        hidden
        accept=".zip,.json"
        aria-label={t('bringIn.fromFile')}
        onChange={({ target }) => {
          if (target.files?.length) void bringInFile(target.files[0]);
          target.value = '';
        }}
      />
    </>
  );
}

function Looking() {
  const { t } = useI18n();
  return <Typography role="status" color="textSecondary">{t('bringIn.looking')}</Typography>;
}

function Panel({ onOpenChat }: { onOpenChat: () => void }) {
  const { t } = useI18n();
  const { imports, isKnown, mayBringBackBackups, sending } = useBringingIn();
  const isBusy = sending !== undefined || imports.some(isAtWork);
  return (
    <div className={styles.panel}>
      {sending && <Sending sending={sending} />}
      {imports.map(job => <Coming key={job.id} job={job} onOpenChat={onOpenChat} />)}
      {!isKnown && <Looking />}
      {isKnown && !isBusy && <Choice key={imports[0]?.id} mayBringBackBackups={mayBringBackBackups} onOpenChat={onOpenChat} />}
      {isBusy && <Typography variant="body2" color="textSecondary">{t('bringIn.copy')}</Typography>}
    </div>
  );
}

/** Somebody who may not look into folders of this computer brings a file. */
function Choice({ mayBringBackBackups, onOpenChat }: { mayBringBackBackups: boolean; onOpenChat: () => void }) {
  const { t } = useI18n();
  const mayUseComputer = useMay('host');
  const { value: chats, failure } = useOtherChats();
  if (mayUseComputer && !chats && failure === undefined) return <Looking />;
  const about = chats ? 'bringIn.noneHere' : mayUseComputer && mayWorkLater(failure) ? 'bringIn.lookingAgain' : undefined;
  return (
    <>
      <Typography color="textSecondary">{t('bringIn.copy')}</Typography>
      {chats && (chats.chats.length > 0 || chats.unreadable.length > 0 || chats.isReading)
        ? <ChooseChats chats={chats} onOpenChat={onOpenChat}><FromFile /></ChooseChats>
        : (
          <div>
            {about && <Typography>{t(about)}</Typography>}
            <Typography>{t(mayBringBackBackups ? 'bringIn.fileHelp' : 'bringIn.fileHelpOthers')}</Typography>
            <FromFile />
          </div>
        )}
    </>
  );
}

/** Brings the chats of Claude Code, Codex, ChatGPT and Claude into FLUJO. */
export function BringInSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useI18n();
  return (
    <Sheet open={open} title={t('bringIn.title')} onClose={onClose}>
      <Panel onOpenChat={onClose} />
    </Sheet>
  );
}
