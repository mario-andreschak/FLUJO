# A request's size is judged in the provider's own tokens and against the window the model reports, never only by FLUJO's four-characters-per-token estimate

Enforced by:
- `calibrateBudget` in `src/backend/execution/flow/context/calibration.ts`
- `reportedWindow` in `src/backend/execution/flow/context/calibration.ts`
- `__tests__/model/contextCalibration.test.ts`
