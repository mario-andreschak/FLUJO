# Storage API

This directory contains the API endpoint for managing application storage, providing a simple interface for reading, writing, and deleting data.

## Architecture

The Storage API follows a simple architecture:

```
┌─────────────────┐     ┌─────────────────┐     ┌─────────────────┐
│                 │     │                 │     │                 │
│  Frontend       │◄───►│  API Layer      │◄───►│  Storage        │
│  Components     │     │  (route.ts)     │     │  Utilities      │
└─────────────────┘     └─────────────────┘     └─────────────────┘
```

## Components

### API Handler

- `route.ts`: Handles HTTP requests for storage operations, including:
  - GET: Retrieve stored data
  - POST: Save data
  - DELETE: Remove data

### Integration with Other Services

- **Storage Utilities**: Uses backend storage utilities to persist data to the filesystem

## Flow of Control

1. Frontend components make API calls to get, save, or delete data
2. API handler validates the request parameters
3. API handler delegates to the appropriate storage utility function
4. Results are returned to the frontend

## API Endpoints

### GET /api/storage

Retrieves data from storage.

#### Query Parameters

- `key` (required): The storage key to retrieve (must be a valid `StorageKey` enum value)
- `defaultValue` (optional): JSON string of the default value to return if the key doesn't exist

#### Response

```json
{
  "value": "stored data"
}
```

### POST /api/storage

Saves data to storage.

#### Request Body

```json
{
  "key": "storage_key",
  "value": "data to store"
}
```

The `key` must be a valid `StorageKey` enum value.

#### Response

```json
{
  "success": true
}
```

### DELETE /api/storage

Deletes data from storage.

#### Query Parameters

- `key` (required): The storage key to delete (must be a valid `StorageKey` enum value)

#### Response

```json
{
  "success": true
}
```

## Storage Keys

The API accepts the preference keys of the `StorageKey` enum, for example `theme`, `speech_settings` (the settings of the workspace) and `selected_flow_id`.

Keys that hold secrets or belong to a dedicated route (`models`, `mcp_servers`, `flows`, `global_env_vars`, `encryption_key`, `registry_account` and others in `RESERVED_INTERNAL_KEYS`) are refused with `400`. Use `/api/model`, `/api/mcp/servers`, `/api/flow`, `/api/env` and `/api/encryption/secure` instead; they hide stored secrets and check what is saved.

## Error Handling

The API returns appropriate HTTP status codes and error messages:

- `400 Bad Request`: Invalid, reserved or missing storage key
- `403 Forbidden` (`WORKSPACE_ADMIN_REQUIRED`): a team member tried to change folder access, model access or network access in the settings
- `423 Locked`: The workspace password has not been entered yet
- `500 Internal Server Error`: Server-side errors

Error responses include a descriptive message:

```json
{
  "error": "Error message"
}
```

## Usage Examples

### Retrieve Data

```typescript
// Get data with a specific key
const response = await fetch('/api/storage?key=theme');
const data = await response.json();

if (data.value) {
  console.log('Retrieved theme:', data.value);
} else {
  console.error('Error:', data.error);
}

// Get data with a default value
const defaultValue = JSON.stringify('light');
const response = await fetch(`/api/storage?key=theme&defaultValue=${encodeURIComponent(defaultValue)}`);
const data = await response.json();

console.log('Retrieved theme (with default):', data.value);
```

### Save Data

```typescript
// Save data
const response = await fetch('/api/storage', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    key: 'theme',
    value: 'dark'
  })
});

const data = await response.json();
if (data.success) {
  console.log('Data saved successfully');
} else {
  console.error('Error saving data:', data.error);
}
```

### Delete Data

```typescript
// Delete data
const response = await fetch('/api/storage?key=theme', {
  method: 'DELETE'
});

const data = await response.json();
if (data.success) {
  console.log('Data deleted successfully');
} else {
  console.error('Error deleting data:', data.error);
}
```

## Security Considerations

### Data Validation

The API implements several measures to ensure data integrity:

1. **Key Validation**: Only accepts keys of the `StorageKey` enum that are not reserved
2. **Error Handling**: Properly handles and reports errors without exposing sensitive information
3. **Logging**: Logs all operations with request IDs for traceability

### Sensitive Data

When working with sensitive data:

1. **Encryption**: The API does not encrypt; never use it for secrets
2. **Access Control**: In multi-user mode, people who may edit the workspace may save here. Only its owner or an admin may change which folders tool servers may use, who may use models directly, and who may open FLUJO over the network (`settingsReach.ts`)
