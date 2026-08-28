# Feature modules

Every feature is one directory. Nothing is shared between modules except
`server/src/lib/`, `server/src/db/models/` and `shared/`.

```
modules/<feature>/
  <feature>.routes.ts      HTTP only
  <feature>.service.ts     business rules
  <feature>.repository.ts  data access
  <feature>.schemas.ts     Zod contracts
  <feature>.test.ts        service-level tests
```

## The two rules

1. **Routes never import a model.** A route parses input, calls a service, and
   shapes the response. If a route contains a `where` clause, it is in the wrong
   file.
2. **Services never touch `req` or `res`.** A service takes plain arguments and
   returns plain values or throws. This is what lets it be unit-tested without
   Express, and what lets the module move into the Crystal One monorepo
   unchanged.

`providers/` is the reference implementation — copy its shape.

## Layer contracts

**`*.schemas.ts`** — Zod schemas for requests, plus the `present()` function that
defines the public shape of a row. `present()` lives here, not in the route,
because "which fields may leave the server" is a contract decision. Provider
credentials are the standing example: `present()` returns `hasCredentials:
boolean` and never `secretRef`.

**`*.repository.ts`** — the only file in the module that imports from
`db/models`. Returns model instances or plain objects; never throws HTTP errors.
Accepts an optional `transaction` so a service can compose several calls
atomically.

**`*.service.ts`** — business rules, state-machine guards, transactions. Throws
`CapError` subclasses from `shared/src/errors` for domain failures
(`InvalidStateError`, `NoSeatsAvailableError`, `NotFoundError`) or `ApiError`
from `middleware/errors` for plain HTTP ones. Both render through the same
`{ error: { code, message, details? } }` envelope.

**`*.routes.ts`** — `Router()`, one `requirePermission(...)` per route, body
parsed with a schema from `*.schemas.ts`, params and query parsed with the
helpers in `lib/validate.ts`. Every async handler wrapped in `asyncHandler`:
Express 4 does not catch a rejected promise, and without the wrapper the request
hangs until the client times out.

## Conventions that are not negotiable

- The full path lives in the route string (`'/questions/:id'`). Routers are
  mounted at `config.apiPrefix` in `server.ts`, so no nested prefixes.
- Responses are `{ data }`. Lists use `paginateQuery` from `lib/pagination.ts`,
  which emits the platform envelope `{ data, meta: { page, pageSize, total,
  totalPages } }` from API.md.
- Create → `201`, delete → `204`, everything else → `200`.
- Permission keys come verbatim from `shared/src/permissions.ts`. They are
  permanent; renaming a released key silently revokes access with no error
  anywhere.
- A resource the caller may not see returns `404`, not `403` (RBAC.md §5 — a
  403 confirms the resource exists, which is itself a disclosure).
- Comments explain *why*, citing the Integration Kit section where one applies.
  Do not narrate what the code does.
