// The first part of a release: what is new for the people who use FLUJO, in the words of the pull requests in it.
// FLUJO shows these lines under "What is new" (src/backend/services/newVersions/newest.ts).
//   node scripts/release-notes.mjs <file to write>     GITHUB_REPOSITORY and GITHUB_REF_NAME name the release
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { changesForPeople, FOR_PEOPLE } from '../bin/versions.mjs';

const gh = (...args) => execFileSync('gh', ['api', ...args], { encoding: 'utf8', maxBuffer: 64e6 });

/** `generated` are the notes GitHub writes by itself, with a link to each pull request; `read` gives the text of one. */
export function notesForPeople(generated, read) {
  const numbers = new Set([...generated.matchAll(/\/pull\/(\d+)/g)].map(([, number]) => number));
  const changes = [...numbers].flatMap((number) => changesForPeople(read(number)));
  return changes.length > 0 ? [FOR_PEOPLE, '', ...changes.map((change) => `* ${change}`), ''].join('\n') : '';
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { GITHUB_REPOSITORY: repository, GITHUB_REF_NAME: tag } = process.env;
  let notes = '';
  try {
    const generated = gh('--method', 'POST', `repos/${repository}/releases/generate-notes`, '-f', `tag_name=${tag}`, '--jq', '.body');
    notes = notesForPeople(generated, (number) => gh(`repos/${repository}/pulls/${number}`, '--jq', '.body // ""'));
    if (!notes) console.log(`::warning::No pull request in ${tag} has a part "${FOR_PEOPLE}". FLUJO shows only a link to the release.`);
  } catch (error) {
    console.log(`::warning::What is new for people could not be read, so ${tag} is released without it: ${error.message.split('\n')[0]}`);
  }
  writeFileSync(process.argv[2], notes);
}
