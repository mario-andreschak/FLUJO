'use client';

import ArticleOutlined from '@mui/icons-material/ArticleOutlined';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { LineCard, Mark } from './Card';
import type { ToolRequest } from './request';
import styles from './Cards.module.css';

/** What the tool gets, in full. Work with several helpers is told as a plan, and the rest of it opens on demand. */
export function RequestView({ id, request: { plan, whole } }: { id: string; request: ToolRequest }) {
  const { t } = useI18n();
  const code = whole && <pre className={styles.code} tabIndex={0}>{whole}</pre>;
  if (!plan) return code;
  return (
    <>
      {plan.name && <p className={styles.group} dir="auto">{plan.name}</p>}
      {plan.about && <p className={styles.plan} dir="auto">{plan.about}</p>}
      {plan.parts.length > 0 && (
        <ol className={styles.parts}>
          {plan.parts.map(({ name, role, about }, index) => (
            <li key={index} dir="auto">
              <strong>{name}</strong>
              {[role && t(role), about].filter(Boolean).map(words => ` · ${words}`)}
            </li>
          ))}
        </ol>
      )}
      <div>
        <LineCard id={`request:${id}`} mark={<Mark icon={ArticleOutlined} />} words={t('chat.card.wholeRequest')}>{code}</LineCard>
      </div>
    </>
  );
}
