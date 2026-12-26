import { runWithAccountPrincipal, runWithoutAccountPrincipal } from '@/backend/services/accounts/context';
import { openChats, rootOf, rowMaker, type Chats } from '@/backend/execution/flow/conversationList';
import { loadConversationMarks, markOf } from '@/backend/execution/flow/conversationMarks';
import { followMatters, whatIsMissing, type MatterView } from '@/backend/services/pendingInputs/matterNews';
import { newsOf, waitsForPerson, type ChatNews } from '@/shared/chat/chatNews';
import { rowsElsewhere } from '@/shared/chat/rowsElsewhere';
import { chatNewsAt, isAutomationRow, type ConversationListItem, type Matter } from '@/shared/types/chatPage';
import { shortTurn } from '@/utils/shortTurn';
import { runWithWorkspace } from '@/utils/workspace';
import type { Hearing } from './whoHears';

/** What a person is told about one chat, and where the chat is. */
export interface PhoneNews extends Pick<ChatNews, 'state' | 'at'> {
  key: string;
  title: string;
  chat: string;
  workspace: string;
  /** The answer of this automation: its newest one is meant, whichever chat that is by then. */
  automation?: string;
  /** One message about it is enough until the person has looked. */
  once?: true;
  /** It is on a linked machine, whose clock may differ from the one here. */
  isElsewhere?: true;
}

export interface NewsNow {
  news: PhoneNews[];
  /** The newest time of everything in this FLUJO that may be told. */
  newestAt: number;
  /** How many chats wait for the person. */
  waiting: number;
}

interface Known {
  news?: PhoneNews;
  waits: boolean;
}

interface WorkspaceNews {
  chats: Chats;
  onlyOwn: boolean;
  known: Map<string, Known>;
  newestAt: number;
  changed: Set<string>;
  matters?: MatterView;
  /** What was deleted here although something needs it. Among several people it belongs to nobody in particular. */
  missing: Matter[];
}

const newsFrom = (row: ConversationListItem, workspace: string): PhoneNews | undefined => {
  const news = newsOf(row);
  return news && {
    key: row.elsewhere ? row.id : `${workspace}/${news.key}`,
    chat: row.id, title: row.title, state: news.state, at: news.at, workspace,
    ...(row.elsewhere ? { isElsewhere: true } : {}),
    ...(isAutomationRow(row) && row.plannedExecutionId ? { automation: row.plannedExecutionId } : {}),
    ...(news.once ? { once: true } : {}),
  };
};

/** The chats of one person as far as there is something to tell about them. After the first look only changed chats are read. */
export class PersonNews {
  private readonly workspaces = new Map<string, WorkspaceNews>();

  noteChanged(workspace: string, chat: string): void {
    this.workspaces.get(workspace)?.changed.add(chat);
  }

  async look(hearing: Hearing): Promise<NewsNow> {
    const run = <T>(name: string, task: () => Promise<T>): Promise<T> => runWithWorkspace(name, () =>
      hearing.account ? runWithAccountPrincipal(hearing.account, task) : runWithoutAccountPrincipal(task));
    const names = new Set(hearing.workspaces.map(({ name }) => name));
    for (const name of this.workspaces.keys()) if (!names.has(name)) this.workspaces.delete(name);
    for (const { name, onlyOwn } of hearing.workspaces) {
      await run(name, async () => {
        const known = this.workspaces.get(name);
        const open = known?.onlyOwn === onlyOwn ? known : await this.open(hearing.personas, onlyOwn);
        this.workspaces.set(name, open);
        await this.lookAtChanged(name, open);
        open.matters = hearing.machines ? await followMatters({ personas: false, machines: true }) : undefined;
        open.missing = onlyOwn ? [] : await whatIsMissing(hearing);
      });
    }
    return this.now(hearing);
  }

  private async open(personas: boolean, onlyOwn: boolean): Promise<WorkspaceNews> {
    // The marks of a person begin when they are first read, and what came before counts as seen.
    const [chats] = await Promise.all([openChats(personas), loadConversationMarks()]);
    return { chats, onlyOwn, known: new Map(), newestAt: 0, changed: new Set(chats.ids()), missing: [] };
  }

  private async lookAtChanged(workspace: string, open: WorkspaceNews): Promise<void> {
    const { chats, changed, known, onlyOwn } = open;
    while (changed.size > 0) {
      const ids = [...changed];
      changed.clear();
      try {
        await chats.learn(ids);
        const marks = await loadConversationMarks();
        const rowOf = rowMaker(chats, marks);
        for (const id of ids) {
          await shortTurn();
          const root = rootOf(chats, id);
          if (root !== id) known.delete(id);
          if (root === undefined) continue;
          const row = rowOf(root);
          open.newestAt = Math.max(open.newestAt, chatNewsAt(row));
          const isHeard = !onlyOwn || markOf(marks, root)?.own === true;
          const news = isHeard ? newsFrom(row, workspace) : undefined;
          const waits = isHeard && waitsForPerson(row);
          if (news || waits) known.set(root, { news, waits });
          else known.delete(root);
        }
      } catch (error) {
        ids.forEach((id) => changed.add(id));
        throw error;
      }
    }
  }

  /** What a chat of one workspace asks for an agent on a machine is not listed there as asked by the machine too. */
  private mattersOfMachines(): { matters: Matter[]; workspace: string } {
    const lists = [...this.workspaces].flatMap(([name, { matters }]) => matters ? [{ name, matters: matters.onMachines() }] : []);
    const [first, ...others] = lists;
    if (!first) return { matters: [], workspace: '' };
    const isEverywhere = ({ id }: Matter) => others.every(({ matters }) => matters.some((matter) => matter.id === id));
    return { matters: first.matters.filter(isEverywhere), workspace: first.name };
  }

  private now(hearing: Hearing): NewsNow {
    const all = [...this.workspaces.values()];
    const rowsWithoutChat = (from: Matter[], name: string) =>
      [...rowsElsewhere(from).values()].map((row): Known => ({ news: newsFrom(row, name), waits: waitsForPerson(row) }));
    const { matters, workspace } = this.mattersOfMachines();
    const known = [
      ...all.flatMap((open) => [...open.known.values()]),
      ...(hearing.machines ? rowsWithoutChat(matters, workspace) : []),
      ...[...this.workspaces].flatMap(([name, { missing }]) => rowsWithoutChat(missing, name)),
    ];
    return {
      news: known.flatMap(({ news }) => news ?? []),
      newestAt: Math.max(0, ...all.flatMap((open) => [open.newestAt, ...open.missing.map(({ askedAt }) => askedAt)])),
      waiting: known.filter(({ waits }) => waits).length,
    };
  }
}
