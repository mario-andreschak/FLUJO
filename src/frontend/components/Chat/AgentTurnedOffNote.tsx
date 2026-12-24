'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Alert } from '@mui/material';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { personasService } from '@/frontend/services/personas';
import type { Persona } from '@/shared/types/enduringAgent';
import { createLogger } from '@/utils/logger/index';

const log = createLogger('frontend/components/Chat/AgentTurnedOffNote');

/** A message to an agent that is turned off waits. This says so and turns the agent on. */
export default function AgentTurnedOffNote({ personaId, refreshKey }: { personaId: string; refreshKey: string }) {
  const { t } = useI18n();
  const [persona, setPersona] = useState<Persona | null>(null);
  const load = useCallback(() => personasService.list()
    .then((personas) => setPersona(personas.find(({ id }) => id === personaId) ?? null))
    .catch((cause) => log.warn('Could not read whether the agent is turned on', cause)), [personaId]);
  useEffect(() => {
    void load();
    window.addEventListener('focus', load);
    return () => window.removeEventListener('focus', load);
  }, [load, refreshKey]);

  if (persona?.id !== personaId || (persona.lifecycleState !== 'disabled' && persona.lifecycleState !== 'sleeping')) return null;
  return (
    <Alert
      severity="info"
      sx={{ mb: 1 }}
      action={(
        <QuietButton size="small" onClick={() => void personasService.update(personaId, { lifecycleState: 'idle' }).finally(load)}>
          {t('agentPage.turnOn')}
        </QuietButton>
      )}
    >
      {t('chat.agentOff', { name: persona.name })}
    </Alert>
  );
}
