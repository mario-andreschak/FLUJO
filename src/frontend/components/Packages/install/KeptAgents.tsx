'use client';

import { Box, Typography } from '@mui/material';
import { agentPageAddress } from '@/frontend/components/Agents/useAgentsAddress';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { KeptAgent } from '@/shared/types/package/install';

/** The agents in which the person and the new version changed the same. What does not count now is one of their versions. */
export default function KeptAgents({ agents }: { agents: KeptAgent[] }) {
  const { t, formatList } = useI18n();
  return agents.map(({ id, name, isBoth, isRebuilt, goneSteps }) => (
    <Box key={id}>
      <Typography sx={{ overflowWrap: 'anywhere' }}>{name}</Typography>
      <Typography variant="body2" color="textSecondary" sx={{ overflowWrap: 'anywhere' }}>
        {[
          isRebuilt && t('packages.install.agent.rebuilt'),
          isBoth && t('packages.install.agent.both'),
          goneSteps && t('packages.install.agent.gone', { steps: formatList(goneSteps) }),
        ].filter(Boolean).join(' ')}
      </Typography>
      <QuietButton size="small" sx={{ ml: -1 }} href={agentPageAddress(id, { tab: 'versions' })} aria-label={`${t('agentEdit.tab.versions')}: ${name}`}>
        {t('agentEdit.tab.versions')}
      </QuietButton>
    </Box>
  ));
}
