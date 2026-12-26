import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { NAMES_OF_APPS } from '@/shared/types/broughtChats';
import { useChatStore } from '../../store/react';
import { Buttons, Quiet, Section } from '../pieces';
import { useDetails } from '../place';

/** Who else began it, the versions of a corrected chat, where a chat of another app is from, with the folder it worked in when that is gone, or the chat this one began in. */
export function Origin({ chatId }: { chatId: string }) {
  const { t, formatDate } = useI18n();
  const { openItem } = useDetails();
  const origin = useChatStore(state => state.rows.get(chatId)?.broughtIn);
  const branchOf = useChatStore(state => state.rows.get(chatId)?.branchOf);
  const versions = useChatStore(state => state.rows.get(chatId)?.versions) ?? [];
  const beganBy = useChatStore(state => state.rows.get(chatId)?.beganBy);
  return (
    <>
      {beganBy && !beganBy.isMe && <Quiet>{t('chat.list.by', { name: beganBy.name })}</Quiet>}
      {versions.length > 1 && (
        <Section title={t('chat.details.versions')}>
          <Buttons>
            {versions.map(({ chat }, index) => {
              const title = t('chat.details.version', { number: index + 1 });
              return (
                <QuietButton key={chat} size="small" disabled={chat === chatId} onClick={() => openItem({ kind: 'chat', id: chat, title })}>
                  {title}
                </QuietButton>
              );
            })}
          </Buttons>
        </Section>
      )}
      {origin && <Quiet>{t('bringIn.from', { app: NAMES_OF_APPS[origin.app], date: formatDate(origin.at, { dateStyle: 'long' }) })}</Quiet>}
      {origin?.goneFolder && <Quiet>{t('bringIn.goneFolder', { folder: origin.goneFolder })}</Quiet>}
      {branchOf && <Quiet>{t('chat.details.branchOf', { name: branchOf.title })}</Quiet>}
      {branchOf?.chat && (
        <Buttons>
          <QuietButton size="small" onClick={() => openItem({ kind: 'chat', id: branchOf.chat!, title: branchOf.title })}>
            {t('chat.details.openBranched')}
          </QuietButton>
        </Buttons>
      )}
    </>
  );
}
