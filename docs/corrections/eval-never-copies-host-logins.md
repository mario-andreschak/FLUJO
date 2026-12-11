# A throwaway FLUJO never signs in with this computer's Codex or Claude login

Eval rounds on Dec 11, 2026 started throwaway FLUJOs with Codex models. Each one copied this
computer's Codex login into its own folder and refreshed it there, which rotated the token:
the owner's own Codex login stopped working ("refresh token was already used"). The eval
runner no longer makes Codex models (their rows are listed as not run with the reason), and a
Claude subscription row runs only from a seeded entry that stores its own token.

Credentials come only from `--seed-from`, still encrypted. A data folder whose key the
operating system keeps is seeded with its system key record; a password-protected one is
refused.

Enforced by:
- `scripts/harness-eval/validate-summary.test.mjs`
