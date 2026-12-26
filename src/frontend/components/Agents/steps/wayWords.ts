import type { Translator } from '@/frontend/i18n/core';
import type { FlowNode } from '@/shared/types/flow';
import { VALUELESS_CONDITION_KINDS, isEdgeCondition } from '@/utils/shared/edgeConditions';
import type { HumanRoute } from '@/utils/shared/humanStep';

/** Which answers of a person lead along a way. */
export function answersInWords(answers: readonly HumanRoute[], t: Translator): string {
  const [first] = answers;
  if (!first) return t('agentBuild.answer.never');
  return t(answers.length > 1 ? 'agentBuild.answer.any' : `agentEdit.answer.${first}`);
}

/** Where a way leads to, as a sentence about the agent. */
export const leadsToInWords = (to: Pick<FlowNode, 'data'>, name: string, isBack: boolean, t: Translator): string =>
  to.data.type === 'finish' ? t('agentEdit.kind.finish.about') : t(isBack ? 'agentEdit.goesBackTo' : 'agentBuild.goesOnWith', { name });

/** The rule of a connection in words. Without a rule there is nothing to say. */
export function ruleInWords(rule: unknown, t: Translator): string | undefined {
  if (!isEdgeCondition(rule)) return undefined;
  const words = [rule.variable, t(`agentEdit.way.${rule.kind}`), ...(VALUELESS_CONDITION_KINDS.includes(rule.kind) ? [] : [`“${rule.value || '…'}”`])].filter(Boolean).join(' ');
  return rule.negate ? t('agentEdit.way.not', { rule: words }) : words;
}
