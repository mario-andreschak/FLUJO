'use client';

import { memo } from 'react';
import type { Matter, MatterOptions } from '@/shared/types/chatPage';
import { ApprovalCard, TaskApprovalCard } from './ApprovalCard';
import { DecisionCard } from './DecisionCard';
import { FormCard, TaskFormCard } from './FormCard';
import { LinkCard } from './LinkCard';
import { MissingCard } from './MissingCard';
import { NoteCard } from './NoteCard';
import { PermitCard } from './PermitCard';
import { QuestionCard } from './QuestionCard';

/** One open matter. It is the same one as in the list and in a notification: answered anywhere, it goes everywhere. */
export const MatterCard = memo(function MatterCard({ matter }: { matter: Matter }) {
  switch (matter.kind) {
    case 'question': {
      const [asked] = matter.options as MatterOptions['question'] | undefined ?? [];
      return asked?.permission || asked?.skill ? <PermitCard matter={matter} /> : <QuestionCard matter={matter} />;
    }
    case 'approval': return <ApprovalCard matter={matter} />;
    case 'form': return (matter.options as MatterOptions['form'] | undefined)?.url === undefined
      ? <FormCard matter={matter} />
      : <LinkCard matter={matter} />;
    case 'task': return (matter.options as MatterOptions['task']).mode === 'approval'
      ? <TaskApprovalCard matter={matter} />
      : <TaskFormCard matter={matter} />;
    case 'missing': return <MissingCard matter={matter} />;
    case 'note': return <NoteCard matter={matter} />;
    default: return <DecisionCard matter={matter} />;
  }
});
