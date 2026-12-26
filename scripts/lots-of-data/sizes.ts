/** How much of everything a seeded FLUJO holds. The first things of each kind go through every state it can have. */
export const SIZES = {
  /** What a new person has after a week. */
  little: {
    chats: 30, longestChat: 200, biggestAnswer: 20_000, pictures: 6, chatsWithHelpers: 2, chatsThatNeedYou: 3, chatsThatWork: 1, failedOverNight: 1,
    folders: 2, agents: 8, personas: 1, notesEach: 12, finishedWorks: 12, apps: 8, models: 8, machines: 5, automations: 8, tickets: 12, meetings: 6, mostInAMeeting: 16, longestMeeting: 200,
    usageDays: 7, runsADay: 6,
  },
  /** What a heavy user has after a year. */
  much: {
    chats: 1_500, longestChat: 5_000, biggestAnswer: 500_000, pictures: 50, chatsWithHelpers: 40, chatsThatNeedYou: 10, chatsThatWork: 3, failedOverNight: 40,
    folders: 12, agents: 60, personas: 5, notesEach: 300, finishedWorks: 500, apps: 40, models: 20, machines: 8, automations: 60, tickets: 300, meetings: 20, mostInAMeeting: 40, longestMeeting: 5_000,
    usageDays: 365, runsADay: 25,
  },
  /** More than anybody should have. */
  huge: {
    chats: 10_000, longestChat: 100_000, biggestAnswer: 5_000_000, pictures: 500, chatsWithHelpers: 200, chatsThatNeedYou: 50, chatsThatWork: 20, failedOverNight: 300,
    folders: 40, agents: 300, personas: 20, notesEach: 2_000, finishedWorks: 10_000, apps: 200, models: 60, machines: 40, automations: 300, tickets: 2_000, meetings: 2_000, mostInAMeeting: 40, longestMeeting: 5_000,
    usageDays: 365, runsADay: 100,
  },
} as const;

export type SizeName = keyof typeof SIZES;
export type Size = (typeof SIZES)[SizeName];
