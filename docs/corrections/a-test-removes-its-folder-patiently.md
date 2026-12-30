# A test that removes a folder tries again while the folder is still in use

A program that is about to end, or a late write of the code under test, can put a file into the folder while it is being
removed. That is no fault of FLUJO, but the test failed with "directory not empty", and a release waited for a second
round of its checks (twice in the last week of December 2026).

Enforced by:
- `flujo/remove-test-folders-patiently` (`npx eslint --fix <file>` adds the missing options)
