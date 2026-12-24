import { useCallback, useMemo } from 'react';
import { useAskFlujoPage } from '@/frontend/contexts/AskFlujoContext';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useLater } from '@/frontend/hooks/timing';
import type { AskFlujoUiAction } from '@/frontend/types/askFlujo';
import { highlightAskFlujoElement } from '@/frontend/utils/askFlujoActions';
import type { Model } from '@/shared/types/model';
import type { ModelChanges } from '@/shared/types/model/changes';
import { nameOfModel } from './modelOrder';

const TEXTS = [
  'displayName', 'description', 'promptTemplate', 'temperature', 'reasoningEffort', 'thinkingLevel', 'serviceTier',
] as const;
const NUMBERS = ['thinkingBudget', 'contextWindow', 'maxTurns', 'maxTokens'] as const;
/** The parts of the connection belong together and wait for the person's Save, so they can only be shown. */
const SHOWN = ['name', 'baseUrl', 'azureApiVersion'] as const;

const withoutKey = (model: Model) => ({ ...model, ApiKey: model.ApiKey ? '[REDACTED]' : '' });

function highlight(id: string, field: string): boolean {
  const root = [...document.querySelectorAll('[data-ask-flujo-model-id]')].find(element => element.getAttribute('data-ask-flujo-model-id') === id);
  const named = [...root?.querySelectorAll('[name]') ?? []].find(element => element.getAttribute('name') === field);
  return highlightAskFlujoElement(named?.closest('.MuiFormControl-root') ?? root ?? null);
}

/** What Ask FLUJO sees of the page, and the fields of the open AI it can change for the person. */
export function useAskFlujoModels({ models, search, open, onChange }: {
  models: readonly Model[];
  search: string;
  open: Model | undefined;
  onChange: (model: Model, changes: ModelChanges) => void;
}) {
  const { t } = useI18n();
  const later = useLater();
  const fields = useMemo(() => [...TEXTS, ...NUMBERS].map(field => ({ kind: 'model-field', field })), []);

  const handle = useCallback((action: AskFlujoUiAction) => {
    const { kind, field } = action.target;
    if (!open || kind !== 'model-field' || !field) return { success: false, message: 'That model UI target is not supported.' };
    if (action.type === 'highlight') {
      const isShown = highlight(open.id, field);
      return { success: isShown, message: isShown ? `Highlighted ${field}.` : `Could not find ${field} on screen.` };
    }
    const isText = TEXTS.some(item => item === field);
    if (!isText && !NUMBERS.some(item => item === field)) {
      return { success: false, message: `The model field "${field}" is read-only for Ask FLUJO.` };
    }
    if (isText ? typeof action.value !== 'string' : typeof action.value !== 'number' || !Number.isFinite(action.value)) {
      return { success: false, message: `${field} must be ${isText ? 'text' : 'a finite number'}.` };
    }
    onChange(open, { [field]: action.value });
    later(() => highlight(open.id, field), 'frame');
    return { success: true, message: `Changed ${field}. It is saved; the person can undo it.` };
  }, [later, onChange, open]);

  useAskFlujoPage({
    scopeId: open ? `model:${open.id}` : 'models:dashboard',
    pageType: open ? 'model' : 'models',
    route: '/models',
    title: open ? nameOfModel(open) : t('aiModels.title'),
    ...(open ? { identifiers: { modelId: open.id } } : {}),
    data: open ? { model: withoutKey(open), saved: true } : { models: models.map(withoutKey), searchTerm: search },
    capabilities: {
      ...(open ? { editableTargets: fields, highlightTargets: [...fields, ...SHOWN.map(field => ({ kind: 'model-field', field }))] } : {}),
      notes: ['API keys are never included in Ask FLUJO context and cannot be edited by Ask FLUJO.'],
    },
  }, handle, open ? 100 : undefined);
}
