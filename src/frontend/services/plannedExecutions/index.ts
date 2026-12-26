import { RequestError } from '@/frontend/utils/request';
import type { MissingInChat } from '@/shared/types/gone';
import {
  PeopleOfAutomation,
  PlannedExecution,
  PlannedExecutionStatus,
  RunNow,
  RunRecord,
  RunsOfAutomation,
  ShownRun,
} from '@/shared/types/plannedExecution';
import type { AppProblem } from '@/shared/types/execution/errors';
import type { Timetable } from '@/utils/shared/timetable';
import { createLogger } from '@/utils/logger';

const log = createLogger('frontend/services/plannedExecutions');

const REQUEST_TIMEOUT_MS = 30_000;

async function withRequestDeadline<T>(request: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timeoutId = setTimeout(() => {
      const error = new Error('The request took too long. Please try again.');
      reject(error);
      controller.abort(error);
    }, REQUEST_TIMEOUT_MS);
  });

  try {
    // Keep the deadline active while the caller decodes the response body too.
    return await Promise.race([request(controller.signal), deadline]);
  } finally {
    if (timeoutId !== undefined) clearTimeout(timeoutId);
  }
}

export interface PlannedExecutionListEntry extends PeopleOfAutomation {
  execution: PlannedExecution;
  status: PlannedExecutionStatus;
  lastRun: RunRecord | null;
  /** The runs that go on, the newest first. */
  now?: RunNow[];
  /** Its agent, its app or its AI was deleted, so it needs another one. With another AI it goes on meanwhile. */
  missing?: MissingInChat;
  /** Its agent, or a helper of it, has an app that is gone or switched off. */
  appProblem?: AppProblem;
}

export interface PlannedExecutionListResponse {
  /** The time zone of the computer where FLUJO runs. */
  timezone?: string;
  paused: boolean;
  /** All go on by themselves then: the amount for the month was spent. */
  goesOnAt?: string;
  executions: PlannedExecutionListEntry[];
}

export interface SchedulePreviewResult {
  valid: boolean;
  error?: string;
  nextRuns: string[];
  /** Preview could not be checked; this does not mean the schedule is invalid. */
  unavailable?: boolean;
}

export interface SaveAnswer {
  success: boolean;
  execution?: PlannedExecution;
  status?: PlannedExecutionStatus;
  error?: string;
  /** One with this id is saved already. */
  exists?: boolean;
}

export type PlannedExecutionInput = Omit<
  PlannedExecution,
  'id' | 'createdAt' | 'updatedAt'
> & {
  /** Optional client-generated UUID (lets the editor show the webhook URL pre-save). */
  id?: string;
};

/**
 * Updates accept null for who does the work so a JSON client can
 * deliberately switch an existing Persona Automation back to a Flow. The API
 * translates null to the scheduler's existing undefined-as-clear semantics.
 */
export type PlannedExecutionPatch = Omit<
  Partial<PlannedExecutionInput>,
  'personaId' | 'behaviorSlotKey' | 'modelId' | 'given' | 'pausedUntil'
> & {
  modelId?: string | null;
  given?: PlannedExecution['given'] | null;
  personaId?: string | null;
  behaviorSlotKey?: string | null;
  pausedUntil?: string | null;
};

/**
 * Frontend service for the Planned Executions REST API.
 * List reads return empty data on failure unless the caller opts into errors;
 * mutations return { success, error }.
 */
class PlannedExecutionsService {
  async list(options: { throwOnError?: boolean } = {}): Promise<PlannedExecutionListResponse> {
    const read = async (signal?: AbortSignal): Promise<PlannedExecutionListResponse> => {
      const response = signal
        ? await fetch('/api/planned-executions', { signal })
        : await fetch('/api/planned-executions');
      if (!response.ok) {
        throw new RequestError(`HTTP ${response.status}`, response.status, (await response.json().catch(() => undefined))?.code);
      }
      const body = await response.json();
      if (options.throwOnError && (
        typeof body?.paused !== 'boolean' || !Array.isArray(body?.executions)
      )) {
        throw new Error('Invalid planned executions response');
      }
      return body;
    };

    try {
      return options.throwOnError ? await withRequestDeadline(read) : await read();
    } catch (error) {
      log.warn('Failed to list planned executions', error);
      if (options.throwOnError) throw error;
      return { paused: false, executions: [] };
    }
  }

  async create(
    input: PlannedExecutionInput
  ): Promise<SaveAnswer> {
    try {
      return await withRequestDeadline(async (signal) => {
        const response = await fetch('/api/planned-executions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(input),
          signal,
        });
        const body = await response.json();
        if (!response.ok) {
          return { success: false, exists: response.status === 409, error: body?.error || `HTTP ${response.status}` };
        }
        return { success: true, execution: body.execution, status: body.status };
      });
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Request failed' };
    }
  }

  async update(
    id: string,
    patch: PlannedExecutionPatch
  ): Promise<SaveAnswer> {
    try {
      return await withRequestDeadline(async (signal) => {
        const response = await fetch(`/api/planned-executions/${id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patch),
          signal,
        });
        const body = await response.json();
        if (!response.ok) {
          return { success: false, error: body?.error || `HTTP ${response.status}` };
        }
        return { success: true, execution: body.execution, status: body.status };
      });
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Request failed' };
    }
  }

  async delete(id: string): Promise<{ success: boolean; undoId?: string; error?: string }> {
    try {
      return await withRequestDeadline(async (signal) => {
        const response = await fetch(`/api/planned-executions/${id}`, { method: 'DELETE', signal });
        const body = await response.json().catch(() => null);
        if (!response.ok) {
          return { success: false, error: body?.error || `HTTP ${response.status}` };
        }
        return { success: true, undoId: typeof body?.undoId === 'string' ? body.undoId : undefined };
      });
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Request failed' };
    }
  }

  /** Takes the starts that wait in line out of it. */
  async clearStarts(id: string): Promise<{ cleared: number; undoId?: string } | { error: string }> {
    try {
      return await withRequestDeadline(async (signal) => {
        const response = await fetch(`/api/planned-executions/${id}/starts`, { method: 'DELETE', signal });
        const body = await response.json();
        return response.ok ? body : { error: body?.error || `HTTP ${response.status}` };
      });
    } catch (error) {
      return { error: error instanceof Error ? error.message : 'Request failed' };
    }
  }

  async setPaused(paused: boolean): Promise<{ success: boolean; error?: string }> {
    try {
      return await withRequestDeadline(async (signal) => {
        const response = await fetch('/api/planned-executions', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ paused }),
          signal,
        });
        if (!response.ok) {
          const body = await response.json().catch(() => null);
          return { success: false, error: body?.error || `HTTP ${response.status}` };
        }
        return { success: true };
      });
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Request failed' };
    }
  }

  /** "Run now". With `interruptedRunId` it runs an interrupted run once more, with the data that run was given. */
  async runNow(id: string, interruptedRunId?: string): Promise<{
    success: boolean;
    runId?: string;
    queuedAt?: string;
    error?: string;
    /** No answer came back, so the run may still be going (#1553). */
    lostContact?: boolean;
  }> {
    try {
      const response = await fetch(`/api/planned-executions/${id}/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ wait: false, interruptedRunId }),
      });
      const body = await response.json().catch(() => null);
      if (!response.ok) {
        return {
          success: false,
          error: body?.error || `HTTP ${response.status}`,
        };
      }
      return { success: true, runId: body.runId, queuedAt: body.queuedAt };
    } catch (error) {
      return { success: false, lostContact: true, error: error instanceof Error ? error.message : 'Request failed' };
    }
  }

  /** Oldest first. `older` asks for the runs before these; null at the first run ever. */
  async loadRuns(id: string, before?: number): Promise<{ runs: ShownRun[]; older: number | null } | null> {
    try {
      const response = await fetch(`/api/planned-executions/${id}/runs${before === undefined ? '' : `?before=${before}`}`);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const body = await response.json();
      return { runs: Array.isArray(body?.runs) ? body.runs : [], older: typeof body?.older === 'number' ? body.older : null };
    } catch (error) {
      log.warn(`Failed to load runs for ${id}`, error);
      return null;
    }
  }

  /** What every automation did between two times, with at most `each` runs of one. Missing when it could not be read. */
  async loadRunsBetween(from: number, to: number, each: number): Promise<RunsOfAutomation[] | null> {
    try {
      const query = new URLSearchParams({ from: new Date(from).toISOString(), to: new Date(to).toISOString(), each: String(each) });
      const response = await fetch(`/api/planned-executions/runs?${query}`);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return ((await response.json()) as { automations: RunsOfAutomation[] }).automations;
    } catch (error) {
      log.warn('Failed to load the runs of a day', error);
      return null;
    }
  }

  async previewSchedule(
    { cron, timezone, everyWeeks }: Timetable
  ): Promise<SchedulePreviewResult> {
    try {
      return await withRequestDeadline(async (signal) => {
        const response = await fetch('/api/planned-executions/preview-schedule', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ cron, timezone, everyWeeks }),
          signal,
        });
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }
        const body = await response.json();
        if (
          typeof body?.valid !== 'boolean' || !Array.isArray(body?.nextRuns) ||
          !body.nextRuns.every((run: unknown) => typeof run === 'string' && Number.isFinite(Date.parse(run))) ||
          (body.error !== undefined && typeof body.error !== 'string')
        ) {
          throw new Error('Invalid schedule preview response');
        }
        return body;
      });
    } catch (error) {
      return {
        valid: false,
        unavailable: true,
        error: error instanceof Error ? error.message : 'Preview failed',
        nextRuns: [],
      };
    }
  }
}

export const plannedExecutionsService = new PlannedExecutionsService();
