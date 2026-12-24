'use client';

import { useI18n } from '@/frontend/contexts/I18nContext';
import { OptionList } from './OptionList';
import type { Option } from './options';
import styles from './MessageBox.module.css';

interface SuggestionsProps {
  id: string;
  options: readonly Option[];
  marked: number;
  onMark: (optionId: string) => void;
  isSearching: boolean;
}

/** What fits to the command or name that is being typed, above the box. */
export function Suggestions({ id, options, marked, onMark, isSearching }: SuggestionsProps) {
  const { t } = useI18n();
  return (
    <div className={styles.suggestions}>
      <OptionList id={id} label={t('chat.box.suggestions')} options={options} marked={marked} onMark={onMark} />
      {!options.length && (
        <p className={styles.nothing} role="status">{t(isSearching ? 'chat.box.searching' : 'chat.box.nothingFound')}</p>
      )}
    </div>
  );
}
