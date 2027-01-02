'use client';

import { ForOneself } from '@/frontend/access/LookOnly';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { AGENT_GROUPS, type AgentGroup, type PersonaOverview } from '@/shared/types/enduringAgent';
import styles from './AllAgents.module.css';

/** How many agents stand where. A click shows only those. */
export default function GroupFilter({ counts, chosen, onChoose }: {
  counts: PersonaOverview['counts'];
  chosen: AgentGroup | undefined;
  onChoose: (group?: AgentGroup) => void;
}) {
  const { t, formatNumber } = useI18n();
  const shown = AGENT_GROUPS.filter((group) => counts[group] > 0 || group === chosen);
  return (
    <ForOneself>
      <div role="group" aria-label={t('ui.list.show')} className={styles.filter}>
        {[undefined, ...shown].map((group) => (
          <button key={group ?? 'all'} type="button" aria-pressed={group === chosen} onClick={() => onChoose(group)}>
            {t(`allAgents.group.${group ?? 'all'}`)} <span>{formatNumber(counts[group ?? 'all'])}</span>
          </button>
        ))}
      </div>
    </ForOneself>
  );
}
