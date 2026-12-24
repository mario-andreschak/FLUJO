'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Alert } from '@mui/material';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n/messages';
import { personasService } from '@/frontend/services/personas';
import type { Persona } from '@/shared/types/enduringAgent';
import { createLogger } from '@/utils/logger/index';

const log = createLogger('frontend/components/Chat/AgentTurnedOffNote');

const turnOn = (id: string): Promise<unknown> => personasService.update(id, { lifecycleState: 'idle' });

interface Reason {
  text: TranslationKey;
  button: TranslationKey;
  help: (personaId: string) => Promise<unknown>;
}

/** Why an agent does not answer now, and what makes it answer again. */
const REASONS: Partial<Record<Persona['lifecycleState'], Reason>> = {
  disabled: { text: 'chat.agentOff', button: 'agentPage.turnOn', help: turnOn },
  sleeping: { text: 'chat.agentPaused', button: 'agentPage.turnOn', help: turnOn },
  error: { text: 'chat.agentFailed', button: 'agentPage.stuck.repair', help: (id) => personasService.recoverRuntime(id) },
};

/** A message to an agent that does not work now waits. This says so and gets the agent going. */
export default function AgentTurnedOffNote({ personaId, refreshKey }: { personaId: string; refreshKey: string }) {
  const { t } = useI18n();
  const [persona, setPersona] = useState<Persona | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(() => personasService.list()
    .then((personas) => setPersona(personas.find(({ id }) => id === personaId) ?? null))
    .catch((cause) => log.warn('Could not read whether the agent is turned on', cause)), [personaId]);
  useEffect(() => {
    void load();
    window.addEventListener('focus', load);
    return () => window.removeEventListener('focus', load);
  }, [load, refreshKey]);

  const reason = persona?.id === personaId ? REASONS[persona.lifecycleState] : undefined;
  if (!persona || !reason) return null;
  const help = async () => {
    setFailed(false);
    await reason.help(personaId).catch((cause) => {
      log.warn('Could not get the agent going', cause);
      setFailed(true);
    });
    await load();
  };
  return (
    <Alert
      severity={persona.lifecycleState === 'error' || failed ? 'warning' : 'info'}
      sx={{ mb: 1 }}
      action={<QuietButton size="small" onClick={() => void help()}>{t(reason.button)}</QuietButton>}
    >
      {t(reason.text, { name: persona.name })}
      {failed ? <> {t('chat.agentStillOff')}</> : null}
    </Alert>
  );
}
