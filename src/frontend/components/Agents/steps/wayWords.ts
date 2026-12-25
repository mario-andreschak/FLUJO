import type { Translator } from '@/frontend/i18n/core';
import { VALUELESS_CONDITION_KINDS, isEdgeCondition } from '@/utils/shared/edgeConditions';

/** The rule of a connection in words. Without a rule there is nothing to say. */
export function ruleInWords(rule: unknown, t: Translator): string | undefined {
  if (!isEdgeCondition(rule)) return undefined;
  const words = [rule.variable, t(`agentEdit.way.${rule.kind}`), ...(VALUELESS_CONDITION_KINDS.includes(rule.kind) ? [] : [`“${rule.value ?? ''}”`])].filter(Boolean).join(' ');
  return rule.negate ? t('agentEdit.way.not', { rule: words }) : words;
}
