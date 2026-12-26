'use client';

import type { ReactNode } from 'react';
import { Box, Paper, Stack, Typography } from '@mui/material';
import AddRounded from '@mui/icons-material/AddRounded';
import { CutText, ItemRow, MoreMenu, QuietButton, SIDE_BY_SIDE, StatusLabel } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FlowNode } from '@/shared/types/flow';
import AddStep from './AddStep';
import { useAgentEditor } from './editor';
import { ownWaysOf } from './instructions';
import type { ListItem, Way } from './stepTree';
import { stepProblem, stepSummary } from './stepSummary';
import { aboutStep, kindName, stepName } from './stepWords';
import { useStepActions } from './useStepActions';
import { answersInWords, leadsToInWords, ruleInWords } from './wayWords';

export default function StepList({ items, selected }: { items: readonly ListItem[]; selected?: string }) {
  return (
    <Stack spacing={1}>
      <ForEveryStep selected={selected} />
      <Items items={items} selected={selected} />
    </Stack>
  );
}

function Card({ isSelected, children }: { isSelected: boolean; children: ReactNode }) {
  return <Paper variant="outlined" sx={{ [SIDE_BY_SIDE]: isSelected ? { borderColor: 'primary.main' } : {} }}>{children}</Paper>;
}

/** What holds for the whole agent stands above its steps. Without it there is a way to add it. */
function ForEveryStep({ selected }: { selected?: string }) {
  const { t, formatList } = useI18n();
  const { agent, open } = useAgentEditor();
  const start = agent.nodes.find(({ data }) => data.type === 'start');
  if (!start) return null;
  const about = aboutStep({ ...start.data, label: '' }, new Map(), { t, formatList });
  const isSelected = selected === start.id;
  if (!about && !isSelected) return <QuietButton changes startIcon={<AddRounded />} onClick={() => open(start.id)} sx={{ alignSelf: 'flex-start', textAlign: 'left' }}>{t('agentEdit.addForEveryStep')}</QuietButton>;
  return (
    <Card isSelected={isSelected}>
      <ItemRow roomy selected={isSelected} onSelect={() => open(start.id)} primary={<Box component="span" sx={{ fontWeight: 570 }}>{kindName('start', t)}</Box>} secondary={about && <CutText variant="body2">{about}</CutText>} />
    </Card>
  );
}

function Items({ items, selected, way, before, isApart }: { items: readonly ListItem[]; selected?: string; way?: Way; before?: FlowNode; isApart?: boolean }) {
  const { t } = useI18n();
  const { apps } = useAgentEditor();
  const inRow = items.filter(({ kind }) => kind !== 'apart');
  const last = inRow.at(-1);
  const lastStep = last?.kind === 'done' ? inRow.at(-2) : last;
  const end = lastStep?.kind === 'step' ? lastStep.step : undefined;
  return (
    <Stack component="ol" sx={{ m: 0, p: 0, listStyle: 'none' }}>
      {items.map((item, index) => {
        const next = items[index + 1];
        if (item.kind === 'step') {
          return (
            <Box component="li" key={item.step.id}>
              <StepCard step={item.step} isSelected={selected === item.step.id} />
              {next?.kind === 'step' && <Between name={stepName(item.step, t, apps)} after={item.step.id} />}
            </Box>
          );
        }
        if (item.kind === 'done') return <Typography component="li" key="done" variant="body2" color="textSecondary" sx={{ mt: index ? 1 : 0 }}>{t('agentEdit.kind.finish.about')}</Typography>;
        if (item.kind === 'jump') return <Box component="li" key={`jump-${item.to.id}`} sx={{ mt: index ? 1 : 0 }}><JumpTo to={item.to} isBack={item.isBack} /></Box>;
        if (item.kind === 'apart') return <Box component="li" key="apart" sx={{ mt: 3 }}><Apart items={item.items} selected={selected} /></Box>;
        return (
          <Box component="li" key={`ways-${item.from.id}`} sx={{ my: 1 }}>
            <Stack spacing={1}>
              {item.ways.map(one => <WayGroup key={`${one.edge.id}:${one.isBack}`} way={one} from={item.from} selected={selected} />)}
            </Stack>
          </Box>
        );
      })}
      {lastStep?.kind !== 'jump' && lastStep?.kind !== 'ways' && !isApart && (
        <Box component="li" sx={{ mt: items.length ? 1 : 0 }}>
          <AddStep place={end ? { after: end.id } : way && before ? { after: before.id, way: way.edge.id } : undefined} />
        </Box>
      )}
    </Stack>
  );
}

function StepCard({ step, isSelected }: { step: FlowNode; isSelected: boolean }) {
  const { t, formatList } = useI18n();
  const editor = useAgentEditor();
  const actionsFor = useStepActions();
  const problem = stepProblem(step, editor, t);
  const name = stepName(step, t, editor.apps);
  return (
    <Card isSelected={isSelected}>
      <ItemRow
        roomy
        selected={isSelected}
        onSelect={() => editor.open(step.id)}
        primary={<Box component="span" sx={{ fontWeight: 570 }}>{name}</Box>}
        secondary={stepSummary(step, editor, { t, formatList }) || undefined}
        state={editor.working === step.id ? <StatusLabel state="working" label={t('agentBuild.works')} /> : problem && <StatusLabel state="needs-you" label={problem} />}
        trailing={<MoreMenu label={t('agentEdit.moreFor', { name })} items={actionsFor(step)} />}
      />
    </Card>
  );
}

function Between({ name, after }: { name: string; after: string }) {
  return (
    <Box
      sx={{
        position: 'relative',
        display: 'flex',
        alignItems: 'center',
        height: 32,
        pl: 1.5,
        '&::before': { content: '""', position: 'absolute', insetBlock: 0, left: 24, borderLeft: 1, borderColor: 'divider' },
        '& .MuiIconButton-root': { width: 24, height: 24 },
        '& .MuiIconButton-root:not(:hover) .MuiSvgIcon-root': { bgcolor: 'background.default' },
        '@media (pointer: coarse)': { height: 44, '& .MuiIconButton-root': { width: 44, height: 44, ml: -1.25 } },
      }}
    >
      <AddStep between={name} place={{ after }} />
    </Box>
  );
}

function JumpTo({ to, isBack }: { to: FlowNode; isBack: boolean }) {
  const { t } = useI18n();
  const { apps, open } = useAgentEditor();
  return <QuietButton onClick={() => open(to.id)} sx={{ textAlign: 'left' }}>{leadsToInWords(to, stepName(to, t, apps), isBack, t)}</QuietButton>;
}

function Apart({ items, selected }: { items: readonly ListItem[]; selected?: string }) {
  const { t } = useI18n();
  return (
    <Box role="group" aria-label={t('agentBuild.apart')}>
      <Typography variant="body2" color="textSecondary" sx={{ mb: 1 }}>{t('agentBuild.apart')}</Typography>
      <Items items={items} selected={selected} isApart />
    </Box>
  );
}

function WayGroup({ way, from, selected }: { way: Way; from: FlowNode; selected?: string }) {
  const { t } = useI18n();
  const { agent, open } = useAgentEditor();
  const title = way.answers ? answersInWords(way.answers, t)
    : ownWaysOf(agent, from).find(({ id }) => id === way.edge.id)?.words
      ?? ruleInWords((way.edge.data as { condition?: unknown } | undefined)?.condition, t)
      ?? t(from.data.type === 'process' ? 'agentEdit.way.ai' : 'agentEdit.way.otherwise');
  return (
    <Box role="group" aria-label={title} sx={{ pl: 2, borderLeft: 2, borderColor: 'divider' }}>
      {way.answers
        ? <Typography variant="body2" color="textSecondary" sx={{ py: 1 }}>{title}</Typography>
        : <QuietButton aria-current={selected === way.edge.id ? 'true' : undefined} onClick={() => open(way.edge.id)} sx={{ mb: 0.5, textAlign: 'left', color: 'text.secondary', fontWeight: 'fontWeightRegular' }}>{title}</QuietButton>}
      {way.items.length > 0 ? <Items items={way.items} selected={selected} way={way} before={from} /> : <AddStep place={{ after: from.id, way: way.edge.id }} />}
    </Box>
  );
}
