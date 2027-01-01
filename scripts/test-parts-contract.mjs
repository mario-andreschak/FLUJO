import { RESULT_MOVES, TEST_STAGES_IN_PARTS } from './verification-contract.mjs';

const PART = '${{ matrix.part }}';
/** The joining job also runs when a part failed, to say so; a job GitHub skipped would look like a passed check. */
const JOIN_IF = '${{ !cancelled() }}';
const usesAction = (step, action) => step.uses?.startsWith(`actions/${action}@`);

/** The exact steps of one stage, so a workflow and this check cannot drift apart. */
export function partSteps(id, parts = TEST_STAGES_IN_PARTS[id].parts) {
  const { job, stage, results } = TEST_STAGES_IN_PARTS[id];
  const artifact = `jest-results-${stage}`;
  return {
    run: `npm run test:${stage} -- --shard=${PART}/${parts}`,
    judge: `npm run verify:test-baseline -- --stage=${stage} --part=${PART}/${parts} --results=${results}`,
    keep: { name: `${artifact}-part-${PART}`, path: `${results}\n${results.replace(/\.json$/, '.part.json')}\n`, 'if-no-files-found': 'warn', overwrite: true },
    // Named in scripts/github-run-watch.mjs: this job then only reports that a part failed.
    refuse: { name: 'Refuse test parts that did not pass', env: { PARTS_RESULT: `\${{ needs.${job}.result }}` }, run: 'test "$PARTS_RESULT" = success' },
    collect: { pattern: `${artifact}-part-*`, path: 'jest-parts' },
    join: `npm run verify:test-baseline -- --stage=${stage} --parts=${parts} --results-dir=jest-parts --output=${results}`,
    joined: { name: artifact, path: results, 'if-no-files-found': 'warn', overwrite: true },
  };
}

/** The one command of a part that may fail without ending the job: the next step judges its results. */
export const isPartRun = (id, step) => Object.entries(TEST_STAGES_IN_PARTS).some(([joining, { job }]) => job === id && step.run === partSteps(joining).run);
/** A required test job may carry exactly the condition that lets it report failed parts. */
export const isJoiningJob = (id, job) => Object.hasOwn(TEST_STAGES_IN_PARTS, id) && job.if === JOIN_IF;

const same = (left, right) => JSON.stringify(Object.entries(left ?? {}).sort()) === JSON.stringify(Object.entries(right).sort());

/**
 * Each test stage runs in parts side by side, and the job with the required name joins them. The joining job fails
 * when a part failed or is missing, when a suite ran twice or nowhere, when fewer tests ran than recorded, and when
 * one of the critical suites (requiredSuites in test-baseline.json) did not run and pass.
 */
export function assertTestParts(workflow) {
  for (const [id, { job: partId, parts }] of Object.entries(TEST_STAGES_IN_PARTS)) {
    const wanted = partSteps(id);
    const fail = (what) => { throw new Error(`Test parts: ${what}. scripts/test-parts-contract.mjs lists the exact steps of "${partId}" and "${id}"; change it together with verify.yml and verify-full.yml.`); };
    const part = workflow?.jobs?.[partId];
    const steps = part?.steps ?? [];
    const at = (run) => steps.findIndex((step) => step.run === run);
    const [run, judge] = [at(wanted.run), at(wanted.judge)];
    const keep = steps.findIndex((step) => step.name === RESULT_MOVES.keep && usesAction(step, 'upload-artifact') && same(step.with, wanted.keep));
    if (!part || part.if !== undefined || part['continue-on-error'] || part.needs !== undefined || part.strategy?.['fail-fast'] !== false
        || !same(part.strategy.matrix, { part: Array.from({ length: parts }, (_, index) => index + 1) }) || part.name !== `${id} part ${PART} of ${parts}`) {
      fail(`"${partId}" must run all ${parts} parts of ${id}, each to its end even when another part failed`);
    }
    if (run < 0 || steps[run]['continue-on-error'] !== true || steps[run].if !== undefined) fail(`"${partId}" must run \`${wanted.run}\` and leave the verdict to the next step`);
    if (judge <= run || steps[judge]['continue-on-error'] || steps[judge].if !== undefined) fail(`"${partId}" must judge its own completed assertions and skips with \`${wanted.judge}\` after the run`);
    if (keep <= judge || steps[keep].if !== 'always()') fail(`"${partId}" must keep its results and its plan even when a test failed`);
    if (steps.slice(0, run).findIndex((step) => step.run === 'npm run build:mcp') < 0) fail(`"${partId}" must build the MCP packages the suites start`);

    const joining = workflow.jobs[id];
    const after = joining?.steps ?? [];
    const refuse = after.findIndex((step) => step.name === wanted.refuse.name);
    const collect = after.findIndex((step) => step.name === RESULT_MOVES.collect && usesAction(step, 'download-artifact') && same(step.with, wanted.collect));
    const join = after.findIndex((step) => step.run === wanted.join);
    const joined = after.findIndex((step) => usesAction(step, 'upload-artifact') && same(step.with, wanted.joined));
    if (!joining || joining.name !== id || !isJoiningJob(id, joining) || joining['continue-on-error'] || [joining.needs].flat().join() !== partId || joining.strategy !== undefined) {
      fail(`"${id}" must join the parts: needs ${partId}, if ${JOIN_IF}, nothing optional`);
    }
    if (refuse < 0 || after[refuse].run !== wanted.refuse.run || !same(after[refuse].env, wanted.refuse.env) || collect <= refuse || join <= collect || joined <= join
        || after[joined].if !== 'always()' || [refuse, collect, join].some((index) => after[index].if !== undefined || after[index]['continue-on-error'])) {
      fail(`"${id}" must refuse failed parts, collect every part, join them with \`${wanted.join}\` and keep the joined results`);
    }
  }
}
