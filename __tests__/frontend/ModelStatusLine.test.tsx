/** @jest-environment ./jest.environment.jsdom.cjs */
import React from 'react';
import { render, screen } from '@testing-library/react';
import ModelStatusLine, { modelStatusLine } from '@/frontend/components/Chat/ModelStatusLine';
import { contextCompactionStatus } from '@/shared/types/contextCompaction';
import type { ModelStatusEvent } from '@/shared/types/execution/events';
import type { Translator } from '@/frontend/i18n/core';

const t: Translator = key => key;
const event = (status: Partial<ModelStatusEvent> & { kind: string }) => ({ type: 'model:status', conversationId: 'chat', ...status }) as ModelStatusEvent;

test('compaction shows a spinner with its text until it is over', () => {
  const line = modelStatusLine(event(contextCompactionStatus(true)), t);
  render(<ModelStatusLine status={line!} />);
  expect(screen.getByRole('status').textContent).toBe('chat.sdk.compacting');
  expect(screen.getByRole('progressbar', { hidden: true })).not.toBeNull();
  expect(modelStatusLine(event(contextCompactionStatus(false)), t)).toBeNull();
});

test('a run that goes on after an error says so; a question to the person has no spinner', () => {
  expect(modelStatusLine(event({ kind: 'antigravity_restart', state: 'restarting' }), t)).toMatchObject({ text: 'chat.sdk.antigravityRestart', busy: true });
  expect(modelStatusLine(event({ kind: 'antigravity_restart', state: 'started' }), t)).toBeNull();
  render(<ModelStatusLine status={modelStatusLine(event({ kind: 'session', state: 'requires_action' }), t)!} />);
  expect(screen.queryByRole('progressbar', { hidden: true })).toBeNull();
});
