'use client';

import { useMemo } from 'react';
import { Box, FormHelperText, FormLabel } from '@mui/material';
import GlobalReferenceEditor from '@/frontend/components/shared/GlobalReferenceEditor';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FlowNode } from '@/shared/types/flow';
import { createPromptReferenceSuggestion } from '@/utils/shared/promptRefs';
import { appLabel, useAgentEditor } from '../editor';
import { appsOf } from '../stepEdits';

/** A text for an AI, with tools and saved values as words that keep working when something is renamed. */
export default function InstructionsField({ step, label, help, value, onChange, placeholder, minRows = 5 }: {
  step?: FlowNode;
  label: string;
  help?: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  minRows?: number;
}) {
  const { t } = useI18n();
  const { agent, apps } = useAgentEditor();
  const suggestions = useMemo(() => step ? appsOf(agent, step.id).flatMap(node => {
    const { boundServer, enabledTools } = node.data.properties ?? {};
    if (typeof boundServer !== 'string' || !Array.isArray(enabledTools)) return [];
    const app = apps?.find(({ name }) => name === boundServer);
    return enabledTools.map(tool => createPromptReferenceSuggestion(
      { kind: 'tool', server: boundServer, name: String(tool) }, String(tool), app ? appLabel(app) : boundServer,
    ));
  }) : [], [agent, apps, step]);

  return (
    <Box sx={{ minWidth: 0 }}>
      <FormLabel component="div" sx={{ mb: 0.75, color: 'text.primary', fontWeight: 570 }}>{label}</FormLabel>
      <GlobalReferenceEditor
        value={value}
        onChange={onChange}
        suggestions={suggestions}
        enhancedHitlist
        placeholder={placeholder}
        minRows={minRows}
        ariaLabel={label}
        dataTour="agent-instructions"
      />
      <FormHelperText>{help ?? t('agentEdit.instructions.help')}</FormHelperText>
    </Box>
  );
}
