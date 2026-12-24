# Model API Layer

This directory contains the API layer for the Model service implementation. The API layer serves as an interface between the frontend and backend services.

## Architecture

The Model implementation follows a clean architecture pattern with clear separation of concerns:

```
┌─────────────────┐     ┌─────────────────┐     ┌─────────────────┐
│                 │     │                 │     │                 │
│  UI Components  │◄───►│  Frontend       │◄───►│  API Layer      │◄───┐
│  (ModelManager) │     │  Service        │     │  (Adapters)     │    │
└─────────────────┘     └─────────────────┘     └─────────────────┘    │
                                                        │               │
                                                        ▼               │
                                                ┌─────────────────┐     │
                                                │                 │     │
                                                │  Backend        │◄────┘
                                                │  Service        │
                                                └─────────────────┘
```

## Components

### API Routes

- `route.ts`: Collection endpoints — list all models (`GET`) and create a model (`POST`)
- `[id]/route.ts`: Single-resource endpoints — get (`GET`), update (`PUT`), delete (`DELETE`) a model by ID
- `provider/route.ts`: Implements provider-specific API endpoints

### Adapters

The API layer uses the adapter pattern to delegate calls to the backend service:

- `model-adapter.ts`: Adapts model-related operations and sanitizes sensitive data
- `provider-adapter.ts`: Adapts provider-related operations

### Backend Services

The backend services handle the core business logic:

- `index.ts`: Main service class that provides methods for model management
- `provider.ts`: Provider-specific logic for fetching models
- `encryption.ts`: Encryption-related logic for API keys

## Flow of Control

1. Frontend components use the frontend service to make API calls
2. Frontend service makes HTTP requests to the API endpoints
3. API routes process the requests and delegate to the appropriate adapter
4. Adapters delegate to the backend service and sanitize sensitive data
5. Backend service performs the operations and returns the raw results
6. Adapters sanitize the results before returning them to the API routes
7. API routes format the results and return them to the frontend

## Separation of Concerns

- **Backend Service**: Focuses purely on business logic and data operations. Returns raw, complete data without any sanitization.
- **Adapter Layer**: Acts as a bridge between API routes and backend services. Handles all data transformations for presentation, including sanitizing sensitive data.
- **API Routes**: Focus on HTTP concerns (status codes, headers, etc.). Delegate to adapters, not directly to services.

## Benefits

- **Clean Architecture**: Clear separation of concerns between layers
- **No Circular Dependencies**: Each layer only depends on the layer below it
- **Maintainability**: Each component has a single responsibility
- **Testability**: Components can be tested in isolation
- **Extensibility**: New features can be added without modifying existing code
- **Security**: Sensitive data is sanitized at the adapter layer before reaching the frontend

## API Endpoints

The model API follows standard REST resource conventions:

| Method | Path | Description | Success |
|--------|------|-------------|---------|
| `GET` | `/api/model` | List all models | `200` + `Model[]` |
| `POST` | `/api/model` | Create a model (body = `Model`; leave out `id` and FLUJO makes one) | `201` + `Model` (with its `id`) |
| `GET` | `/api/model/{id}` | Get a single model | `200` + `Model` |
| `PUT` | `/api/model/{id}` | Update a model (body = `Model`; path `{id}` is authoritative) | `200` + `Model` |
| `DELETE` | `/api/model/{id}` | Delete a model | `204` (no body) |

Errors return `{ "error": string }` with an appropriate status (`400` invalid input or
an id that is not 1 to 128 letters, digits, dots, underscores, colons or hyphens,
`404` not found, `409` duplicate id or name on create, `500` server error). A model
that was saved without an id gets one the next time models are loaded. All returned models
are sanitized by the adapter layer (API keys masked) before leaving the server.

### Provider Endpoints

- `POST /api/model/provider`: Fetch models from a provider
- `POST /api/model/test`: Test a saved model or a draft

A stored key goes only to the origin and provider it was saved for. A create or
update for another place saves everything else and answers with an empty
`ApiKey`; the model list is read without the key; the test asks for it. A
workspace variable (`${global:NAME}`) that saved models use counts as stored.
Send `keyChosenHere: true` when the person chose that variable for the new place.

## Usage

Fallback policies use these same model CRUD endpoints. A policy record has a stable
`name: "policy/<alias>"`, an empty `ApiKey`, and
`fallbackPolicy: { modelIds: [primaryId, backupId], triggers?, cooldownSeconds? }`.
Members reference saved models in the selected workspace. See
[model fallback policies](../../../../docs/features/model-fallback-policies.md)
for UI instructions, validation, routing receipts and OpenAI-compatible invocation.

The API layer should not be used directly by frontend components. Instead, frontend components should use the frontend service, which will make the appropriate API calls.

```typescript
// Frontend component
import { modelService } from '@/frontend/services/model';

// Call a method on the frontend service
const models = await modelService.loadModels();
```

The frontend service will make an API call to the appropriate endpoint, which will be handled by the API layer and delegated to the backend service through the adapter layer.

## Important Implementation Notes

1. **Sanitization**: The adapter layer is solely responsible for sanitizing sensitive data (like API keys) before it reaches the frontend. The backend service should never perform sanitization.

2. **Consistent Adapter Usage**: All API routes should use the adapter layer consistently, never bypassing it to call the backend service directly.

3. **Internal Backend Usage**: Other backend components that need model data should call the backend service directly to get the raw, unsanitized data they need.
