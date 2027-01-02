import type { InstallationRefusal, mcpService } from '@/frontend/services/mcp';
import { renameAppInMcpSkillSessions } from '@/frontend/services/mcp/skillSessionStore';
import { ChangesStore, type SaveAnswer, type SaveProblem } from '@/frontend/utils/changesStore';
import { appCalled, type MCPServerConfig } from '@/shared/types/mcp/mcp';
import { appNamed } from './appFacts';
import type { AppInstallation } from '@/shared/types/mcp/appInstallation';
import type { AppForPeopleAnswer } from '@/shared/types/mcp/appUse';
import type { AppStatuses } from '@/shared/types/mcp/appStatus';
import type { WhereUsed } from '@/utils/shared/whereUsed';

export type AppChanges = Partial<MCPServerConfig>;

export interface AppProblem extends SaveProblem {
  /** Only an admin may do this, because the app runs as a program on the computer of FLUJO. */
  needsHostAccess: boolean;
}

export interface AppsNews {
  statuses: AppStatuses;
  areStatusesRead: boolean;
  /** Apps that are being switched on or restarted right now. */
  starting: ReadonlySet<string>;
  usage?: WhereUsed;
  /** What apps are called now that got a new name here. */
  newNames: Readonly<Record<string, string>>;
}

type Service = Pick<typeof mcpService, 'loadServerConfigs' | 'loadStatuses' | 'loadUsage' | 'updateServerConfig' | 'restartServer' | 'answerForPeople' | 'startInstallation' | 'endInstallation'>;

const renamed = <Value>(all: Readonly<Record<string, Value>>, from: string, to: string): Record<string, Value> =>
  Object.fromEntries(Object.entries(all).map(([name, value]) => [name === from ? to : name, value]));

/** The apps, how they are doing, who uses them, and what the person changed. What was refused is as it was before. */
export class AppsStore extends ChangesStore<MCPServerConfig, AppChanges, AppProblem, AppsNews> {
  constructor(private readonly service: Service) {
    super({ statuses: {}, areStatusesRead: false, starting: new Set(), newNames: {} });
  }

  protected idOf({ name }: MCPServerConfig): string {
    return name;
  }

  protected override isSameItem(saved: MCPServerConfig, other: MCPServerConfig): boolean {
    return Boolean(appCalled([saved], other.name));
  }

  protected async read(): Promise<MCPServerConfig[]> {
    const loaded = await this.service.loadServerConfigs();
    if (!Array.isArray(loaded)) throw loaded.failure;
    for (const app of loaded) {
      for (const { name: former } of app.formerNames ?? []) {
        if (appCalled(loaded, former) === app) renameAppInMcpSkillSessions(former, app.name);
      }
    }
    return loaded;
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
    renameAppInMcpSkillSessions(from, to);
    const { statuses, usage, newNames } = this.getView();
    const { [to]: _taken, ...others } = newNames;
    this.showMore({
      statuses: renamed(statuses, from, to), usage: usage && renamed(usage, from, to), newNames: { ...others, [from]: to },
    });
  }

  loadAll = async (): Promise<boolean> => await this.load() && this.look();

  /** Reads what FLUJO says is different. The answer to a save on its way comes first: it says which name the app has then. */
  refresh = async (): Promise<boolean> => !this.isSaving && this.load();

  /** Asks how all apps are doing. Without an answer the last one stays. */
  look = async (): Promise<boolean> => {
    const statuses = await this.service.loadStatuses();
    if (statuses) this.showMore({ statuses, areStatusesRead: true });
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

  /** Who may use an app that reaches the whole computer. Resolves to whether FLUJO took the answer. */
  async answerForPeople(name: string, answer: AppForPeopleAnswer): Promise<boolean> {
    const isTaken = await this.service.answerForPeople(await this.nameOnceSaved(name), answer);
    await this.look();
    return isTaken;
  }

  /** Updates or installs an app. FLUJO does it by itself; `statuses` say how far it is. Resolves to why it did not begin, or to nothing. */
  startInstallation = (name: string, kind: AppInstallation['kind']): Promise<InstallationRefusal | undefined> =>
    this.aboutInstallation(name, now => this.service.startInstallation(now, kind));

  /** Goes on with it at once. Calls of the app that still run are interrupted. */
  waitNoLonger = (name: string, kind: AppInstallation['kind']): Promise<InstallationRefusal | undefined> =>
    this.aboutInstallation(name, now => this.service.startInstallation(now, kind, true));

  /** Stops it, or puts away what it says. */
  endInstallation = (name: string): Promise<InstallationRefusal | undefined> =>
    this.aboutInstallation(name, now => this.service.endInstallation(now));

  private async aboutInstallation(asked: string, ask: (name: string) => Promise<InstallationRefusal | undefined>): Promise<InstallationRefusal | undefined> {
    const refusal = await ask(await this.nameOnceSaved(asked));
    await this.look();
    return refusal;
  }
}
