# Settings never choose by themselves

Only a person's choice is saved. Until the saved settings arrive, the page
only knows the defaults. The section for speaking picked an AI as soon as the
AIs had loaded and saved it on top of those defaults, so opening Settings wiped
every other choice, such as Folder access (#1492). What FLUJO works out by
itself is worked out where it is used, as in `src/shared/transcription/models.ts`.

Enforced by:
- `__tests__/frontend/components/SpeechRecognitionSettings.test.tsx`
