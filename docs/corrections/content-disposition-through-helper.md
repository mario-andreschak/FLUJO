# `Content-Disposition` is built only by `contentDisposition()`, so any file name downloads

HTTP headers carry only Latin-1. A chat file name went straight into the header,
so opening `报告.pdf`, `отчет.pdf` or `report-€.pdf` failed with 500 (#1556).
Build the header with `contentDisposition(kind, filename)` from
`@/shared/contentDisposition`: it writes an ASCII `filename` plus
`filename*=UTF-8''…` (RFC 6266, RFC 5987). Read one back with
`contentDispositionFilename(header)`.

Enforced by:
- `flujo/content-disposition-through-helper`
- `__tests__/shared/contentDisposition.test.ts`
- `__tests__/chat/personaResourceRoutes.test.ts`
