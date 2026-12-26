'use client';

import { CutText, Raw } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { ChatMessage } from '@/shared/chatAttachments/apiContent';
import { sayStep, stepLineOf } from '@/shared/utils/stepLineOf';
import { Fold, Quiet } from '../pieces';
import styles from './Requests.module.css';

type Content = ChatMessage['content'];

function textOf(content: Content): string {
  if (typeof content === 'string') return content;
  return (content ?? []).flatMap(part => 'text' in part && typeof part.text === 'string' ? part.text : []).join('\n');
}

function Media({ content }: { content: Content }) {
  const { t } = useI18n();
  if (!Array.isArray(content)) return null;
  return content.map((part, index) => part.type === 'image_url'
    // eslint-disable-next-line @next/next/no-img-element -- a picture of a request has no known size and may be a data URL
    ? <img key={index} src={part.image_url.url} alt={t('chat.details.ai.picture')} className={styles.picture} />
    : null);
}

/** One message as an AI gets it or writes it. */
export function Message({ message }: { message: ChatMessage }) {
  const { t } = useI18n();
  const text = textOf(message.content);
  const calls = message.role === 'assistant' ? message.tool_calls?.filter(call => call.type === 'function') ?? [] : [];
  const first = text.trim() || calls.map(({ function: { name, arguments: sent } }) => sayStep(stepLineOf({ toolName: name, arguments: sent }), t, false)).join(', ');
  return (
    <li>
      <Fold
        title={(
          <>
            <span className={styles.role}>{t(`chat.details.ai.role.${message.role as 'user' | 'assistant' | 'tool' | 'system'}`)}</span>
            <CutText className={styles.words}>{first.slice(0, 300)}</CutText>
          </>
        )}
      >
        {text && <Raw text={text} />}
        <Media content={message.content} />
        {calls.map(({ id, function: { name, arguments: sent } }) => (
          <div key={id}>
            <Quiet>{name}</Quiet>
            <Raw text={sent} label={t('chat.details.steps.sent')} />
          </div>
        ))}
      </Fold>
    </li>
  );
}
