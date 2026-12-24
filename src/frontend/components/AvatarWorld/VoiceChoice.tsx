import { useState } from 'react';
import type { AvatarVoiceChoice } from '@/shared/types/avatar';
import { useI18n } from '@/frontend/contexts/I18nContext';

/** The AI connection the voice uses: nothing to pick with one, a way to add one with none. */
export default function VoiceChoice({ choice, onChosen, onAdd }: {
  choice: AvatarVoiceChoice;
  onChosen: (choice: AvatarVoiceChoice) => void;
  onAdd: () => void;
}) {
  const { t } = useI18n();
  const [failed, setFailed] = useState(false);
  if (choice.setByAdministrator) return <small>{t('world.voiceSetByAdministrator')}</small>;
  if (!choice.options.length) return <><small>{t('world.voiceNeedsConnection')}</small><button onClick={onAdd}>{t('world.voiceAddConnection')}</button></>;

  const choose = async (modelId: string) => {
    const response = await fetch('/api/avatar/voice', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ modelId }),
    }).catch(() => null);
    setFailed(!response?.ok);
    if (response?.ok) onChosen((await response.json()).choice);
  };
  return <><label>{t('world.voiceUses')}<select value={choice.selected ?? ''} onChange={event => void choose(event.target.value)}>
    {choice.options.map(option => <option key={option.modelId} value={option.modelId}>{option.label}</option>)}
  </select></label><small role={failed ? 'alert' : undefined}>{t(failed ? 'world.voiceChoiceFailed' : 'world.voiceUsesHelp')}</small></>;
}
