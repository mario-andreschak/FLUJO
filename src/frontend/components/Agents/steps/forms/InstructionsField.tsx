'use client';

import { useMemo } from 'react';
import { Box, FormHelperText, FormLabel } from '@mui/material';
import GlobalReferenceEditor from '@/frontend/components/shared/GlobalReferenceEditor';
import { useIsInSetup } from '@/frontend/components/shared/setup/controls';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FlowNode } from '@/shared/types/flow';
import { promptHandoffsForNode } from '@/utils/shared/handoffPrompt';
import { createPromptReferenceSuggestion, promptRefLabel } from '@/utils/shared/promptRefs';
import { appLabel, useAgentEditor } from '../editor';
import { keptAnswers } from '../keptAnswers';
import { appsOf, filesOf } from '../stepEdits';
import { stepName } from '../stepWords';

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
  const isInSetup = useIsInSetup();
  const suggestions = useMemo(() => step ? [...appsOf(agent, step.id).flatMap(node => {
    const { boundServer, enabledTools } = node.data.properties ?? {};
    if (typeof boundServer !== 'string' || !Array.isArray(enabledTools)) return [];
    const app = apps?.find(({ name }) => name === boundServer);
    return enabledTools.map(tool => createPromptReferenceSuggestion(
      { kind: 'tool', server: boundServer, name: String(tool) }, String(tool), app ? appLabel(app) : boundServer,
    ));
  }), ...promptHandoffsForNode(agent, step.id).flatMap(({ targetId, toolName }) => {
    const target = agent.nodes.find(({ id }) => id === targetId);
    return target ? [createPromptReferenceSuggestion({ kind: 'tool', server: 'handoff', name: toolName }, stepName(target, t, apps))] : [];
  }), ...filesOf(agent, step.id).flatMap(({ data: { properties = {} } }) => typeof properties.boundServer === 'string' && typeof properties.uri === 'string'
    ? [createPromptReferenceSuggestion({ kind: 'resource', server: properties.boundServer, name: properties.uri }, properties.uri.split('/').at(-1) || properties.uri, properties.uri)] : []),
  ...keptAnswers(agent, step.id).map(({ step: keeper, ref }) =>
    createPromptReferenceSuggestion(ref, promptRefLabel(ref), t('agentBuild.refs.savedBy', { name: stepName(keeper, t, apps) })))] : [], [agent, apps, step, t]);

  return (
    <Box sx={{ minWidth: 0 }}>
      <FormLabel component="div" sx={{ mb: 0.75, color: 'text.primary', fontWeight: 570 }}>{label}</FormLabel>
      <GlobalReferenceEditor
        value={value}
        onChange={onChange}
        suggestions={suggestions}
        enhancedHitlist
        opensWithSlash
        placeholder={placeholder}
        minRows={isInSetup ? minRows * 2 : minRows}
        ariaLabel={label}
        dataTour="agent-instructions"
      />
      <FormHelperText>{help ?? t('agentEdit.instructions.help')}</FormHelperText>
    </Box>
  );
}
