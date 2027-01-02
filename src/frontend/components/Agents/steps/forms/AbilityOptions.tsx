'use client';

import { Checkbox, FormControlLabel, FormGroup, FormHelperText } from '@mui/material';
import { useHasControl } from '@/frontend/components/shared/setup/controls';
import { Group } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { PERSONA_NATIVE_ABILITY_IDS, type PersonaNativeAbilityId } from '@/shared/types/enduringAgent';
import type { FlowNode } from '@/shared/types/flow';
import { useStep } from '../editor';
import { Choice } from './parts';

/** Left out of "Learns and keeps things in order": they delete, or steer the work of the agent itself. */
const ONLY_IN_ALL = new Set<PersonaNativeAbilityId>(['forget', 'work_item_goal_create', 'work_item_runtime_read']);

const SETS: Record<'off' | 'context' | 'helpful' | 'full', readonly PersonaNativeAbilityId[]> = {
  off: [],
  context: ['recall'],
  helpful: PERSONA_NATIVE_ABILITY_IDS.filter(id => !ONLY_IN_ALL.has(id)),
  full: PERSONA_NATIVE_ABILITY_IDS,
};

/** What this step may do with the memory and the tasks of an agent with memory. */
export default function AbilityOptions({ step, title }: { step: FlowNode; title: string }) {
  const { t } = useI18n();
  const { values, set } = useStep(step);
  useHasControl('properties.personaTools');
  const stored: unknown[] = Array.isArray(values.personaTools) ? values.personaTools : [];
  const chosen = PERSONA_NATIVE_ABILITY_IDS.filter(id => stored.includes(id));
  const known = (Object.keys(SETS) as (keyof typeof SETS)[]).find(key => SETS[key].length === chosen.length && SETS[key].every(id => chosen.includes(id)));
  const store = (abilities: readonly PersonaNativeAbilityId[]) => set({ personaTools: [...abilities] });
  return (
    <Group title={title}>
      <Choice
        label={t('agentEdit.abilities.label')}
        help={t('agentEdit.abilities.help')}
        value={known ?? 'own'}
        options={([...(Object.keys(SETS) as (keyof typeof SETS)[]), ...(known ? [] : ['own' as const])]).map(value => ({ value, label: t(`agentEdit.abilities.${value}`) }))}
        onChange={next => { if (next !== 'own') store(SETS[next]); }}
      />
      {chosen.length > 0 && (
        <FormGroup>
          {PERSONA_NATIVE_ABILITY_IDS.map(id => (
            <FormControlLabel
              key={id}
              label={t(`agentEdit.ability.${id}`)}
              control={<Checkbox size="small" checked={chosen.includes(id)} onChange={(_event, isOn) => store(PERSONA_NATIVE_ABILITY_IDS.filter(item => item === id ? isOn : chosen.includes(item)))} />}
            />
          ))}
          {chosen.includes('forget') && <FormHelperText>{t('agentEdit.ability.forget.help')}</FormHelperText>}
        </FormGroup>
      )}
    </Group>
  );
}
