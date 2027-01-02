'use client';

import { useState } from 'react';
import { useHasControl } from '@/frontend/components/shared/setup/controls';
import { CheckedField, Group } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FlowNode } from '@/shared/types/flow';
import { buildKvRef, isValidKvName, parseKvRef, type KvRefScope } from '@/utils/shared/resolveKvRefs';
import { useStep } from '../editor';
import { Choice, SavedName } from './parts';

const text = (value: unknown) => typeof value === 'string' ? value : undefined;

/** Keeps the answer of a step so that later steps, or later runs, can use it. */
export default function SavedAnswer({ step }: { step: FlowNode }) {
  const { t } = useI18n();
  const { values, set } = useStep(step);
  useHasControl('properties.captureVariable', 'properties.captureResource', 'properties.captureKv');
  const kept = parseKvRef(text(values.captureKv) ?? '');
  const [scope, setScope] = useState<KvRefScope>(kept.scope);
  return (
    <Group title={t('agentEdit.saved.title')}>
      <SavedName
        label={t('agentEdit.saved.variable')}
        help={t('agentEdit.saved.variable.help')}
        value={text(values.captureVariable)}
        onChange={captureVariable => set({ captureVariable })}
      />
      <CheckedField<{ name: string | undefined }>
        label={t('agentEdit.saved.file')}
        help={t('agentEdit.saved.file.help')}
        wrong={t('agentEdit.saved.wrongName')}
        shown={text(values.captureResource) ?? ''}
        read={name => ({ name: name.trim() || undefined })}
        onChange={({ name }) => set({ captureResource: name })}
      />
      <CheckedField<{ key: string }>
        label={t('agentEdit.saved.forever')}
        help={t('agentEdit.saved.forever.help')}
        wrong={t('agentEdit.saved.wrongName')}
        shown={kept.key ?? ''}
        read={key => !key.trim() || isValidKvName(key.trim()) ? { key: key.trim() } : null}
        onChange={({ key }) => set({ captureKv: buildKvRef(scope, key) || undefined })}
      />
      {kept.key && (
        <Choice<KvRefScope>
          label={t('agentEdit.saved.scope')}
          value={scope}
          options={[
            { value: 'flow', label: t('agentEdit.saved.scope.agent') },
            { value: 'folder', label: t('agentEdit.saved.scope.folder') },
            { value: 'global', label: t('agentEdit.saved.scope.all') },
          ]}
          onChange={next => {
            setScope(next);
            set({ captureKv: buildKvRef(next, kept.key) });
          }}
        />
      )}
    </Group>
  );
}
