'use client';

import React, { useMemo } from 'react';
import {
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Box,
  Typography,
} from '@mui/material';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import type { MCPToolParameterPresets, MCPToolResponse } from '@/shared/types/mcp';
import { useI18n } from '@/frontend/contexts/I18nContext';
import ToolPresetFields, { propertiesOf } from './ToolPresetFields';

interface ToolParameterPresetsEditorProps {
  tools: MCPToolResponse[];
  value?: MCPToolParameterPresets;
  onChange: (value: MCPToolParameterPresets) => void;
  title?: string;
  description?: string;
  workspaceRoots?: string[];
}

export default function ToolParameterPresetsEditor({
  tools,
  value = {},
  onChange,
  title,
  description,
  workspaceRoots,
}: ToolParameterPresetsEditorProps) {
  const { t, tp } = useI18n();
  const configurableTools = useMemo(
    () => tools.filter((tool) => Object.keys(propertiesOf(tool)).length > 0),
    [tools],
  );

  return (
    <Box>
      <Typography variant="subtitle1" component="h3" sx={{ fontWeight: 700 }}>{title ?? t('mcp.presets.title')}</Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5, mb: 1.5 }}>
        {description ?? t('mcp.presets.description')}
      </Typography>
      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1.5 }}>
        {t('mcp.presets.references', { globalReference: '${global:NAME}' })}
      </Typography>

      {configurableTools.length === 0 ? (
        <Typography variant="body2" color="text.secondary">{t('mcp.presets.empty')}</Typography>
      ) : configurableTools.map((tool) => {
        const presetCount = Object.keys(value[tool.name] ?? {}).length;
        return (
          <Accordion key={tool.name} disableGutters variant="outlined" slots={{ heading: 'h4' }}>
            <AccordionSummary expandIcon={<ExpandMoreIcon />}>
              <Box sx={{ minWidth: 0 }}>
                <Typography variant="subtitle2" component="span" sx={{ display: 'block', overflowWrap: 'anywhere' }}>
                  {t('mcp.presets.toolTitle', { tool: tool.title || tool.name })}
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  {presetCount > 0
                    ? tp('mcp.presets.count', presetCount)
                    : t('mcp.presets.configure')}
                </Typography>
              </Box>
            </AccordionSummary>
            <AccordionDetails>
              <ToolPresetFields
                tool={tool}
                value={value}
                onChange={onChange}
                workspaceRoots={workspaceRoots}
                placeholder={t('mcp.presets.placeholder', { globalReference: '${global:NAME}' })}
              />
            </AccordionDetails>
          </Accordion>
        );
      })}
    </Box>
  );
}
