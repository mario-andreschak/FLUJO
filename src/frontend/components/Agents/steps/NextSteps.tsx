'use client';

import { useState } from 'react';
import { Stack } from '@mui/material';
import AddRounded from '@mui/icons-material/AddRounded';
import { Group, ItemRow, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FlowNode } from '@/shared/types/flow';
import { WayMenu } from './AddStep';
import { useAgentEditor } from './editor';
import { ownWaysOf } from './instructions';
import { StepIcon } from './stepLook';
import { stepsBefore, waysFrom } from './stepTree';
import { stepName } from './stepWords';
import { canBranch } from './wayEdits';
import { leadsToInWords, ruleInWords } from './wayWords';

export const hasNextSteps = (step: FlowNode) => canBranch(step) && step.data.type !== 'human';

/** Where the agent goes after this step, and another way for some cases. What comes after a person stands with the answers. */
export default function NextSteps({ step }: { step: FlowNode }) {
  const { t } = useI18n();
  const { agent, apps, open } = useAgentEditor();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  if (!hasNextSteps(step)) return null;
  const words = ownWaysOf(agent, step);
  const ways = waysFrom(agent, step.id);
  const before = stepsBefore(agent, step.id);
  return (
    <Group title={t('agentBuild.next')}>
      {ways.length > 0 && (
        <Stack>
          {ways.map(({ edge, to: id, isBack }) => {
            const to = agent.nodes.find(node => node.id === id)!;
            const when = words.find(way => way.id === edge.id)?.words ?? ruleInWords((edge.data as { condition?: unknown } | undefined)?.condition, t)
              ?? (ways.length > 1 ? t(step.data.type === 'process' ? 'agentEdit.way.ai' : 'agentEdit.way.otherwise') : undefined);
            return <ItemRow key={`${edge.id}:${isBack}`} leading={<StepIcon type={to.data.type} size={28} />} primary={leadsToInWords(to, stepName(to, t, apps), before.has(id), t)} secondary={when} onSelect={() => open(edge.id)} />;
          })}
        </Stack>
      )}
      <QuietButton changes startIcon={<AddRounded />} aria-haspopup="menu" onClick={event => setAnchor(event.currentTarget)} sx={{ alignSelf: 'flex-start' }}>{t('agentBuild.way.add')}</QuietButton>
      <WayMenu key={String(anchor === null)} from={step} anchor={anchor} onClose={() => setAnchor(null)} />
    </Group>
  );
}
