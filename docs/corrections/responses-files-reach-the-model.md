# Responses files reach the model

A Responses `input_file` with `file_data` must reach the selected model as a file. A source FLUJO cannot resolve, such as `file_id` or `file_url`, is refused with that field's name instead of a broad content error.

Enforced by:
- `__tests__/responses/requestToChat.test.ts`
- `inputFilePart` in `src/shared/openaiResponses/requestToChat.ts`
