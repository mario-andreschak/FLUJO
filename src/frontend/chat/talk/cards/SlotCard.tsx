'use client';

import isEqual from 'lodash/isEqual';
import { memo } from 'react';
import type { TalkSlot, TalkTarget } from '../types';
import { AnsweredCard } from './AnsweredCard';
import { AppCard } from './AppCard';
import { ChecklistCard } from './ChecklistCard';
import { AnswerAgainFiles, FilesCard } from './FilesCard';
import { KeptNoteLine } from './KeptNoteLine';
import { MachineNote } from './MachineNote';
import { MatterCard } from './MatterCard';
import { MeetingLine } from './MeetingLine';
import { SetupLine } from './SetupLine';
import { StandInLine } from './StandInLine';
import { SummaryCard } from './SummaryCard';
import { TeamCard } from './TeamCard';
import { WorkflowCard } from './WorkflowCard';

export interface SlotCardProps {
  slot: TalkSlot;
  chatId: string;
  /** The time of the newest message when the person opened the chat. */
  openedAt: number;
  onShow: (target: TalkTarget) => void;
}

/** Everything in the talk that is more than text and steps. It is not painted again for every word the AI writes. */
export const SlotCard = memo(function SlotCard({ slot, chatId, openedAt, onShow }: SlotCardProps) {
  switch (slot.kind) {
    case 'matter': return <MatterCard matter={slot.matter} />;
    case 'answered': return <AnsweredCard id={slot.id} step={slot.step} answered={slot.answered} />;
    case 'files': return <FilesCard id={slot.id} chatId={chatId} files={slot.files} saved={slot.saved} onShow={onShow} />;
    case 'answer-again-files': return <AnswerAgainFiles chatId={chatId} files={slot.files} />;
    case 'checklist': return <ChecklistCard id={slot.id} items={slot.items} />;
    case 'workflow': return <WorkflowCard id={slot.id} chatId={chatId} step={slot.step} onShow={onShow} />;
    case 'kept-note': return <KeptNoteLine personaId={slot.note.personaId} noteId={slot.note.id} />;
    case 'team': return <TeamCard id={slot.id} chatId={chatId} teamId={slot.teamId} onShow={onShow} />;
    case 'machine': return <MachineNote chatId={chatId} run={slot.run} since={slot.since} />;
    case 'summary': return <SummaryCard message={slot.message} />;
    case 'setup': return <SetupLine id={slot.id} change={slot.change} />;
    case 'stand-in': return <StandInLine id={slot.id} standIn={slot.standIn} />;
    case 'meeting': return <MeetingLine id={slot.id} chatId={chatId} news={slot.news} onShow={onShow} />;
    case 'app': return (
      <AppCard
        chatId={chatId}
        message={slot.message}
        step={slot.step}
        isNew={slot.message.timestamp > openedAt}
        onShow={onShow}
      />
    );
  }
}, isEqual);
