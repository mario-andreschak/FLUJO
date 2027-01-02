import type { SvgIconComponent } from '@mui/icons-material';
import AutoAwesomeOutlined from '@mui/icons-material/AutoAwesomeOutlined';
import BookmarkBorderRounded from '@mui/icons-material/BookmarkBorderRounded';
import BuildOutlined from '@mui/icons-material/BuildOutlined';
import ChecklistRounded from '@mui/icons-material/ChecklistRounded';
import ForumOutlined from '@mui/icons-material/ForumOutlined';
import FormatListBulletedRounded from '@mui/icons-material/FormatListBulletedRounded';
import GroupsOutlined from '@mui/icons-material/GroupsOutlined';
import HowToVoteOutlined from '@mui/icons-material/HowToVoteOutlined';
import LowPriorityRounded from '@mui/icons-material/LowPriorityRounded';
import ShieldOutlined from '@mui/icons-material/ShieldOutlined';
import ViewColumnOutlined from '@mui/icons-material/ViewColumnOutlined';
import { normalizeUltracodeSetting } from '@/shared/types/workflow';
import { parseKvRef } from '@/utils/shared/resolveKvRefs';
import { isStepKind } from './stepLook';
import type { useI18n } from '@/frontend/contexts/I18nContext';
import type { StepData } from './stepWords';
import {
  DEFAULT_AT_ONCE, atOnceOf, inputOfAi, inputOfHelper, jobsOf, outputOfAi, severalAgents, shownOfHelper, textOf, writtenJobs, type AiInput, type StepValues,
} from './stepValues';

type Words = Pick<ReturnType<typeof useI18n>, 't' | 'formatNumber'>;

/** A setting of a step, short enough for the map. */
export interface StepMark {
  key: string;
  icon: SvgIconComponent;
  /** Missing where the sign says enough. */
  text?: string;
  /** What leads to, for two that belong together. */
  then?: string;
  /** The whole sentence, for the pointer and for a screen reader. */
  says: string;
}

const GETS = { 'full-history': 'agentStep.gets.all', 'latest-message': 'agentStep.gets.latest', isolated: 'agentStep.gets.own' } as const satisfies Record<AiInput, string>;

function marksOfAi(values: StepValues, { t }: Words): StepMark[] {
  const gets = t(GETS[inputOfAi(values)]);
  const passes = t(outputOfAi(values) === 'latest-message' ? 'agentStep.passes.answer' : 'agentStep.passes.all');
  return [
    { key: 'io', icon: ForumOutlined, text: gets, then: passes, says: t('agentStep.getsAndPasses', { gets, passes }) },
    ...(values.requireApprovalForWrites === true ? [{ key: 'asks', icon: ShieldOutlined, says: t('agentEdit.askFirst') }] : []),
    ...(values.enableTodoTool === true ? [{ key: 'checklist', icon: ChecklistRounded, says: t('agentEdit.checklist') }] : []),
    ...(normalizeUltracodeSetting(values.ultracode) === 'off' ? [] : [{ key: 'helpers', icon: GroupsOutlined, says: t('agentEdit.workflows') }]),
  ];
}

function marksOfHelper(values: StepValues, { t, formatNumber }: Words): StepMark[] {
  const input = inputOfHelper(values);
  const gets = t(input === 'isolated' ? 'agentStep.gets.task' : GETS[input]);
  const passes = t(shownOfHelper(values) === 'final-only' ? 'agentStep.passes.answer' : 'agentStep.passes.all');
  const jobs = jobsOf(values);
  const limit = atOnceOf(values);
  const written = writtenJobs(values).filter(job => job.trim()).length;
  const jobsText = {
    one: undefined,
    list: written ? t('agentStep.mark.jobs', { count: formatNumber(written) }) : undefined,
    each: t('agentStep.jobs.each'),
    several: severalAgents(values).length ? t('agentStep.mark.agents', { count: formatNumber(severalAgents(values).length) }) : t('agentStep.jobs.several'),
  }[jobs];
  const order = limit === 1 ? t('agentStep.order.inTurn') : t('agentStep.mark.atOnce', { count: formatNumber(limit ?? DEFAULT_AT_ONCE) });
  return [
    { key: 'io', icon: ForumOutlined, text: gets, then: passes, says: t('agentStep.getsAndShows', { gets, passes }) },
    ...(jobsText ? [{ key: 'jobs', icon: jobs === 'several' ? GroupsOutlined : FormatListBulletedRounded, text: jobsText, says: jobsText }] : []),
    ...(jobsText || limit ? [{ key: 'order', icon: limit === 1 ? LowPriorityRounded : ViewColumnOutlined, text: order, says: order }] : []),
  ];
}

function marksOfFixed(values: StepValues, { t, formatNumber }: Words): StepMark[] {
  const kinds = Array.isArray(values.entries) ? values.entries.map(entry => (entry as { kind?: unknown } | null)?.kind) : [];
  const words = [
    ['message', 'agentEdit.fixed.text', ForumOutlined], ['toolCall', 'agentEdit.fixed.tool', BuildOutlined],
    ['modelDecision', 'agentEdit.kind.process', AutoAwesomeOutlined], ['humanGate', 'agentEdit.kind.human', HowToVoteOutlined],
  ] as const;
  return words.flatMap(([kind, name, icon]) => {
    const count = kinds.filter(one => one === kind).length;
    if (!count) return [];
    const text = t('agentStep.mark.fixed', { what: t(name), count: formatNumber(count) });
    return [{ key: kind, icon, text, says: text }];
  });
}

function marksOfPerson({ mode }: StepValues, { t }: Words): StepMark[] {
  const known = mode === 'input' || mode === 'edit' ? mode : 'approval';
  return [{ key: 'mode', icon: HowToVoteOutlined, text: t(`flows.human.mode.${known}`), says: t(`flows.human.modeHelp.${known}`) }];
}

function marksOfKept(values: StepValues, { t }: Words): StepMark[] {
  const names = [values.captureVariable, values.captureResource, parseKvRef(textOf(values.captureKv)).key, values.outputVariable].map(textOf).filter(Boolean);
  return [...new Set(names)].map(name => ({ key: `kept:${name}`, icon: BookmarkBorderRounded, text: name, says: t('agentStep.mark.keeps', { name }) }));
}

const MARKS = { process: marksOfAi, subflow: marksOfHelper, static: marksOfFixed, human: marksOfPerson } as const;

/** What was chosen for a step, as the map shows it. From the step alone, so that every picture of an agent shows it too. */
export function stepMarks({ type, properties = {} }: StepData, words: Words): StepMark[] {
  if (!isStepKind(type) || !(type in MARKS)) return [];
  return [...MARKS[type as keyof typeof MARKS](properties, words), ...marksOfKept(properties, words)];
}
