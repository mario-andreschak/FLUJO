'use client';

import { useState } from 'react';
import { v4 as uuidv4 } from 'uuid';
import { Typography } from '@mui/material';
import { useDoing } from '@/frontend/chat/setup/useDoing';
import { Failed } from '@/frontend/chat/setup/Failed';
import { useAis } from '@/frontend/components/Agents/useAgentsData';
import { MainButton, SecondButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { personasService } from '@/frontend/services/personas';
import { rolesService } from '@/frontend/services/roles';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import type { LoadedAgent } from '../useAgent';
import styles from './AllAgents.module.css';

const EXAMPLES = ['assistant', 'project', 'study'] as const;

/** Says what such an agent is, and makes one of the examples with one click. */
export default function Nobody({ change, newHref }: Pick<LoadedAgent, 'change'> & { newHref: string }) {
  const { t } = useI18n();
  const doing = useDoing();
  const { models } = useAis();
  const [making, setMaking] = useState<string>();
  const hasNoAi = models?.length === 0;

  const make = (example: (typeof EXAMPLES)[number]) => {
    setMaking(example);
    void doing.run(() => change(async () => {
      const helper = { name: t('agents.memory.helper'), prompt: t('agents.memory.helper.prompt') };
      const { roles } = await rolesService.list();
      const { currentVersionId } = roles.find(({ name }) => name === helper.name) ?? await rolesService.create(helper);
      await personasService.create({
        name: t(`allAgents.example.${example}`), mission: t(`allAgents.example.${example}.about`),
        roleVersionId: currentVersionId, appRefs: [], behaviorFlowRefs: [], idempotencyKey: uuidv4(),
      });
    }));
  };

  return (
    <section aria-labelledby="nobody-yet" className={styles.nobody}>
      <Typography id="nobody-yet" component="h2" variant="h2">{t('agents.noneWithMemory')}</Typography>
      <Typography color="textSecondary">{t('allAgents.about')}</Typography>
      <Failed reason={doing.failed}>{t('agents.new.notMade')}</Failed>
      {hasNoAi && (
        <div className={styles.noAi}>
          <Typography>{t('agents.memory.noAi')}</Typography>
          <MainButton href={withWorkspaceUrl('/models?add=1')}>{t('agentEdit.model.connect')}</MainButton>
        </div>
      )}
      <ul className={styles.grid}>
        {EXAMPLES.map((example) => (
          <li key={example}>
            <article aria-label={t(`allAgents.example.${example}`)} className={styles.card}>
              <h3>{t(`allAgents.example.${example}`)}</h3>
              <Typography color="textSecondary">{t(`allAgents.example.${example}.about`)}</Typography>
              <footer className={styles.foot}>
                <SecondButton loading={doing.isBusy && making === example} disabled={doing.isBusy || !models || hasNoAi} onClick={() => make(example)}>{t('allAgents.example.make')}</SecondButton>
              </footer>
            </article>
          </li>
        ))}
      </ul>
      <SecondButton href={newHref}>{t('allAgents.makeOwn')}</SecondButton>
    </section>
  );
}
