'use client';

import { useId, useState } from 'react';
import { Box, Button, Stack, Typography } from '@mui/material';
import { DetailsHead, Facts, MoreMenu, Section } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { a2aService } from '@/frontend/services/a2a';
import type { A2APeerView } from '@/shared/types/a2a';
import OutsideFailure, { failureOf, type Failure } from './OutsideFailure';

/** An agent of another program: what it can do, whether it answers, and where it is. */
export default function OutsideDetails({ agent, onChanged, onRemove }: { agent: A2APeerView; onChanged: (agent: A2APeerView) => void; onRemove: () => void }) {
  const { t } = useI18n();
  const id = useId();
  const [isChecking, setIsChecking] = useState(false);
  const [answers, setAnswers] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const { name, card, endpointUrl } = agent;

  const check = async (confirmedOrigin?: string) => {
    setIsChecking(true);
    setAnswers(false);
    setFailure(null);
    try {
      onChanged(await a2aService.refreshPeer(agent.id, confirmedOrigin ? { confirmedOrigin } : {}));
      setAnswers(true);
    } catch (error) {
      setFailure(failureOf(error));
    } finally {
      setIsChecking(false);
    }
  };

  return (
    <Stack component="section" aria-labelledby={id} data-outside-agent={agent.id} spacing={2.5}>
      <DetailsHead
        id={id}
        name={name}
        about={t('machines.outside.what')}
        menu={<MoreMenu label={t('machines.more', { name })} items={[{ key: 'remove', label: t('fleet.outside.remove'), onSelect: onRemove }]} />}
      >
        <Button variant="outlined" color="inherit" disabled={isChecking} onClick={() => { void check(); }}>{t('fleet.outside.check')}</Button>
      </DetailsHead>
      <Box aria-live="polite">
        {answers && <Typography variant="body2" color="success.main">{t('fleet.outside.checked', { name })}</Typography>}
        {failure && <OutsideFailure failure={failure} isBusy={isChecking} onAgree={(address) => { void check(address); }} />}
      </Box>
      {card.description && <Typography sx={{ overflowWrap: 'anywhere' }}>{card.description}</Typography>}
      <Typography color="textSecondary">{t('machines.outside.how')}</Typography>
      {card.skills.length > 0 && (
        <Section title={t('machines.outside.can')}>
          <Facts facts={card.skills.map((skill) => ({ label: skill.name, value: skill.description }))} />
        </Section>
      )}
      <Facts facts={[{ label: t('fleet.outside.address'), value: endpointUrl }]} />
    </Stack>
  );
}
