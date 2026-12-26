import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import ModelTestDialog, { outcomeOf } from '@/frontend/components/models/list/ModelTestDialog';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import { LOCALE_STORAGE_KEY } from '@/frontend/i18n/locales';
import type { ModelTestResult } from '@/shared/types/model/response';

jest.mock('@/frontend/components/BugReport/BugReportButton', () => ({ __esModule: true, default: () => null }));

const baseResult: ModelTestResult = {
  ok: true,
  model: 'test/model',
  provider: 'requesty',
  sdk: { ok: true, durationMs: 10, content: 'pong' },
  axios: { ok: true, durationMs: 10, content: 'pong' },
  adapterRoute: { adapterId: 'openai-responses', endpoint: '/responses', reason: 'Gateway Responses API' },
  diagnosis: 'Connected successfully.',
};

function showSummary(result: ModelTestResult) {
  render(<ModelTestDialog open modelLabel="Test model" loading={false} result={result} error={null} onClose={jest.fn()} onRetry={jest.fn()} />);
}

/** The technical checks sit behind "Show details". */
function showResult(result: ModelTestResult) {
  showSummary(result);
  fireEvent.click(screen.getByRole('button', { name: 'Show details' }));
}

it('shows tool failure independently of successful SDK and axios checks', () => {
  showResult({
    ...baseResult,
    ok: false,
    diagnosis: 'The FLUJO tool round-trip failed.',
    tool: { ok: false, durationMs: 20, error: { message: 'The model did not call the tool.', code: 'tool_test_call_failed' } },
  });
  expect(screen.getByText('FLUJO tool round-trip')).toBeInTheDocument();
  expect(screen.getByText('The model did not call the tool.')).toBeInTheDocument();
  expect(screen.getByText(/tool_test_call_failed/)).toBeInTheDocument();
  expect(screen.getByText('Endpoint: /responses')).toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveClass('MuiAlert-colorWarning');
});

it('tells an AI that cannot use tools from one that does not answer', () => {
  const failed = { ok: false, durationMs: 20 };
  expect(outcomeOf({ ...baseResult, ok: false, tool: failed })).toBe('noTools');
  expect(outcomeOf({ ...baseResult, ok: false, adapter: failed })).toBe('fails');
  expect(outcomeOf({ ...baseResult, tool: { ...failed, skipped: true } })).toBe('works');
});

it('labels an unavailable tool test as skipped and explains why', () => {
  showResult({
    ...baseResult,
    tool: { ok: false, skipped: true, durationMs: 0, content: 'Dedicated media model; tool test unavailable.' },
  });
  expect(screen.getByText('Skipped')).toBeInTheDocument();
  expect(screen.getByText('Dedicated media model; tool test unavailable.')).toBeInTheDocument();
});

it('identifies the Antigravity CLI transport used by saved connections', () => {
  showResult({
    ...baseResult, provider: 'antigravity-cli',
    adapterRoute: { adapterId: 'antigravity-cli', endpoint: 'local CLI', reason: 'Official Antigravity CLI' },
    axios: { ok: false, skipped: true, durationMs: 0, content: 'CLI transport.' },
  });
  expect(screen.getByText('Antigravity CLI (used by agents)')).toBeInTheDocument();
  expect(screen.getByText('Endpoint: local CLI')).toBeInTheDocument();
  expect(screen.queryByText('OpenAI SDK')).not.toBeInTheDocument();
});

it.each(['claude-cli', 'anthropic', 'gemini', 'azure', 'openrouter-media'])('labels the resolved %s check without claiming OpenAI transport', (adapterId) => {
  showResult({
    ...baseResult, provider: 'codex',
    adapterRoute: { adapterId, endpoint: 'native SDK', reason: 'Resolved by engine' },
    sdk: { ok: false, durationMs: 10, error: { message: 'Missing prerequisite' } },
    axios: { ok: false, skipped: true, durationMs: 0, content: 'Independent HTTP cross-check is not applicable.' },
    adapter: { ok: false, durationMs: 10, error: { message: 'Adapter prerequisite missing' } },
  });
  expect(screen.getByText(`Connection check via ${adapterId} (used by agents)`)).toBeInTheDocument();
  expect(screen.queryByText('OpenAI SDK (used by agents)')).not.toBeInTheDocument();
  expect(screen.queryByText('Codex SDK (used by agents)')).not.toBeInTheDocument();
  expect(screen.getByText('Missing prerequisite')).toBeInTheDocument();
  expect(screen.getByText('Independent HTTP cross-check is not applicable.')).toBeInTheDocument();
  expect(screen.getByText('Adapter prerequisite missing')).toBeInTheDocument();
});

it.each(['openai', 'openai-responses'])('keeps the verified %s SDK label despite a different provider name', (adapterId) => {
  showResult({ ...baseResult, provider: 'claude', adapterRoute: { adapterId, endpoint: '/responses', reason: 'Explicit override' } });
  expect(screen.getByText('OpenAI SDK (used by agents)')).toBeInTheDocument();
});

it('labels a resolved Codex route independently of the provider name', () => {
  showResult({ ...baseResult, provider: 'custom', adapterRoute: { adapterId: 'codex-cli', endpoint: 'local CLI', reason: 'Explicit override' } });
  expect(screen.getByText('Codex SDK (used by agents)')).toBeInTheDocument();
});

it('does not infer a transport when older results have no resolved route', () => {
  showResult({ ...baseResult, provider: 'codex', adapterRoute: undefined });
  expect(screen.getByText('Connection check')).toBeInTheDocument();
  expect(screen.queryByText('Codex SDK (used by agents)')).not.toBeInTheDocument();
});

describe('plain summary (#1566)', () => {
  it('says the AI answered and shows its answer, with details folded away', () => {
    showSummary(baseResult);
    expect(screen.getByText('The AI answered.')).toBeInTheDocument();
    expect(screen.getByText('Its answer: “pong”')).toBeInTheDocument();
    expect(screen.queryByText('Second check (direct HTTP request)')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show details' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('says the AI did not answer and quotes the provider, without developer words', () => {
    showSummary({
      ...baseResult, ok: false,
      diagnosis: 'Both the SDK and axios failed to reach the provider.',
      sdk: { ok: false, durationMs: 5, error: { message: 'You have hit your usage limit.' } },
      axios: { ok: false, durationMs: 5, error: { message: 'You have hit your usage limit.' } },
    });
    expect(screen.getByText('The AI did not answer.')).toBeInTheDocument();
    expect(screen.getByText('The provider said: You have hit your usage limit.')).toBeInTheDocument();
    expect(screen.queryByText(/axios|SDK/)).not.toBeInTheDocument();
  });

  it('says why a model of another machine did not answer in the person\'s language, not as words of a provider (#1967)', () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, 'de');
    const attempt = { ok: false, durationMs: 5, error: { message: 'Out of credits.', fleet: { code: 'run-failed', machineName: 'Fly.io 1', said: 'Out of credits.' } as const } };
    render(<I18nProvider><ModelTestDialog open modelLabel="Test model" loading={false} error={null} onClose={jest.fn()} onRetry={jest.fn()}
      result={{ ...baseResult, ok: false, sdk: attempt, adapter: attempt }} /></I18nProvider>);
    expect(screen.getByRole('alert')).toHaveTextContent('Fly.io 1 hat mit einem Fehler aufgehört, bevor eine Antwort kam. Das sagt Fly.io 1: Out of credits.');
    window.localStorage.clear();
  });

  it('shows the details on request', () => {
    showResult(baseResult);
    expect(screen.getByText('Second check (direct HTTP request)')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Hide details' })).toHaveAttribute('aria-expanded', 'true');
  });
});

it('says that a service answered without words, and what helps', () => {
  const empty = { ok: true, durationMs: 10, content: '' };
  const silent = { ...baseResult, sdk: empty, axios: empty, adapter: empty, tool: { ok: false, durationMs: 0 } };
  expect(outcomeOf(silent)).toBe('fails');
  expect(outcomeOf({ ...silent, tool: { ok: true, durationMs: 5 } })).toBe('works');
  showSummary(silent);
  expect(screen.getByText('The service answered, but without any words.')).toBeInTheDocument();
  expect(screen.getByText(/another kind of service helps/)).toBeInTheDocument();
});

it('says when what is tested is not what was typed', () => {
  render(<ModelTestDialog open isUnsaved modelLabel="Test model" loading result={null} error={null} onClose={jest.fn()} onRetry={jest.fn()} />);
  expect(screen.getByText(/are not saved yet/)).toBeInTheDocument();
});
