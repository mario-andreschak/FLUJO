'use client';

import { useMemo } from 'react';
import { Box, Checkbox, FormControlLabel, Stack, Typography } from '@mui/material';
import GlobalReferenceEditor from '@/frontend/components/shared/GlobalReferenceEditor';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useStorage } from '@/frontend/contexts/StorageContext';
import type { MCPToolParameterPresets, MCPToolResponse } from '@/shared/types/mcp';
import { coercePresetEditorValue, presetEditorValue } from '@/utils/shared/toolParameterPresets';

export function propertiesOf(tool: MCPToolResponse): Record<string, Record<string, unknown>> {
  const properties = (tool.inputSchema as { properties?: unknown } | undefined)?.properties;
  return properties && typeof properties === 'object' && !Array.isArray(properties)
    ? properties as Record<string, Record<string, unknown>>
    : {};
}

/** The fields of one tool, each with a checkbox that says whether the tool always gets the value beside it. */
export default function ToolPresetFields({ tool, value = {}, onChange, workspaceRoots, placeholder }: {
  tool: MCPToolResponse;
  value?: MCPToolParameterPresets;
  onChange: (value: MCPToolParameterPresets) => void;
  workspaceRoots?: string[];
  placeholder: string;
}) {
  const { globalEnvVars } = useStorage();
  const { t } = useI18n();
  const globalNames = useMemo(() => Object.keys(globalEnvVars).sort((a, b) => a.localeCompare(b)), [globalEnvVars]);
  const { [tool.name]: ownValues = {}, ...others } = value;

  const save = (values: Record<string, unknown>) =>
    onChange(Object.keys(values).length ? { ...value, [tool.name]: values } : others);
  const setParameter = (parameter: string, next: unknown) => save({ ...ownValues, [parameter]: next ?? '' });
  const dropParameter = (parameter: string) =>
    save(Object.fromEntries(Object.entries(ownValues).filter(([name]) => name !== parameter)));

  return (
    <Stack spacing={2}>
      {Object.entries(propertiesOf(tool)).map(([parameter, schema]) => {
        const isSet = Object.hasOwn(ownValues, parameter);
        return (
          <Box key={parameter} sx={{ display: 'flex', flexWrap: 'wrap', columnGap: 1, alignItems: 'flex-start' }}>
            <FormControlLabel
              sx={{ flex: '1 1 180px', minWidth: 0, mr: 0 }}
              control={<Checkbox checked={isSet} onChange={event => event.target.checked ? setParameter(parameter, '') : dropParameter(parameter)} />}
              label={(
                <Box>
                  <Typography variant="body2" sx={{ fontFamily: 'monospace', overflowWrap: 'anywhere' }}>{parameter}</Typography>
                  <Typography variant="caption" color="text.secondary">{typeof schema.type === 'string' ? schema.type : 'unknown'}</Typography>
                </Box>
              )}
            />
            <Box sx={{ flex: '2 1 240px', minWidth: 0 }}>
              <GlobalReferenceEditor
                value={isSet ? presetEditorValue(ownValues[parameter]) : ''}
                onChange={next => setParameter(parameter, coercePresetEditorValue(next, schema))}
                globalNames={globalNames}
                enhancedHitlist
                workspaceRoots={workspaceRoots}
                multiline={false}
                disabled={!isSet}
                placeholder={placeholder}
                ariaLabel={t('mcp.presets.valueLabel', { tool: tool.name, parameter })}
              />
              {typeof schema.description === 'string' && (
                <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>{schema.description}</Typography>
              )}
            </Box>
          </Box>
        );
      })}
    </Stack>
  );
}
