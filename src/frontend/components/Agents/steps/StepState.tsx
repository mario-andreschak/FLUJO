'use client';

import type { AtWork } from '@/frontend/components/Flow/FlowManager/FlowBuilder/Canvas/mapEditing';
import { StatusLabel } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';

/** What a try does at this step right now, or what a person must still do so that the step works. */
export default function StepState({ id, atWork, problem }: { id: string; atWork?: AtWork; problem?: string }) {
  const { t } = useI18n();
  if (atWork?.step === id) {
    return atWork.waitsForPerson
      ? <StatusLabel state="needs-you" label={t('agentPage.waitsForAnswer')} />
      : <StatusLabel state="working" label={t('agentBuild.works')} />;
  }
  return problem ? <StatusLabel state="needs-you" label={problem} /> : null;
}
