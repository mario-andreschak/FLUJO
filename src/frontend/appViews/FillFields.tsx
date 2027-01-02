'use client';

import { useState } from 'react';
import { Stack, Typography } from '@mui/material';
import { typedArguments } from '@/frontend/components/mcp/page/toolArguments';
import SchemaParamsForm from '@/frontend/components/shared/SchemaParamsForm';
import { MainButton, QuietButton, Sheet, SheetFooter } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { ask, nameOfTool, needsWords } from './asking';
import { endChoosing, openEmpty, openOffered } from './opening';
import { useViewName } from './useViewName';
import type { Filling } from './views';

/** The person fills in what a tool needs to know, and the view shows its answer. */
export default function FillFields({ filling }: { filling: Filling }) {
  const { t } = useI18n();
  const { view, tool } = filling;
  const name = useViewName()(view);
  const [values, setValues] = useState(filling.args ?? {});
  const [isReadable, setIsReadable] = useState(true);
  const isMissing = (field: string) => values[field] === undefined || values[field] === '';
  const isReady = isReadable && !tool.inputSchema.required?.some(isMissing);
  const show = () => {
    const args = typedArguments(tool.inputSchema, values);
    endChoosing();
    if ('id' in filling) void ask(filling.id, tool, args);
    else openOffered(filling.offered, filling.goal, tool, args);
  };
  return (
    <Sheet open title={nameOfTool(tool)} onClose={endChoosing}>
      <Stack
        component="form"
        spacing={2}
        onSubmit={event => {
          event.preventDefault();
          if (isReady) show();
        }}
      >
        {needsWords(tool) && <Typography>{t('views.choose.needs', { view: name })}</Typography>}
        <SchemaParamsForm schema={tool.inputSchema} values={values} onChange={setValues} onValidityChange={setIsReadable} />
        <SheetFooter>
          {'goal' in filling && <QuietButton onClick={() => openEmpty(filling.offered, filling.goal)}>{t('views.choose.without')}</QuietButton>}
          <MainButton type="submit" disabled={!isReady}>{t('views.show')}</MainButton>
        </SheetFooter>
      </Stack>
    </Sheet>
  );
}
