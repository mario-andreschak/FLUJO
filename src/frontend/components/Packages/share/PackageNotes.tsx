import { Alert, AlertTitle } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { PackageNote } from '@/shared/types/package/build';

/** What is not in the package although something uses it, and what a person should look at before they give it away. */
export default function PackageNotes({ notes }: { notes: readonly PackageNote[] }) {
  const { t } = useI18n();
  if (notes.length === 0) return null;
  const wordsOf = (note: PackageNote) => {
    switch (note.kind) {
      case 'gone': return t('packages.wizard.note.gone', { name: note.usedBy });
      case 'app-stays': return t(`packages.wizard.note.app.${note.why}`, { name: note.name });
      case 'ai-stays': return t('packages.wizard.note.ai', { name: note.name });
      case 'private-left': return t('packages.wizard.note.private', { text: note.text });
    }
  };
  return (
    <Alert severity="warning">
      <AlertTitle>{t('packages.wizard.warnings')}</AlertTitle>
      {[...new Set(notes.map(wordsOf))].map(words => <div key={words}>{words}</div>)}
    </Alert>
  );
}
