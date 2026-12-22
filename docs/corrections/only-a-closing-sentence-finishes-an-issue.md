# Only a sentence that says what the change does finishes an issue, not a hidden comment, an example or a story

On December 22, 2026 a review found that the push to main would have marked
two issues live that no change had finished. PR #1489 kept the pull request
template's hidden hint, which has "Fixes #123" in it as an example. PR #1746
told how "the push to main closed #1701" too early and ended with "Refs
#1701". GitHub's own list of the issues a pull request closes does not settle
this: it leaves out hidden comments and code, but it names #1701 for #1746, and
#505 for #1288, which says it "does not close #505's longer acceptance".

"Fixes #N", "Closes #N" or "Resolves #N" now counts when it opens a line, a
sentence or a bracket, follows "this" or "this pull request", or continues such
a list ("Fixes #1, fixes #2"). In the past tense it has to be all its line
says. In a hidden comment, in code, in a quote, in the middle of a sentence or
as "#N's", it only mentions #N. An issue from GitHub's list counts unless the
description only mentions it like that or says "Refs #N" or "part of #N"; one
linked by hand always counts. On the 811 pull requests merged by that day this
agrees with GitHub's list except for four such stories (#1122, #1288, #1696 and
#1746) and for pull requests GitHub lists nothing for.

GitHub itself still closes an issue for a closing word in the middle of a
story. Write "ended" or leave out the "#" when you mean the past.

Enforced by:
- `scripts/mark-issues-live.test.mjs`
- `issueRefsIn` in `scripts/mark-issues-live.mjs`
