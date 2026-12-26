'use client';

import { useState } from 'react';
import { Box, Checkbox, FormControlLabel, InputAdornment, Stack, TextField, Typography } from '@mui/material';
import SearchRounded from '@mui/icons-material/SearchRounded';
import { ForOneself } from '@/frontend/access/LookOnly';
import { Found, LongList, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { MCPToolResponse } from '@/shared/types/mcp';
import { getMCPToolDisplayName, getMCPToolSection } from '@/frontend/components/Flow/FlowManager/FlowBuilder/Modals/mcpToolPresentation';

const LONG_LIST = 8;
const SECTIONS = ['readOnly', 'otherChanges', 'destructive'] as const;

/** Which tools of an app may be used, those that only read first. */
export default function ToolChoices({ tools, chosen, onChange }: {
  tools: readonly MCPToolResponse[];
  chosen: readonly string[];
  onChange: (chosen: string[]) => void;
}) {
  const { t } = useI18n();
  const [search, setSearch] = useState('');
  const wanted = search.trim().toLocaleLowerCase();
  const found = tools.filter(tool => `${getMCPToolDisplayName(tool)} ${tool.name} ${tool.description ?? ''}`.toLocaleLowerCase().includes(wanted));
  const names = tools.map(({ name }) => name);
  const count = names.filter(name => chosen.includes(name)).length;
  const toggle = (name: string, isOn: boolean) => onChange(isOn ? [...chosen, name] : chosen.filter(item => item !== name));
  return (
    <Box role="group" aria-label={t('agentEdit.app.tools')}>
      <Stack direction="row" sx={{ alignItems: 'center', flexWrap: 'wrap', gap: 0.5, mb: 1 }}>
        <Typography component="h4" variant="subtitle2" sx={{ flex: 1, minWidth: 140 }}>{t('agentEdit.app.toolsCount', { count, all: tools.length })}</Typography>
        {count < names.length && <QuietButton changes onClick={() => onChange([...new Set([...chosen, ...names])])}>{t('agentEdit.app.all')}</QuietButton>}
        {count > 0 && <QuietButton changes onClick={() => onChange([])}>{t('agentEdit.app.none')}</QuietButton>}
      </Stack>
      {tools.length > LONG_LIST && (
        <ForOneself>
          <TextField
            fullWidth
            size="small"
            type="search"
            value={search}
            onChange={event => setSearch(event.target.value)}
            placeholder={t('agentEdit.app.searchTools')}
            slotProps={{ htmlInput: { 'aria-label': t('agentEdit.app.searchTools') }, input: { startAdornment: <InputAdornment position="start"><SearchRounded fontSize="small" /></InputAdornment> } }}
            sx={{ mb: 1.5 }}
          />
          <Found search={search} count={found.length} />
        </ForOneself>
      )}
      <Stack spacing={2}>
        {SECTIONS.map(section => {
          const items = found.filter(tool => getMCPToolSection(tool) === section);
          if (!items.length) return null;
          return (
            <Box key={section} role="group" aria-label={t(`agentEdit.app.${section}`)}>
              <Typography variant="body2" color="textSecondary" sx={{ mb: 0.5 }}>{t(`agentEdit.app.${section}`)}</Typography>
              <LongList main items={items} itemKey={({ name }) => name}>
                {tool => (
                  <FormControlLabel
                    sx={{ display: 'flex', alignItems: 'flex-start', mr: 0 }}
                    control={<Checkbox size="small" sx={{ py: 0.5 }} checked={chosen.includes(tool.name)} onChange={(_event, isOn) => toggle(tool.name, isOn)} />}
                    label={(
                      <Box sx={{ py: 0.5, minWidth: 0, overflowWrap: 'anywhere' }}>
                        <Typography component="div">{getMCPToolDisplayName(tool)}</Typography>
                        {tool.description && <Typography component="div" variant="body2" color="textSecondary">{tool.description}</Typography>}
                      </Box>
                    )}
                  />
                )}
              </LongList>
            </Box>
          );
        })}
        {!found.length && <Typography color="textSecondary">{t(tools.length ? 'agentEdit.nothingFound' : 'agentEdit.app.hasNoTools')}</Typography>}
      </Stack>
    </Box>
  );
}
