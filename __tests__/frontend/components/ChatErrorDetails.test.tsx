/** @jest-environment jsdom */
/**
 * The error card of a chat with a Fleet model (#1967): the failure is saved as a code with its values and shown in the
 * language picked when the person reads it. Everything else keeps its own words.
 */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import ChatErrorDetails from '@/frontend/components/Chat/ChatErrorDetails';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import { LOCALE_STORAGE_KEY, SUPPORTED_LOCALES, type SupportedLocale } from '@/frontend/i18n/locales';
import type { NormalizedChatError } from '@/shared/types/execution/errors';
import type { FleetErrorText } from '@/shared/fleetModels';

const ENGLISH = 'Model execution failed: the English text for apps';

const EVERY_CODE: Record<FleetErrorText['code'], FleetErrorText> = {
  'not-for-linked-work': { code: 'not-for-linked-work' },
  'not-for-outside-apps': { code: 'not-for-outside-apps' },
  'no-machine': { code: 'no-machine' },
  'not-linked': { code: 'not-linked' },
  'too-old': { code: 'too-old', machineName: 'Fly.io 1' },
  'approval-gone': { code: 'approval-gone', machineName: 'Fly.io 1' },
  'not-offered': { code: 'not-offered', machineName: 'Fly.io 1' },
  'tools-not-ready': { code: 'tools-not-ready', machineName: 'Fly.io 1' },
  locked: { code: 'locked', machineName: 'Fly.io 1' },
  'needs-update': { code: 'needs-update', machineName: 'Fly.io 1', version: '3.51.2' },
  'run-failed': { code: 'run-failed', machineName: 'Fly.io 1', said: 'Claude is out of credits.' },
  refused: { code: 'refused', machineName: 'Fly.io 1', said: 'No thanks.' },
  'fleet-problem': { code: 'fleet-problem', problem: 'PEER_UNREACHABLE', said: 'Fly.io 1 is not reachable.' },
};

function show(error: Partial<NormalizedChatError>, locale: SupportedLocale, compact = false) {
  window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  const view = render(<I18nProvider><ChatErrorDetails error={{ message: ENGLISH, ...error }} compact={compact} /></I18nProvider>);
  const text = view.container.textContent ?? '';
  return { ...view, text };
}

afterEach(() => window.localStorage.clear());

describe.each(Object.values(EVERY_CODE))('$code', fleet => {
  it('has its own text with every value filled in, in every language', () => {
    const texts = SUPPORTED_LOCALES.map(({ code }) => {
      const { text, unmount } = show({ fleet }, code);
      unmount();
      return text;
    });
    expect(new Set(texts).size).toBe(SUPPORTED_LOCALES.length);
    for (const text of texts) {
      expect(text).not.toContain(ENGLISH);
      expect(text).not.toMatch(/[{}]|chat\.fleet/);
      if ('machineName' in fleet) expect(text).toContain(fleet.machineName);
      if ('version' in fleet) expect(text).toContain(fleet.version);
      if ('said' in fleet && fleet.code !== 'fleet-problem') expect(text).toContain(fleet.said);
    }
  });
});

it('says a run that stopped without a word so, and leaves no empty line for it', () => {
  expect(show({ fleet: { code: 'run-failed', machineName: 'Fly.io 1' } }, 'en').text).toBe('Fly.io 1 stopped with an error before it answered.');
});

it('does not call a failure unknown whose reason it says', () => {
  const known = show({ fleet: EVERY_CODE['run-failed'], errorClass: 'unknown' }, 'en');
  expect(known.text).not.toMatch(/unknown/i);
  known.unmount();
  expect(show({ errorClass: 'unknown' }, 'en').text).toMatch(/unknown/i);
});

it('puts this FLUJO\'s own English words of a problem behind the details in every other language, and shows them in English', () => {
  const english = show({ fleet: EVERY_CODE['fleet-problem'], code: 'PEER_UNREACHABLE' }, 'en');
  expect(english.text).toContain('Fly.io 1 is not reachable.');
  english.unmount();
  const german = show({ fleet: EVERY_CODE['fleet-problem'], code: 'PEER_UNREACHABLE' }, 'de');
  expect(german.text).toContain('Der andere Rechner ist gerade nicht erreichbar.');
  expect(german.text).not.toContain('Fly.io 1 is not reachable.');
  fireEvent.click(screen.getByRole('button', { name: /^Details/ }));
  expect(german.container).toHaveTextContent('Fly.io 1 is not reachable.');
});

it('shows the saved text for a chat of an earlier version, another AI, and a code a newer version wrote', () => {
  for (const fleet of [undefined, { code: 'from-the-future' } as unknown as FleetErrorText]) {
    const { text, unmount } = show({ fleet, code: 'x' }, 'de', true);
    expect(text).toContain(ENGLISH);
    unmount();
  }
});
