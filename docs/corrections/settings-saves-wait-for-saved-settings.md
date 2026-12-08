# A settings section that saves by itself waits until the saved settings have loaded

Until the saved settings arrive, the page only knows the defaults. Speech
recognition picked a transcription model as soon as the models loaded and
saved it on top of those defaults, so opening Settings with a local model set
up wiped every other choice, such as Folder access (#1492).

Enforced by:
- `__tests__/frontend/components/SpeechRecognitionSettings.test.tsx`
