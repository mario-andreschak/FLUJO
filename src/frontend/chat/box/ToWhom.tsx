'use client';

import CheckRounded from '@mui/icons-material/CheckRounded';
import GroupsOutlined from '@mui/icons-material/GroupsOutlined';
import { useAwayText } from '@/frontend/components/Fleet/useAwayText';
import { Face, ItemRow } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { MeetingPlan } from '@/shared/types/meeting';

/** Who in a meeting is to answer the next message. Everybody hears it. */
export function ToWhom({ members, chosen, onChoose }: {
  members: MeetingPlan['participants'];
  /** The id of the one who is to answer. */
  chosen: string | undefined;
  onChoose: (id: string | undefined) => void;
}) {
  const { t } = useI18n();
  const awayText = useAwayText(members.map(({ fleet }) => fleet?.machineId));
  const mark = <CheckRounded color="primary" fontSize="small" />;
  return (
    <>
      <ItemRow
        leading={<GroupsOutlined />}
        primary={t('chat.meeting.toEverybody')}
        selected={chosen === undefined}
        trailing={chosen === undefined && mark}
        onSelect={() => onChoose(undefined)}
      />
      {members.map(({ id, name, fleet }) => {
        const away = awayText(fleet?.machineId);
        return (
          <ItemRow
            key={id}
            leading={<Face name={name} size={24} isAway={Boolean(away)} />}
            primary={name}
            secondary={away}
            selected={id === chosen}
            trailing={id === chosen && mark}
            onSelect={() => onChoose(id)}
          />
        );
      })}
    </>
  );
}
