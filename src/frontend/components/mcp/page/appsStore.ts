import type { mcpService } from '@/frontend/services/mcp';
import type { MCPServerConfig } from '@/shared/types/mcp';
import type { AppStatuses } from '@/shared/types/mcp/appStatus';

export type AppChanges = Partial<MCPServerConfig>;

export interface SaveProblem {
  /** What FLUJO said, in its words. */
  message: string;
  /** FLUJO said no. Without it the save goes on by itself as soon as FLUJO answers again. */
  refused: boolean;
  /** Only an admin may do this, because the app runs as a program on the computer of FLUJO. */
  needsHostAccess: boolean;
}

export interface AppsView {
  /** With everything the person changed, saved already or not. */
  apps: readonly MCPServerConfig[];
  statuses: AppStatuses;
  /** Apps that are being switched on or restarted right now. */
  starting: ReadonlySet<string>;
  isLoaded: boolean;
  loadFailed: boolean;
  problems: Readonly<Record<string, SaveProblem>>;
}

type Service = Pick<typeof mcpService, 'loadServerConfigs' | 'loadStatuses' | 'updateServerConfig' | 'restartServer'>;

const without = <Value>(record: Readonly<Record<string, Value>>, name: string) => {
  const { [name]: _gone, ...rest } = record;
  return rest;
};

/** The apps, how they are doing, and what the person changed. Changes show at once and are never lost. */
export class AppsStore {
  private saved: MCPServerConfig[] = [];
  private readonly waiting = new Map<string, AppChanges>();
  private readonly sending = new Map<string, Promise<string>>();
  private readonly listeners = new Set<() => void>();
  private view: AppsView = { apps: [], statuses: {}, starting: new Set(), isLoaded: false, loadFailed: false, problems: {} };

  constructor(private readonly service: Service) {}

  getView = (): AppsView => this.view;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private show(next: Partial<AppsView> = {}): void {
    const apps = this.saved.map(app => {
      const changes = this.waiting.get(app.name);
      return changes ? { ...app, ...changes, name: app.name } as MCPServerConfig : app;
    });
    this.view = { ...this.view, ...next, apps };
    this.listeners.forEach(listener => listener());
  }

  load = async (): Promise<boolean> => {
    const loaded = await this.service.loadServerConfigs();
    if (!Array.isArray(loaded)) {
      this.show({ loadFailed: true });
      return false;
    }
    this.saved = loaded;
    this.show({ isLoaded: true, loadFailed: false });
    return this.look();
  };

  /** Reads what FLUJO says is different. The answer to a save on its way comes first: it says which name the app has then. */
  refresh = async (): Promise<boolean> => {
    if (!this.sending.size) return this.load();
    await this.look();
    return false;
  };

  /** Asks how all apps are doing. Without an answer the last one stays. */
  look = async (): Promise<boolean> => {
    const statuses = await this.service.loadStatuses();
    if (statuses) this.show({ statuses });
    return statuses !== undefined;
  };

  /** Shows the changes now and saves them one after the other. Resolves to the name the app has then. */
  change = (name: string, changes: AppChanges): Promise<string> => {
    this.waiting.set(name, { ...this.waiting.get(name), ...changes });
    this.show({ problems: without(this.view.problems, name) });
    return this.send(name);
  };

  /** For fields with a Save button. Resolves to the name afterwards or to what went wrong; then nothing of it is kept. */
  changeNow = async (name: string, changes: AppChanges): Promise<{ name: string; problem?: SaveProblem }> => {
    const saved = await this.change(name, changes);
    const problem = this.view.problems[name];
    if (problem) this.drop(name);
    return { name: saved, problem };
  };

  drop = (name: string): void => {
    this.waiting.delete(name);
    this.show({ problems: without(this.view.problems, name) });
  };

  /** Tries again what did not get through. */
  flush = async (): Promise<void> => {
    await Promise.all([...this.waiting.keys()].filter(name => !this.view.problems[name]?.refused).map(this.send));
  };

  restart = (name: string): Promise<string | undefined> => this.whileStarting(name, async () => {
    const answer = await this.service.restartServer(name);
    return 'error' in answer ? answer.error : undefined;
  });

  private send = (name: string): Promise<string> => {
    const running = this.sending.get(name) ?? this.save(name).finally(() => this.sending.delete(name));
    this.sending.set(name, running);
    return running;
  };

  private async whileStarting<Result>(name: string, work: () => Promise<Result>): Promise<Result> {
    this.show({ starting: new Set([...this.view.starting, name]) });
    try {
      return await work();
    } finally {
      this.show({ starting: new Set([...this.view.starting].filter(item => item !== name)) });
      await this.look();
    }
  }

  private async save(name: string): Promise<string> {
    const changes = this.waiting.get(name);
    if (!changes) return name;
    const update = () => this.service.updateServerConfig(name, changes);
    const answer = await (changes.disabled === false ? this.whileStarting(name, update) : update());
    if (!('success' in answer) || !answer.success) {
      const problem = {
        message: 'error' in answer && answer.error ? String(answer.error) : '',
        refused: 'success' in answer,
        needsHostAccess: 'hostAccessRequired' in answer && answer.hostAccessRequired === true,
      };
      if (this.waiting.has(name)) this.show({ problems: { ...this.view.problems, [name]: problem } });
      return name;
    }
    const app = answer.data as MCPServerConfig;
    const savedName = app.name || name;
    this.saved = this.saved.map(item => item.name === name ? { ...item, ...changes, ...app, name: savedName } as MCPServerConfig : item);
    const later = Object.fromEntries(Object.entries(this.waiting.get(name) ?? {})
      .filter(([field, value]) => value !== changes[field as keyof AppChanges]));
    this.waiting.delete(name);
    if (Object.keys(later).length) this.waiting.set(savedName, later);
    this.show({ problems: without(this.view.problems, name) });
    if (savedName !== name) await this.load();
    else void this.look();
    return Object.keys(later).length ? this.save(savedName) : savedName;
  }
}
