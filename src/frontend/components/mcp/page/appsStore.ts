import type { mcpService } from '@/frontend/services/mcp';
import { ChangesStore, type SaveAnswer, type SaveProblem } from '@/frontend/utils/changesStore';
import type { MCPServerConfig } from '@/shared/types/mcp';
import { appNamed } from './appFacts';
import type { AppStatuses } from '@/shared/types/mcp/appStatus';
import type { WhereUsed } from '@/utils/shared/whereUsed';

export type AppChanges = Partial<MCPServerConfig>;

export interface AppProblem extends SaveProblem {
  /** Only an admin may do this, because the app runs as a program on the computer of FLUJO. */
  needsHostAccess: boolean;
}

export type JobStep = 'download' | 'install' | 'build' | 'start';

/** An update or an installation. It goes on when the person looks at something else. */
export interface AppJob {
  kind: 'update' | 'install';
  step?: JobStep;
  output: string;
  failed?: string;
  /** The Git branch that holds what the person had changed. */
  keptAs?: string;
  isDone?: boolean;
}

export interface JobTools {
  signal: AbortSignal;
  report: (news: Partial<AppJob>) => void;
  write: (output: string) => void;
}

export interface AppsNews {
  statuses: AppStatuses;
  /** Apps that are being switched on or restarted right now. */
  starting: ReadonlySet<string>;
  usage?: WhereUsed;
  jobs: Readonly<Record<string, AppJob>>;
  /** What apps are called now that got a new name here. */
  newNames: Readonly<Record<string, string>>;
}

type Service = Pick<typeof mcpService, 'loadServerConfigs' | 'loadStatuses' | 'loadUsage' | 'updateServerConfig' | 'restartServer'>;

interface RunningJob {
  /** What the app is called by now. */
  name: string;
  stopping: AbortController;
}

const renamed = <Value>(all: Readonly<Record<string, Value>>, from: string, to: string): Record<string, Value> =>
  Object.fromEntries(Object.entries(all).map(([name, value]) => [name === from ? to : name, value]));

/** The apps, how they are doing, who uses them, and what the person changed. What was refused is as it was before. */
export class AppsStore extends ChangesStore<MCPServerConfig, AppChanges, AppProblem, AppsNews> {
  private readonly runningJobs = new Set<RunningJob>();

  constructor(private readonly service: Service) {
    super({ statuses: {}, starting: new Set(), jobs: {}, newNames: {} });
  }

  protected idOf({ name }: MCPServerConfig): string {
    return name;
  }

  protected async read(): Promise<MCPServerConfig[] | undefined> {
    const loaded = await this.service.loadServerConfigs();
    return Array.isArray(loaded) ? loaded : undefined;
  }

  protected async save(name: string, changes: AppChanges): Promise<SaveAnswer<MCPServerConfig, AppProblem>> {
    const update = () => this.service.updateServerConfig(name, changes);
    const answer = await (changes.disabled === false ? this.whileStarting(name, update) : update());
    if (answer.success) return { item: answer.data };
    const { error, isRefused, isGone, hostAccessRequired } = answer;
    return isGone ? { isGone } : { problem: { message: error, refused: isRefused, needsHostAccess: hostAccessRequired } };
  }

  protected override shownChanges(): Iterable<[string, AppChanges]> {
    return this.waiting;
  }

  protected withChanges(apps: readonly MCPServerConfig[], name: string, changes: AppChanges): MCPServerConfig[] {
    return apps.map(app => app.name === name ? { ...app, ...changes, name } as MCPServerConfig : app);
  }

  protected withSaved(apps: MCPServerConfig[], name: string, changes: AppChanges, saved: MCPServerConfig | undefined): MCPServerConfig[] {
    return apps.map(app => app.name === name ? { ...app, ...changes, ...saved } as MCPServerConfig : app);
  }

  protected override follow(from: string, to: string): void {
    super.follow(from, to);
    for (const job of this.runningJobs) if (job.name === from) job.name = to;
    const { statuses, usage, jobs, newNames } = this.getView();
    const { [to]: _taken, ...others } = newNames;
    this.showMore({
      statuses: renamed(statuses, from, to), usage: usage && renamed(usage, from, to), jobs: renamed(jobs, from, to), newNames: { ...others, [from]: to },
    });
  }

  loadAll = async (): Promise<boolean> => await this.load() && this.look();

  /** Reads what FLUJO says is different. The answer to a save on its way comes first: it says which name the app has then. */
  refresh = async (): Promise<boolean> => {
    if (!this.isSaving) return this.loadAll();
    await this.look();
    return false;
  };

  /** Asks how all apps are doing. Without an answer the last one stays. */
  look = async (): Promise<boolean> => {
    const statuses = await this.service.loadStatuses();
    if (statuses) this.showMore({ statuses });
    return statuses !== undefined;
  };

  readUsage = async (): Promise<boolean> => {
    const usage = await this.service.loadUsage();
    if (usage) this.showMore({ usage });
    return usage !== undefined;
  };

  saveRefusedAgain = (): Promise<void> => {
    for (const [name, { changes }] of [...this.refused]) this.change(name, changes);
    return this.flush();
  };

  forgetRefused = (): void => {
    this.refused.clear();
    this.show();
  };

  /** What the app is called when the saves on their way are done. */
  nameOnceSaved = async (asked: string): Promise<string> => {
    const name = await this.inTurn(asked, async now => now);
    const { items, newNames } = this.getView();
    return appNamed(name, items, newNames)?.name ?? name;
  };

  restart = async (asked: string): Promise<string | undefined> => {
    const name = await this.nameOnceSaved(asked);
    return this.whileStarting(name, async () => {
      const answer = await this.service.restartServer(name);
      return 'error' in answer ? answer.error : undefined;
    });
  };

  private async whileStarting<Result>(name: string, work: () => Promise<Result>): Promise<Result> {
    this.showMore({ starting: new Set([...this.getView().starting, name]) });
    try {
      return await work();
    } finally {
      this.showMore({ starting: new Set([...this.getView().starting].filter(item => item !== name)) });
      await this.look();
    }
  }

  /** Does one job for an app. While it runs, no second one begins. */
  run = async (name: string, kind: AppJob['kind'], steps: (tools: JobTools) => Promise<void>): Promise<void> => {
    if (this.jobOf(name)) return;
    const job: RunningJob = { name, stopping: new AbortController() };
    this.runningJobs.add(job);
    const report = (news: Partial<AppJob>) => {
      const { jobs } = this.getView();
      this.showMore({ jobs: { ...jobs, [job.name]: { ...jobs[job.name], ...news } } });
    };
    this.showMore({ jobs: { ...this.getView().jobs, [name]: { kind, output: '' } } });
    const { signal } = job.stopping;
    try {
      await this.whileOff(job, report, () => steps({ signal, report, write: text => report({ output: this.getView().jobs[job.name].output + text }) }));
      report({ isDone: true });
    } catch (error) {
      if (!signal.aborted) report({ failed: error instanceof Error ? error.message : String(error) });
    }
    this.runningJobs.delete(job);
    report({ step: undefined });
  };

  stopJob = (name: string): void => this.jobOf(name)?.stopping.abort();

  private jobOf(name: string): RunningJob | undefined {
    return [...this.runningJobs].find(job => job.name === name);
  }

  /** A program that runs can keep its files from being replaced, so it stops meanwhile. It is on again however this ends. */
  private async whileOff(job: RunningJob, report: (news: Partial<AppJob>) => void, steps: () => Promise<void>): Promise<void> {
    if (this.getView().items.find(({ name }) => name === job.name)?.disabled) return steps();
    const { problem } = await this.saveTogether(job.name, { disabled: true });
    if (problem) throw new Error(problem.message);
    try {
      await steps();
    } finally {
      report({ step: 'start' });
      this.change(job.name, { disabled: false });
      await this.flush();
    }
  }
}
