'use client';

import { useRef } from 'react';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { BoxChoice } from './box/MessageBox';
import { AnswererChooser } from './setup/AnswererChooser';
import { FolderChooser } from './setup/FolderChooser';
import { LevelChooser } from './setup/LevelChooser';
import { MeetingRow } from './setup/meeting/MeetingRow';
import type { SetupPlace } from './setup/SetupSheet';
import { useDoing } from './setup/useDoing';
import type { FolderInHand, SetupInHand } from './setup/useSetup';
import styles from './ChatPage.module.css';

/** What opens above the buttons of the message box. It is the same as in the setup sheet, which holds the rest. */
export function ChoicesOfBox({ choice, inHand: { setup, change, folderWork, prepareFolder }, onDone, onOpenSetup, onMeeting }: {
  choice: BoxChoice;
  inHand: FolderInHand & Pick<SetupInHand, 'setup' | 'change'>;
  onDone: () => void;
  onOpenSetup: (place: SetupPlace) => void;
  /** Lets several answer. Missing once the chat has begun. */
  onMeeting?: () => void;
}) {
  const { t } = useI18n();
  const open = (place: SetupPlace) => {
    onDone();
    onOpenSetup(place);
  };
  /** With the arrow keys a person goes over levels they do not want. */
  const isByKeys = useRef(false);
  const take = (next: Parameters<typeof change>[0]) => {
    void change(next);
    onDone();
  };
  /** Closes when the folder is there, unless the person closed it before. */
  const closing = useDoing();
  const prepareAndClose: typeof prepareFolder = (...work) => {
    const prepared = prepareFolder(...work);
    void closing.run(() => prepared, isThere => { if (isThere) onDone(); });
    return prepared;
  };
  return (
    <>
      <div className={styles.choices}>
        {choice === 'answerer' && (
          <AnswererChooser
            chosen={new Set([setup.answerer.id])}
            meeting={onMeeting && (
              <MeetingRow
                setup={setup}
                onOpen={() => {
                  onDone();
                  onMeeting();
                }}
              />
            )}
            onChoose={answerer => take({ answerer })}
            onConnect={() => open('connect')}
            onInOrder={() => open('order')}
          />
        )}
        {choice === 'folder' && (
          <FolderChooser
            folder={setup.folder}
            inHand={{ folderWork, prepareFolder: prepareAndClose }}
            works={{ answerer: setup.answerer, apps: setup.apps, onApps: () => open('apps') }}
            onChange={folder => take({ folder })}
          />
        )}
        {choice === 'level' && (
          <div
            onPointerDown={() => { isByKeys.current = false; }}
            onKeyDown={event => {
              isByKeys.current = true;
              if (event.key === 'Enter') onDone();
            }}
          >
            <LevelChooser setup={setup} onChange={level => isByKeys.current ? void change({ level }) : take({ level })} />
          </div>
        )}
      </div>
      {choice === 'answerer' && (
        <div className={styles.wholeSetup}>
          <QuietButton onClick={() => open('setup')}>{t('chat.box.wholeSetup')}</QuietButton>
        </div>
      )}
    </>
  );
}
