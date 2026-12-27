"use client";

import React, { useState } from 'react';
import type { Model } from '@/shared/types';
import type { ModelTestResult } from '@/shared/types/model/response';
import { getModelService } from '@/frontend/services/model';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { createLogger } from '@/utils/logger';
import type { TestOutcome } from '../page/modelState';
import ModelTestDialog, { outcomeOf } from './ModelTestDialog';
import { reasonOf } from '@/frontend/utils/request';

const log = createLogger('frontend/components/models/list/useModelTest');

/**
 * Test one saved model: `openTest()` opens the test window and sends a short
 * question; render `dialog` once. The stored key never leaves the backend.
 */
export function useModelTest(model: Pick<Model, 'id' | 'name' | 'displayName'> | null, { isUnsaved, onTested }: {
  /** Something was typed that is not part of what is tested. */
  isUnsaved: boolean;
  onTested: (id: string, outcome: TestOutcome) => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<ModelTestResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const runTest = async () => {
    if (!model) return;
    setLoading(true);
    setError(null);
    setResult(null);
    try {
      const answer = await getModelService().testModel({ modelId: model.id });
      setResult(answer);
      onTested(model.id, outcomeOf(answer));
    } catch (testError) {
      log.error('Model test failed', { modelId: model.id, error: testError });
      setError(reasonOf(testError));
    } finally {
      setLoading(false);
    }
  };

  const openTest = () => {
    setOpen(true);
    void runTest();
  };

  const dialog = (
    <ModelTestDialog
      open={open && model !== null}
      modelLabel={model ? model.displayName || model.name : ''}
      isUnsaved={isUnsaved}
      loading={loading}
      result={result}
      error={error}
      onClose={() => setOpen(false)}
      onRetry={() => void runTest()}
    />
  );

  return { openTest, dialog };
}
