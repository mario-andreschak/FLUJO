import { render, screen } from '@testing-library/react';
import CaseEditor from '@/frontend/components/HarnessLab/CaseEditor';
import { I18nProvider } from '@/frontend/contexts/I18nContext';

const example = {
  id: 'example-1',
  split: 'train' as const,
  input: 'Summarize this note',
  required: [],
  forbidden: [],
};

describe('Harness case editor', () => {
  it('uses a short full label for the training or held-out choice', () => {
    render(
      <I18nProvider>
        <CaseEditor cases={[example]} disabled={false} onChange={() => undefined} />
      </I18nProvider>,
    );

    expect(screen.getByRole('combobox', { name: 'Set' })).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Examples and checks' })).not.toBeInTheDocument();
  });
});
