# Pages reach the server only through API routes

Code in `src/backend` runs on the server without any mark. What a page needs
from it goes through a route in `src/app/api`: every request is checked there.

Enforced by:
- `flujo/no-server-actions`
