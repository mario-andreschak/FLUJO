/**
 * @jest-environment ./jest.environment.jsdom.cjs
 * @jest-environment-options {"customExportConditions": ["node", "node-addons"]}
 */
import '../../jest.setup.jsdom';
import React from 'react';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { act, cleanup, render, screen } from '@testing-library/react';
import { letTheBrowserMeasure } from '../helpers/browserParts';
import { RealChatServer, realSetup } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

jest.mock('react', () => {
  jest.requireActual<typeof import('../helpers/nodeParts')>('../helpers/nodeParts').takeNodeParts('Headers', 'Request', 'Response');
  return (((globalThis as Record<string, unknown>).__testPinnedModules ??= {}) as Record<string, unknown>).react ??= jest.requireActual('react');
});
jest.mock('react-dom', () => (
  (((globalThis as Record<string, unknown>).__testPinnedModules ??= {}) as Record<string, unknown>).reactDom ??= jest.requireActual('react-dom')
));
jest.mock('react-dom/client', () => (
  (((globalThis as Record<string, unknown>).__testPinnedModules ??= {}) as Record<string, unknown>).reactDomClient ??= jest.requireActual('react-dom/client')
));
jest.mock('react/jsx-runtime', () => (
  (((globalThis as Record<string, unknown>).__testPinnedModules ??= {}) as Record<string, unknown>).jsxRuntime ??= jest.requireActual('react/jsx-runtime')
));
jest.mock('undici', () => {
  const actual = jest.requireActual('undici');
  const ng = (Buffer.constructor as FunctionConstructor)('return globalThis')() as { fetch: typeof fetch };
  return {
    ...actual,
    fetch: (input: RequestInfo | URL, init?: RequestInit & { dispatcher?: unknown }) => {
      if (!init || !('dispatcher' in init)) return ng.fetch(input, init);
      const { dispatcher: _dispatcher, ...rest } = init;
      return ng.fetch(input, rest);
    },
  };
});
jest.mock('openai', () => {
  const actual = jest.requireActual('openai');
  class ServerOpenAIInJsdom extends actual.default {
    constructor(opts: Record<string, unknown> = {}) {
      super({ dangerouslyAllowBrowser: true, ...opts });
    }
  }
  return { __esModule: true, ...actual, default: ServerOpenAIInJsdom, OpenAI: ServerOpenAIInJsdom };
});

jest.setTimeout(60_000);

describe('UltrateamTeamView live event stream', () => {
  let flujo: RealChatServer;
  let folder: string;

  beforeAll(async () => {
    letTheBrowserMeasure();
    folder = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-team-stream-'));
    flujo = await RealChatServer.start();
  });

  afterEach(async () => {
    cleanup();
    flujo.ai.thinks = false;
    flujo.ai.finishAll();
  });

  afterAll(async () => {
    await flujo.close();
    await fs.rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => undefined);
  });

  it('hears team changes from the event stream without three-second polling or reacting to chat step work', async () => {
    const projectStore = () => flujo.part<typeof import('@/backend/services/projects/projectStore')>('backend/services/projects/projectStore');
    const workspaceMod = () => flujo.part<typeof import('@/utils/workspace')>('utils/workspace');
    const ultrateam = () => flujo.part<typeof import('@/backend/services/ultrateam')>('backend/services/ultrateam');
    const changesMod = () => flujo.part<typeof import('@/utils/workspaceChanges')>('utils/workspaceChanges');

    await projectStore().addProject(folder, false);
    await workspaceMod().createWorkspace('other-workspace');
    await workspaceMod().runWithWorkspace('other-workspace', async () => {
      const { saveItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
      const { loadModels } = flujo.part<typeof import('@/backend/services/model')>('backend/services/model').modelService;
      const defaultModels = await workspaceMod().runWithWorkspace('default-workspace', () => loadModels());
      await saveItem('models' as import('@/shared/types/storage').StorageKey, defaultModels);
      await projectStore().addProject(folder, false);
    });

    flujo.ai.thinks = false;
    await flujo.api().sendMessage('team-host-here', {
      clientId: 'th-1',
      text: 'Ready.',
      when: 'now',
      setup: { ...realSetup, folder: { path: folder, name: path.basename(folder) } },
    });
    await flujo.rest();

    flujo.ai.thinks = true;
    const startHere = await fetch('/api/ultrateam', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        conversationId: 'team-host-here',
        title: 'Main workspace team',
        goal: 'Keep the board live',
        members: [
          { name: 'planner', role: 'lead' },
          { name: 'builder', role: 'builder' },
          { name: 'reviewer', role: 'reviewer' },
        ],
      }),
    });
    expect(startHere.status).toBe(201);
    const { teamId } = (await startHere.json()) as { teamId: string };

    const startOther = await fetch('/api/ultrateam?workspace=other-workspace', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Other workspace team',
        goal: 'Follow another workspace live',
        members: [
          { name: 'planner', role: 'lead' },
          { name: 'builder', role: 'builder' },
          { name: 'reviewer', role: 'reviewer' },
        ],
      }),
    });
    expect(startOther.status).toBe(201);
    const { teamId: otherTeamId } = (await startOther.json()) as { teamId: string };

    const intervals: number[] = [];
    const realWindowSetInterval = window.setInterval;
    const windowIntervalSpy = jest.spyOn(window, 'setInterval').mockImplementation(((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
      if (typeof ms === 'number') intervals.push(ms);
      return realWindowSetInterval(fn, ms, ...args);
    }) as typeof window.setInterval);

    const requestedUrls: string[] = [];
    const realFetch = globalThis.fetch;
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      requestedUrls.push(String(input));
      return realFetch(input, init);
    });

    const openedStreams: Array<{ url: string; instance: EventSource }> = [];
    const RealEventSource = globalThis.EventSource;
    globalThis.EventSource = class extends RealEventSource {
      constructor(url: string | URL, init?: EventSourceInit) {
        super(url as string, init);
        openedStreams.push({ url: String(url), instance: this });
      }
    } as typeof EventSource;

    const { ThemeProvider } = require('@mui/material/styles') as typeof import('@mui/material/styles');
    const { createAppTheme } = require('@/frontend/utils/muiTheme') as typeof import('@/frontend/utils/muiTheme');
    const { I18nProvider } = require('@/frontend/contexts/I18nContext') as typeof import('@/frontend/contexts/I18nContext');
    const { UltrateamTeamView } = require('@/frontend/components/Ultrateam/UltrateamTeamView') as typeof import('@/frontend/components/Ultrateam/UltrateamTeamView');
    const { useUpToDate } = require('@/frontend/hooks/useUpToDate') as typeof import('@/frontend/hooks/useUpToDate');
    const { setSelectedWorkspace } = require('@/frontend/utils/workspaceSelection') as typeof import('@/frontend/utils/workspaceSelection');

    let projectNotifications = 0;
    function ProjectProbe() {
      useUpToDate(['projects'], () => {
        projectNotifications += 1;
        return true;
      }, { apartMs: 0 });
      return null;
    }

    try {
      await act(async () => {
        render(
          React.createElement(
            I18nProvider,
            null,
            React.createElement(
              ThemeProvider,
              { theme: createAppTheme('light') },
              React.createElement(ProjectProbe),
              React.createElement(UltrateamTeamView, { teamId, workspace: 'default-workspace' }),
              React.createElement(UltrateamTeamView, { teamId: otherTeamId, workspace: 'other-workspace' }),
            ),
          ),
        );
      });

      await waitUntil(() => Boolean(screen.queryByText('Main workspace team') && screen.queryByText('Other workspace team')), {
        timeoutMs: 8_000,
        waitingFor: 'both team views to render initial state',
      });

      expect(intervals).not.toContain(3_000);

      await waitUntil(
        () =>
          openedStreams.some(({ url }) => url.includes('workspace=default-workspace'))
          && openedStreams.some(({ url }) => url.includes('workspace=other-workspace'))
          && projectNotifications >= 1,
        { timeoutMs: 8_000, waitingFor: 'event streams for both workspaces to connect' },
      );

      const countTeamReads = (id: string) =>
        requestedUrls.filter((url) => url.includes(`/api/ultrateam/${id}`) && !url.includes('/events')).length;
      const beforeWorkReads = countTeamReads(teamId);
      const beforeProjects = projectNotifications;

      changesMod().tellChange('work');
      changesMod().tellChange('projects');

      await waitUntil(() => projectNotifications > beforeProjects, {
        waitingFor: 'stream to deliver projects change after work change',
      });
      expect(countTeamReads(teamId)).toBe(beforeWorkReads);

      await ultrateam().addUltrateamTask(teamId, { name: 'builder', text: 'Ship live stream task' });
      await workspaceMod().runWithWorkspace('other-workspace', () =>
        ultrateam().addUltrateamTask(otherTeamId, { name: 'builder', text: 'Ship other workspace task' }),
      );

      await waitUntil(
        () => Boolean(screen.queryByText('Ship live stream task') && screen.queryByText('Ship other workspace task')),
        { waitingFor: 'both team views to update from the event stream' },
      );

      setSelectedWorkspace('other-workspace');
      const defaultBeforeDrop = openedStreams.filter(({ url }) => url.includes('workspace=default-workspace'));
      for (const { instance } of defaultBeforeDrop) {
        instance.onerror?.(new Event('error'));
      }
      await waitUntil(
        () => openedStreams.filter(({ url }) => url.includes('workspace=default-workspace')).length > defaultBeforeDrop.length,
        { timeoutMs: 8_000, waitingFor: 'explicit default-workspace stream to reconnect to default-workspace after window switched to other-workspace' },
      );
      await ultrateam().addUltrateamTask(teamId, { name: 'builder', text: 'Task after workspace switch' });
      await waitUntil(
        () => Boolean(screen.queryByText('Task after workspace switch')),
        { waitingFor: 'explicit default-workspace team view to keep receiving default-workspace updates' },
      );
    } finally {
      setSelectedWorkspace('default-workspace');
      cleanup();
      globalThis.EventSource = RealEventSource;
      fetchSpy.mockRestore();
      windowIntervalSpy.mockRestore();
      await ultrateam().stopUltrateam(teamId).catch(() => null);
      await workspaceMod().runWithWorkspace('other-workspace', () => ultrateam().stopUltrateam(otherTeamId).catch(() => null));
    }
  });
});
