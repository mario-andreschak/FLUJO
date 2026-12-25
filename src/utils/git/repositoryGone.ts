const NOTHING_THERE = /repository\b.*\bnot found|does not appear to be a git repository|could not read Username|terminal prompts disabled|Authentication failed|returned error: 404/i;

/** Whether Git found nothing at an address, or nothing everybody may read, which looks the same from outside. */
export const isRepositoryGone = (saidByGit: string): boolean => NOTHING_THERE.test(saidByGit);
