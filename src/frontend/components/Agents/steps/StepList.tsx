'use client';

import { Box, Paper, Stack, Typography } from '@mui/material';
import { ItemRow, MoreMenu, QuietButton, StatusLabel } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Translator } from '@/frontend/i18n/core';
import type { FlowNode } from '@/shared/types/flow';
import { VALUELESS_CONDITION_KINDS, isEdgeCondition } from '@/utils/shared/edgeConditions';
import AddStep from './AddStep';
import { useAgentEditor } from './editor';
import type { ListItem, Way } from './stepTree';
import { stepProblem, stepSummary } from './stepSummary';
import { stepName } from './stepWords';
import { useStepActions } from './useStepActions';

/** When this way is taken, in words. */
export function wayTitle({ edge, answer }: Pick<Way, 'edge' | 'answer'>, from: FlowNode, t: Translator): string {
  if (answer) return t(`agentEdit.answer.${answer}`);
  const rule = (edge.data as { condition?: unknown } | undefined)?.condition;
  if (!isEdgeCondition(rule)) return t(from.data.type === 'process' ? 'agentEdit.way.ai' : 'agentEdit.way.otherwise');
  const words = [rule.variable, t(`agentEdit.way.${rule.kind}`), ...(VALUELESS_CONDITION_KINDS.includes(rule.kind) ? [] : [`“${rule.value ?? ''}”`])].filter(Boolean).join(' ');
  return rule.negate ? t('agentEdit.way.not', { rule: words }) : words;
}

export default function StepList({ items, selected }: { items: readonly ListItem[]; selected?: string }) {
  return (
    <Box>
      <Items items={items} selected={selected} />
    </Box>
  );
}

function Items({ items, selected, way, before }: { items: readonly ListItem[]; selected?: string; way?: Way; before?: FlowNode }) {
  const { t } = useI18n();
  const last = items.at(-1);
  const end = last?.kind === 'step' ? last.step : undefined;
  return (
    <Stack component="ol" sx={{ m: 0, p: 0, listStyle: 'none' }}>
      {items.map((item, index) => {
        const next = items[index + 1];
        if (item.kind === 'step') {
          return (
            <Box component="li" key={item.step.id}>
              <StepCard step={item.step} isSelected={selected === item.step.id} />
              {next?.kind === 'step' && <Between name={stepName(item.step, t)} after={item.step.id} />}
            </Box>
          );
        }
        if (item.kind === 'back') return <Box component="li" key={`back-${item.to.id}`}><BackTo to={item.to} /></Box>;
        return (
          <Box component="li" key={`ways-${item.from.id}`} sx={{ my: 1 }}>
            <Stack spacing={1}>
              {item.ways.map(one => <WayGroup key={one.edge.id} way={one} from={item.from} selected={selected} />)}
            </Stack>
          </Box>
        );
      })}
      {last?.kind !== 'back' && last?.kind !== 'ways' && (
        <Box component="li" sx={{ mt: items.length ? 1 : 0 }}>
          <AddStep place={end ? { after: end.id } : way && before ? { after: before.id, way: way.edge.id } : undefined} />
        </Box>
      )}
    </Stack>
  );
}

function StepCard({ step, isSelected }: { step: FlowNode; isSelected: boolean }) {
  const { t } = useI18n();
  const editor = useAgentEditor();
  const actionsFor = useStepActions();
  const problem = stepProblem(step, editor, t);
  const name = stepName(step, t);
  return (
    <Paper variant="outlined" sx={{ borderColor: isSelected ? 'primary.main' : 'divider' }}>
      <ItemRow
        roomy
        selected={isSelected}
        onSelect={() => editor.open(step.id)}
        primary={<Box component="span" sx={{ fontWeight: 570 }}>{name}</Box>}
        secondary={stepSummary(step, editor, t) || undefined}
        state={problem && <StatusLabel state="needs-you" label={problem} />}
        trailing={<MoreMenu label={t('agentEdit.moreFor', { name })} items={actionsFor(step)} />}
      />
    </Paper>
  );
}

function Between({ name, after }: { name: string; after: string }) {
  return (
    <Box sx={{ position: 'relative', display: 'flex', justifyContent: 'center', height: 28, alignItems: 'center', '&::before': { content: '""', position: 'absolute', insetBlock: 0, left: '50%', borderLeft: 1, borderColor: 'divider' } }}>
      <Box sx={{ position: 'relative', bgcolor: 'background.default', color: 'text.secondary', borderRadius: 1 }}><AddStep between={name} place={{ after }} /></Box>
    </Box>
  );
}

function BackTo({ to }: { to: FlowNode }) {
  const { t } = useI18n();
  const { open } = useAgentEditor();
  return <QuietButton onClick={() => open(to.id)} sx={{ textAlign: 'left' }}>{t('agentEdit.goesBackTo', { name: stepName(to, t) })}</QuietButton>;
}

function WayGroup({ way, from, selected }: { way: Way; from: FlowNode; selected?: string }) {
  const { t } = useI18n();
  const { open } = useAgentEditor();
  const title = wayTitle(way, from, t);
  return (
    <Box role="group" aria-label={title} sx={{ pl: 2, borderLeft: 2, borderColor: 'divider' }}>
      {way.answer
        ? <Typography variant="body2" color="textSecondary" sx={{ py: 1 }}>{title}</Typography>
        : <QuietButton aria-current={selected === way.edge.id ? 'true' : undefined} onClick={() => open(way.edge.id)} sx={{ mb: 0.5, textAlign: 'left', color: 'text.secondary', fontWeight: 'fontWeightRegular' }}>{title}</QuietButton>}
      {way.items.length > 0 ? <Items items={way.items} selected={selected} way={way} before={from} /> : <AddStep place={{ after: from.id, way: way.edge.id }} />}
    </Box>
  );
}
