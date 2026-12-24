'use client';

import { useState } from 'react';
import { Alert, IconButton, Typography } from '@mui/material';
import ArrowUpwardRounded from '@mui/icons-material/ArrowUpwardRounded';
import CloseRounded from '@mui/icons-material/CloseRounded';
import { ItemRow, MainButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Model } from '@/shared/types/model';
import { MAX_FALLBACK_MODELS } from '@/shared/types/model/fallbackPolicy';
import { isOwnerCredentialBoundModel } from '@/shared/types/model/model';
import { answererOfAi, isFirstThisThenThat, nameOfAi, type Answerer } from './answerers';
import { useSetupServices } from './services';
import { Loaded, useLoaded } from './useLoaded';
import { useDoing } from './useSetup';
import styles from './Setup.module.css';

/** First this AI, then that one: the next one steps in when the one before cannot answer. */
export function InOrder({ onMade }: { onMade: (answerer: Answerer) => void }) {
  const { t } = useI18n();
  const { ais, connectInOrder } = useSetupServices();
  const loaded = useLoaded(ais, 'ais');
  const [order, setOrder] = useState<readonly Model[]>([]);
  const making = useDoing();
  const canStandIn = (model: Model) =>
    !isFirstThisThenThat(model) && !isOwnerCredentialBoundModel(model) && !order.includes(model);

  const earlier = (index: number) => setOrder(models => {
    const moved = [...models];
    [moved[index - 1], moved[index]] = [moved[index], moved[index - 1]];
    return moved;
  });

  return (
    <div className={styles.chooser}>
      <Typography color="textSecondary">{t('chat.setup.inOrderHelp')}</Typography>
      {order.length > 0 && (
        <ol className={styles.order} aria-label={t('chat.setup.inOrder')}>
          {order.map((model, index) => (
            <li key={model.id}>
              <span className={styles.orderName}>{nameOfAi(model)}</span>
              {index > 0 && (
                <IconButton size="small" aria-label={t('chat.setup.earlier', { name: nameOfAi(model) })} onClick={() => earlier(index)}>
                  <ArrowUpwardRounded fontSize="small" />
                </IconButton>
              )}
              <IconButton
                size="small"
                aria-label={t('chat.setup.takeOut', { name: nameOfAi(model) })}
                onClick={() => setOrder(models => models.filter(({ id }) => id !== model.id))}
              >
                <CloseRounded fontSize="small" />
              </IconButton>
            </li>
          ))}
        </ol>
      )}
      {order.length > 1 && (
        <MainButton
          loading={making.isBusy}
          onClick={() => void making.run(async () => onMade(answererOfAi(await connectInOrder(order))))}
        >
          {t('chat.setup.useOrder')}
        </MainButton>
      )}
      {making.failed !== undefined && <Alert severity="error">{t('chat.setup.orderNotSaved')}</Alert>}
      {order.length < MAX_FALLBACK_MODELS && (
        <Loaded from={loaded} failed={t('chat.setup.aisNotLoaded')}>
          {models => (
            <section aria-label={t('chat.setup.ais')} className={styles.group}>
              <Typography component="h3" variant="body2" color="textSecondary" className={styles.groupTitle}>
                {order.length ? t('chat.setup.thenThis') : t('chat.setup.firstThis')}
              </Typography>
              {models.filter(canStandIn).map(model => (
                <ItemRow key={model.id} primary={nameOfAi(model)} onSelect={() => setOrder(chosen => [...chosen, model])} />
              ))}
            </section>
          )}
        </Loaded>
      )}
    </div>
  );
}
