# Release supervisor

`npm run release` lands the version commit, starts the release run on GitHub and stops. From then on,
the release supervisor (`.github/workflows/release-supervisor.yml`, `scripts/release-supervisor.mjs`)
finishes the release or says why it cannot.

## What starts it

GitHub runs scheduled workflows hours late or not at all (on Dec 9 the 15-minute schedule did not run
once in two and a half hours), and a run started with the built-in token starts no `workflow_run`
follow-ups. So the supervisor does not depend on either:

- **Every release workflow starts it when it ends**, however it ended: the npm release, the image, the
  installer, Scorecard and the release evidence each end with a "Wake the release supervisor" job. That
  job never fails, so it never turns a release run red. A full check (`verify-full.yml`) on main starts it
  too, because a version on main may wait for that check, and so does one on a release tag, for example after
  a person ran its failed jobs again.
- **While a release is in flight, each run starts the next one itself** (its "Start the next supervisor
  run" job): when the next step is due, for example 10 minutes after the
  release run passed, and otherwise 15 minutes after each check ends. It steps aside as soon as a newer supervisor run
  shows up, so there is only ever one chain. A release counts as in flight while a run is going, a rerun or
  start is due, or a release that passed less than 6 hours ago is still missing a piece. A release only a
  person can move on (its issue says why) does not count. Neither does one whose only open point is a full check
  that stays red: a tag runs the same code for ever, so only a newer version helps, and that one starts the
  supervisor itself. After 3.51.4 this kept one of GitHub's machines asleep for more than 6 hours. A dry run or a
  step that is more than an hour away (see "Waiting for a machine at GitHub") does not count either. To stop the
  chain, open a `release-hold` issue.
- **Lifting a hold starts it.** While a `release-hold` issue is open, no run starts the next one, because a hold can
  last for days. Closing or deleting that issue, or taking its label off, starts the supervisor
  (`release-hold-lifted.yml`).
- **While a release run is going, the supervisor does nothing** (#1823). A release run waiting in GitHub's
  queue, or one with any job left besides its wake-up job, starts the supervisor itself when it ends. So a
  tick that finds one ends at once without starting the next run, the next-run job stops waiting as soon as
  one starts, and the image and installer runs that finalize started do not wake it while that run is going.
- **Every push to main checks that it is awake** (`close-issues-on-push.yml`). When its last run left a
  release in flight and no run has ended or started for 45 minutes, it starts the supervisor again and
  opens one assigned "Release supervisor fails" issue, which the next green run closes. A version commit
  on main, or a pushed `v*` tag (such as the one a person makes after GitHub refused it), starts the
  supervisor at once. So does any push while a `release-attention` issue is open: a release stopped by a
  real failure waits for its fix on main, and no running chain would see that fix land.
- The schedule, at 7, 22, 37 and 52 minutes past every hour, stays only as a backup. In December GitHub ran it
  every 3 to 10 hours, sometimes once a day.

Every run reads the state from GitHub and npm (release runs, tags, packages, image and installer runs,
release files, full checks, evidence and sweep runs, issues) and keeps nothing between runs. So running
it again is always safe, and a fix to the supervisor merged into main takes effect on its next run.

## Which versions it looks after

- main's version, while it has no tag;
- the newest tag, for three days, and every older tag for a day after its release run passed, so a version
  still waiting for its image, installer or full checks is not dropped when the next one is tagged (a version
  still unfinished after 6 hours has an issue, which keeps it watched);
- every version with an open `release-attention` issue;
- every version of the last five on npm that has no tag yet, so a half-published version is never
  dropped.

For each version it acts on the run that wrote to npm, if there is one, otherwise on the newest run.
Once the tag stands on a run that passed, the runs that failed before it are not read again.
It never acts on two runs of one version. After each rerun it waits until GitHub shows the new attempt, and a run already past the attempt it planned for is not rerun again.

## What it does

| Situation | Step |
| --- | --- |
| Two runs of the version are waiting and the newer one has not started a job | Cancel the newer one. |
| No run, no tag, nothing on npm, and main has carried the version for 15 minutes | Start the release run at main's head (the PC stopped before it could), once a full check proved it: see "Only a proven commit". |
| The newest run started at a commit other than the one in its title (#1616) | Start the run at main's head at once, if a full check proved it. |
| The run is still going | Wait. |
| The run failed on its first attempt, and every failed job shows a passing glitch: the runner went away, GitHub had no machine, the network failed, or GitHub did not move the test results from one machine to the next (`scripts/release-failure.mjs`) | Rerun its failed jobs once, at once. |
| The run failed for a real reason (a red test, a build error, anything not a passing glitch), or failed again after its one rerun | Do not rerun: the same step fails with the same error however often it runs (#1823). Open or update the release issue with what is red, by job, step and test. |
| The log of a failed job cannot be read, and no other job failed for a real reason | Do not rerun on a guess. Open the release issue, which says that the log could not be read and why, and read it again on the next run. |
| The run failed without being rerun, nothing of the version was ever published, and main has moved on to a commit that still contains it with the same version | Start the run at main's new head, which may carry a fix, once a full check proved it. Once any run started publishing, that run owns the version, even while npm still hides the upload. |
| The run refused only because no full check had proved its commit, and main has not moved on | Start the missing full check, and run the refused job again once it has passed. |
| GitHub refused the run's tag (its last step says "GitHub refused to create the release tag") and there is still no tag | Do not rerun: it would be refused again. Open the release issue with the one `gh api … git/refs` command to run. Once the tag exists, rerun the failed last step, which finishes from it (#1683). |
| A person cancelled the run | Do not restart it; say so in the issue. A run stopped by its own time limit counts as failed, but once any of its jobs says "The run was canceled by @…", a person stopped it, even if another job hit its time limit first. |
| GitHub's queue cancelled a rerun before it started a job | Rerun it at once, without another pause. |
| Another release run waits in GitHub's queue | Start or rerun no release run: one joining the queue cancels the one already waiting there. For the same reason, at most one release run is started or rerun per tick. |
| The run succeeded, 10 minutes passed, and no evidence or sweep run for the version ran after it | Start `release-evidence.yml` and `release-sweep.yml` for the version. Skipped runs left by failed attempts do not count: a rerun started with the built-in token starts no follow-up workflows. |
| GitHub only had no machine free for some jobs of the release run, a full check, Scorecard, the release evidence, the sweep or the desktop apps, and nothing else failed | Ask again after a pause, as often as GitHub allows. This uses up none of the tries below. See "Waiting for a machine at GitHub". |
| The full check or Scorecard on the tag failed, and every failed job shows a passing glitch or never started | Rerun its failed jobs, up to 3 tries. Then the release issue names the jobs that are red. Only runs started on the tag count, never the nightly run on the same commit. When one turns green after a rerun, collect the evidence once more. |
| The full check or Scorecard on the tag failed for a real reason, or its log cannot be read | Do not rerun. A tag always runs its own code, so the same test fails again: for 3.51.4 two reruns, 54 minutes in all, said the same thing (#2004). The release issue names the job, the step and the test at once, and closes when a newer version is complete. A log that cannot be read is read again on the next run, and so is a failed run in which GitHub lists no failed job. If it was a race in a test, a person can still rerun the failed jobs by hand. |
| The release evidence failed | Rerun it once. Still red: keep one `release-evidence-red` issue open until an evidence run passes. |
| The release pull request has been open for an hour | Report it in the issue. |
| Everything is done: tag, image, installer, signed inventory, full checks | Close the issue. If any of these needed a rerun, note it once in the `release-flaky` issue with the failed job names, because a check that passes on a second try may hide a real race. A job GitHub found no machine for (it ended "cancelled" with no machine and no steps, and GitHub says it was "not acquired by Runner") ran no FLUJO code: it is listed apart as "GitHub had no machine free", never as a possible race, and the `verification` job of the full check that failed only because of it is left out (#1697). |
| A newer version is tagged and nothing of this one reached npm | Close its issue as superseded. |
| A newer version is complete (npm, tag, image, installer, signed inventory and full checks green, and a release evidence run that passed after its release run), and this older tagged one is not | It is superseded: a tag always runs its own code, so a check that failed on a bug fixed later can never pass. Close its issue with a note that names the newer version and links its runs, stop rerunning its checks, and leave the release evidence issue to the newer version's evidence. Its note about checks that needed a rerun is still written. A later evidence run of the newer version that fails does not undo this. A version without its tag is never superseded this way: it is still finished. While no newer version is complete, its issue stays open (#1695). |

## Only a proven commit

A release that failed goes on from main's newest commit, which holds everything merged since. Seven of the versions from
3.50.1 to 3.51.2 went out that way, one of them two days and 53 changed files later. So the supervisor starts a release
run only for a commit that a full check proved (`readFullCheck` in `scripts/release-readiness.mjs`, the same question the
release run asks): it passed on that commit, on an older one less than a day ago, or on the same code before the version
was raised. Until then:

- **A full check of main is going:** wait. Its last job starts the supervisor.
- **None proved main:** start one. The next one starts two hours after the last one began at the earliest, because a full
  check takes about an hour of half of GitHub's machines. To have it sooner, start it by hand:
  `gh workflow run verify-full.yml --repo mario-andreschak/FLUJO --ref main`.
- **It failed for a real reason:** say in the release issue what is red. Nothing is started while main stays where it is.
  Once main has moved on, its newest commit is checked in full, and the release goes on when that passed.
- **Six hours without a proof:** the release issue says so, and the supervisor keeps trying.

The supervisor never releases without this proof. Only a person can (`--unproven`, see `docs/npm-release.md`).

## Waiting for a machine at GitHub

GitHub sometimes has no machine free, mostly no Mac. It looks for one for 15 to 45 minutes, then cancels the job ("not
acquired by Runner"). Nothing of FLUJO ran in that job, so it says nothing about the release. On Dec 22, 3.51.3 was
given up after three attempts of its full check although only the first had a failed test.

- **An attempt in which GitHub only had no machine free is not a try.** An attempt in which any job ran and failed is
  one, also when other jobs of it got no machine. A failed test then ends it at once, and passing trouble after its tries.
- **The next attempt starts after a quarter of the time the run has taken so far, at most a day.** After 20 minutes
  that is 5 minutes, after a day 6 hours. The first attempts follow each other closely, because waiting in GitHub's queue
  is how a job gets a machine; the later ones are spread so that 40 to 46 attempts last the whole 29 days in which GitHub
  allows reruns (it allows 50 attempts).
- **The release issue says so**: which jobs wait, that no FLUJO code failed in that attempt, and when the next one starts.
  A job that really failed in an earlier attempt and now waits is named with those attempts, so a wait never hides that it
  is red. That text is kept up to date without a new comment each time. No issue is opened only for such a wait in its
  first 6 hours.
- **A long wait does not keep the supervisor awake.** While the only open step is more than an hour away, no run starts the
  next one, because that would hold a machine for weeks just to sleep. The next look comes from the schedule, from any
  push to main while the release issue is open, or from a release workflow that ends. So a late attempt can start some
  hours after its time, which costs nothing but those hours. In the last hour before it, and while it runs, the
  supervisor looks every 15 minutes again.
- **How it ends without anyone**: a machine comes free, or a newer version is complete and this one is superseded. When
  GitHub allows no more reruns, a full check or Scorecard can be started afresh, and the issue gives the command. A
  release run cannot, so its issue says that a person must decide how to finish the version.
- **It costs few calls to GitHub.** While a job waits, the newest attempt is read, and one list of the jobs of all attempts.
  Earlier attempts are read one by one only when the newest really failed, going back until its tries are found, and once
  for the note about reruns.
- **A job that never started for a reason the supervisor does not know counts as a try**, so nothing waits for weeks on a
  guess. The issue then says that the job never started, with GitHub's own words, and does not call it failed.
- **The last step of the release run does the same** for the image and the installer until its own time is over. It then
  ends in GitHub's words for a missing machine, so the supervisor starts it again later. The check of main before
  publishing does not count such an attempt as its rerun either.
- **Desktop apps are only built again when a machine was missing**, and only while their version is looked after (see
  above). Two more things happen for them once the release run has passed: when the apps stopped waiting for the release before
  the installer run had made it, a rerun attaches them, and apps that were never started are started on the tag. The build keeps one issue of its own (`scripts/desktop-app-report.mjs`): its text is kept up to date, a comment
  comes only when other jobs are red than before, and it closes by itself once every app is attached.
- A person who cancels a release run, a full check, Scorecard or the desktop apps stops the waiting too, also when a job
  had already failed in that attempt. So does a `release-hold` issue. A cancelled evidence run or sweep is started anew;
  only a hold stops those.

How bad luck is told from a real failure, here (for the release run and for the full checks) and in the last step of the release run, which follows the image
and the installer:

- **Only the step that failed first says why.** Its part of the log is cut out by the step's start and end time, and
  in it the 60 lines up to the last error count. What an earlier step got past, and what later steps and the cleanup
  ran into, does not count. A failed test anywhere in that step makes the failure real, whatever else went wrong.
- **Trouble the step got past does not count either**: a line that says something is tried again, or a warning.
- **A script that waited or tried again as long as it could says so** ("trouble that usually passes"). Its own list of
  passing trouble then decides, so the list that repeats a call and the one that reruns a job cannot disagree.
- **What the release says about another run is never read as its own trouble.** When it says that a run failed for a
  real reason, or failed again after its rerun, that is final.
- **GitHub's notes on a job count only when they say that the machine was lost**, and only if the step had not already
  failed by itself.
- **A job stopped by its time limit is a failed job.** The issue names the step it hung in.
- **When the last step of the release run cannot read why the image or installer failed**, that run is not rerun. If the
  reason is a GitHub outage, the last step itself met passing trouble, so the supervisor reruns that step once. It then
  reads the log again and decides.

The release issue is titled "Release X needs attention", carries the `release-attention` label, and is
assigned to the owner so GitHub notifies them. It gets a new comment only when what is wrong changes.
The supervisor makes its labels itself the first time it needs them.

More rules:
- **A release run the supervisor or GitHub's queue cancelled before it started a job did nothing.** It never
  counts as the version's run, so it is never read as "cancelled by a person". The attempt's own jobs decide:
  one that took over a job from the attempt before ran nothing itself. With only such runs, the version has no
  run, and one is started. A person who wants a release to stop opens a `release-hold` issue.
- **When main has moved on to a newer version and nothing of this one was published, the version is left
  unfinished at once.** It is no longer rerun, and its issue is closed.
- **When a release run passed but the installer, image, release files or full checks are not all done after
  6 hours, that is reported.** An issue that is still open says what is still being waited for.
- **One step that fails never stops the other steps of the same run.** The run is still marked failed, so
  the failure is reported.
- **A run waits at most 8 minutes in total for reruns to show.** That keeps it inside its 15-minute limit.

If the supervisor itself fails or runs out of time, it opens a "Release supervisor fails" issue once, and
closes it by itself after its next green run. Brief npm and GitHub errors are retried first.

## Issues closed by someone else

The supervisor closes its own issues once what they report is fixed. When someone else closes a release
issue or the rerun issue in the last three days (by hand, or by a pull request whose text says
"closes #N"), the next run reopens it with a one-line note while what it reports still holds, and goes on
writing there instead of opening a second issue. An issue the supervisor closed itself stays closed, and so does one a
person closed as "not planned": that is how to dismiss one on purpose (#1697).

## Stopping it

Open an issue with the `release-hold` label (see `docs/npm-release.md`, "Stopping a release"). While
it is open, the supervisor does nothing, and finalize reruns and starts nothing. Close the issue to
let it go on.

When fewer than 200 GitHub calls are left before the hourly limit resets, a run does nothing and
leaves the work to the next one.

## Trying it

`gh workflow run release-supervisor.yml --repo mario-andreschak/FLUJO -f dry_run=true` prints the
plan without changing anything. Locally, `node scripts/release-supervisor.mjs --dry-run` does the
same with your own GitHub login.
