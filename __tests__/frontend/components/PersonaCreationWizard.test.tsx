/** @jest-environment jsdom */

import { CreatePersonaInputSchema, LINK_MAX_LENGTH, LONG_TEXT_MAX_LENGTH, NAME_MAX_LENGTH } from '@/shared/types/enduringAgent';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { StrictMode, type ComponentProps } from 'react';
import { afterNextFrame } from '../../helpers/animationFrame';

const createMock = jest.fn();
const createDraftMock = jest.fn();
const updateDraftMock = jest.fn();
const deleteDraftMock = jest.fn();
const rolesMock = jest.fn();
const readinessMock = jest.fn();
const creationReadinessMock = jest.fn();
const loadFlowsMock = jest.fn();
const discoveryOptionsMock = jest.fn();
const refreshAppsMock = jest.fn();
const i18nOverrideMock = jest.fn();

jest.mock('@/frontend/services/personas', () => {
  class PersonasApiError extends Error {
    constructor(
      readonly status: number,
      message: string,
    ) {
      super(message);
      this.name = 'PersonasApiError';
    }
  }

  return {
    PersonasApiError,
    personasService: {
      create: (...args: unknown[]) => createMock(...args),
      createDraft: (...args: unknown[]) => createDraftMock(...args),
      updateDraft: (...args: unknown[]) => updateDraftMock(...args),
      deleteDraft: (...args: unknown[]) => deleteDraftMock(...args),
      roles: (...args: unknown[]) => rolesMock(...args),
      flowReadiness: (...args: unknown[]) => readinessMock(...args),
      creationReadiness: (...args: unknown[]) => creationReadinessMock(...args),
    },
  };
});

jest.mock('@/frontend/services/flow', () => ({
  flowService: { loadFlows: (...args: unknown[]) => loadFlowsMock(...args) },
}));

jest.mock('@/frontend/components/mcp/useMcpAppsDiscovery', () => {
  const servers = [
    {
      name: 'calendar',
      config: { rootPath: '/calendar', transport: 'stdio', enableMcpApps: true },
    },
    {
      name: 'tools-only',
      config: { rootPath: '/tools', transport: 'stdio', enableMcpApps: false },
    },
  ];
  return {
    useMcpAppsDiscovery: (options: unknown) => {
      discoveryOptionsMock(options);
      return {
        servers,
        loading: false,
        refreshing: false,
        error: null,
        refresh: refreshAppsMock,
      };
    },
  };
});

jest.mock('@/frontend/contexts/I18nContext', () => {
  const t = (key: string, values?: Record<string, unknown>) => {
    const copy: Record<string, string> = {
      'personas.create.title': 'Create a Persona',
      'personas.create.step.identity': 'About',
      'personas.create.step.role': 'Role',
      'personas.create.step.core': 'Main Flow',
      'personas.create.step.behaviors': 'Behaviors',
      'personas.create.step.apps': 'Apps',
      'personas.create.step.memories': 'Memories',
      'personas.create.step.review': 'Review',
      'personas.create.identity.title': 'Who are you creating?',
      'personas.create.name': 'Name',
      'personas.create.picture': 'Picture URL',
      'personas.create.purpose': 'Purpose',
      'personas.create.next': 'Next',
      'personas.create.finish': 'Create Persona',
    };
    if (key === 'personas.create.appsSelected') {
      return `Selected Apps (${values?.count ?? 0})`;
    }
    return copy[key] ?? key.replace('{number}', String(values?.number ?? ''));
  };

  return {
    ...jest.requireActual('@/frontend/contexts/I18nContext'),
    useI18n: () => i18nOverrideMock() ?? ({
      t,
      tp: (key: string, count: number) => `${key}:${count}`,
      formatNumber: (value: number) => String(value),
    }),
  };
});

import PersonaCreationWizard from '@/frontend/components/Personas/PersonaCreationWizard';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import { LOCALE_STORAGE_KEY } from '@/frontend/i18n/locales';
import { PersonasApiError } from '@/frontend/services/personas';
import type {
  PersonaCreationDraft,
  PersonaCreationDraftPayload,
} from '@/shared/types/enduringAgent';

const flow = {
  id: 'core_flow',
  name: 'Helpful Core',
  nodes: [],
  edges: [],
};

const behaviorFlow = {
  id: 'behavior_flow',
  name: 'Research',
  nodes: [],
  edges: [],
};

const role = {
  schemaVersion: 2,
  id: 'role_version',
  roleDefinitionId: 'role_definition',
  version: 1,
  name: 'Helper',
  mission: 'Help with useful work.',
  behaviorSlots: [
    {
      key: 'primary',
      name: 'Primary',
      flowTemplate: flow,
    },
  ],
  createdAt: 1,
};

const fullPayload: PersonaCreationDraftPayload = {
  step: 3,
  name: 'Mina',
  mission: 'Keep projects moving.',
  avatarUrl: 'https://example.test/mina.png',
  roleVersionId: 'role_version',
  coreFlowRef: 'core_flow',
  behaviorFlowRefs: ['behavior_flow'],
  appRefs: ['calendar'],
  appsEdited: true,
  memories: ['Prefers concise updates.', 'Owns the launch checklist.'],
  idempotencyKey: 'stable-final-create-key',
};

function draftRecord(
  payload: PersonaCreationDraftPayload = fullPayload,
): PersonaCreationDraft {
  return {
    schemaVersion: 1,
    id: 'draft_existing',
    workspaceId: 'test',
    status: 'draft',
    payload,
    revision: 4,
    createdAt: 1,
    updatedAt: 2,
  };
}

function wizard(
  props: Partial<ComponentProps<typeof PersonaCreationWizard>> = {},
) {
  return (
    <PersonaCreationWizard
      open
      onClose={jest.fn()}
      onCreated={jest.fn()}
      onDraftSaved={jest.fn()}
      onDraftDiscarded={jest.fn()}
      {...props}
    />
  );
}

async function advanceToReview(): Promise<void> {
  for (let index = 0; index < 4; index += 1) {
    const next = await screen.findByRole('button', {
      name: /Next|personas.create.skip/,
    });
    await waitFor(() => expect(next).toBeEnabled());
    fireEvent.click(next);
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

describe('PersonaCreationWizard', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    i18nOverrideMock.mockReset();
    rolesMock.mockResolvedValue({ roleDefinitions: [], roleVersions: [role] });
    loadFlowsMock.mockResolvedValue([flow, behaviorFlow]);
    readinessMock.mockResolvedValue({ state: 'ready', issues: [] });
    creationReadinessMock.mockReset().mockResolvedValue({ state: 'ready', issues: [], models: ['Test model'] });
    createMock.mockResolvedValue({ persona: { id: 'persona_1' } });
    createDraftMock.mockImplementation(async (input) => ({
      schemaVersion: 1,
      id: input.id,
      workspaceId: 'test',
      status: 'draft',
      payload: input.payload,
      revision: 1,
      createdAt: 1,
      updatedAt: 1,
    }));
    updateDraftMock.mockImplementation(async (_id, input) => ({
      schemaVersion: 1,
      id: 'draft_existing',
      workspaceId: 'test',
      status: 'draft',
      payload: input.payload,
      revision: input.expectedRevision + 1,
      createdAt: 1,
      updatedAt: 2,
    }));
    deleteDraftMock.mockResolvedValue(undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    window.localStorage.removeItem(LOCALE_STORAGE_KEY);
  });

  it('limits name, picture link and purpose to what the server accepts (#1509)', async () => {
    render(wizard());
    expect(await screen.findByRole('textbox', { name: 'Name' })).toHaveAttribute('maxlength', String(NAME_MAX_LENGTH));
    expect(NAME_MAX_LENGTH).toBe(160);
    expect(LONG_TEXT_MAX_LENGTH).toBe(20_000);
    expect(LINK_MAX_LENGTH).toBe(2_048);
    expect(CreatePersonaInputSchema.shape.name.safeParse('x'.repeat(NAME_MAX_LENGTH + 1)).success).toBe(false);
    expect(CreatePersonaInputSchema.shape.mission.safeParse('x'.repeat(LONG_TEXT_MAX_LENGTH + 1)).success).toBe(false);
    expect(CreatePersonaInputSchema.shape.presentation.safeParse({ avatarUrl: 'x'.repeat(LINK_MAX_LENGTH + 1) }).success).toBe(false);
    expect(CreatePersonaInputSchema.shape.presentation.safeParse({ avatarUrl: 'x'.repeat(LINK_MAX_LENGTH) }).success).toBe(true);
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'x'.repeat(NAME_MAX_LENGTH) } });
    expect(screen.getByText(`${NAME_MAX_LENGTH} / ${NAME_MAX_LENGTH}`)).toBeInTheDocument();
    for (const field of [...document.querySelectorAll('input, textarea')]) {
      if (field.getAttribute('type') === 'file' || field.getAttribute('aria-hidden') === 'true') continue;
      expect(field).toHaveAttribute('maxlength');
    }
  });

  it('blocks a model-less Role before creation and recovers after configuring a model', async () => {
    creationReadinessMock.mockResolvedValueOnce({ state: 'invalid', issues: ['Core Flow needs a model.'], models: [] });
    render(wizard());
    fireEvent.change(await screen.findByRole('textbox', { name: 'Name' }), { target: { value: 'Frederik' } });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('personas.create.setupNeedsAttention')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();
    expect(screen.getByRole('link', { name: 'personas.create.configureModels' })).toHaveAttribute('href', expect.stringContaining('/models'));
    expect(createMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'personas.retry' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Next' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'personas.create.back' }));
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Frederik');
    await advanceToReview();
    fireEvent.click(screen.getByRole('button', { name: 'Create Persona' }));
    await waitFor(() => expect(createMock).toHaveBeenCalledTimes(1));
  });

  it('moves keyboard focus to each step heading without clearing the entered identity', async () => {
    render(wizard());
    fireEvent.change(await screen.findByRole('textbox', { name: 'Name' }), { target: { value: 'Mina' } });
    const next = screen.getByRole('button', { name: 'Next' });
    act(() => next.focus());
    fireEvent.click(next);
    expect(await screen.findByRole('heading', { name: 'personas.create.roleTitle' })).toHaveFocus();
    await afterNextFrame();
    expect(screen.getByRole('heading', { name: 'personas.create.roleTitle' })).toHaveFocus();
    expect(screen.getByRole('radio', { name: 'Helper' }).querySelector('[tabindex="0"]')).toBeNull();
    const back = screen.getByRole('button', { name: 'personas.create.back' });
    act(() => back.focus());
    fireEvent.click(back);
    expect(screen.getByRole('heading', { name: 'Who are you creating?' })).toHaveFocus();
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Mina');
  });

  it('exposes the discard explanation to assistive technology and returns to editing', async () => {
    render(wizard());
    fireEvent.change(await screen.findByRole('textbox', { name: 'Name' }), { target: { value: 'Mina' } });
    const cancel = screen.getByRole('button', { name: 'personas.action.cancel' });
    act(() => cancel.focus());
    fireEvent.click(cancel);
    const confirmation = await screen.findByRole('dialog', { name: 'personas.create.cancelTitle' });
    expect(confirmation).toHaveAccessibleDescription('personas.create.cancelHelp');
    fireEvent.click(screen.getByRole('button', { name: 'personas.create.keepEditing' }));
    await waitFor(() => expect(confirmation).not.toBeInTheDocument());
    expect(cancel).toHaveFocus();
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Mina');
    expect(deleteDraftMock).not.toHaveBeenCalled();
  });

  it('keeps Behavior keyboard toggling usable after clicking its managed Flow card', async () => {
    render(wizard({ draft: draftRecord() }));
    const behavior = await screen.findByRole('checkbox', { name: 'Research' });
    const visualAction = behavior.querySelector<HTMLElement>('[role="button"][tabindex="-1"]');
    expect(visualAction).not.toBeNull();
    act(() => visualAction!.focus());
    fireEvent.click(visualAction!);
    expect(behavior).toHaveFocus();
    expect(behavior).toHaveAttribute('aria-checked', 'false');
    fireEvent.keyDown(behavior, { key: ' ' });
    expect(behavior).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'personas.create.saveDraft' }));
    await waitFor(() => expect(updateDraftMock).toHaveBeenCalledWith('draft_existing', {
      expectedRevision: 4, payload: fullPayload,
    }));
  });

  it('fails closed on a preflight network error and preserves a resumable draft', async () => {
    creationReadinessMock.mockRejectedValueOnce(new Error('offline'));
    render(wizard({ draft: draftRecord({ ...fullPayload, step: 4 }) }));
    expect(await screen.findByText('personas.create.setupCheckFailed')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create Persona' })).toBeDisabled();
    expect(screen.queryByText('personas.create.ready')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'personas.create.saveDraft' }));
    await waitFor(() => expect(updateDraftMock).toHaveBeenCalledWith('draft_existing', {
      expectedRevision: 4, payload: { ...fullPayload, step: 4 },
    }));
  });

  it('ignores an older setup check after returning from configuration', async () => {
    const pending = deferred<{ state: string; issues: string[]; models: string[] }>();
    creationReadinessMock.mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce({ state: 'invalid', issues: ['Model was removed.'], models: [] });
    render(wizard({ draft: draftRecord({ ...fullPayload, step: 4 }) }));
    await waitFor(() => expect(creationReadinessMock).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('button', { name: 'Create Persona' })).toBeDisabled();
    fireEvent(window, new Event('focus'));
    expect(await screen.findByText('Model was removed.')).toBeInTheDocument();
    await act(async () => { pending.resolve({ state: 'ready', issues: [], models: ['Old model'] }); });
    expect(screen.getByRole('button', { name: 'Create Persona' })).toBeDisabled();
    expect(screen.queryByText('personas.create.ready')).not.toBeInTheDocument();
  });

  it('preserves its draft across Back and submits one stable five-step creation bundle', async () => {
    const onCreated = jest.fn();
    render(wizard({ onCreated }));

    fireEvent.change(await screen.findByRole('textbox', { name: 'Name' }), {
      target: { value: 'Mina' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('personas.create.roleTitle')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'personas.create.back' }));
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Mina');

    await advanceToReview();

    fireEvent.click(await screen.findByRole('button', { name: 'Create Persona' }));
    await waitFor(() => expect(createMock).toHaveBeenCalledTimes(1));
    expect(createMock.mock.calls[0][0]).toMatchObject({
      name: 'Mina',
      roleVersionId: 'role_version',
      behaviorFlowRefs: [],
      appRefs: [],
    });
    expect(createMock.mock.calls[0][0]).not.toHaveProperty('coreFlowRef');
    expect(createMock.mock.calls[0][0].idempotencyKey).toEqual(expect.any(String));
    expect(onCreated).toHaveBeenCalled();
  });

  it('preserves every hydrated field through explicit save at the current step', async () => {
    const onDraftSaved = jest.fn();
    render(wizard({
      draft: draftRecord(),
      onDraftSaved,
    }));

    expect(await screen.findByText('personas.create.behaviorsTitle')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'personas.create.saveDraft' }));

    await waitFor(() => expect(updateDraftMock).toHaveBeenCalledTimes(1));
    expect(updateDraftMock).toHaveBeenCalledWith('draft_existing', {
      expectedRevision: 4,
      payload: fullPayload,
    });
    expect(onDraftSaved).toHaveBeenCalledWith(expect.objectContaining({
      id: 'draft_existing',
      payload: fullPayload,
      revision: 5,
    }));
  });

  it('preserves saved Apps when Strict Mode repeats the opening effects', async () => {
    render(<StrictMode>{wizard({ draft: draftRecord() })}</StrictMode>);
    expect(await screen.findByText('personas.create.behaviorsTitle')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'personas.create.saveDraft' }));
    await waitFor(() => expect(updateDraftMock).toHaveBeenCalledWith('draft_existing', {
      expectedRevision: 4,
      payload: fullPayload,
    }));
  });

  it('preserves resumed draft edits and progress when language changes across tabs', async () => {
    const actualI18n = jest.requireActual<typeof import('@/frontend/contexts/I18nContext')>(
      '@/frontend/contexts/I18nContext',
    );
    i18nOverrideMock.mockImplementation(actualI18n.useI18n);
    window.localStorage.setItem(LOCALE_STORAGE_KEY, 'en');
    render(<I18nProvider>{wizard({ draft: draftRecord({ ...fullPayload, step: 0 }) })}</I18nProvider>);

    fireEvent.change(await screen.findByRole('textbox', { name: 'Name' }), {
      target: { value: 'Edited Mina' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: 'One-sentence purpose (optional)' }), {
      target: { value: 'Keep the edited mission.' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: 'Picture URL (optional)' }), {
      target: { value: 'https://example.test/edited.png' },
    });
    fireEvent(window, new StorageEvent('storage', { key: LOCALE_STORAGE_KEY, newValue: 'es' }));

    expect(await screen.findByRole('textbox', { name: 'Nombre' })).toHaveValue('Edited Mina');
    expect(screen.getByText('Borrador guardado abierto.')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Propósito en una frase (opcional)' })).toHaveValue('Keep the edited mission.');
    expect(screen.getByRole('textbox', { name: 'URL de imagen (opcional)' })).toHaveValue('https://example.test/edited.png');
    const next = screen.getByRole('button', { name: 'Siguiente' });
    await waitFor(() => expect(next).toBeEnabled());
    fireEvent.click(next);
    fireEvent(window, new StorageEvent('storage', { key: LOCALE_STORAGE_KEY, newValue: 'en' }));
    expect(screen.queryByRole('textbox', { name: 'Name' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));

    await waitFor(() => expect(updateDraftMock).toHaveBeenCalledWith('draft_existing', {
      expectedRevision: 4,
      payload: {
        ...fullPayload,
        step: 1,
        name: 'Edited Mina',
        mission: 'Keep the edited mission.',
        avatarUrl: 'https://example.test/edited.png',
      },
    }));
  });

  it('keeps local edits and the original revision when the same draft is refreshed', async () => {
    const draft = draftRecord({ ...fullPayload, step: 0 });
    const view = render(wizard({ draft }));
    fireEvent.change(await screen.findByRole('textbox', { name: 'Name' }), {
      target: { value: 'Unsaved Mina' },
    });
    view.rerender(wizard({ draft: { ...draft, payload: { ...draft.payload } } }));
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Unsaved Mina');

    view.rerender(wizard({ draft: { ...draft, revision: 5, payload: { ...draft.payload, name: 'Remote Mina' } } }));
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Unsaved Mina');
    updateDraftMock.mockRejectedValueOnce(new PersonasApiError(409, 'Draft changed elsewhere.'));
    fireEvent.click(screen.getByRole('button', { name: 'personas.create.saveDraft' }));
    expect(await screen.findByText('personas.create.draftConflict')).toBeInTheDocument();
    expect(updateDraftMock).toHaveBeenCalledWith('draft_existing', {
      expectedRevision: 4,
      payload: { ...fullPayload, step: 0, name: 'Unsaved Mina' },
    });
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Unsaved Mina');
  });

  it('restores the saved payload when the same draft is opened again', async () => {
    const draft = draftRecord({ ...fullPayload, step: 0 });
    const view = render(wizard({ draft }));
    fireEvent.change(await screen.findByRole('textbox', { name: 'Name' }), {
      target: { value: 'Unsaved Mina' },
    });
    view.rerender(wizard({ draft, open: false }));
    view.rerender(wizard({ draft, open: true }));
    expect(await screen.findByRole('textbox', { name: 'Name' })).toHaveValue('Mina');
  });

  it.each([
    { id: 'another_draft', workspaceId: 'test' },
    { id: 'draft_existing', workspaceId: 'another_workspace' },
  ])('restores a different draft identity: $workspaceId/$id', async (identity) => {
    const draft = draftRecord({ ...fullPayload, step: 0 });
    const view = render(wizard({ draft }));
    fireEvent.change(await screen.findByRole('textbox', { name: 'Name' }), {
      target: { value: 'Unsaved Mina' },
    });
    view.rerender(wizard({ draft: { ...draft, ...identity, payload: { ...draft.payload, name: 'Other Persona' } } }));
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Other Persona');
  });

  it('checks selected Flows in Persona model-fallback mode', async () => {
    render(wizard({ draft: draftRecord() }));

    await waitFor(() => {
      expect(readinessMock).toHaveBeenCalledWith('core_flow', {
        allowModelFallback: true,
      });
      expect(readinessMock).toHaveBeenCalledWith('behavior_flow', {
        allowModelFallback: true,
      });
    });
  });

  it('keeps default Apps for a genuinely new, unedited wizard', async () => {
    rolesMock.mockResolvedValue({
      roleDefinitions: [],
      roleVersions: [{
        ...role,
        suggestedApps: [{ mcpServerName: 'calendar' }],
      }],
    });
    render(wizard());

    fireEvent.change(await screen.findByRole('textbox', { name: 'Name' }), {
      target: { value: 'Mina' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await screen.findByText('Helper');
    fireEvent.click(screen.getByRole('button', { name: 'personas.create.saveDraft' }));

    await waitFor(() => expect(createDraftMock).toHaveBeenCalledTimes(1));
    expect(createDraftMock.mock.calls[0][0].payload).toMatchObject({
      step: 1,
      appRefs: ['calendar'],
      appsEdited: false,
    });
  });

  it('retries a transient new-draft save with the same id and payload', async () => {
    createDraftMock.mockRejectedValueOnce(new Error('temporary save failure'));
    const onDraftSaved = jest.fn();
    render(wizard({ onDraftSaved }));

    fireEvent.change(await screen.findByRole('textbox', { name: 'Name' }), {
      target: { value: 'Mina' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'personas.create.saveDraft' }));
    expect(await screen.findByText('temporary save failure')).toBeInTheDocument();

    const firstAttempt = createDraftMock.mock.calls[0][0];
    fireEvent.click(screen.getByRole('button', { name: 'personas.create.saveDraft' }));

    await waitFor(() => expect(createDraftMock).toHaveBeenCalledTimes(2));
    expect(createDraftMock.mock.calls[1][0]).toEqual(firstAttempt);
    expect(firstAttempt.id).toMatch(/^draft_/);
    expect(onDraftSaved).toHaveBeenCalledTimes(1);
    expect(createMock).not.toHaveBeenCalled();
  });

  it('refreshes Roles when the wizard re-enters', async () => {
    const view = render(wizard());
    await waitFor(() => expect(rolesMock).toHaveBeenCalledTimes(1));

    view.rerender(wizard({ open: false }));
    view.rerender(wizard({ open: true }));

    await waitFor(() => expect(rolesMock).toHaveBeenCalledTimes(2));
    expect(loadFlowsMock).toHaveBeenCalledTimes(2);
  });

  it('preserves local values, selection, and step during a focus refresh', async () => {
    let now = 1_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    const refreshedRole = {
      ...role,
      id: 'role_version_new',
      version: 2,
      name: 'New Role',
    };
    rolesMock
      .mockResolvedValueOnce({ roleDefinitions: [], roleVersions: [role] })
      .mockResolvedValueOnce({
        roleDefinitions: [],
        roleVersions: [role, refreshedRole],
      });

    render(wizard());
    fireEvent.change(await screen.findByRole('textbox', { name: 'Name' }), {
      target: { value: 'Mina' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: 'Picture URL' }), {
      target: { value: 'https://example.test/mina.png' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: 'Purpose' }), {
      target: { value: 'Keep projects moving.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('personas.create.roleTitle')).toBeInTheDocument();

    now = 2_000;
    fireEvent.focus(window);
    await waitFor(() => expect(rolesMock).toHaveBeenCalledTimes(2));
    expect(screen.getByText('personas.create.roleTitle')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'personas.create.saveDraft' }));
    await waitFor(() => expect(createDraftMock).toHaveBeenCalledTimes(1));
    expect(createDraftMock.mock.calls[0][0].payload).toMatchObject({
      step: 1,
      name: 'Mina',
      mission: 'Keep projects moving.',
      avatarUrl: 'https://example.test/mina.png',
      roleVersionId: 'role_version',
      coreFlowRef: '',
    });
  });

  it('uses every enabled MCP server picker and makes selections prominent', async () => {
    render(wizard());

    expect(discoveryOptionsMock).toHaveBeenCalledWith({
      active: true,
      includeAllServers: true,
    });
    fireEvent.change(await screen.findByRole('textbox', { name: 'Name' }), {
      target: { value: 'Mina' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await screen.findByText('Helper');
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));

    expect(await screen.findByRole('checkbox', { name: 'tools-only' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: 'calendar' }));
    expect(screen.getByText('Selected Apps (1)')).toBeInTheDocument();
    expect(screen.getAllByText('calendar').length).toBeGreaterThan(1);
    expect(refreshAppsMock).toHaveBeenCalled();
  });

  it('shows only one revision per Role and selects its current revision', async () => {
    const previousRole = { ...role, id: 'role_version_v1', version: 1, name: 'Software Dev' };
    const currentRole = { ...role, id: 'role_version_v2', version: 2, name: 'Software Dev' };
    rolesMock.mockResolvedValue({
      roleDefinitions: [{
        schemaVersion: 2,
        id: 'role_definition',
        name: 'Software Dev',
        currentVersionId: currentRole.id,
        createdAt: 1,
        updatedAt: 2,
      }],
      roleVersions: [previousRole, currentRole],
    });
    render(wizard());

    fireEvent.change(await screen.findByRole('textbox', { name: 'Name' }), {
      target: { value: 'Mina' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));

    await screen.findByText('Software Dev');
    expect(screen.getAllByRole('radio')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'personas.create.saveDraft' }));
    await waitFor(() => expect(createDraftMock).toHaveBeenCalledTimes(1));
    expect(createDraftMock.mock.calls[0][0].payload.roleVersionId).toBe(currentRole.id);
  });

  it('creates from the Role Primary behavior when no hidden Core Flow is selected', async () => {
    render(wizard({
      draft: draftRecord({
        ...fullPayload,
        step: 4,
        coreFlowRef: '',
        behaviorFlowRefs: [],
      }),
    }));

    const finish = await screen.findByRole('button', { name: 'Create Persona' });
    await waitFor(() => expect(finish).toBeEnabled());
    fireEvent.click(finish);
    await waitFor(() => expect(createMock).toHaveBeenCalledTimes(1));
    expect(createMock.mock.calls[0][0]).not.toHaveProperty('coreFlowRef');
  });

  it('coalesces return events and ignores an older overlapping Role response', async () => {
    let now = 1_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    render(wizard());
    await waitFor(() => expect(rolesMock).toHaveBeenCalledTimes(1));

    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), {
      target: { value: 'Mina' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await screen.findByText('personas.create.roleTitle');

    const older = deferred<{ roleDefinitions: never[]; roleVersions: Array<typeof role> }>();
    const newer = deferred<{ roleDefinitions: never[]; roleVersions: Array<typeof role> }>();
    const staleRole = {
      ...role,
      id: 'role_stale',
      roleDefinitionId: 'role_definition_stale',
      name: 'Stale Role',
    };
    const newestRole = {
      ...role,
      id: 'role_newest',
      roleDefinitionId: 'role_definition_newest',
      name: 'Newest Role',
    };
    rolesMock
      .mockImplementationOnce(() => older.promise)
      .mockImplementationOnce(() => newer.promise);

    const refreshButton = screen.getByRole('button', {
      name: 'personas.create.refreshRoles',
    });
    fireEvent.click(refreshButton);
    fireEvent.click(refreshButton);
    expect(rolesMock).toHaveBeenCalledTimes(3);

    await act(async () => {
      newer.resolve({
        roleDefinitions: [],
        roleVersions: [role, newestRole],
      });
    });
    expect(screen.getAllByText('Newest Role').length).toBeGreaterThan(0);

    await act(async () => {
      older.resolve({
        roleDefinitions: [],
        roleVersions: [role, staleRole],
      });
    });
    expect(screen.queryAllByText('Stale Role')).toHaveLength(0);

    now = 2_000;
    fireEvent.focus(window);
    fireEvent(document, new Event('visibilitychange'));
    await waitFor(() => expect(rolesMock).toHaveBeenCalledTimes(4));
  });

  it('deletes the source draft only after successful Persona creation', async () => {
    const onDraftDiscarded = jest.fn();
    render(wizard({
      draft: draftRecord({ ...fullPayload, step: 4 }),
      onDraftDiscarded,
    }));

    const finish = await screen.findByRole('button', { name: 'Create Persona' });
    await waitFor(() => expect(finish).toBeEnabled());
    fireEvent.click(finish);

    await waitFor(() => expect(deleteDraftMock).toHaveBeenCalledTimes(1));
    expect(deleteDraftMock).toHaveBeenCalledWith('draft_existing', {
      expectedRevision: 4,
    });
    expect(createMock.mock.invocationCallOrder[0])
      .toBeLessThan(deleteDraftMock.mock.invocationCallOrder[0]);
    expect(onDraftDiscarded).toHaveBeenCalledWith('draft_existing');
  });

  it('retains a resumed draft and all values when Persona creation fails', async () => {
    createMock.mockRejectedValueOnce(new Error('Persona create failed'));
    render(wizard({
      draft: draftRecord({ ...fullPayload, step: 4 }),
    }));

    const finish = await screen.findByRole('button', { name: 'Create Persona' });
    await waitFor(() => expect(finish).toBeEnabled());
    fireEvent.click(finish);

    expect(await screen.findByText('Persona create failed')).toBeInTheDocument();
    expect(createMock).toHaveBeenCalledWith(expect.objectContaining({
      appRefs: ['calendar'],
      idempotencyKey: fullPayload.idempotencyKey,
    }));
    expect(deleteDraftMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'personas.create.saveDraft' }));
    await waitFor(() => expect(updateDraftMock).toHaveBeenCalledTimes(1));
    expect(updateDraftMock).toHaveBeenCalledWith('draft_existing', {
      expectedRevision: 4,
      payload: { ...fullPayload, step: 4 },
    });
  });
});
