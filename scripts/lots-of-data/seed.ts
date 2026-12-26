import { flowService } from '@/backend/services/flow';
import { getSchedulerService } from '@/backend/services/scheduler';
import { openCollectionIndexes } from '@/utils/storage/collectionIndex';
import { saveIndexesNow } from '@/utils/storage/folderIndex';
import { ChatSeeder, LONGEST_CHAT_WORDS, messagesOf } from './chats';
import { Dice, atMoment, takeOverClockAndIds } from './repeatable';
import { SIZES, type SizeName } from './sizes';
import {
  seedAgents, seedApps, seedAutomations, seedMachines, seedMeetings, seedModels, seedPersonas, seedProjects, seedStandInAgents, seedTickets, seedUsage, type Plan,
} from './things';

export interface SeedRequest {
  size: SizeName;
  seed: number;
  /** The day at whose first minute the data ends, as YYYY-MM-DD, so that nothing lies in the future. */
  today: string;
  standIns: string;
}

/** What somebody who drives the seeded FLUJO needs to know. */
export interface Seeded {
  /** Chats worth opening, by what is special about them. */
  chats: Record<string, string>;
  /** Words to look for in the longest chat: its first message, and a word that occurs once in the middle. */
  words: { first: string; once: string };
  /** Chats to start when FLUJO runs, so that they are really at work: the agent and the question. */
  working: Array<{ agent: string; question: string }>;
}

/** Fills the data folder of this process (FLUJO_DATA_DIR) through FLUJO's own stores. FLUJO must not be running on it. */
export async function seed(request: SeedRequest, log: (line: string) => void): Promise<Seeded> {
  const size = SIZES[request.size];
  const dataDir = process.env.FLUJO_DATA_DIR;
  if (!dataDir) throw new Error('FLUJO_DATA_DIR names no folder to fill.');
  takeOverClockAndIds();
  const plan: Plan = { size, seed: request.seed, today: Date.parse(`${request.today}T00:00:00Z`), standIns: request.standIns, dataDir };
  const step = async <T>(what: string, make: () => Promise<T>): Promise<T> => {
    const started = performance.now();
    const made = await atMoment(plan.today, new Dice(request.seed, what), make);
    log(`${what}: ${((performance.now() - started) / 1000).toFixed(1)} s`);
    return made;
  };

  const projects = await step('Folders', () => seedProjects(plan));
  const models = await step('AI models', () => seedModels(plan));
  const apps = await step('Connected apps', () => seedApps(plan));
  const agents = await step('Agents', () => seedAgents(plan, models, apps));
  const standIns = await step('Agents to try out', () => seedStandInAgents(plan, models, apps[0]));
  const personas = await step('Agents with memory', () => seedPersonas(plan));
  const automations = await step('Automations', () => seedAutomations(plan, agents, apps));
  await step('Tickets', () => seedTickets(plan));
  const [longestMeeting] = await step('Meetings', () => seedMeetings(plan, agents, personas));
  await step('Machines', () => seedMachines(plan));
  await step('Usage', () => seedUsage(plan, agents, models));
  const chats = await step('Chats', () => new ChatSeeder({ ...plan, agents, projects, automations }).all());
  await step('A deleted agent', () => flowService.deleteFlow(agents[agents.length - 1].id));
  await step('Automations go on', () => getSchedulerService().setPaused(false));
  await step('The small lists of what is saved', () => openCollectionIndexes().then(saveIndexesNow));

  const speeds = ['stand-in-never', 'stand-in-slow', 'stand-in-many-tools'];
  return {
    chats: { ...chats, longestMeeting: longestMeeting.id },
    words: LONGEST_CHAT_WORDS,
    working: Array.from({ length: size.chatsThatWork }, (_, index) => ({
      agent: standIns.get(speeds[index % speeds.length])!,
      question: `${messagesOf(1, 0, 0, new Dice(plan.seed, 'question', index))[0].content} Please answer in 20000 words.`,
    })),
  };
}
